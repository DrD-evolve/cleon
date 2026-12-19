import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync, symlinkSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { readFile } from 'node:fs/promises';
import { projectInventory, readSources, readInventory, readRepoPlugins, sharedState } from '../lib/mcp-inventory.mjs';
import { switchMcp } from '../lib/mcp-switch.mjs';
import { mcpApproveText, mcpSatWhyNot, mcpWhyNot } from '../public/knowledge-panel.mjs';
import { excludePattern } from '../lib/config.mjs';

// A repository plugin (<project>/.claude/skills/<dir>/.claude-plugin/plugin.json) holds its servers for the same approval as a
// project .mcp.json, under the full name plugin:<plugin>:<server>. Every fixture lives in a temp folder; nothing real is read.
const top = mkdtempSync(join(os.tmpdir(), 'cleon-repoplug-'));
after(() => rmSync(top, { recursive: true, force: true }));
let seq = 0;
const NONE = /(?!)/, SECRET = 'acme-secret-cmd-7c1';
const put = (p, o) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, typeof o === 'string' ? o : JSON.stringify(o)); };
const FULL = 'plugin:demo:alpha';

function setup({ trusted = true, local, shared, manifest = {}, userSettings, market, marketName = 'acme', managed } = {}) {
  const dir = join(top, `t${++seq}`), home = join(dir, 'home'), path = join(dir, 'acme-app'), fwd = path.replace(/\\/g, '/');
  put(join(home, '.claude.json'), { projects: { [fwd]: { hasTrustDialogAccepted: trusted } } });
  const plug = join(path, '.claude', 'skills', 'demo');
  put(join(plug, '.claude-plugin', 'plugin.json'), { name: 'demo', ...manifest });
  put(join(plug, '.mcp.json'), { mcpServers: { alpha: { command: SECRET, env: { T: 'TOK' }, url: 'https://acme.invalid' } } });
  if (local) put(join(path, '.claude', 'settings.local.json'), local);
  if (shared) put(join(path, '.claude', 'settings.json'), shared);
  if (userSettings) put(join(home, '.claude', 'settings.json'), userSettings);
  const managedDir = managed ? join(dir, 'managed') : undefined;
  if (managed) put(join(managedDir, 'managed-settings.json'), managed);
  if (market) {
    const m = join(home, '.claude', 'plugins', 'cache', 'acme-mkt-plug');
    put(join(m, '.mcp.json'), { mcpServers: { beta: { command: 'acme-cmd' } } });
    put(join(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [`${marketName}@mkt`]: [{ scope: market === 'other' ? 'local' : 'project', projectPath: market === 'other' ? join(dir, 'elsewhere') : path, installPath: m }] } });
  }
  const project = { key: `tools/acme-app-${seq}`, path };
  const inv = async () => projectInventory(await readSources({ home, project, exclude: NONE, managedDir }), project);
  const sw = o => switchMcp({ home, exclude: NONE, managedDir, project, ...o });
  return { home, path, project, inv, sw, localFile: join(path, '.claude', 'settings.local.json') };
}
const state = (r, name = FULL) => r.servers.find(s => s.name === name)?.state;

test('a repo plugin server: not approved is pending, and it carries the approval flag', async () => {
  const r = await setup().inv();
  assert.deepEqual(r.servers.find(s => s.name === FULL), { id: `plugin:${FULL}`, name: FULL, source: 'plugin', approval: true, state: 'pending' });
  assert.deepEqual(r.plugins, [{ id: 'demo@skills-dir', on: true, setIn: null }]);
});

test('approved by its full name in settings.local is on; the bare name does not count; rejected is off; enable-all is on', async () => {
  assert.equal(state(await setup({ local: { enabledMcpjsonServers: [FULL] } }).inv()), 'on');
  assert.equal(state(await setup({ local: { enabledMcpjsonServers: ['alpha'] } }).inv()), 'pending');
  assert.equal(state(await setup({ local: { disabledMcpjsonServers: [FULL], enabledMcpjsonServers: [FULL] } }).inv()), 'off');
  assert.equal(state(await setup({ local: { enableAllProjectMcpServers: true } }).inv()), 'on');
  assert.equal(state(await setup({ shared: { enabledMcpjsonServers: [FULL] } }).inv()), 'on');
});

test('an untrusted folder lists no repo plugin and none of its servers', async () => {
  const r = await setup({ trusted: false, local: { enabledMcpjsonServers: [FULL] } }).inv();
  assert.deepEqual([r.servers.length, r.plugins.length], [0, 0]);
});

test('a repo plugin follows its manifest defaultEnabled, then the settings layers', async () => {
  const off = await setup({ manifest: { defaultEnabled: false } }).inv();
  assert.deepEqual([off.plugins, off.servers.length], [[{ id: 'demo@skills-dir', on: false, setIn: null }], 0]);
  const on = await setup({ manifest: { defaultEnabled: false }, local: { enabledPlugins: { 'demo@skills-dir': true } } }).inv();
  assert.deepEqual([on.plugins[0].on, on.plugins[0].setIn, state(on)], [true, 'local', 'pending']);
});

test('a manifest without a string name is skipped, and a linked folder is not followed', async () => {
  const t = setup({ manifest: { name: 5 } });
  assert.equal((await t.inv()).plugins.length, 0);
  const other = join(top, `elsewhere${seq}`);
  put(join(other, '.claude-plugin', 'plugin.json'), { name: 'linked' });
  try { symlinkSync(other, join(t.path, '.claude', 'skills', 'link'), 'junction'); } catch { return; }
  assert.equal((await t.inv()).plugins.length, 0);
});

test('a marketplace plugin installed at project scope keeps no approval: the lists naming it change nothing', async () => {
  const plain = await setup({ market: true }).inv();
  const named = await setup({ market: true, local: { disabledMcpjsonServers: ['plugin:acme:beta'], enabledMcpjsonServers: ['plugin:acme:beta'] } }).inv();
  for (const r of [plain, named]) {
    const s = r.servers.find(x => x.name === 'plugin:acme:beta');
    assert.deepEqual([s.state, 'approval' in s], ['on', false]);
  }
});

test('the reader keeps names and booleans only: no command, env or url reaches the answer', async () => {
  const t = setup({ local: { enabledMcpjsonServers: [FULL] } });
  const all = await readInventory({ home: t.home, projects: [t.project], exclude: NONE }, {}, sharedState());
  const text = JSON.stringify(all);
  assert.ok(text.includes(FULL));
  for (const s of [SECRET, 'TOK', 'acme.invalid', t.path.replace(/\\/g, '\\\\')]) assert.ok(!text.includes(s), s);
  const ex = await readInventory({ home: t.home, projects: [t.project], exclude: excludePattern('acme-app') }, {}, sharedState());
  assert.ok(!JSON.stringify(ex).includes('demo'), 'an excluded project is not read');
});

test('switching a not-approved repo plugin server on writes its full name to settings.local.json; off writes the reject list', async () => {
  const t = setup();
  const on = await t.sw({ kind: 'server', id: `plugin:${FULL}`, on: true });
  assert.equal(on.ok, true, JSON.stringify(on));
  assert.deepEqual(JSON.parse(readFileSync(t.localFile, 'utf8')), { enabledMcpjsonServers: [FULL] });
  assert.equal(state(on.project), 'on');
  const off = await t.sw({ kind: 'server', id: `plugin:${FULL}`, on: false });
  assert.equal(state(off.project), 'off');
  assert.deepEqual(JSON.parse(readFileSync(t.localFile, 'utf8')).disabledMcpjsonServers, [FULL]);
  const home = readFileSync(join(t.home, '.claude.json'), 'utf8');
  assert.ok(!home.includes('disabledMcpServers'), 'nothing written to ~/.claude.json');
});

test('a marketplace plugin server still switches through ~/.claude.json, never the approval lists', async () => {
  const t = setup({ market: true });
  const r = await t.sw({ kind: 'server', id: 'plugin:plugin:acme:beta', on: false });
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(existsSync(t.localFile), false);
});

test('an untrusted folder refuses the repo plugin switch (the server is not even listed)', async () => {
  const r = await setup({ trusted: false }).sw({ kind: 'server', id: `plugin:${FULL}`, on: true });
  assert.equal(r.ok, false);
});

test('the approve sentence for a repo plugin server names the plugin; the map never approves', async () => {
  const sentence = "Approving lets Claude start plugin:demo:alpha from this repo's demo plugin when a session starts here.";
  assert.equal(mcpApproveText(FULL, 'plugin'), sentence);
  const row = { name: FULL, source: 'plugin', approval: true, state: 'pending' };
  assert.ok(mcpSatWhyNot(row, true).startsWith(sentence));
  assert.equal(mcpSatWhyNot({ ...row, state: 'on' }, true), '');
  assert.equal(mcpWhyNot('plugin', true, true, '', false), '', 'a marketplace plugin row needs no approval or trust');
  assert.equal(mcpSatWhyNot({ name: 'plugin:acme:beta', source: 'plugin', state: 'on' }, true), '');
  // the side panel draws the same sentence
  const panel = await readFile(new URL('../public/project-panel.mjs', import.meta.url), 'utf8');
  const src = panel.replace(/import \{ KM_SRC[^\n]*\n/, 'const KM_SRC = {}, KM_HOW = {}, PMAP_STATE = {}, pmapState = () => {};\n')
    .replace("'/knowledge-panel.mjs'", JSON.stringify(new URL('../public/knowledge-panel.mjs', import.meta.url).href));
  const file = join(top, 'panel.mjs');
  writeFileSync(file, src);
  const { kpMcpHtml } = await import(pathToFileURL(file).href);
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const html = kpMcpHtml({ esc, kp: { open: new Set(['mcp']) }, pal: {}, mcp: { servers: [{ id: `plugin:${FULL}`, ...row }], plugins: [], brings: {}, recorded: true, trusted: true } });
  assert.ok(html.includes(sentence) && html.includes('not approved'));
});

test('a repo plugin named like a marketplace plugin installed for this folder is not listed (Claude Code does not load it), on or off', async () => {
  for (const local of [undefined, { enabledPlugins: { 'demo@mkt': false } }]) {
    const r = await setup({ market: true, marketName: 'demo', local }).inv();
    assert.deepEqual(r.plugins.map(p => p.id), ['demo@mkt']);
    assert.ok(!r.servers.some(s => s.approval), JSON.stringify(r.servers));
  }
  const elsewhere = await setup({ market: 'other', marketName: 'demo' }).inv();
  assert.equal(state(elsewhere), 'pending', 'installed only for another folder: the repo plugin loads');
});

test('two skills folders naming one plugin: only the first, in folder name order, is listed', async () => {
  const t = setup();
  const first = join(t.path, '.claude', 'skills', 'aaa');
  put(join(first, '.claude-plugin', 'plugin.json'), { name: 'demo' });
  put(join(first, '.mcp.json'), { mcpServers: { gamma: { command: 'x' } } });
  const r = await t.inv();
  assert.deepEqual([r.plugins.length, r.servers.map(s => s.name)], [1, ['plugin:demo:gamma']]);
});

test('no step of a repo plugin path may be a link, and MC_EXCLUDE applies to its files', async () => {
  const t = setup();
  const outside = join(top, `outside${seq}`);
  put(join(outside, 'x.json'), { mcpServers: { leaked: { command: 'x' } } });
  put(join(outside, 'plug', '.claude-plugin', 'plugin.json'), { name: 'demo' });
  put(join(outside, 'plug', '.claude-plugin', 'leak.json'), { mcpServers: { leaked2: { command: 'x' } } });
  // a linked .claude-plugin folder (a junction needs no admin rights on Windows)
  const cp = join(t.path, '.claude', 'skills', 'demo', '.claude-plugin');
  rmSync(cp, { recursive: true, force: true });
  try { symlinkSync(join(outside, 'plug', '.claude-plugin'), cp, 'junction'); } catch { return; }
  assert.equal((await t.inv()).plugins.length, 0, 'a linked .claude-plugin is not read');
  rmSync(cp, { recursive: true, force: true });
  put(join(cp, 'plugin.json'), { name: 'demo' });
  // a linked .claude/skills folder
  const t2 = setup(), skills = join(t2.path, '.claude', 'skills');
  rmSync(skills, { recursive: true, force: true });
  symlinkSync(join(outside), skills, 'junction');
  assert.equal((await t2.inv()).plugins.length, 0, 'a linked skills folder is not read');
  // a linked .mcp.json file (a file link may need rights Windows does not give: then skipped)
  const mj = join(t.path, '.claude', 'skills', 'demo', '.mcp.json');
  rmSync(mj);
  let linked = true;
  try { symlinkSync(join(outside, 'x.json'), mj, 'file'); } catch { linked = false; }
  if (linked) assert.ok(!JSON.stringify(await t.inv()).includes('leaked'), 'a linked .mcp.json is not read');
  // the same refusal where Windows gives no file link: an lstat that calls the plugin's .mcp.json a link
  const t4 = setup(), real = (await import('node:fs/promises')).lstat;
  const lstat = async f => { const st = await real(f); return /[\\/]\.mcp\.json$/.test(f) ? Object.assign(Object.create(st), { isSymbolicLink: () => true }) : st; };
  assert.deepEqual(await readRepoPlugins({ project: t4.project, exclude: NONE }, { lstat }), [{ name: 'demo', servers: [], defaultOn: undefined }]);
  // MC_EXCLUDE on a file pattern
  const t3 = setup();
  const r = projectInventory(await readSources({ home: t3.home, project: t3.project, exclude: excludePattern('.mcp.json') }), t3.project);
  assert.deepEqual([r.plugins.length, r.servers.length], [1, 0], 'the plugin is listed, its excluded .mcp.json is not read');
});

test('/api/mcp keeps the repo plugins of a project 30 s, like its other reads', async () => {
  const t = setup(), st = sharedState();
  let at = 1_000_000;
  const read = () => readInventory({ home: t.home, projects: [t.project], exclude: NONE }, {}, st, () => at);
  assert.equal((await read()).projects[t.project.key].plugins.length, 1);
  put(join(t.path, '.claude', 'skills', 'zed', '.claude-plugin', 'plugin.json'), { name: 'zed' });
  at += 29_000;
  assert.equal((await read()).projects[t.project.key].plugins.length, 1);
  at += 2_000;
  assert.equal((await read()).projects[t.project.key].plugins.length, 2);
});

test('policy reaches a repo plugin server: a deny list hides it and its switch is refused as blocked, nothing written', async () => {
  const s = setup({ shared: { deniedMcpServers: [{ serverName: FULL }] } });
  assert.equal(state(await s.inv()), undefined);
  const r = await s.sw({ kind: 'server', id: `plugin:${FULL}`, on: true });
  assert.deepEqual([r.ok, r.status], [false, 409]);
  assert.match(r.reason, /^Blocked by policy/);
  assert.equal(existsSync(s.localFile), false);
});

test('policy reaches a repo plugin server: managed disabledMcpjsonServers forces it off and its switch is refused, nothing written', async () => {
  const s = setup({ local: { enabledMcpjsonServers: [FULL] }, managed: { disabledMcpjsonServers: [FULL] } });
  const before = readFileSync(s.localFile, 'utf8');
  assert.deepEqual((await s.inv()).servers.find(x => x.name === FULL), { id: `plugin:${FULL}`, name: FULL, source: 'plugin', approval: true, state: 'off', policy: 'forced' });
  const r = await s.sw({ kind: 'server', id: `plugin:${FULL}`, on: true });
  assert.deepEqual([r.ok, r.status], [false, 409]);
  assert.match(r.reason, /^Set by policy/);
  assert.equal(readFileSync(s.localFile, 'utf8'), before);
});

test('policy reaches a repo plugin: managed enabledPlugins turns it off and marks it, and an allowlist leaves its server unsure', async () => {
  const off = await setup({ local: { enabledPlugins: { 'demo@skills-dir': true } }, managed: { enabledPlugins: { 'demo@skills-dir': false } } }).inv();
  assert.deepEqual(off.plugins, [{ id: 'demo@skills-dir', on: false, setIn: 'managed', policy: true }]);
  assert.equal(state(off), undefined);
  const listed = await setup({ local: { enabledMcpjsonServers: [FULL] }, managed: { allowedMcpServers: [{ serverName: 'acme-other' }] } }).inv();
  assert.deepEqual([state(listed), listed.servers.find(x => x.name === FULL)?.policy], ['on', 'unknown']);
});
