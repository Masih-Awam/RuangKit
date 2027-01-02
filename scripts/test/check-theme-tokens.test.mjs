import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, it } from 'node:test';
import { checkThemeTokens } from '../check-theme-tokens.mjs';

const tempDirs = [];

function makeTempProject(tsxContent, extraCss = '') {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'rk-theme-guard-'));
  tempDirs.push(dir);
  const srcDir = path.join(dir, 'apps/web/src');
  fs.mkdirSync(srcDir, { recursive: true });
  fs.writeFileSync(
    path.join(srcDir, 'index.css'),
    `@import "tailwindcss";
@theme {
  --color-surface: var(--rk-surface);
  --color-ink: var(--rk-ink);
  --color-error-solid: var(--rk-error-solid);
  ${extraCss}
}
:root {
  --rk-surface: #ffffff;
  --rk-ink: #142217;
  --rk-error-solid: #b42318;
}
.dark {
  --rk-surface: #161e1a;
  --rk-ink: #eef4ef;
  --rk-error-solid: #dc2626;
}
@layer base {}
`
  );
  fs.writeFileSync(path.join(srcDir, 'Sample.tsx'), tsxContent);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe('scripts/check-theme-tokens', () => {
  it('passes when using defined semantic tokens or narrowly documented exceptions', () => {
    const dir = makeTempProject(`
      export function Sample() {
        return (
          <div className="bg-surface text-ink border-error-solid">
            <div className="bg-black/25" /> // theme-allow: photo scrim
            <svg><circle fill="currentColor" stroke="none" /></svg>
          </div>
        );
      }
    `);
    const res = checkThemeTokens({ rootDir: dir });
    assert.equal(res.ok, true);
    assert.deepEqual(res.errors, []);
  });

  it('rejects hardcoded Tailwind palette classes, hex, rgb, hsl, and SVG fill/stroke colors', () => {
    const dir = makeTempProject(`
      export function Bad() {
        return (
          <div className="bg-emerald-500 text-slate-900 border-[#123456]">
            <span style={{ color: 'rgb(10, 20, 30)', background: 'hsl(120, 50%, 50%)' }} />
            <svg><rect fill="#ff0000" stroke="white" /></svg>
          </div>
        );
      }
    `);
    const res = checkThemeTokens({ rootDir: dir });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('bg-emerald-500')));
    assert.ok(res.errors.some((e) => e.includes('text-slate-900')));
    assert.ok(res.errors.some((e) => e.includes('#123456')));
    assert.ok(res.errors.some((e) => e.includes('rgb(10, 20, 30)')));
    assert.ok(res.errors.some((e) => e.includes('hsl(120, 50%, 50%)')));
    assert.ok(res.errors.some((e) => e.includes('fill="#ff0000"')));
    assert.ok(res.errors.some((e) => e.includes('stroke="white"')));
  });

  it('rejects undefined semantic token suffixes and missing dark/light token pairs', () => {
    const dir = makeTempProject(
      `<div className="bg-surface-muted border-border-subtle bg-warning-solid" />`,
      '--color-orphan-token: var(--rk-orphan-token);'
    );
    const res = checkThemeTokens({ rootDir: dir });
    assert.equal(res.ok, false);
    assert.ok(res.errors.some((e) => e.includes('surface-muted')));
    assert.ok(res.errors.some((e) => e.includes('border-subtle')));
    assert.ok(res.errors.some((e) => e.includes('warning-solid')));
    assert.ok(res.errors.some((e) => e.includes('--color-orphan-token')));
  });
});
