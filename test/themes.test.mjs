import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { css, tokens, over, contrast, dE2000 } from './theme-lib.mjs';
import { parseColor, TOKENS } from '../public/palette.mjs';

const T = { horizon: tokens('horizon'), neon: tokens('neon') };
const rgb = (theme, name, back) => over(T[theme][name], back);

test('every token is defined by both themes, so a theme is one block and nothing leaks between them', () => {
  assert.deepEqual(Object.keys(T.horizon).sort(), Object.keys(T.neon).sort());
  for (const token of Object.values(TOKENS)) assert.ok(T.horizon[token] && T.neon[token], token);
});

for (const theme of ['horizon', 'neon']) {
  test(`${theme}: text and muted text are readable on the surfaces (WCAG 4.5 to 1)`, () => {
    const bg = rgb(theme, '--bg'), surface = rgb(theme, '--surface', bg), surface2 = rgb(theme, '--surface-2', bg);
    const text = rgb(theme, '--text'), muted = rgb(theme, '--muted');
    for (const [what, a, b] of [['--text on --surface', text, surface], ['--text on --surface-2', text, surface2],
      ['--muted on --surface', muted, surface], ['--muted on --surface-2', muted, surface2]]) {
      const c = contrast(a, b);
      assert.ok(c >= 4.5, `${theme}: ${what} is ${c.toFixed(2)}`);
    }
  });
}

test('the contrast maths matches known values', () => {
  assert.equal(Math.round(contrast([255, 255, 255], [0, 0, 0])), 21);
  assert.ok(Math.abs(contrast([119, 119, 119], [255, 255, 255]) - 4.48) < 0.02);
  assert.ok(Math.abs(dE2000([255, 0, 0], [0, 255, 0]) - 86.6) < 0.5);
});

test('a category colour is never close to a status colour or the accent (dE2000 at least 20)', () => {
  const near = (theme, cat) => ['--ok', '--working', '--danger', '--attention', '--accent']
    .map(s => [s, dE2000(rgb(theme, cat), rgb(theme, s))]).filter(([, d]) => d < 20);
  // Horizon: all five. Neon is today's look, so only the two that failed it were moved: cat2 (it was pink) and cat5 (it was amber).
  for (const c of ['--cat1', '--cat2', '--cat3', '--cat4', '--cat5']) assert.deepEqual(near('horizon', c), [], `horizon ${c}`);
  for (const c of ['--cat2', '--cat5']) assert.deepEqual(near('neon', c), [], `neon ${c}`);
  // Pink is waiting on you: no category is near --attention in either theme.
  for (const theme of ['horizon', 'neon']) for (const c of ['--cat1', '--cat2', '--cat3', '--cat4', '--cat5'])
    assert.ok(dE2000(rgb(theme, c), rgb(theme, '--attention')) > 15, `${theme} ${c} is not pink`);
});

test("Neon keeps today's values: every token, only --cat2 and --cat5 moved", () => {
  // The values the stylesheet had before themes, plus the tokens that now carry what was written in the rules
  // (--radius-lg, --blur, --blur-lg, --corner, --backdrop: the same values) and --text-min (no floor, so canvases keep their sizes).
  const TODAY = {
    '--bg': '#04060c', '--surface': 'rgba(10, 18, 32, 0.72)', '--surface-2': 'rgb(5, 12, 24)', '--surface-3': 'rgb(10, 20, 36)',
    '--surface-4': 'rgb(4, 8, 16)', '--line': 'color-mix(in srgb, var(--accent) 22%, transparent)', '--text': '#cfe7ff', '--muted': '#6c84a3',
    '--muted-2': 'rgb(150, 165, 210)', '--ink': '#fff', '--on-accent': '#05070d', '--accent': '#3ef0ff', '--attention': '#ff4fd8',
    '--working': '#ffb547', '--ok': '#4dff9a', '--danger': '#ff5a6e', '--danger-bg': '#1a0d14', '--flash': '#ff8c3a', '--shade': '#000',
    '--glow-b': '#ff4fd8', '--cat1': '#6f9dff', '--cat2': '#d4e157', '--cat3': '#35d0ae', '--cat4': '#b68cff', '--cat5': '#f0bfad',
    '--data': "'JetBrains Mono', ui-monospace, Consolas, monospace", '--ui': 'var(--data)', '--display': "'Orbitron', var(--data)",
    '--fs-9': '9px', '--fs-9-5': '9.5px', '--fs-10': '10px', '--fs-10-5': '10.5px', '--fs-11': '11px', '--fs-11-5': '11.5px', '--fs-12': '12px',
    '--fs-13': '13px', '--fs-14': '14px', '--fs-15': '15px', '--fs-16': '16px', '--fs-17': '17px', '--fs-18': '18px', '--fs-20': '20px',
    '--text-min': '0px', '--radius': '2px', '--radius-lg': '4px', '--blur': 'blur(6px)', '--blur-lg': 'blur(10px)', '--corner': 'block',
    '--float-dim': '.85', '--float-blur': 'blur(3px)', // the Map backdrop's windows
    '--backdrop': 'radial-gradient(ellipse at 20% 0%, color-mix(in srgb, var(--accent) 10%, transparent), transparent 55%), '
      + 'radial-gradient(ellipse at 90% 100%, color-mix(in srgb, var(--glow-b) 9%, transparent), transparent 55%), '
      + 'linear-gradient(color-mix(in srgb, var(--accent) 4.5%, transparent) 1px, transparent 1px) 0 0 / 40px 40px, '
      + 'linear-gradient(90deg, color-mix(in srgb, var(--accent) 4.5%, transparent) 1px, transparent 1px) 0 0 / 40px 40px',
  };
  assert.deepEqual(Object.fromEntries(Object.entries(T.neon).map(([k, v]) => [k, v.replace(/\s+/g, ' ')])), TODAY);
});

test('Neon keeps its fonts: Orbitron 500 and 700 only, so its 600 text draws with the 700 face as it always did', async () => {
  const fonts = await readFile(new URL('../public/fonts.css', import.meta.url), 'utf8');
  const weights = [...fonts.matchAll(/font-family: 'Orbitron'; font-weight: (\d+)/g)].map(m => +m[1]);
  assert.deepEqual(weights, [500, 700]);
});

test('Horizon draws the flow and Process charts one user unit per pixel, so their 11 px text stays 11 px', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  assert.match(app, /<svg class="flowchart\$\{pipped \? ' pipped' : ''\}" viewBox="0 0 1000 \$\{pipped \? 164 : 148\}"/);
  assert.match(app, /<svg class="pm-flow" viewBox="0 0 1000 206"/);
  assert.ok(css.includes(':root[data-theme="horizon"] svg.flowchart { height: 148px; min-width: 1000px; }'));
  assert.ok(css.includes(':root[data-theme="horizon"] svg.flowchart.pipped { height: 164px; }'));
  assert.ok(css.includes(':root[data-theme="horizon"] .pm-flow { min-width: 1000px; }'));
});

test('canvas text with a size written in app.js goes through the theme floor (PAL.min)', async () => {
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const sized = [...app.matchAll(/`[^`]*px \$\{PAL\.font\.\w+\}`/g)].map(m => m[0]);
  assert.ok(sized.length >= 5, `found ${sized.length}`);
  for (const s of sized) assert.ok(/PAL\.min/.test(s) || /^`\$\{weight\} \$\{size\}px/.test(s), s);
});

test('Horizon has five type sizes and none is below 11 px', () => {
  const sizes = Object.entries(T.horizon).filter(([k]) => k.startsWith('--fs-')).map(([, v]) => parseFloat(v));
  assert.equal(sizes.length, 14);
  assert.deepEqual([...new Set(sizes)].sort((a, b) => a - b), [11, 12, 13, 16, 20]);
});

test('Horizon panels are solid and Neon keeps its blur', () => {
  assert.equal(T.horizon['--blur'], 'none'); assert.equal(T.horizon['--blur-lg'], 'none');
  assert.ok(parseColor(T.horizon['--surface'])[3] === 1 && parseColor(T.horizon['--surface-2'])[3] === 1);
  assert.equal(T.neon['--blur'], 'blur(6px)'); assert.equal(T.neon['--blur-lg'], 'blur(10px)');
  // Map backdrop windows: dimmed to 85% in both; blurred behind (3 px) only in Neon.
  assert.equal(T.horizon['--float-dim'], '.85'); assert.equal(T.neon['--float-dim'], '.85');
  assert.equal(T.horizon['--float-blur'], 'none'); assert.equal(T.neon['--float-blur'], 'blur(3px)');
});

test("the saved theme is applied by a script in each page's head, before the stylesheets", async () => {
  const boots = [];
  for (const page of ['index.html', 'view.html', 'project.html']) {
    const html = await readFile(new URL(`../public/${page}`, import.meta.url), 'utf8');
    const m = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(m, page);
    assert.ok(html.indexOf('<script>') < html.indexOf('/style.css'), `${page}: the script comes before style.css`);
    assert.ok(html.indexOf('</head>') > html.indexOf('</script>'), `${page}: the script is in the head`);
    assert.ok(html.indexOf('<link rel="icon" id="favicon"') > 0 && html.indexOf('id="favicon"') < html.indexOf('<script>'), `${page}: the icon link has the id and comes before the script`);
    boots.push(m[1].replace(/\r/g, ''));
  }
  assert.equal(boots[0], boots[1], 'index and view carry the same script');
  assert.equal(boots[0], boots[2], 'index and project carry the same script');
  // The script run in a stub page: `store` is the localStorage content (or 'throws'), `fire` sends a storage event.
  const load = (store, { noIcon = false } = {}) => {
    const root = { dataset: {} }, icon = { href: '/icon-192.png' }, listeners = [], events = [];
    const localStorage = { getItem: k => { if (store === 'throws') throw new Error('blocked'); return store[k] ?? null; } };
    const document = { documentElement: root, getElementById: id => (id === 'favicon' && !noIcon ? icon : null), dispatchEvent: e => events.push(e.type) };
    const window = { addEventListener: (type, fn) => listeners.push([type, fn]) };
    vm.runInNewContext(boots[0], { document, localStorage, window, Event: class { constructor(type) { this.type = type; } } });
    const fire = key => listeners.filter(([t]) => t === 'storage').forEach(([, fn]) => fn({ key }));
    return { root, icon, events, store, fire, listeners };
  };
  const run = (store, { noIcon = false } = {}) => {
    const page = load(store, { noIcon });
    return { ...page.root.dataset, icon: page.icon.href };
  };
  const H = '/icon-horizon.png', N = '/icon-192.png';
  assert.deepEqual(run({}), { theme: 'horizon', icon: H });
  assert.deepEqual(run({ 'mc.theme': 'neon' }), { theme: 'neon', icon: N });
  assert.deepEqual(run({ 'mc.theme': 'neon', 'mc.motion': 'calm' }), { theme: 'neon', motion: 'calm', icon: N });
  assert.deepEqual(run({ 'mc.motion': 'full' }), { theme: 'horizon', motion: 'full', icon: H });
  assert.deepEqual(run({ 'mc.theme': 'aurora', 'mc.motion': 'bogus' }), { theme: 'horizon', icon: H });
  assert.deepEqual(run('throws'), { theme: 'horizon', icon: H });
  assert.deepEqual(run({ 'mc.theme': 'neon' }, { noIcon: true }), { theme: 'neon', icon: N }, 'a page with no icon link does not throw');
});

test("a theme or motion switch made in another window is applied here by the storage event, with one theme-changed", async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  const boot = html.match(/<script>([\s\S]*?)<\/script>/)[1];
  const mk = store => {
    const root = { dataset: {} }, icon = { href: '' }, events = [], listeners = [];
    vm.runInNewContext(boot, {
      document: { documentElement: root, getElementById: () => icon, dispatchEvent: e => events.push(e.type) },
      localStorage: { getItem: k => store[k] ?? null }, window: { addEventListener: (t, fn) => listeners.push([t, fn]) },
      Event: class { constructor(type) { this.type = type; } },
    });
    assert.deepEqual(events, [], 'nothing is announced for the first apply: no one is listening yet');
    assert.deepEqual(listeners.map(l => l[0]), ['storage']);
    return { root, icon, events, fire: key => listeners[0][1]({ key }) };
  };
  const store = { 'mc.theme': 'horizon' };
  const w = mk(store);
  assert.equal(w.icon.href, '/icon-horizon.png');
  store['mc.theme'] = 'neon'; w.fire('mc.theme');
  assert.deepEqual({ ...w.root.dataset }, { theme: 'neon' }); assert.equal(w.icon.href, '/icon-192.png');
  assert.deepEqual(w.events, ['cleon:theme-changed']);
  // Motion only: the dataset follows, no redraw is announced, and the icon is left alone (on / it is the live drawn one,
  // which nothing would draw again). Clearing it (removeItem) takes it off again.
  w.icon.href = 'data:image/png;base64,live';
  store['mc.motion'] = 'calm'; w.fire('mc.motion');
  assert.deepEqual({ ...w.root.dataset }, { theme: 'neon', motion: 'calm' }); assert.equal(w.events.length, 1);
  assert.equal(w.icon.href, 'data:image/png;base64,live', 'a motion switch keeps the live icon');
  w.icon.href = '/icon-192.png';
  delete store['mc.motion']; w.fire('mc.motion');
  assert.deepEqual({ ...w.root.dataset }, { theme: 'neon' }); assert.equal(w.events.length, 1);
  // The same theme written again, or another key: nothing to announce, and another key is not even read.
  w.fire('mc.theme'); assert.equal(w.events.length, 1);
  store['mc.theme'] = 'horizon'; w.fire('mc.layout.dev');
  assert.deepEqual({ ...w.root.dataset }, { theme: 'neon' }); assert.equal(w.icon.href, '/icon-192.png');
  // A cleared store (key null) puts both back to the defaults and announces the theme change once.
  store['mc.theme'] = 'neon'; store['mc.motion'] = 'full'; w.fire('mc.theme');
  const before = w.events.length;
  for (const k of Object.keys(store)) delete store[k];
  w.fire(null);
  assert.deepEqual({ ...w.root.dataset }, { theme: 'horizon' }); assert.equal(w.icon.href, '/icon-horizon.png');
  assert.equal(w.events.length, before + 1);
  assert.deepEqual(w.events.slice(-1), ['cleon:theme-changed']);
});

test('every (family, weight) a theme asks for has an @font-face, so nothing draws with a synthesised or nearest weight', async () => {
  const fonts = await readFile(new URL('../public/fonts.css', import.meta.url), 'utf8');
  const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');
  const shipped = new Set([...fonts.matchAll(/font-family: '([^']+)'; font-weight: (\d+)/g)].map(m => `${m[1]}|${m[2]}`));
  assert.ok(shipped.size >= 13, 'read the @font-face lines');
  // Weights written against a token: `font: <w> <size> var(--tok)` in the stylesheet, `<w> ...${PAL.font.<tok>}` on a canvas.
  const asked = { ui: new Set([400, 700]), data: new Set([400, 700]), display: new Set([700]) };
  // 400 and 700 for --ui and --data: the default and the default bold (b, strong, th, headings) of text in those families.
  // --display gets 400 only if a rule writes it: nothing draws Saira or Orbitron at normal weight, and its only unwritten
  // weight is the bold of the tile h1-h3 (700). So there is no Saira 400 or Orbitron 400 face.
  // A bare `font-weight: <w>` rule (b, th, .count, labels) sits on --ui or --data text, never on a --display rule.
  for (const m of css.matchAll(/font-weight:\s*(\d{3})/g)) { asked.ui.add(+m[1]); asked.data.add(+m[1]); }
  for (const m of css.matchAll(/font:\s*(\d{3})\s[^;{}]*?var\(--(ui|data|display)\)/g)) asked[m[2]].add(+m[1]);
  for (const m of app.matchAll(/(\d{3}) [^`'"]*?\$\{PAL\.font\.(ui|data|display)\}/g)) asked[m[2]].add(+m[1]);
  // The map's labels pass their weight as kmLabel's fourth argument (drawn in --ui): every number written there.
  let calls = 0;
  for (const m of app.matchAll(/kmLabel\(/g)) {
    const args = []; let depth = 0, cur = '';
    for (const ch of app.slice(m.index + m[0].length)) {
      if (depth === 0 && (ch === ',' || ch === ')')) { args.push(cur); cur = ''; if (ch === ')') break; continue; }
      if ('([{'.includes(ch)) depth++; else if (')]}'.includes(ch)) depth--;
      cur += ch;
    }
    if (/^\s*pri\s*$/.test(args[0])) continue; // the definition
    calls++;
    for (const w of args[3].matchAll(/\b\d{3}\b/g)) asked.ui.add(+w[0]);
  }
  assert.ok(calls >= 5, 'found the kmLabel calls');
  assert.ok(asked.display.has(500) && asked.display.has(600), 'the scan found the display weights');
  const first = (theme, tok, seen = 0) => {
    const v = T[theme][tok];
    const ref = v.match(/^var\((--[a-z]+)\)$/);
    if (ref && seen < 4) return first(theme, ref[1], seen + 1);
    return v.match(/^'([^']+)'/)[1];
  };
  for (const theme of ['horizon', 'neon']) for (const tok of ['ui', 'data', 'display']) {
    const family = first(theme, `--${tok}`);
    for (const w of asked[tok]) {
      // Orbitron 600 is drawn with the 700 face on purpose (see the test above): Neon always loaded 500 and 700 only.
      if (family === 'Orbitron' && w === 600) continue;
      assert.ok(shipped.has(`${family}|${w}`), `${theme}: --${tok} is ${family}, which has no ${w} face`);
    }
  }
});
