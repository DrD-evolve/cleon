import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, utimesSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { parseNoSecrets, pickClaudeJson, pickSettings, pickMcpJson, pickInstalled, projectInventory, trustedFolder, inventory, jsonReader, countBrings, pluginMeta, readInventory, sharedState } from '../lib/mcp-inventory.mjs';
import { excludePattern } from '../lib/config.mjs';
import { mcpUsers, mcpCountsText } from '../public/knowledge-panel.mjs';

const tmp = mkdtempSync(join(os.tmpdir(), 'cleon-mcpinv-'));
const put = (p, o) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, typeof o === 'string' ? o : JSON.stringify(o)); };
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));

const A = join(tmp, 'dev', 'acme-one'), B = join(tmp, 'dev', 'acme-two'), C = join(tmp, 'dev', 'acme-three');
const names = (inv, key) => Object.fromEntries(inv.projects[key].servers.map(s => [s.name, `${s.source}:${s.state}`]));
const picked = (cj, extra = {}) => ({ claudeJson: pickClaudeJson(cj), installed: null, userSettings: null, mcpJson: null, settings: null, settingsLocal: null, ...extra });

test('a global, a project-only and a .mcp.json server resolve with their states', () => {
  const src = picked({ mcpServers: { acme_global: {} }, projects: { [A]: { hasTrustDialogAccepted: true, mcpServers: { acme_local: {} }, enabledMcpjsonServers: ['acme_ok'], disabledMcpjsonServers: ['acme_no'] } } },
    { mcpJson: pickMcpJson({ mcpServers: { acme_ok: {}, acme_new: {}, acme_no: {} } }) });
  const r = projectInventory(src, { path: A });
  assert.deepEqual(Object.fromEntries(r.servers.map(s => [s.name, `${s.source}:${s.state}`])),
    { acme_global: 'global:on', acme_local: 'local:on', acme_ok: 'mcpjson:on', acme_new: 'mcpjson:pending', acme_no: 'mcpjson:off' });
  assert.deepEqual(r.servers.map(s => s.source), ['global', 'local', 'mcpjson', 'mcpjson', 'mcpjson']); // grouped by source
});

test('disabledMcpServers switches a global server off for that project only', () => {
  const cj = { mcpServers: { acme_global: {} }, projects: { [A]: { disabledMcpServers: ['acme_global'] }, [B]: {} } };
  const inv = inventory({ claudeJson: pickClaudeJson(cj), projects: [{ key: 'x/a', path: A }, { key: 'x/b', path: B }] });
  assert.equal(names(inv, 'x/a').acme_global, 'global:off');
  assert.equal(names(inv, 'x/b').acme_global, 'global:on');
});

test('the same name in several scopes is one row: local over .mcp.json over global', () => {
  const both = projectInventory(picked({ mcpServers: { dup: {} }, projects: { [A]: { mcpServers: { dup: {} } } } }, { mcpJson: ['dup'] }), { path: A });
  assert.deepEqual(both.servers.map(s => s.id), ['local:dup']);
  const two = projectInventory(picked({ mcpServers: { dup: {} }, projects: { [A]: { hasTrustDialogAccepted: true } } }, { mcpJson: ['dup'], settings: pickSettings({ enableAllProjectMcpServers: true }) }), { path: A });
  assert.deepEqual(two.servers.map(s => `${s.source}:${s.state}`), ['mcpjson:on']);
});

test('a claude.ai name in the disabled list is a cloud row; any other stale name is ignored', () => {
  const r = projectInventory(picked({ projects: { [A]: { disabledMcpServers: ['claude.ai Acme Docs', 'acme_gone', 'claude.aiX'] } } }), { path: A });
  assert.deepEqual(r.servers, [{ id: 'cloud:claude.ai Acme Docs', name: 'claude.ai Acme Docs', source: 'cloud', state: 'off' }]);
});

test('a recorded claude.ai connector is listed in every project: off where disabled, on elsewhere, counted by the panel', () => {
  const cj = pickClaudeJson({ claudeAiMcpEverConnected: ['claude.ai Acme Docs'], projects: { [A]: { disabledMcpServers: ['claude.ai Acme Docs'] }, [B]: {}, [C]: {} } });
  const inv = inventory({ claudeJson: cj, projects: [{ key: 'x/a', path: A }, { key: 'x/b', path: B }, { key: 'x/c', path: C }] });
  assert.equal(names(inv, 'x/a')['claude.ai Acme Docs'], 'cloud:off');
  assert.equal(names(inv, 'x/b')['claude.ai Acme Docs'], 'cloud:on');
  assert.equal(names(inv, 'x/c')['claude.ai Acme Docs'], 'cloud:on');
  const u = mcpUsers(inv, 'cloud:claude.ai Acme Docs');
  assert.equal(u.n, 3);
  assert.equal(u.on, 2);
  assert.equal(mcpCountsText(u), 'used by 3 projects \u00b7 on in 2');
});

test('the picker keeps only strings that start with "claude.ai " from claudeAiMcpEverConnected', () => {
  assert.deepEqual(pickClaudeJson({ claudeAiMcpEverConnected: ['claude.ai Acme Docs', 7, { a: 1 }, 'acme_local', 'claude.aiX'] }).cloud, ['claude.ai Acme Docs']);
  assert.deepEqual(pickClaudeJson({}).cloud, []);
});

test('a recorded connector is on from projectInventory alone, with no entry for the project', () => {
  const r = projectInventory(picked({ claudeAiMcpEverConnected: ['claude.ai Acme Docs'] }), { path: C });
  assert.deepEqual(r.servers, [{ id: 'cloud:claude.ai Acme Docs', name: 'claude.ai Acme Docs', source: 'cloud', state: 'on' }]);
});

test('the connector record reaches the page as names only: no url, no token', () => {
  const text = JSON.stringify({ claudeAiMcpEverConnected: ['claude.ai Acme Docs'], oauthAccount: { accessToken: 'acme-token-123' }, other: { url: 'https://acme.example/mcp' } });
  const out = JSON.stringify(pickClaudeJson(parseNoSecrets(text)));
  assert.ok(out.includes('claude.ai Acme Docs'));
  assert.ok(!out.includes('https://'));
  assert.ok(!out.includes('acme-token-123'));
});

test('a connector entry that is a URL or too long to be a name is dropped, in the record and in the disabled list', () => {
  const bad = ['claude.ai https://acme.example/mcp', 'claude.ai acme?token=acme-123', `claude.ai ${'x'.repeat(100)}`];
  const r = projectInventory(picked({ claudeAiMcpEverConnected: ['claude.ai Acme Docs', ...bad], projects: { [A]: { disabledMcpServers: bad } } }), { path: A });
  assert.deepEqual(r.servers.map(s => s.name), ['claude.ai Acme Docs']);
});

test('approval is read from the settings layers too: enabledMcpjsonServers and enableAllProjectMcpServers', () => {
  const mj = ['acme_a', 'acme_b'];
  const trust = { projects: { [A]: { hasTrustDialogAccepted: true } } };
  const one = projectInventory(picked(trust, { mcpJson: mj, settingsLocal: pickSettings({ enabledMcpjsonServers: ['acme_a'] }) }), { path: A });
  assert.deepEqual(one.servers.map(s => s.state), ['on', 'pending']);
  const all = projectInventory(picked(trust, { mcpJson: mj, settingsLocal: pickSettings({ enableAllProjectMcpServers: true }) }), { path: A });
  assert.deepEqual(all.servers.map(s => s.state), ['on', 'on']);
  const rejected = projectInventory(picked(trust, { mcpJson: mj, userSettings: pickSettings({ enableAllProjectMcpServers: true }), settings: pickSettings({ disabledMcpjsonServers: ['acme_b'] }) }), { path: A });
  assert.deepEqual(rejected.servers.map(s => s.state), ['on', 'off']);
});

test('plugins: on from user settings, off in settings.local.json (setIn local), project-scoped only in its project', () => {
  const installed = pickInstalled({ version: 2, plugins: {
    'acme-user@mkt': [{ scope: 'user', installPath: '/x/u' }], 'acme-proj@mkt': [{ scope: 'project', projectPath: A.replace(/\//g, '\\'), installPath: '/x/p' }],
    'acme-none@mkt': [{ scope: 'user', installPath: '/x/n' }] } });
  const base = { claudeJson: pickClaudeJson({ projects: { [A]: {}, [B]: {} } }), installed, userSettings: pickSettings({ enabledPlugins: { 'acme-user@mkt': true, 'acme-proj@mkt': true } }) };
  const a = projectInventory({ ...base, settingsLocal: pickSettings({ enabledPlugins: { 'acme-user@mkt': false } }) }, { path: A });
  assert.deepEqual(a.plugins, [{ id: 'acme-none@mkt', on: true, setIn: null }, { id: 'acme-proj@mkt', on: true, setIn: 'user' }, { id: 'acme-user@mkt', on: false, setIn: 'local' }]);
  const b = projectInventory(base, { path: B });
  assert.deepEqual(b.plugins.map(p => p.id), ['acme-none@mkt', 'acme-user@mkt']);
  assert.deepEqual(b.plugins.find(p => p.id === 'acme-user@mkt'), { id: 'acme-user@mkt', on: true, setIn: 'user' });
  const c = projectInventory({ ...base, settings: pickSettings({ enabledPlugins: { 'acme-user@mkt': false } }) }, { path: B });
  assert.equal(c.plugins.find(p => p.id === 'acme-user@mkt').setIn, 'project');
});

test('a plugin no settings file names is on, unless its plugin.json says defaultEnabled: false', () => {
  const installed = pickInstalled({ plugins: { 'acme-a@mkt': [{ scope: 'user' }], 'acme-b@mkt': [{ scope: 'user' }] } });
  const meta = new Map([['acme-b@mkt', { servers: [], defaultOn: false }]]);
  const r = projectInventory({ ...picked({}), installed, meta }, { path: A });
  assert.deepEqual(r.plugins, [{ id: 'acme-a@mkt', on: true, setIn: null }, { id: 'acme-b@mkt', on: false, setIn: null }]);
  const set = projectInventory({ ...picked({}), installed, meta, settingsLocal: pickSettings({ enabledPlugins: { 'acme-b@mkt': true } }) }, { path: A });
  assert.deepEqual(set.plugins[1], { id: 'acme-b@mkt', on: true, setIn: 'local' });
});

test("an enabled plugin's own servers are the project's, named plugin:<plugin>:<server>; a disabled plugin's are not", () => {
  const installed = pickInstalled({ plugins: { 'acme-p@mkt': [{ scope: 'user' }], 'acme-q@mkt': [{ scope: 'user' }] } });
  const meta = new Map([['acme-p@mkt', { servers: ['db', 'web'] }], ['acme-q@mkt', { servers: ['other'] }]]);
  const r = projectInventory({ ...picked({ mcpServers: { acme_global: {} }, projects: { [A]: { disabledMcpServers: ['plugin:acme-p:web'] } } }), installed, meta,
    userSettings: pickSettings({ enabledPlugins: { 'acme-q@mkt': false } }) }, { path: A });
  assert.deepEqual(r.servers.map(s => `${s.id}=${s.state}`), ['global:acme_global=on', 'plugin:plugin:acme-p:db=on', 'plugin:plugin:acme-p:web=off']);
});

test('pluginMeta reads server names from .mcp.json and plugin.json (map, path, array), names only, never out of the plugin', async () => {
  const d = join(tmp, 'plugm');
  put(join(d, '.mcp.json'), { mcpServers: { root_srv: { command: 'acme-secret-cmd', env: { T: 'TOK' } } } });
  put(join(d, 'more.json'), { extra_srv: { url: 'https://acme.invalid/?token=TOK' } });
  put(join(tmp, 'outside.json'), { mcpServers: { escaped_srv: {} } });
  put(join(d, '.claude-plugin', 'plugin.json'), { name: 'acme', defaultEnabled: false, mcpServers: [{ inline_srv: { headersHelper: 'echo TOK' } }, './more.json', '../../outside.json'] });
  const m = await pluginMeta(d);
  assert.deepEqual(m, { servers: ['extra_srv', 'inline_srv', 'root_srv'], defaultOn: false });
  assert.ok(!JSON.stringify(m).includes('TOK'));
  put(join(tmp, 'plugm2', '.claude-plugin', 'plugin.json'), { name: 'acme2', mcpServers: { only: {} } });
  assert.deepEqual(await pluginMeta(join(tmp, 'plugm2')), { servers: ['only'], defaultOn: undefined });
  assert.deepEqual(await pluginMeta(join(tmp, 'nope')), { servers: [], defaultOn: undefined });
});

test('a later layer\'s enableAllProjectMcpServers: false overrides an earlier true', () => {
  const r = projectInventory(picked({ projects: { [A]: { hasTrustDialogAccepted: true } } }, { mcpJson: ['acme_a'], userSettings: pickSettings({ enableAllProjectMcpServers: true }), settingsLocal: pickSettings({ enableAllProjectMcpServers: false }) }), { path: A });
  assert.deepEqual(r.servers.map(s => s.state), ['pending']);
});

test('two ~/.claude.json keys for one folder: the forward-slash spelling of the path wins, else the last', () => {
  const fwd = A.replace(/\\/g, '/'), back = A.replace(/\//g, '\\');
  const cj = { projects: { [back]: { disabledMcpServers: [] }, [fwd]: { disabledMcpServers: ['acme_g'] } }, mcpServers: { acme_g: {} } };
  assert.equal(projectInventory(picked(cj), { path: A }).servers[0].state, 'off');
  const cj2 = { projects: { [fwd]: { disabledMcpServers: ['acme_g'] }, [back]: {} }, mcpServers: { acme_g: {} } };
  assert.equal(projectInventory(picked(cj2), { path: A }).servers[0].state, 'off');
  const cj3 = { projects: { [back.toUpperCase()]: {}, [back]: { disabledMcpServers: ['acme_g'] } }, mcpServers: { acme_g: {} } };
  assert.equal(projectInventory(picked(cj3), { path: back.toLowerCase() }).servers[0].state, 'off', 'no exact spelling: the last');
});

test('project paths match ~/.claude.json keys by slash and case', () => {
  const r = projectInventory(picked({ projects: { 'C:\\Dev\\Acme-One': { mcpServers: { acme_local: {} } } } }), { path: 'c:/dev/acme-one' });
  assert.deepEqual(r.servers.map(s => s.id), ['local:acme_local']);
});

test('the orbit lists every server any project sees once, and plugin names come from the id', () => {
  const cj = { mcpServers: { acme_global: {} }, projects: { [A]: { mcpServers: { acme_local: {} } }, [B]: {} } };
  const inv = inventory({ claudeJson: pickClaudeJson(cj), installed: { 'acme-p@mkt': [] }, projects: [{ key: 'x/a', path: A }, { key: 'x/b', path: B }], brings: new Map([['acme-p@mkt', { skills: 1, agents: 0, commands: 0, hooks: true }]]) });
  assert.deepEqual(inv.servers.map(s => s.id), ['global:acme_global', 'local:acme_local']);
  assert.deepEqual(inv.plugins, [{ id: 'acme-p@mkt', name: 'acme-p', brings: { skills: 1, agents: 0, commands: 0, hooks: true } }]);
});

test('parsing drops env and headers, picks names only, and swallows a parse error', () => {
  const o = parseNoSecrets('{"mcpServers":{"s":{"command":"acme-secret-cmd","env":{"T":"TOK"},"headers":{"a":"TOK"},"url":"https://acme.invalid"}}}');
  assert.ok(!JSON.stringify(o).includes('TOK'));
  assert.deepEqual(pickClaudeJson(o).servers, ['s']);
  assert.ok(!JSON.stringify(pickClaudeJson(o)).includes('acme-secret-cmd'));
  assert.equal(parseNoSecrets('{"a": TOK-BROKEN'), null);
  assert.equal(parseNoSecrets(undefined), null);
});

test('jsonReader re-reads only when the size or time changes, or after the ttl', async () => {
  const f = join(tmp, 'cache.json');
  put(f, { mcpServers: { one: {} } });
  let reads = 0, clock = 0;
  const readFile = async (...a) => { reads++; return (await import('node:fs/promises')).readFile(...a); };
  const get = jsonReader(f, { readFile }, 1000, () => clock, pickMcpJson);
  assert.deepEqual(await get(), ['one']); await get(); await get();
  assert.equal(reads, 1);
  clock = 1001; await get();
  assert.equal(reads, 2, 'after the ttl');
  put(f, { mcpServers: { one: {}, two: {} } });
  assert.deepEqual(await get(), ['one', 'two']);
  assert.equal(reads, 3, 'size changed');
  const t = new Date(Date.now() + 60_000); utimesSync(f, t, t);
  await get();
  assert.equal(reads, 4, 'time changed');
  assert.equal(await jsonReader(join(tmp, 'absent.json'))(), null);
});

test('countBrings counts skills, agents, commands and hooks by listing', async () => {
  const d = join(tmp, 'plug');
  put(join(d, 'skills', 's1', 'SKILL.md'), 'x'); put(join(d, 'skills', 's2', 'SKILL.md'), 'x'); put(join(d, 'skills', 'empty', 'README.md'), 'x');
  put(join(d, 'agents', 'a.md'), 'x'); put(join(d, 'agents', 'note.txt'), 'x'); put(join(d, 'commands', 'c1.md'), 'x'); put(join(d, 'commands', 'c2.md'), 'x'); put(join(d, 'commands', 'c3.md'), 'x');
  put(join(d, '.claude-plugin', 'plugin.json'), { name: 'acme', hooks: { PreToolUse: [] } });
  assert.deepEqual(await countBrings(d), { skills: 2, agents: 1, commands: 3, hooks: true });
  put(join(tmp, 'plug2', 'hooks', 'hooks.json'), '{}');
  assert.deepEqual(await countBrings(join(tmp, 'plug2')), { skills: 0, agents: 0, commands: 0, hooks: true });
  assert.deepEqual(await countBrings(join(tmp, 'nope')), { skills: 0, agents: 0, commands: 0, hooks: false });
});

test('readInventory reads a home and projects, caches, and reads nothing of an excluded project', async () => {
  const home = join(tmp, 'home'), P1 = join(tmp, 'dev', 'acme-ok'), P2 = join(tmp, 'dev', 'acme-secret');
  put(join(home, '.claude.json'), { mcpServers: { acme_global: { command: 'acme-secret-cmd-9f3', env: { T: 'TOK' } } }, projects: { [P1]: { hasTrustDialogAccepted: true, enabledMcpjsonServers: ['acme_repo'] } } });
  put(join(home, '.claude', 'settings.json'), { enabledPlugins: { 'acme-p@mkt': true } });
  put(join(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'acme-p@mkt': [{ scope: 'user', installPath: join(tmp, 'plug') }] } });
  for (const P of [P1, P2]) put(join(P, '.mcp.json'), { mcpServers: { acme_repo: { url: 'https://acme.invalid' } } });
  const seen = [];
  const readFile = async (f, ...a) => { seen.push(f); return (await import('node:fs/promises')).readFile(f, ...a); };
  const state = sharedState();
  const exclude = excludePattern('acme-secret');
  const projects = [{ key: 'dev/acme-ok', path: P1 }, { key: 'dev/acme-secret', path: P2 }];
  const inv = await readInventory({ home, projects, exclude }, { readFile }, state);
  assert.deepEqual(names(inv, 'dev/acme-ok'), { acme_global: 'global:on', acme_repo: 'mcpjson:on' });
  assert.deepEqual(inv.plugins[0].brings, { skills: 2, agents: 1, commands: 3, hooks: true });
  assert.deepEqual(inv.projects['dev/acme-ok'].plugins, [{ id: 'acme-p@mkt', on: true, setIn: 'user' }]);
  assert.ok(!seen.some(f => f.includes('acme-secret')), 'no file of the excluded project was read');
  assert.deepEqual(names(inv, 'dev/acme-secret'), { acme_global: 'global:on' });
  const n = seen.length;
  await readInventory({ home, projects, exclude }, { readFile }, state);
  assert.equal(seen.length, n, 'the second answer came from the cache');
  assert.ok(!JSON.stringify(inv).includes('TOK') && !JSON.stringify(inv).includes('acme-secret-cmd') && !JSON.stringify(inv).includes('acme.invalid'));
});

// A fixture home with one user-scope plugin per call; `market` is its marketplace.json entry, `manifest` its plugin.json, `user` the user's enabledPlugins.
let mseq = 0;
async function marketCase({ market, manifest, user, mkt = 'acme-market', where, known }) {
  const home = join(tmp, `mhome${++mseq}`), P = join(tmp, 'dev', `acme-m${mseq}`), plug = join(home, '.claude', 'plugins', 'cache', 'acme-plug');
  const folder = where ?? join(home, '.claude', 'plugins', 'marketplaces', mkt);
  put(join(P, '.mcp.json'), { mcpServers: {} });
  put(join(plug, '.claude-plugin', 'plugin.json'), manifest === undefined ? {} : { defaultEnabled: manifest });
  put(join(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [`acme-plug@${mkt}`]: [{ scope: 'user', installPath: plug }] } });
  if (market !== undefined && mkt.includes('..') === false) put(join(folder, '.claude-plugin', 'marketplace.json'), { name: mkt, plugins: [{ name: 'acme-plug', source: './acme-plug', ...(market === null ? {} : { defaultEnabled: market }) }] });
  if (known) put(join(home, '.claude', 'plugins', 'known_marketplaces.json'), { [mkt]: { source: { source: 'github', repo: 'acme/acme-market' }, installLocation: folder, lastUpdated: 'x' } });
  if (user !== undefined) put(join(home, '.claude', 'settings.json'), { enabledPlugins: { [`acme-plug@${mkt}`]: user } });
  const inv = await readInventory({ home, projects: [{ key: 'k', path: P }], exclude: /(?!)/ }, {}, sharedState());
  return inv.projects.k.plugins;
}
const ID = 'acme-plug@acme-market';

test('a marketplace defaultEnabled: false wins over a plugin.json true; the manifest alone still counts; neither is on', async () => {
  assert.deepEqual(await marketCase({ market: false, manifest: true }), [{ id: ID, on: false, setIn: null }]);
  assert.deepEqual(await marketCase({ manifest: false }), [{ id: ID, on: false, setIn: null }]);
  assert.deepEqual(await marketCase({ market: true, manifest: false }), [{ id: ID, on: true, setIn: null }]);
  assert.deepEqual(await marketCase({ market: null }), [{ id: ID, on: true, setIn: null }]);
  assert.deepEqual(await marketCase({}), [{ id: ID, on: true, setIn: null }]);
});

test('an enabledPlugins entry wins over the marketplace and the manifest', async () => {
  assert.deepEqual(await marketCase({ market: false, manifest: false, user: true }), [{ id: ID, on: true, setIn: 'user' }]);
  assert.deepEqual(await marketCase({ market: true, manifest: true, user: false }), [{ id: ID, on: false, setIn: 'user' }]);
});

test('a marketplace name with .. or a separator is never turned into a folder', async () => {
  for (const mkt of ['', '.', '..', '../outside-market', 'a/b', 'a\\b']) {
    const home = join(tmp, `mhome${++mseq}`), P = join(tmp, 'dev', `acme-m${mseq}`), plug = join(home, 'plug');
    put(join(P, '.mcp.json'), { mcpServers: {} });
    put(join(plug, '.claude-plugin', 'plugin.json'), {});
    // planted at each folder a joined <home>/.claude/plugins/marketplaces/<name> would reach: '' and '.' (marketplaces itself),
    // '..' (plugins), '../outside-market', and 'a/b' (and 'a\\b' on Windows)
    for (const at of [['marketplaces'], [], ['outside-market'], ['marketplaces', 'a', 'b']])
      put(join(home, '.claude', 'plugins', ...at, '.claude-plugin', 'marketplace.json'), { plugins: [{ name: 'acme-plug', defaultEnabled: false }] });
    put(join(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [`acme-plug@${mkt}`]: [{ scope: 'user', installPath: plug }] } });
    const inv = await readInventory({ home, projects: [{ key: 'k', path: P }], exclude: /(?!)/ }, {}, sharedState());
    assert.deepEqual(inv.projects.k.plugins, [{ id: `acme-plug@${mkt}`, on: true, setIn: null }], mkt);
  }
});

test('a marketplace at another place is found through known_marketplaces.json installLocation, and MC_EXCLUDE on it is honoured', async () => {
  const where = join(tmp, 'elsewhere', 'acme-market-copy');
  assert.deepEqual(await marketCase({ market: false, where, known: true }), [{ id: ID, on: false, setIn: null }]);
  assert.deepEqual(await marketCase({ market: false, where }), [{ id: ID, on: true, setIn: null }], 'without the known entry the default folder is used');
  const home = join(tmp, `mhome${++mseq}`), P = join(tmp, 'dev', `acme-m${mseq}`), plug = join(home, 'plug');
  put(join(P, '.mcp.json'), { mcpServers: {} });
  put(join(plug, '.claude-plugin', 'plugin.json'), {});
  put(join(where, '.claude-plugin', 'marketplace.json'), { plugins: [{ name: 'acme-plug', defaultEnabled: false }] });
  put(join(home, '.claude', 'plugins', 'known_marketplaces.json'), { 'acme-market': { installLocation: where, source: { url: 'https://acme.invalid' } }, 'acme-rel': { installLocation: 'relative/dir' } });
  put(join(home, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { [ID]: [{ scope: 'user', installPath: plug }] } });
  const inv = await readInventory({ home, projects: [{ key: 'k', path: P }], exclude: excludePattern('acme-market-copy') }, {}, sharedState());
  assert.deepEqual(inv.projects.k.plugins, [{ id: ID, on: true, setIn: null }], 'an excluded marketplace folder is not read');
  assert.ok(!JSON.stringify(inv).includes('acme.invalid') && !JSON.stringify(inv).includes('elsewhere'));
});

// Claude Code, in a folder it does not trust, lets only user settings approve a .mcp.json server.
const projectApprovals = { mcpJson: ['acme_ok', 'acme_other'], settings: pickSettings({ enabledMcpjsonServers: ['acme_ok'] }), settingsLocal: pickSettings({ enableAllProjectMcpServers: true }) };
const states = r => r.servers.map(s => `${s.name}=${s.state}`);

test('the same project-level approval counts in a trusted folder and not in an untrusted one', () => {
  const entryApproval = { enabledMcpjsonServers: ['acme_ok'] };
  const yes = projectInventory(picked({ projects: { [A]: { hasTrustDialogAccepted: true, ...entryApproval } } }, projectApprovals), { path: A });
  assert.deepEqual([yes.trusted, ...states(yes)], [true, 'acme_ok=on', 'acme_other=on']);
  for (const flag of [{}, { hasTrustDialogAccepted: false }]) {
    const no = projectInventory(picked({ projects: { [A]: { ...flag, ...entryApproval } } }, projectApprovals), { path: A });
    assert.deepEqual([no.trusted, ...states(no)], [false, 'acme_ok=pending', 'acme_other=pending']);
  }
  const none = projectInventory(picked({}, projectApprovals), { path: A });
  assert.deepEqual([none.trusted, none.recorded, ...states(none)], [false, false, 'acme_ok=pending', 'acme_other=pending']);
});

test('each project of one ~/.claude.json matches /mcp: A trusted, B not, the same approvals in both', async () => {
  const home = join(tmp, 'trusthome');
  put(join(home, '.claude.json'), { projects: { [A]: { hasTrustDialogAccepted: true }, [B]: { hasTrustDialogAccepted: false } } });
  for (const P of [A, B]) {
    put(join(P, '.mcp.json'), { mcpServers: { acme_ok: {} } });
    put(join(P, '.claude', 'settings.json'), { enabledMcpjsonServers: ['acme_ok'] });
  }
  const inv = await readInventory({ home, projects: [{ key: 'a', path: A }, { key: 'b', path: B }] }, {}, sharedState());
  assert.deepEqual([inv.projects.a.trusted, names(inv, 'a').acme_ok], [true, 'mcpjson:on']);
  assert.deepEqual([inv.projects.b.trusted, names(inv, 'b').acme_ok], [false, 'mcpjson:pending']);
});

test('in an untrusted folder user settings still approve and reject; the entry\'s own disabled list still applies', () => {
  const mcpJson = ['acme_ok', 'acme_no'], cj = { projects: { [A]: { disabledMcpServers: ['acme_g'] } }, mcpServers: { acme_g: {} } };
  const r = projectInventory(picked(cj, { mcpJson, userSettings: pickSettings({ enabledMcpjsonServers: ['acme_ok', 'acme_no'], disabledMcpjsonServers: ['acme_no'] }) }), { path: A });
  assert.equal(r.trusted, false);
  assert.deepEqual(states(r), ['acme_g=off', 'acme_no=off', 'acme_ok=on']);
  assert.deepEqual(states(projectInventory(picked({}, { mcpJson: ['acme_x'], userSettings: pickSettings({ enableAllProjectMcpServers: true }) }), { path: A })), ['acme_x=on']);
});

// Under a trusted folder Claude Code shows no trust dialog, but a folder without a trusted entry of its own is "not explicitly
// trusted" and its project approvals are gated (/mcp: "Pending approval"), whether it has no entry or one set to false.
test('only the folder\'s own entry trusts it: a trusted folder above, a sibling or a name prefix does not', () => {
  const parent = join(tmp, 'dev'), cj = pickClaudeJson({ projects: { [parent]: { hasTrustDialogAccepted: true }, [B]: { hasTrustDialogAccepted: false } } });
  assert.equal(trustedFolder(cj, parent), true);
  assert.equal(trustedFolder(cj, A), false, 'no entry of its own under a trusted folder');
  assert.equal(trustedFolder(cj, B), false, 'its own entry says false under a trusted folder');
  assert.equal(trustedFolder(cj, join(tmp, 'dev2')), false);
  assert.equal(trustedFolder(null, A), false);
  for (const P of [A, B]) assert.equal(projectInventory({ ...picked({}), claudeJson: cj, mcpJson: ['acme_ok'], settingsLocal: pickSettings({ enabledMcpjsonServers: ['acme_ok'] }) }, { path: P }).servers[0].state, 'pending');
});

test('the pick keeps the trust flag as a boolean only', () => {
  const p = pickClaudeJson({ projects: { [A]: { hasTrustDialogAccepted: true, projectOnboardingSeenCount: 3, lastCost: 1.5 }, [B]: { hasTrustDialogAccepted: 'true' }, 'x': null } });
  assert.deepEqual(p.projects.map(e => e.trusted), [true, false, false]);
  assert.deepEqual(Object.keys(p.projects[0]).sort(), ['all', 'disabled', 'enabled', 'off', 'path', 'servers', 'trusted']);
});
