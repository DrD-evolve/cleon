import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const css = await readFile(new URL('../public/style.css', import.meta.url), 'utf8');
// Every innermost rule as [selector, declarations], comments removed.
const rules = [...css.replace(/\/\*[\s\S]*?\*\//g, '').matchAll(/([^{}]+)\{([^{}]*)\}/g)]
  .map(m => [m[1].trim().replace(/\s+/g, ' '), m[2]]);
const sw = rules.filter(([sel]) => sel.includes('.mcp-sw'));
const body = sel => sw.filter(([s]) => s.split(',').map(x => x.trim()).includes(sel)).map(([, b]) => b).join(';');
const px = (b, prop) => parseFloat(b.match(new RegExp('(?:^|[;\\s])' + prop + '\\s*:\\s*([\\d.]+)px'))?.[1]);

test('the switch is not drawn in error or ok colours', () => {
  assert.ok(sw.length > 0);
  for (const [sel, b] of sw) assert.doesNotMatch(b, /--danger|--ok/, sel);
});

test('the drawn track stays small', () => {
  const b = body('.mcp-sw::before');
  assert.ok(px(b, 'width') <= 24);
  assert.ok(px(b, 'height') <= 13);
});

test('the button keeps the row height and a usable hit area', () => {
  const b = body('.mcp-sw');
  assert.ok(px(b, 'height') <= 22);
  assert.ok(px(b, 'width') >= 32);
});

test('the focus ring sits inside the button, round the track', () => {
  const b = body(':root .mcp-sw:focus-visible');
  assert.match(b, /outline-offset\s*:\s*-2px/);
  assert.doesNotMatch(b, /outline\s*:\s*none/);
});
