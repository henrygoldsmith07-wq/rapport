// One scripted check for the recurring miss classes that have shipped before
// in this repo. Each check encodes a class of defect that passed CI and
// review and still reached main:
//   1. Contrast tokens below AA in either theme.
//   2. Hard-coded colours in components (they do not adapt to dark mode).
//   3. Components that render but are never mounted anywhere.
// Run with: node scripts/check-recurring-misses.mjs
import { readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';

const root = process.cwd();
const failures = [];

function walk(dir, out = []) {
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) walk(full, out);
    else if (full.endsWith('.tsx') || full.endsWith('.ts') || full.endsWith('.mjs')) out.push(full);
  }
  return out;
}

const css = readFileSync(path.join(root, 'src/app/globals.css'), 'utf8');

function themeTokens(selector) {
  const start = css.indexOf(selector);
  if (start < 0) return null;
  const open = css.indexOf('{', start);
  const close = css.indexOf('}', open);
  const body = css.slice(open + 1, close);
  const tokens = {};
  const parts = body.split(';');
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed.startsWith('--')) continue;
    const colon = trimmed.indexOf(':');
    if (colon < 0) continue;
    tokens[trimmed.slice(0, colon).trim()] = trimmed.slice(colon + 1).trim();
  }
  return tokens;
}

function luminance(hex) {
  const value = hex.replace('#', '');
  const full = value.length === 3 ? value.split('').map((c) => c + c).join('') : value;
  const channels = [0, 2, 4].map((i) => parseInt(full.slice(i, i + 2), 16) / 255);
  const linear = channels.map((c) => (c <= 0.03928 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4)));
  return 0.2126 * linear[0] + 0.7152 * linear[1] + 0.0722 * linear[2];
}

function contrast(a, b) {
  const la = luminance(a);
  const lb = luminance(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
}

const THEMES = [['light', themeTokens(':root {')], ['dark', themeTokens(':root[data-theme="dark"] {')]];
const BACKGROUNDS = ['--bg', '--surface', '--surface-raised', '--surface-sunken', '--sidebar', '--accent-soft', '--warn-soft', '--danger-soft'];
const TEXTS = ['--text', '--text-muted', '--text-faint'];

for (const [name, tokens] of THEMES) {
  if (!tokens) { failures.push('contrast: theme tokens missing for ' + name); continue; }
  for (const bg of BACKGROUNDS) {
    for (const fg of TEXTS) {
      if (!tokens[bg] || !tokens[fg]) continue;
      const ratio = contrast(tokens[bg], tokens[fg]);
      if (ratio < 4.5) failures.push('contrast ' + name + ': ' + fg + ' on ' + bg + ' is ' + ratio.toFixed(2) + ':1 (needs 4.5)');
    }
  }
  if (tokens['--accent'] && tokens['--bg']) {
    const ratio = contrast(tokens['--accent'], tokens['--bg']);
    if (ratio < 4.5) failures.push('contrast ' + name + ': --accent on --bg is ' + ratio.toFixed(2) + ':1');
  }
  if (tokens['--accent'] && tokens['--accent-text']) {
    const ratio = contrast(tokens['--accent-text'], tokens['--accent']);
    if (ratio < 4.5) failures.push('contrast ' + name + ': --accent-text on --accent is ' + ratio.toFixed(2) + ':1');
  }
}

const ALLOWED_COLOURS = {
  // theme-color meta tags and the web manifest cannot read CSS variables.
  'src/app/layout.tsx': ['#f6f5fb', '#0f0e1a'],
  'src/app/manifest.ts': ['#f6f5fb'],
  // Google's brand mark colours are fixed by Google's sign-in guidelines.
  'src/app/settings/page.tsx': ['#4285F4', '#34A853', '#FBBC05', '#EA4335'],
};

const uiFiles = walk(path.join(root, 'src'));
for (const file of uiFiles) {
  const source = readFileSync(file, 'utf8');
  const rel = path.relative(root, file);
  const matches = source.match(/#[0-9a-fA-F]{6}/g) || [];
  for (const match of matches) {
    const allowed = ALLOWED_COLOURS[rel] || [];
    if (allowed.includes(match)) continue;
    failures.push('hard-coded colour ' + rel + ': ' + match + ' (use a design token)');
  }
}

const componentDir = path.join(root, 'src/components');
const componentNames = readdirSync(componentDir).filter((entry) => entry.endsWith('.tsx'));
for (const entry of componentNames) {
  const name = entry.replace('.tsx', '');
  const needle = '/' + name + '"';
  const needle2 = '/' + name + "'";
  const imported = uiFiles.some((file) => {
    if (file.endsWith('globals.css')) return false;
    const text = readFileSync(file, 'utf8');
    return text.includes(needle) || text.includes(needle2);
  });
  if (!imported) failures.push('unmounted component src/components/' + entry);
}

if (failures.length > 0) {
  console.error('Recurring-miss check FAILED (' + failures.length + '):');
  for (const line of failures) console.error('  - ' + line);
  process.exit(1);
}
console.log('Recurring-miss check OK: contrast AA in light and dark, no hard-coded colours, every component mounted.');