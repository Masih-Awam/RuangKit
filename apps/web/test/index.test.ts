import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const webRoot = path.resolve(process.cwd(), 'apps/web');
const css = fs.readFileSync(path.join(webRoot, 'src/index.css'), 'utf8');
const html = fs.readFileSync(path.join(webRoot, 'index.html'), 'utf8');

function themeVars(blockSelector: string): Record<string, string> {
  const escaped = blockSelector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const match = new RegExp(`${escaped}\\s*\\{([\\s\\S]*?)\\}`).exec(css);
  if (!match) throw new Error(`Missing CSS block ${blockSelector}`);
  const vars: Record<string, string> = {};
  for (const line of match[1].split(';')) {
    const item = line.trim();
    if (!item.startsWith('--rk-')) continue;
    const index = item.indexOf(':');
    vars[item.slice(0, index).trim()] = item.slice(index + 1).trim();
  }
  return vars;
}

function luminance(hex: string): number {
  const value = hex.replace('#', '');
  const channels = [0, 2, 4].map((start) => parseInt(value.slice(start, start + 2), 16) / 255);
  const linear = channels.map((channel) =>
    channel <= 0.03928 ? channel / 12.92 : ((channel + 0.055) / 1.055) ** 2.4
  );
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

const REQUIRED_TOKENS = [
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
  'shadow',
  'shadow-hover',
  'shadow-popover',
  'shadow-modal',
  'shadow-toast',
  'shadow-primary',
  'shadow-selected',
  'shadow-dock',
];

const CONTRAST_PAIRS: Array<{ fg: string; bg: string; min: number; role: string }> = [
  { fg: 'ink', bg: 'surface', min: 4.5, role: 'body on card' },
  { fg: 'ink', bg: 'canvas', min: 4.5, role: 'body on canvas' },
  { fg: 'ink', bg: 'surface-subtle', min: 4.5, role: 'body on subtle surface' },
  { fg: 'ink', bg: 'selected', min: 4.5, role: 'selected text' },
  { fg: 'ink', bg: 'secondary', min: 4.5, role: 'secondary control text' },
  { fg: 'ink', bg: 'secondary-hover', min: 4.5, role: 'secondary control hover text' },
  { fg: 'ink-muted', bg: 'surface', min: 4.5, role: 'muted text on card' },
  { fg: 'ink-muted', bg: 'canvas', min: 4.5, role: 'muted text on canvas' },
  { fg: 'ink-muted', bg: 'surface-subtle', min: 4.5, role: 'muted text on subtle surface' },
  { fg: 'ink-muted', bg: 'secondary', min: 4.5, role: 'muted secondary text' },
  { fg: 'ink-muted', bg: 'secondary-hover', min: 4.5, role: 'muted secondary hover text' },
  { fg: 'ink-subtle', bg: 'surface', min: 4.5, role: 'subtle text on card' },
  { fg: 'ink-subtle', bg: 'canvas', min: 4.5, role: 'subtle text on canvas' },
  { fg: 'ink-subtle', bg: 'surface-subtle', min: 4.5, role: 'subtle text on subtle surface' },
  { fg: 'accent', bg: 'surface', min: 4.5, role: 'accent link/icon text' },
  { fg: 'accent', bg: 'canvas', min: 4.5, role: 'accent on canvas' },
  { fg: 'accent', bg: 'surface-subtle', min: 4.5, role: 'accent on subtle surface' },
  { fg: 'on-primary', bg: 'primary', min: 4.5, role: 'primary button text' },
  { fg: 'on-primary', bg: 'primary-hover', min: 4.5, role: 'primary button hover text' },
  { fg: 'on-error', bg: 'error-solid', min: 4.5, role: 'solid error badge text' },
  { fg: 'disabled-ink', bg: 'disabled', min: 4.5, role: 'disabled control text' },
  { fg: 'success', bg: 'success-bg', min: 4.5, role: 'success alert/badge text' },
  { fg: 'success', bg: 'surface', min: 4.5, role: 'success text on surface' },
  { fg: 'warning', bg: 'warning-bg', min: 4.5, role: 'warning alert/badge text' },
  { fg: 'warning', bg: 'surface', min: 4.5, role: 'warning text on surface' },
  { fg: 'error', bg: 'error-bg', min: 4.5, role: 'error alert/badge text' },
  { fg: 'error', bg: 'surface', min: 4.5, role: 'error text on surface' },
  { fg: 'info', bg: 'info-bg', min: 4.5, role: 'info alert/badge text' },
  { fg: 'info', bg: 'surface', min: 4.5, role: 'info text on surface' },
  { fg: 'border-strong', bg: 'surface', min: 3, role: 'control boundary on card' },
  { fg: 'border-strong', bg: 'surface-subtle', min: 3, role: 'control boundary on subtle surface' },
  { fg: 'border-strong', bg: 'canvas', min: 3, role: 'control boundary on canvas' },
  { fg: 'selected-border', bg: 'surface', min: 3, role: 'selected boundary' },
  { fg: 'selected-border', bg: 'selected', min: 3, role: 'selected boundary on selected fill' },
  { fg: 'focus', bg: 'surface', min: 3, role: 'focus ring on card' },
  { fg: 'focus', bg: 'canvas', min: 3, role: 'focus ring on canvas' },
  { fg: 'success-border', bg: 'surface', min: 3, role: 'success boundary on card' },
  { fg: 'success-border', bg: 'success-bg', min: 3, role: 'success boundary on alert' },
  { fg: 'warning-border', bg: 'surface', min: 3, role: 'warning boundary on card' },
  { fg: 'warning-border', bg: 'warning-bg', min: 3, role: 'warning boundary on alert' },
  { fg: 'error-border', bg: 'surface', min: 3, role: 'error boundary on card' },
  { fg: 'error-border', bg: 'error-bg', min: 3, role: 'error boundary on alert' },
  { fg: 'info-border', bg: 'surface', min: 3, role: 'info boundary on card' },
  { fg: 'info-border', bg: 'info-bg', min: 3, role: 'info boundary on alert' },
];

describe('semantic theme tokens', () => {
  it('defines the complete light and dark token contract with theme-aware native colors', () => {
    const light = themeVars(':root');
    const dark = themeVars('.dark');
    for (const token of REQUIRED_TOKENS) {
      expect(light[`--rk-${token}`], `light token --rk-${token}`).toBeTruthy();
      expect(dark[`--rk-${token}`], `dark token --rk-${token}`).toBeTruthy();
    }
    expect(light['--rk-ink']).not.toBe(dark['--rk-ink']);
    expect(css).toContain('color-scheme: light');
    expect(css).toContain('color-scheme: dark');
    for (const mapping of [
      '--color-border: var(--rk-border)',
      '--color-primary: var(--rk-primary)',
      '--color-on-primary: var(--rk-on-primary)',
      '--color-selected: var(--rk-selected)',
      '--color-success-bg: var(--rk-success-bg)',
      '--color-warning-bg: var(--rk-warning-bg)',
      '--color-error-bg: var(--rk-error-bg)',
      '--color-info-bg: var(--rk-info-bg)',
      '--shadow-popover: var(--rk-shadow-popover)',
      '--shadow-modal: var(--rk-shadow-modal)',
    ]) {
      expect(css).toContain(mapping);
    }
  });

  it('keeps text and meaningful UI boundaries at WCAG AA/1.4.11 contrast in both modes', () => {
    for (const [mode, vars] of [
      ['light', themeVars(':root')],
      ['dark', themeVars('.dark')],
    ] as const) {
      for (const pair of CONTRAST_PAIRS) {
        const fg = vars[`--rk-${pair.fg}`];
        const bg = vars[`--rk-${pair.bg}`];
        const ratio = contrast(fg, bg);
        expect(
          ratio,
          `${mode} ${pair.role}: ${pair.fg} ${fg} on ${pair.bg} ${bg} = ${ratio.toFixed(2)}:1`
        ).toBeGreaterThanOrEqual(pair.min);
      }
    }
  });

  it('removes competing body colors and applies saved theme before paint', () => {
    expect(html).toContain('localStorage.getItem(\'ruangkit_theme\')');
    expect(html).toContain('<body class="antialiased">');
    expect(html).not.toMatch(/<body[^>]*bg-\[#/);
    expect(html).not.toMatch(/<body[^>]*text-\[#/);
    expect(css).not.toContain('bg-[#');
    expect(css).not.toContain('--color-accent: #559129');
  });

  it('defines theme-aware skeleton shimmer styles with reduced-motion support', () => {
    expect(css).toContain('.rk-skeleton');
    expect(css).toContain('var(--rk-ink)');
    expect(css).toContain('var(--rk-surface-subtle)');
    expect(css).toContain('@keyframes rkSkeletonShimmer');
    expect(css).toContain('prefers-reduced-motion: reduce');
    expect(css).toMatch(/\.rk-skeleton::after\s*\{[^}]*animation:\s*none/);
  });
});
