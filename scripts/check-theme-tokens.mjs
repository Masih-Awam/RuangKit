import fs from 'node:fs';
import path from 'node:path';

const ROOT = process.cwd();
const WEB_SRC = path.join(ROOT, 'apps/web/src');
const INDEX_CSS = path.join(WEB_SRC, 'index.css');

// Narrowly documented files with intentional artwork, user-selected palettes, or paired category badges.
const HARDCODED_COLOR_ALLOWLIST = new Set([
  'apps/web/src/index.css',
  'apps/web/src/shared/ui/Primitives.tsx',
  'apps/web/src/features/presentation/WidgetBuilderModal.tsx',
  'apps/web/src/features/dashboard/helpers.ts',
]);

const KNOWN_SEMANTIC_TOKENS = [
  'canvas',
  'surface',
  'surface-subtle',
  'border',
  'border-strong',
  'ink',
  'ink-muted',
  'ink-subtle',
  'primary',
  'primary-hover',
  'on-primary',
  'secondary',
  'secondary-hover',
  'accent',
  'selected',
  'selected-border',
  'focus',
  'disabled',
  'disabled-ink',
  'success',
  'success-bg',
  'success-border',
  'warning',
  'warning-bg',
  'warning-border',
  'warning-solid',
  'error',
  'error-bg',
  'error-border',
  'error-solid',
  'on-error',
  'info',
  'info-bg',
  'info-border',
  'overlay',
  'bar-muted',
];

const SEMANTIC_CLASS_RE = new RegExp(
  `\\b(?:bg|text|border|ring-offset|ring|from|to|via|fill|stroke)-(${KNOWN_SEMANTIC_TOKENS.join('|')}|(?!offset-)[a-z]+-(?:solid|bg|border|surface|ink))\\b`,
  'g'
);

const HARDCODED_PALETTE_RE =
  /\b(?:bg|text|border|ring)-(?:slate|gray|zinc|neutral|stone|red|green|blue|amber|yellow|emerald|rose|white|black)(?:-\d+|\/\d+)?\b/g;

const HEX_COLOR_RE = /#[0-9a-fA-F]{3,8}\b/g;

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

const cssText = fs.readFileSync(INDEX_CSS, 'utf8');
const themeTokens = new Set([...cssText.matchAll(/--color-([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
const rootStart = cssText.indexOf(':root {');
const darkStart = cssText.indexOf('.dark {');
const rootBlock = cssText.slice(rootStart, darkStart);
const darkBlock = cssText.slice(darkStart, cssText.indexOf('@layer base'));
const rootVars = new Set([...rootBlock.matchAll(/--rk-([a-z0-9-]+)\s*:/g)].map((m) => m[1]));
const darkVars = new Set([...darkBlock.matchAll(/--rk-([a-z0-9-]+)\s*:/g)].map((m) => m[1]));

const errors = [];

for (const tok of themeTokens) {
  if (!rootVars.has(tok) || !darkVars.has(tok)) {
    errors.push(`Theme token --color-${tok} is missing light (:root) or dark (.dark) --rk-${tok} definition in index.css.`);
  }
}

for (const filePath of walk(WEB_SRC)) {
  const rel = path.relative(ROOT, filePath).replace(/\\/g, '/');
  const content = fs.readFileSync(filePath, 'utf8');
  const lines = content.split(/\r?\n/);

  lines.forEach((line, idx) => {
    for (const match of line.matchAll(SEMANTIC_CLASS_RE)) {
      const tok = match[1];
      if (!themeTokens.has(tok)) {
        errors.push(`${rel}:${idx + 1}: Undefined theme token "${tok}" in class "${match[0]}".`);
      }
    }

    if (!HARDCODED_COLOR_ALLOWLIST.has(rel)) {
      for (const match of line.matchAll(HARDCODED_PALETTE_RE)) {
        errors.push(`${rel}:${idx + 1}: Unauthorized hardcoded Tailwind palette class "${match[0]}". Use semantic theme tokens.`);
      }
      for (const match of line.matchAll(HEX_COLOR_RE)) {
        errors.push(`${rel}:${idx + 1}: Unauthorized hardcoded hex color "${match[0]}". Use semantic theme tokens.`);
      }
    }
  });
}

if (errors.length > 0) {
  console.error('Theme token/color guard failed:');
  for (const err of errors) {
    console.error(`  - ${err}`);
  }
  process.exit(1);
}

console.log(`Theme token guard passed (${themeTokens.size} tokens verified across light/dark; 0 unauthorized hardcoded colors).`);
