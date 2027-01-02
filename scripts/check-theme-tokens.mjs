import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ALL_TAILWIND_PALETTES = [
  'slate', 'gray', 'zinc', 'neutral', 'stone',
  'red', 'orange', 'amber', 'yellow', 'lime', 'green', 'emerald', 'teal',
  'cyan', 'sky', 'blue', 'indigo', 'violet', 'purple', 'fuchsia', 'pink', 'rose',
  'white', 'black',
].join('|');

const COLOR_PREFIX = '(?:bg|text|border|ring-offset|ring|from|to|via|fill|stroke)';
const SEMANTIC_SUFFIX = '(?:solid|bg|border|surface|ink|muted|subtle|hover|strong)';

const HARDCODED_PALETTE_RE = new RegExp(
  `\\b${COLOR_PREFIX}-(?:${ALL_TAILWIND_PALETTES})(?:-\\d{2,3})?(?:/\\d{1,3})?\\b`,
  'g'
);

const ARBITRARY_COLOR_RE =
  /(?:#[0-9a-fA-F]{3,8}\b|\b(?:rgba?|hsla?|oklch|oklab)\(\s*[^)]+\))/g;

const SVG_ATTR_COLOR_RE =
  /\b(?:fill|stroke)=["'](?!none\b|currentColor\b|url\()([^"']+)["']/g;

const SEMANTIC_SUFFIX_CLASS_RE = new RegExp(
  `\\b${COLOR_PREFIX}-((?!offset-)[a-z]+-${SEMANTIC_SUFFIX}|on-[a-z-]+|bar-[a-z-]+)(?:/\\d{1,3})?\\b`,
  'g'
);

const THEME_ALLOW_LINE_RE = /theme-allow:\s*\S+/;
const THEME_ALLOW_START_RE = /theme-allow-start:\s*\S+/;
const THEME_ALLOW_END_RE = /theme-allow-end\b/;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      walk(full, out);
    } else if (/\.(tsx?|css)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

const DEFAULT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function checkThemeTokens(options = {}) {
  const rootDir = options.rootDir ?? DEFAULT_ROOT;
  const webSrc = path.join(rootDir, 'apps/web/src');
  const indexCss = path.join(webSrc, 'index.css');

  if (!fs.existsSync(indexCss)) {
    return { ok: false, tokenCount: 0, errors: [`Missing ${path.relative(rootDir, indexCss)}`] };
  }

  const cssText = fs.readFileSync(indexCss, 'utf8');
  const themeTokens = new Set([...cssText.matchAll(/--color-([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const rootStart = cssText.indexOf(':root {');
  const darkStart = cssText.indexOf('.dark {');
  const layerStart = cssText.indexOf('@layer base');
  const rootBlock = rootStart >= 0 && darkStart > rootStart ? cssText.slice(rootStart, darkStart) : '';
  const darkBlock = darkStart >= 0 && layerStart > darkStart ? cssText.slice(darkStart, layerStart) : '';
  const rootVars = new Set([...rootBlock.matchAll(/--rk-([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
  const darkVars = new Set([...darkBlock.matchAll(/--rk-([a-z0-9-]+)\s*:/g)].map((m) => m[1]));

  const errors = [];

  for (const tok of themeTokens) {
    if (!rootVars.has(tok) || !darkVars.has(tok)) {
      errors.push(`Theme token --color-${tok} is missing light (:root) or dark (.dark) --rk-${tok} definition in index.css.`);
    }
  }

  for (const filePath of walk(webSrc)) {
    const rel = path.relative(rootDir, filePath).replace(/\\/g, '/');
    const isCssDefFile = rel === 'apps/web/src/index.css';
    const lines = fs.readFileSync(filePath, 'utf8').split(/\r?\n/);
    let inAllowBlock = false;

    lines.forEach((line, idx) => {
      if (THEME_ALLOW_START_RE.test(line)) {
        inAllowBlock = true;
        return;
      }
      if (THEME_ALLOW_END_RE.test(line)) {
        inAllowBlock = false;
        return;
      }

      for (const match of line.matchAll(SEMANTIC_SUFFIX_CLASS_RE)) {
        const tok = match[1];
        if (!themeTokens.has(tok)) {
          errors.push(`${rel}:${idx + 1}: Undefined theme token "${tok}" in class "${match[0]}".`);
        }
      }

      if (isCssDefFile || inAllowBlock || THEME_ALLOW_LINE_RE.test(line)) {
        return;
      }

      for (const match of line.matchAll(HARDCODED_PALETTE_RE)) {
        errors.push(`${rel}:${idx + 1}: Unauthorized hardcoded Tailwind color "${match[0]}". Use semantic theme tokens or document an exception.`);
      }
      for (const match of line.matchAll(ARBITRARY_COLOR_RE)) {
        errors.push(`${rel}:${idx + 1}: Unauthorized hardcoded color "${match[0]}". Use semantic theme tokens or document an exception.`);
      }
      for (const match of line.matchAll(SVG_ATTR_COLOR_RE)) {
        errors.push(`${rel}:${idx + 1}: Unauthorized hardcoded SVG color "${match[0]}". Use currentColor or semantic tokens.`);
      }
    });
  }

  return { ok: errors.length === 0, tokenCount: themeTokens.size, errors };
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const result = checkThemeTokens();
  if (!result.ok) {
    console.error('Theme token/color guard failed:');
    for (const err of result.errors) {
      console.error(`  - ${err}`);
    }
    process.exit(1);
  }
  console.log(`Theme token guard passed (${result.tokenCount} tokens verified across light/dark; 0 unauthorized hardcoded colors).`);
}
