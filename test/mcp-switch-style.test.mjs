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
// Every value a property takes in the given rules, so a later override is read too.
const all = (list, prop) => list.flatMap(([, b]) => [...b.matchAll(new RegExp('(?:^|[;\\s])' + prop + '\\s*:\\s*([^;]+)', 'g'))].map(m => m[1].trim()));
const parts = sel => sel.split(',').map(x => x.trim());

test('the switch is not drawn in error or ok colours', () => {
  assert.ok(sw.length > 0);
  for (const [sel, b] of sw) assert.doesNotMatch(b, /--danger|--ok/, sel);
  // the knob's and track's colour comes in through --sw, which a rule elsewhere could set
  for (const v of all(rules, '--sw(?:-off)?')) assert.doesNotMatch(v, /--danger|--ok/, v);
});

test('the drawn track stays small', () => {
  const b = body('.mcp-sw::before');
  assert.ok(px(b, 'width') <= 24);
  assert.ok(px(b, 'height') <= 13);
  // its border is inside those 24 x 13 (a pseudo-element is not matched by the page's * { box-sizing }), and no rule for any
  // state grows it: no larger width or height, no padding, no border thicker than 1px
  assert.match(b, /box-sizing\s*:\s*border-box/);
  const track = sw.filter(([sel]) => parts(sel).some(p => p.includes('.mcp-sw') && p.endsWith('::before')));
  for (const v of all(track, 'width')) assert.ok(parseFloat(v) <= 24, `width ${v}`);
  for (const v of all(track, 'height')) assert.ok(parseFloat(v) <= 13, `height ${v}`);
  assert.deepEqual(all(track, 'padding(?:-\\w+)?'), []);
  for (const v of all(track, 'border(?:-width)?')) assert.match(v, /^1px\b/, `border ${v}`);
});

test('the button keeps the row height and a usable hit area', () => {
  const b = body('.mcp-sw');
  assert.ok(px(b, 'height') <= 22);
  assert.ok(px(b, 'width') >= 32);
  const button = sw.filter(([sel]) => parts(sel).some(p => p.includes('.mcp-sw') && !p.includes('::')));
  for (const v of all(button, 'height')) assert.ok(parseFloat(v) <= 22, `height ${v}`);
});

test('the focus ring sits inside the button, round the track', () => {
  const b = body(':root .mcp-sw:focus-visible');
  assert.match(b, /outline-offset\s*:\s*-2px/);
  assert.doesNotMatch(b, /outline\s*:\s*none/);
});

test('in forced colours the knob keeps a system colour, so on and off still differ', () => {
  const block = css.replace(/\/\*[\s\S]*?\*\//g, '').match(/@media \(forced-colors: active\) \{[^@]*\.mcp-sw::after[^@]*\}\s*\}/)?.[0] ?? '';
  assert.match(block, /\.mcp-sw::after\s*\{[^}]*forced-color-adjust\s*:\s*none[^}]*background\s*:\s*CanvasText/);
  assert.match(block, /\.mcp-sw\[aria-checked="true"\]::after\s*\{[^}]*background\s*:\s*Highlight/);
});
