import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, readdirSync, rmdirSync, utimesSync } from 'node:fs';
import { readFile, stat, rename, lstat } from 'node:fs/promises';
import { join } from 'node:path';
import os from 'node:os';
import { switchMcp, withRemembered, applyRemembered } from '../lib/mcp-switch.mjs';
import { readSources, projectInventory } from '../lib/mcp-inventory.mjs';

// Every test works in a home and project of its own under the temp folder: nothing here reads or writes this machine's ~/.claude.json.
const top = mkdtempSync(join(os.tmpdir(), 'cleon-switch-'));
after(() => rmSync(top, { recursive: true, force: true }));
let seq = 0;
const NONE = /(?!)/, TOKEN = 'acme-tok-0123456789abcdef';
const put = (p, text) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, typeof text === 'string' ? text : JSON.stringify(text)); };
const rd = f => readFileSync(f, 'utf8');

// A home (with a ~/.claude.json laid out the way Claude writes it, 2-space indent) and a project in it.
function setup({ entry = true, claudeJson, mcpjson, local, shared, userSettings, plugin, market, managed } = {}) {
  const dir = join(top, `t${++seq}`), home = join(dir, 'home'), path = join(dir, 'acme-app'), fwd = path.replace(/\\/g, '/');
  const cjFile = join(home, '.claude.json'), localFile = join(path, '.claude', 'settings.local.json');
  mkdirSync(path, { recursive: true });
  const body = entry ? `  "projects": {\n    ${JSON.stringify(fwd)}: {\n      "mcpServers": {\n        "acme_local": { "command": "acme-cmd", "env": { "ACME_TOKEN": "${TOKEN}" } }\n      },\n      "hasTrustDialogAccepted": true,\n      "allowedTools": []${claudeJson?.entry ?? ''}\n    }\n  }` : '  "projects": {}';
  put(cjFile, claudeJson?.text ?? `{\n  "numStartups": 12,\n  "ratio": 1.0,\n  "big": 1e3,\n  "mcpServers": {\n    "acme_global": { "command": "acme-cmd" }\n  },\n${body}\n}\n`);
  if (mcpjson !== false) put(join(path, '.mcp.json'), { mcpServers: { acme_repo: { command: 'acme-cmd' }, acme_unasked: { command: 'acme-cmd' } } });
  if (local !== undefined) put(localFile, local);
  if (shared) put(join(path, '.claude', 'settings.json'), shared);
  if (userSettings) put(join(home, '.claude', 'settings.json'), userSettings);
  const managedDir = managed ? join(dir, 'managed') : undefined; // a managed folder of the test's own, as { 'managed-settings.json': {...}, 'managed-mcp.json': {...} }
  for (const [f, o] of Object.entries(managed ?? {})) put(join(managedDir, f), o);
  if (plugin) {
    const plug = join(home, '.claude', 'plugins', 'cache', 'acme-plug');
    put(join(plug, '.mcp.json'), { mcpServers: { web: { command: 'acme-cmd' } } });
    put(join(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'acme-plug@acme-market': [{ scope: 'user', installPath: plug }] } });
  }
  if (market !== undefined) put(join(home, '.claude', 'plugins', 'marketplaces', 'acme-market', '.claude-plugin', 'marketplace.json'), { name: 'acme-market', plugins: [{ name: 'acme-plug', source: './acme-plug', defaultEnabled: market }] });
  const project = { key: `tools/acme-app-${seq}`, path };
  const sw = (o, fs) => switchMcp({ home, exclude: NONE, project, managedDir, ...o }, fs);
  const inv = async () => projectInventory(await readSources({ home, project, exclude: NONE, managedDir }), project);
  return { home, path, project, cjFile, localFile, sw, inv, cj: () => rd(cjFile), loc: () => rd(localFile) };
}
const row = (r, id) => r.project.servers.find(s => s.id === id)?.state;

test('a ~/.claude.json server (global, this project, plugin) goes off and back on to the same bytes', async () => {
  const t = setup({ plugin: true });
  const before = t.cj();
  for (const id of ['global:acme_global', 'local:acme_local', 'plugin:plugin:acme-plug:web']) {
    const off = await t.sw({ kind: 'server', id, on: false });
    assert.equal(off.ok, true, JSON.stringify(off));
    assert.equal(row(off, id), 'off');
    assert.equal(row(await t.sw({ kind: 'server', id, on: true }), id), 'on');
    assert.equal(t.cj(), before, id);
  }
  const off = await t.sw({ kind: 'server', id: 'global:acme_global', on: false });
  const text = t.cj();
  assert.ok(text.includes('"numStartups": 12,\n  "ratio": 1.0,\n  "big": 1e3,'), 'numbers are kept as written');
  assert.equal(JSON.parse(text).projects[t.path.replace(/\\/g, '/')].disabledMcpServers[0], 'acme_global');
  assert.equal(off.project.recorded, true);
  assert.equal(existsSync(t.localFile), false, 'settings.local.json is not touched by a ~/.claude.json row');
});

test('the project is written under the key the inventory reads: the forward-slash spelling, the last duplicate', async () => {
  const t = setup({ entry: false });
  const fwd = t.path.replace(/\\/g, '/');
  put(t.cjFile, `{\n  "projects": {\n    ${JSON.stringify(t.path)}: {\n      "mcpServers": { "acme_local": {} }\n    },\n    ${JSON.stringify(fwd)}: {\n      "mcpServers": { "acme_local": {} }\n    },\n    ${JSON.stringify(fwd)}: {\n      "mcpServers": { "acme_local": {} },\n      "ratio": 2.0\n    }\n  }\n}\n`);
  const before = t.cj();
  assert.equal(row(await t.sw({ kind: 'server', id: 'local:acme_local', on: false }), 'local:acme_local'), 'off');
  const text = t.cj();
  assert.equal(text, before.replace('"ratio": 2.0\n', '"ratio": 2.0,\n      "disabledMcpServers": [\n        "acme_local"\n      ]\n'), 'only the last duplicate changed');
  await t.sw({ kind: 'server', id: 'local:acme_local', on: true });
  assert.equal(t.cj(), before);
});

test('a repo .mcp.json server: off, back on, and not approved to approved', async () => {
  const t = setup({ local: '{\n  "enabledMcpjsonServers": ["acme_repo"],\n  "theme": "x"\n}\n' });
  assert.equal(row(await t.sw({ kind: 'server', id: 'mcpjson:acme_unasked', on: true }), 'mcpjson:acme_unasked'), 'on', 'pending to on approves it');
  assert.deepEqual(JSON.parse(t.loc()).enabledMcpjsonServers, ['acme_repo', 'acme_unasked']);
  assert.equal(t.loc(), '{\n  "enabledMcpjsonServers": ["acme_repo", "acme_unasked"],\n  "theme": "x"\n}\n');
  await t.sw({ kind: 'server', id: 'mcpjson:acme_unasked', on: false });
  assert.equal(t.loc(), '{\n  "enabledMcpjsonServers": ["acme_repo"],\n  "theme": "x",\n  "disabledMcpjsonServers": [\n    "acme_unasked"\n  ]\n}\n');
  const off = await t.sw({ kind: 'server', id: 'mcpjson:acme_repo', on: false });
  assert.equal(row(off, 'mcpjson:acme_repo'), 'off');
  assert.deepEqual(JSON.parse(t.loc()), { theme: 'x', disabledMcpjsonServers: ['acme_unasked', 'acme_repo'] });
  const on = await t.sw({ kind: 'server', id: 'mcpjson:acme_repo', on: true });
  assert.equal(row(on, 'mcpjson:acme_repo'), 'on');
  assert.deepEqual(JSON.parse(t.loc()), { theme: 'x', enabledMcpjsonServers: ['acme_repo'], disabledMcpjsonServers: ['acme_unasked'] });
});

test('a .mcp.json server that is already approved elsewhere is switched on by removing the rejection only', async () => {
  const t = setup({ local: '{\n  "disabledMcpjsonServers": ["acme_repo"]\n}\n', userSettings: { enableAllProjectMcpServers: true } });
  assert.equal(row({ project: await t.inv() }, 'mcpjson:acme_repo'), 'off');
  assert.equal(row(await t.sw({ kind: 'server', id: 'mcpjson:acme_repo', on: true }), 'mcpjson:acme_repo'), 'on');
  assert.deepEqual(JSON.parse(t.loc()), {}, 'no approval added: the user setting already approves all');
});

test('a switch that would not take effect is refused, naming the file that wins, and nothing is written', async () => {
  const t = setup({ shared: { disabledMcpjsonServers: ['acme_repo'] }, userSettings: { enableAllProjectMcpServers: true } });
  const r = await t.sw({ kind: 'server', id: 'mcpjson:acme_repo', on: true });
  assert.equal(r.ok, false);
  assert.equal(r.status, 409);
  assert.match(r.reason, /\.claude\/settings\.json/);
  assert.equal(existsSync(t.localFile), false);
});

test('a claude.ai connector: off, on (its row stays), off again, to the same bytes as before', async () => {
  const t = setup({ claudeJson: { entry: ',\n      "disabledMcpServers": [\n        "claude.ai Acme Docs"\n      ]' } });
  const before = t.cj();
  const id = 'cloud:claude.ai Acme Docs';
  assert.equal(row({ project: await t.inv() }, id), 'off');
  const on = await t.sw({ kind: 'server', id, on: true });
  assert.equal(row(on, id), 'on', 'the row is remembered, so the way back stays');
  assert.equal((await t.inv()).servers.some(s => s.id === id), false, 'it is not on disk any more');
  assert.equal(JSON.parse(t.cj()).projects[t.path.replace(/\\/g, '/')].disabledMcpServers, undefined);
  assert.equal(row(await t.sw({ kind: 'server', id, on: false }), id), 'off');
  assert.equal(t.cj(), before);
});

test('remembered connectors come back into an inventory without them, and into the orbit list', () => {
  const inv = { servers: [{ id: 'cloud:claude.ai Acme Docs', name: 'claude.ai Acme Docs', source: 'cloud', state: 'off' }], plugins: [], recorded: true };
  withRemembered(inv, '/h', 'tools/acme-x');
  const bare = { servers: [{ id: 'global:acme_global', name: 'acme_global', source: 'global', state: 'on' }], plugins: [], recorded: true };
  assert.deepEqual(withRemembered(bare, '/h', 'tools/acme-x').servers.map(s => `${s.id}=${s.state}`), ['global:acme_global=on', 'cloud:claude.ai Acme Docs=on']);
  assert.equal(withRemembered(bare, '/h', 'tools/acme-y'), bare, 'per project');
  const all = applyRemembered({ servers: [{ id: 'global:acme_global', name: 'acme_global', source: 'global' }], plugins: [], projects: { 'tools/acme-x': bare } }, '/h');
  assert.deepEqual(all.servers.map(s => s.id), ['global:acme_global', 'cloud:claude.ai Acme Docs']);
});

test('a plugin: off creates .claude/settings.local.json, back on removes the entry, a set global value is overridden', async () => {
  const t = setup({ plugin: true });
  assert.equal(existsSync(join(t.path, '.claude')), false);
  const off = await t.sw({ kind: 'plugin', id: 'acme-plug@acme-market', on: false });
  assert.equal(off.ok, true, JSON.stringify(off));
  assert.deepEqual(off.project.plugins, [{ id: 'acme-plug@acme-market', on: false, setIn: 'local' }]);
  assert.equal(t.loc(), '{\n  "enabledPlugins": {\n    "acme-plug@acme-market": false\n  }\n}\n');
  assert.equal(off.project.servers.some(s => s.source === 'plugin'), false, 'its servers go with it');
  const on = await t.sw({ kind: 'plugin', id: 'acme-plug@acme-market', on: true });
  assert.deepEqual(on.project.plugins, [{ id: 'acme-plug@acme-market', on: true, setIn: null }]);
  assert.deepEqual(JSON.parse(t.loc()), {}, 'no entry left: it follows its default again');

  const u = setup({ plugin: true, userSettings: { enabledPlugins: { 'acme-plug@acme-market': false } }, local: '{\n  "keep": 1\n}\n' });
  const was = u.loc();
  assert.equal((await u.sw({ kind: 'plugin', id: 'acme-plug@acme-market', on: true })).project.plugins[0].on, true);
  assert.deepEqual(JSON.parse(u.loc()), { keep: 1, enabledPlugins: { 'acme-plug@acme-market': true } });
  const back = await u.sw({ kind: 'plugin', id: 'acme-plug@acme-market', on: false });
  assert.deepEqual(back.project.plugins, [{ id: 'acme-plug@acme-market', on: false, setIn: 'user' }]);
  assert.equal(u.loc(), was, 'the entry is removed when it equals the global value');
});

test('unknown ids and kinds, an excluded project, and a server in the wrong kind are refused', async () => {
  const t = setup({ plugin: true });
  const before = t.cj();
  assert.equal((await t.sw({ kind: 'server', id: 'global:acme_nope', on: false })).status, 404);
  assert.equal((await t.sw({ kind: 'plugin', id: 'acme-nope@mkt', on: false })).status, 404);
  assert.equal((await t.sw({ kind: 'plugin', id: 'global:acme_global', on: false })).status, 404);
  assert.equal((await t.sw({ kind: 'server', id: 'acme_global', on: false })).status, 404, 'an id is source:name');
  assert.equal((await t.sw({ kind: 'server', id: 'global:acme_global', on: 'no' })).status, 400);
  assert.equal((await t.sw({ kind: 'other', id: 'x', on: true })).status, 400);
  assert.equal((await t.sw({ kind: 'server', id: 'global:acme_global', on: false })).ok, true);
  const hidden = await switchMcp({ home: t.home, exclude: /acme-app/, project: t.project, kind: 'server', id: 'global:acme_global', on: true });
  assert.deepEqual([hidden.ok, hidden.status], [false, 403]);
  assert.notEqual(t.cj(), before, 'only the one allowed switch wrote');
});

test('a malformed file is left alone, and no secret from it is in the answer', async () => {
  const bad = `{ "projects": { "x": { "a": "${TOKEN}" `;
  const t = setup({ claudeJson: { text: bad }, local: bad });
  for (const o of [{ kind: 'server', id: 'mcpjson:acme_repo', on: false }, { kind: 'server', id: 'global:acme_global', on: false }]) {
    const r = await t.sw(o);
    assert.equal(r.ok, false);
    assert.ok(!JSON.stringify(r).includes(TOKEN));
  }
  assert.equal(t.loc(), bad);
  assert.equal(t.cj(), bad);
  assert.equal((await t.sw({ kind: 'plugin', id: 'x@y', on: false })).status, 404);
  const u = setup({ local: bad, plugin: true });
  const r = await u.sw({ kind: 'plugin', id: 'acme-plug@acme-market', on: false });
  assert.deepEqual([r.ok, r.status], [false, 422]);
  assert.equal(u.loc(), bad);
});

test('a folder Claude has no entry for: ~/.claude.json rows are refused and no entry is created; a .mcp.json switch is refused (untrusted), plugins still work', async () => {
  const t = setup({ entry: false, plugin: true });
  const before = t.cj();
  const r = await t.sw({ kind: 'server', id: 'global:acme_global', on: false });
  assert.deepEqual([r.ok, r.status], [false, 409]);
  assert.match(r.reason, /no record/);
  assert.equal(t.cj(), before, 'byte for byte');
  assert.equal((await t.inv()).recorded, false);
  const m = await t.sw({ kind: 'server', id: 'mcpjson:acme_repo', on: false });
  assert.deepEqual([m.ok, m.status], [false, 409]);
  assert.match(m.reason, /not trusted/);
  assert.equal(existsSync(t.localFile), false, 'nothing written');
  assert.equal((await t.sw({ kind: 'plugin', id: 'acme-plug@acme-market', on: false })).ok, true);
  assert.equal(t.cj(), before, 'still untouched');
});

test('an untrusted folder (an entry without the trust flag): a .mcp.json switch is refused both ways and writes nothing; a ~/.claude.json row still switches', async () => {
  const t = setup();
  put(t.cjFile, t.cj().replace('"hasTrustDialogAccepted": true,', '"hasTrustDialogAccepted": false,'));
  for (const on of [false, true]) {
    const r = await t.sw({ kind: 'server', id: 'mcpjson:acme_repo', on });
    assert.deepEqual([r.ok, r.status], [false, 409]);
    assert.match(r.reason, /This folder is not trusted: Claude Code ignores this project's \.mcp\.json approvals here\. Accept the trust dialog when Claude starts here/);
    assert.equal(existsSync(t.localFile), false, 'settings.local.json not created');
  }
  assert.equal((await t.inv()).trusted, false);
  assert.equal((await t.sw({ kind: 'server', id: 'global:acme_global', on: false })).ok, true);
});

// A second writer that changes the file after it was read: its text has a new member, so the size changes too.
function tamper(file, times) {
  let n = 0;
  return { readFile: async (f, enc) => {
    const text = await readFile(f, enc);
    if (f === file && n < times) { n++; writeFileSync(f, text.replace('{', `{\n  "other${n}": ${n},`)); }
    return text;
  } };
}

test('a change between the read and the rename is retried once, and the other writer\'s change is kept', async () => {
  const t = setup();
  const r = await t.sw({ kind: 'server', id: 'global:acme_global', on: false }, tamper(t.cjFile, 1));
  assert.equal(r.ok, true, JSON.stringify(r));
  const o = JSON.parse(t.cj());
  assert.equal(o.other1, 1, 'the other writer\'s member survived');
  assert.deepEqual(o.projects[t.path.replace(/\\/g, '/')].disabledMcpServers, ['acme_global']);
  assert.deepEqual(readdirSync(t.home).filter(n => n.endsWith('.tmp')), [], 'no temporary file left');
});

test('a change on every try is refused with 409 and nothing of the other writer\'s is lost', async () => {
  const t = setup();
  const r = await t.sw({ kind: 'server', id: 'global:acme_global', on: false }, tamper(t.cjFile, 9));
  assert.deepEqual([r.ok, r.status], [false, 409]);
  assert.match(r.reason, /changed while saving; nothing written/);
  const o = JSON.parse(t.cj());
  assert.equal(o.other2, 2, 'what the other writer last wrote is what is on disk');
  assert.equal(o.projects[t.path.replace(/\\/g, '/')].disabledMcpServers, undefined);
  assert.deepEqual(readdirSync(t.home).filter(n => n.endsWith('.tmp')), []);
});

test('a settings file another writer created meanwhile is not overwritten', async () => {
  const t = setup({ plugin: true });
  let made = false;
  const racing = { stat: async f => { try { return await stat(f); } finally { if (f === t.localFile && !made) { made = true; put(t.localFile, '{ "theme": "dark" }'); } } } };
  const r = await t.sw({ kind: 'plugin', id: 'acme-plug@acme-market', on: false }, racing);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.deepEqual(JSON.parse(t.loc()), { theme: 'dark', enabledPlugins: { 'acme-plug@acme-market': false } });
});

// Claude Code locks ~/.claude.json with an empty folder beside it (<file>.lock) around each save and waits while it exists.
const sleep = ms => new Promise(r => setTimeout(r, ms));
const claudeSaves = f => writeFileSync(f, readFileSync(f, 'utf8').replace('{', '{\n  "claudeSaved": 1,'));

test('a ~/.claude.json switch waits while Claude holds its lock, then lands on top of Claude\'s save', async () => {
  const t = setup(), lock = t.cjFile + '.lock';
  mkdirSync(lock);
  const before = t.cj();
  let read = 0;
  const p = t.sw({ kind: 'server', id: 'global:acme_global', on: false }, { lstat: f => (read++, lstat(f)) });
  await sleep(150);
  assert.equal(read, 0, 'the file is not looked at while the lock is held');
  assert.equal(t.cj(), before, 'nothing written while the lock is held');
  claudeSaves(t.cjFile);
  rmdirSync(lock);
  const r = await p;
  assert.equal(r.ok, true, JSON.stringify(r));
  const o = JSON.parse(t.cj());
  assert.equal(o.claudeSaved, 1, 'the save made under the lock was read, not overwritten');
  assert.deepEqual(o.projects[t.path.replace(/\\/g, '/')].disabledMcpServers, ['acme_global']);
  assert.equal(existsSync(lock), false, 'the switch let go of the lock');
});

test('the lock is held across the rename, so Claude cannot start a save in between', async () => {
  const t = setup(), lock = t.cjFile + '.lock';
  let got = null;
  const fs = { rename: async (a, b) => {
    try { mkdirSync(lock); got = 'made'; rmdirSync(lock); } catch (e) { got = e.code; }
    return rename(a, b);
  } };
  const r = await t.sw({ kind: 'server', id: 'global:acme_global', on: false }, fs);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(got, 'EEXIST', 'Claude\'s own mkdir of the lock fails during the rename');
  assert.equal(existsSync(lock), false);
  mkdirSync(lock); claudeSaves(t.cjFile); rmdirSync(lock);
  const o = JSON.parse(t.cj());
  assert.equal(o.claudeSaved, 1);
  assert.deepEqual(o.projects[t.path.replace(/\\/g, '/')].disabledMcpServers, ['acme_global']);
});

test('a lock that stays held is waited on, then refused with 409 and nothing written; the lock is not broken', async () => {
  const t = setup(), lock = t.cjFile + '.lock';
  mkdirSync(lock);
  const before = t.cj();
  const r = await t.sw({ kind: 'server', id: 'global:acme_global', on: false }, { lockWait: 200 });
  assert.deepEqual([r.ok, r.status], [false, 409]);
  assert.match(r.reason, /nothing written/);
  assert.equal(t.cj(), before);
  assert.equal(existsSync(lock), true, 'another process\'s lock is left alone');
  rmdirSync(lock);
});

test('a lock Claude took over as stale and made again is not removed by the switch', async () => {
  const t = setup(), lock = t.cjFile + '.lock';
  const fs = { rename: async (a, b) => { rmdirSync(lock); await sleep(20); mkdirSync(lock); return rename(a, b); } };
  const r = await t.sw({ kind: 'server', id: 'global:acme_global', on: false }, fs);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(existsSync(lock), true, 'the other writer\'s lock is left alone');
  rmdirSync(lock);
});

test('a lock left behind long ago is named in the refusal, and still not broken', async () => {
  const t = setup(), lock = t.cjFile + '.lock';
  mkdirSync(lock);
  const old = new Date(Date.now() - 60_000);
  utimesSync(lock, old, old);
  const r = await t.sw({ kind: 'server', id: 'global:acme_global', on: false }, { lockWait: 100 });
  assert.deepEqual([r.ok, r.status], [false, 409]);
  assert.match(r.reason, /left behind/);
  assert.equal(existsSync(lock), true);
  rmdirSync(lock);
});

test('a plugin switch writes settings.local.json and is not held up by the ~/.claude.json lock', async () => {
  const t = setup({ plugin: true }), lock = t.cjFile + '.lock';
  mkdirSync(lock);
  const r = await t.sw({ kind: 'plugin', id: 'acme-plug@acme-market', on: false }, { lockWait: 200 });
  rmdirSync(lock);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(JSON.parse(t.loc()).enabledPlugins['acme-plug@acme-market'], false);
});

test('switches at once are done one at a time, none losing another', async () => {
  const t = setup();
  const ids = ['global:acme_global', 'local:acme_local'];
  const rs = await Promise.all(ids.map(id => t.sw({ kind: 'server', id, on: false })));
  assert.deepEqual(rs.map(r => r.ok), [true, true]);
  assert.deepEqual(JSON.parse(t.cj()).projects[t.path.replace(/\\/g, '/')].disabledMcpServers.sort(), ['acme_global', 'acme_local']);
});

test('a file with a BOM and CRLF keeps both', async () => {
  const t = setup();
  const text = '\uFEFF' + t.cj().replace(/\n/g, '\r\n');
  writeFileSync(t.cjFile, text);
  assert.equal((await t.sw({ kind: 'server', id: 'global:acme_global', on: false })).ok, true);
  const out = t.cj();
  assert.ok(out.startsWith('\uFEFF{\r\n') && !/[^\r]\n/.test(out));
  await t.sw({ kind: 'server', id: 'global:acme_global', on: true });
  assert.equal(t.cj(), text);
});

test('the answer holds no env, command or token', async () => {
  const t = setup();
  const r = await t.sw({ kind: 'server', id: 'local:acme_local', on: false });
  const s = JSON.stringify(r);
  assert.ok(!s.includes(TOKEN) && !s.includes('acme-cmd') && !s.includes('ACME_TOKEN'));
});

// A rename Windows refuses for a moment (a scanner or indexer has the file open): lib/atomic.mjs tries again, then gives up.
const refusing = (code, times) => { let n = 0; return { calls: () => n, rename: async (a, b) => { if (++n <= times) throw Object.assign(new Error(code), { code }); return rename(a, b); } }; };

test('a rename refused twice (EPERM) or once (EACCES) is retried and the switch lands', async () => {
  for (const [code, times] of [['EPERM', 2], ['EACCES', 1]]) {
    const t = setup();
    const fs = refusing(code, times);
    const r = await t.sw({ kind: 'server', id: 'global:acme_global', on: false }, fs);
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(fs.calls(), times + 1);
    assert.deepEqual(JSON.parse(t.cj()).projects[t.path.replace(/\\/g, '/')].disabledMcpServers, ['acme_global']);
  }
});

test('a rename refused every time says nothing was written, leaves the file as it was and no temporary file', async () => {
  for (const code of ['EBUSY', 'EPERM']) {
    const t = setup();
    const before = t.cj();
    const r = await t.sw({ kind: 'server', id: 'global:acme_global', on: false }, refusing(code, 99));
    assert.deepEqual([r.ok, r.status], [false, 500]);
    assert.match(r.reason, /nothing written/);
    assert.ok(r.reason.includes(code));
    assert.equal(t.cj(), before);
    assert.deepEqual(readdirSync(t.home).filter(n => n.endsWith('.tmp')), []);
  }
});

test('a config file that is a link is refused, not replaced by a plain file', async () => {
  const t = setup(), before = t.cj();
  const lstat = async f => (f === t.cjFile ? { isSymbolicLink: () => true } : (await import('node:fs/promises')).lstat(f));
  const r = await t.sw({ kind: 'server', id: 'global:acme_global', on: false }, { lstat });
  assert.deepEqual([r.ok, r.status], [false, 422]);
  assert.match(r.reason, /link; nothing written/);
  assert.equal(t.cj(), before);
});

test('a plugin its marketplace turns off by default: reads off, on writes true, off again removes the key', async () => {
  const t = setup({ plugin: true, market: false });
  const id = 'acme-plug@acme-market';
  assert.deepEqual((await t.inv()).plugins, [{ id, on: false, setIn: null }]);
  const on = await t.sw({ kind: 'plugin', id, on: true });
  assert.deepEqual(on.project.plugins, [{ id, on: true, setIn: 'local' }]);
  assert.equal(JSON.parse(t.loc()).enabledPlugins[id], true);
  const off = await t.sw({ kind: 'plugin', id, on: false });
  assert.deepEqual(off.project.plugins, [{ id, on: false, setIn: null }]);
  assert.equal('enabledPlugins' in JSON.parse(t.loc()), false, 'no enabledPlugins entry is left');
});

test('a row the managed settings decide is refused with 409 and nothing written: a managed server, a forced-off repo server, a managed plugin', async () => {
  const t = setup({ plugin: true, managed: { 'managed-settings.json': { disabledMcpjsonServers: ['acme_repo'], enabledPlugins: { 'acme-plug@acme-market': true } }, 'managed-mcp.json': { mcpServers: { acme_corp: { command: 'acme-cmd' } } } } });
  const before = t.cj();
  // managed-mcp.json is exclusive, so look at the rows that remain: the managed one only, and the plugin (a plugin switch is not a server)
  assert.deepEqual((await t.inv()).servers.map(s => s.id), ['managed:acme_corp']);
  const m = await t.sw({ kind: 'server', id: 'managed:acme_corp', on: false });
  assert.deepEqual([m.ok, m.status], [false, 409]);
  assert.equal(m.reason, "Set by policy: your organization's managed settings decide this; nothing written.");
  const p = await t.sw({ kind: 'plugin', id: 'acme-plug@acme-market', on: false });
  assert.deepEqual([p.ok, p.status], [false, 409]);
  assert.match(p.reason, /^Set by policy/);
  assert.equal(t.cj(), before);
  assert.equal(existsSync(t.localFile), false);
  const f = setup({ managed: { 'managed-settings.json': { disabledMcpjsonServers: ['acme_repo'] } } });
  const forced = await f.sw({ kind: 'server', id: 'mcpjson:acme_repo', on: true });
  assert.deepEqual([forced.ok, forced.status], [false, 409]);
  assert.match(forced.reason, /^Set by policy/);
  assert.equal(existsSync(f.localFile), false);
});

test('a server the policy hides is refused with 409, not found as 404, and nothing is written', async () => {
  const t = setup({ managed: { 'managed-settings.json': { deniedMcpServers: [{ serverName: 'acme_global' }], allowedMcpServers: [{ serverName: 'acme_global' }, { serverName: 'acme_local' }] } } });
  const before = t.cj();
  const r = await t.sw({ kind: 'server', id: 'global:acme_global', on: false });
  assert.deepEqual([r.ok, r.status], [false, 409]);
  assert.equal(r.reason, "Blocked by policy: your organization's managed settings or an allow/deny list hide this server; nothing written.");
  assert.equal((await t.sw({ kind: 'server', id: 'mcpjson:acme_repo', on: true })).status, 409, 'left out of the allowlist');
  assert.equal((await t.sw({ kind: 'server', id: 'global:acme_nope', on: false })).status, 404, 'a name that never existed is still not found');
  assert.equal(t.cj(), before);
  assert.equal(existsSync(t.localFile), false);
  assert.equal((await t.sw({ kind: 'server', id: 'local:acme_local', on: false })).ok, true, 'a server the policy leaves alone still switches');
});

test('a remembered claude.ai connector that policy now hides does not come back, and its switch is refused as blocked', async () => {
  const t = setup({ claudeJson: { entry: ',\n      "disabledMcpServers": [\n        "claude.ai Acme Docs"\n      ]' }, managed: { 'managed-settings.json': {} } });
  const id = 'cloud:claude.ai Acme Docs';
  assert.equal((await t.sw({ kind: 'server', id, on: true })).ok, true); // off the list: from now on only remembered
  put(join(t.home, '..', 'managed', 'managed-settings.json'), { deniedMcpServers: [{ serverName: 'claude.ai Acme Docs' }] });
  assert.ok(!withRemembered(await t.inv(), t.home, t.project.key).servers.some(s => s.id === id), 'not put back on the page');
  const before = t.cj();
  const r = await t.sw({ kind: 'server', id, on: false });
  assert.deepEqual([r.ok, r.status], [false, 409]);
  assert.match(r.reason, /^Blocked by policy/);
  assert.equal(t.cj(), before);
});
