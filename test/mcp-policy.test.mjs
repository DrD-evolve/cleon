import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';
import { pickClaudeJson, pickSettings, pickInstalled, projectInventory, readSources, readManaged, managedDirFor, readInventory, sharedState } from '../lib/mcp-inventory.mjs';

// Fixtures only: a managed folder per test under the temp folder. Nothing here reads this machine's managed folder or home.
const tmp = mkdtempSync(join(os.tmpdir(), 'cleon-mcppol-'));
process.on('exit', () => rmSync(tmp, { recursive: true, force: true }));
let seq = 0;
const put = (p, o) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, typeof o === 'string' ? o : JSON.stringify(o)); };
// A managed folder: { settings, d: { file: object }, mcp } → what readManaged makes of it.
const managed = async ({ settings, d = {}, mcp } = {}) => {
  const dir = join(tmp, `m${++seq}`);
  mkdirSync(dir, { recursive: true });
  if (settings) put(join(dir, 'managed-settings.json'), settings);
  for (const [f, o] of Object.entries(d)) put(join(dir, 'managed-settings.d', f), o);
  if (mcp) put(join(dir, 'managed-mcp.json'), mcp);
  return readManaged(dir);
};
const A = join(tmp, 'dev', 'acme-one');
const trust = { hasTrustDialogAccepted: true };
const src = (cj, extra = {}) => ({ claudeJson: pickClaudeJson(cj), installed: null, userSettings: null, mcpJson: null, settings: null, settingsLocal: null, managed: null, ...extra });
const rows = r => r.servers.map(s => `${s.source}:${s.name}=${s.state}${s.policy ? `/${s.policy}` : ''}`);
const byName = names => names.map(serverName => ({ serverName }));
const base = { mcpServers: { acme_global: {}, acme_other: {} }, projects: { [A]: { ...trust, mcpServers: { acme_local: {} }, disabledMcpServers: ['claude.ai Acme Docs'] } } };

test('managedDirFor gives the documented folder of each system', () => {
  assert.equal(managedDirFor('win32'), 'C:/Program Files/ClaudeCode');
  assert.equal(managedDirFor('darwin'), '/Library/Application Support/ClaudeCode');
  assert.equal(managedDirFor('linux'), '/etc/claude-code');
});

test('readManaged merges managed-settings.json then the .d files in name order: scalars later wins, lists combine, hidden and non-json files are skipped', async () => {
  const m = await managed({
    settings: { deniedMcpServers: byName(['acme_a']), allowAllClaudeAiMcps: false, allowManagedMcpServersOnly: true, enabledPlugins: { 'acme-p@mkt': true }, managedMcpServers: { acme_m1: {} } },
    d: { '20-b.json': { allowAllClaudeAiMcps: true, deniedMcpServers: [{ serverCommand: ['acme-cmd'] }], managedMcpServers: { acme_m2: {} }, enabledPlugins: { 'acme-p@mkt': false } },
      '10-a.json': { allowAllClaudeAiMcps: false, deniedMcpServers: byName(['acme_b']), allowedMcpServers: byName(['acme_ok']), disabledMcpjsonServers: ['acme_repo'] },
      '.hidden.json': { deniedMcpServers: byName(['acme_hidden']) }, 'notes.txt': 'x' } });
  assert.deepEqual(m.deny, { names: ['acme_a', 'acme_b'], cmd: true, url: false });
  assert.deepEqual(m.allow, { names: ['acme_ok'], cmd: false, url: false });
  assert.equal(m.allowAllCloud, true, 'the later file wins a scalar');
  assert.equal(m.allowOnly, true);
  assert.deepEqual(m.servers.sort(), ['acme_m1', 'acme_m2']);
  assert.deepEqual(m.disabled, ['acme_repo']);
  assert.deepEqual(m.plugins, { 'acme-p@mkt': false });
  assert.equal(m.mcpFile, null, 'no managed-mcp.json: nothing is exclusive');
});

test('managed-mcp.json gives names only, and nothing from any managed file but names and booleans reaches the result', async () => {
  const m = await managed({
    settings: { deniedMcpServers: [{ serverCommand: ['node', '/srv/SECRETCMD', '--token=SECRETARG'] }, { serverUrl: 'https://acme.invalid/SECRETURL' }], managedMcpServers: { acme_x: { command: 'SECRETCMD2', env: { T: 'SECRETENV' } } } },
    mcp: { mcpServers: { acme_y: { type: 'http', url: 'https://acme.invalid/SECRETURL2', headers: { Authorization: 'SECRETHDR' } }, acme_z: { command: 'SECRETCMD3', args: ['SECRETARG2'], env: { K: 'SECRETENV2' } } } } });
  assert.deepEqual(m.mcpFile, ['acme_y', 'acme_z']);
  assert.deepEqual(m.deny, { names: [], cmd: true, url: true });
  assert.ok(!/SECRET/.test(JSON.stringify(m)));
});

test('readManaged and readSources read nothing without a managed folder', async () => {
  assert.equal(await readManaged(undefined), null);
  const seen = [], fs = { stat: async f => { seen.push(String(f)); return null; }, readdir: async f => { seen.push(String(f)); return []; }, readFile: async f => { seen.push(String(f)); throw new Error('no'); } };
  const s = await readSources({ home: join(tmp, 'home'), project: { path: A }, exclude: /(?!)/ }, fs);
  assert.equal(s.managed ?? null, null);
  assert.ok(!seen.some(f => /ClaudeCode|claude-code|managed/i.test(f)), 'no managed path is touched');
  const dir = join(tmp, 'rs');
  put(join(dir, 'managed-mcp.json'), { mcpServers: { acme_corp: {} } });
  assert.deepEqual((await readSources({ home: join(tmp, 'home'), project: { path: A }, exclude: /(?!)/, managedDir: dir })).managed.mcpFile, ['acme_corp']);
});

test('managed-mcp.json is exclusive: only its servers show, as Set by policy rows; the rest and the plugin servers are dropped', async () => {
  const installed = pickInstalled({ plugins: { 'acme-p@mkt': [{ scope: 'user' }] } });
  const meta = new Map([['acme-p@mkt', { servers: ['web'] }]]);
  const m = await managed({ mcp: { mcpServers: { acme_corp: { command: 'acme-cmd' } } } });
  const r = projectInventory(src(base, { mcpJson: ['acme_repo'], installed, meta, managed: m }), { path: A });
  assert.deepEqual(rows(r), ['managed:acme_corp=on/managed']);
  assert.equal(r.servers[0].id, 'managed:acme_corp');
  assert.deepEqual(r.plugins.map(p => p.id), ['acme-p@mkt'], 'the plugin itself stays; only its servers are dropped');
  const keep = await managed({ settings: { allowAllClaudeAiMcps: true }, mcp: { mcpServers: { acme_corp: {} } } });
  assert.deepEqual(rows(projectInventory(src(base, { managed: keep }), { path: A })), ['managed:acme_corp=on/managed', 'cloud:claude.ai Acme Docs=off']);
});

test('managedMcpServers alone adds Set by policy rows without making anything exclusive', async () => {
  const m = await managed({ settings: { managedMcpServers: { acme_corp: {} } } });
  assert.deepEqual(rows(projectInventory(src(base, { managed: m }), { path: A })),
    ['managed:acme_corp=on/managed', 'global:acme_global=on', 'global:acme_other=on', 'local:acme_local=on', 'cloud:claude.ai Acme Docs=off']);
});

test('a denied server is hidden, whichever settings layer denies it (managed, user, project or local, as claude mcp list does), and deny beats the allowlist and a managed row', async () => {
  const m = await managed({ settings: { deniedMcpServers: byName(['acme_global', 'acme_corp']), allowedMcpServers: byName(['acme_global', 'acme_other', 'acme_local']), managedMcpServers: { acme_corp: {} } } });
  assert.deepEqual(rows(projectInventory(src(base, { managed: m }), { path: A })), ['global:acme_other=on', 'local:acme_local=on']);
  const user = projectInventory(src(base, { userSettings: pickSettings({ deniedMcpServers: byName(['acme_other']) }) }), { path: A });
  assert.deepEqual(rows(user).filter(x => x.includes('acme_other')), []);
  for (const layer of ['settings', 'settingsLocal']) {
    const project = projectInventory(src(base, { [layer]: pickSettings({ deniedMcpServers: byName(['acme_other']) }) }), { path: A });
    assert.ok(!rows(project).some(x => x.includes('acme_other')), `a deny list in ${layer} counts`);
  }
  const cold = { ...base, projects: { [A]: { mcpServers: { acme_local: {} } } } }; // not trusted: claude mcp list still applies it
  assert.ok(!rows(projectInventory(src(cold, { settings: pickSettings({ deniedMcpServers: byName(['acme_other']) }) }), { path: A })).some(x => x.includes('acme_other')));
});

test('a denied claude.ai connector is hidden by its display name', async () => {
  const m = await managed({ settings: { deniedMcpServers: byName(['claude.ai Acme Docs']) } });
  assert.ok(!rows(projectInventory(src(base, { managed: m }), { path: A })).some(x => x.startsWith('cloud:')));
  assert.ok(rows(projectInventory(src(base), { path: A })).includes('cloud:claude.ai Acme Docs=off'));
});

test('an allowlist hides the servers it leaves out (connectors too, their names have a space), and [] allows nothing', async () => {
  const m = await managed({ settings: { allowedMcpServers: byName(['acme_other']), managedMcpServers: { acme_corp: {} } } });
  assert.deepEqual(rows(projectInventory(src(base, { managed: m }), { path: A })), ['managed:acme_corp=on/managed', 'global:acme_other=on'], 'a managed row skips the allowlist');
  const none = await managed({ settings: { allowedMcpServers: [] } });
  assert.deepEqual(rows(projectInventory(src(base, { managed: none }), { path: A })), []);
  assert.equal(projectInventory(src(base, { managed: await managed({ settings: {} }) }), { path: A }).servers.length, 4, 'no list: no limit');
});

test('allowlist layers: user and project count (trusted folder or not, as claude mcp list does), and allowManagedMcpServersOnly leaves only the managed one', async () => {
  const user = pickSettings({ allowedMcpServers: byName(['acme_global']) }), shared = pickSettings({ allowedMcpServers: byName(['acme_other']) });
  assert.deepEqual(rows(projectInventory(src(base, { userSettings: user, settings: shared }), { path: A })), ['global:acme_global=on', 'global:acme_other=on'], 'lists combine');
  const cold = { ...base, projects: { [A]: { mcpServers: { acme_local: {} } } } }; // not trusted
  assert.deepEqual(rows(projectInventory(src(cold, { userSettings: user, settings: shared }), { path: A })), ['global:acme_global=on', 'global:acme_other=on'], 'an untrusted folder\'s list counts too');
  const only = await managed({ settings: { allowManagedMcpServersOnly: true, allowedMcpServers: byName(['acme_local']) } });
  assert.deepEqual(rows(projectInventory(src(base, { userSettings: user, settings: shared, managed: only }), { path: A })), ['local:acme_local=on']);
});

test('an entry by command or url cannot be checked by name: the row stays and says the policy may block it', async () => {
  const allow = await managed({ settings: { allowedMcpServers: [{ serverName: 'acme_other' }, { serverCommand: ['acme-cmd'] }] } });
  assert.deepEqual(rows(projectInventory(src(base, { managed: allow }), { path: A })),
    ['global:acme_global=on/unknown', 'global:acme_other=on/unknown', 'local:acme_local=on/unknown'], 'a connector is remote: a command entry cannot allow it, nor can a name');
  const deny = await managed({ settings: { deniedMcpServers: [{ serverName: 'acme_global' }, { serverUrl: 'https://acme.invalid/*' }] } });
  assert.deepEqual(rows(projectInventory(src(base, { managed: deny }), { path: A })), ['global:acme_other=on/unknown', 'local:acme_local=on/unknown', 'cloud:claude.ai Acme Docs=off/unknown']);
});

test('a plugin server under an allow or deny list is marked, not guessed', async () => {
  const installed = pickInstalled({ plugins: { 'acme-p@mkt': [{ scope: 'user' }] } }), meta = new Map([['acme-p@mkt', { servers: ['web'] }]]);
  const none = projectInventory(src({}, { installed, meta }), { path: A });
  assert.deepEqual(rows(none), ['plugin:plugin:acme-p:web=on']);
  const m = await managed({ settings: { deniedMcpServers: byName(['acme_x']) } });
  assert.deepEqual(rows(projectInventory(src({}, { installed, meta, managed: m }), { path: A })), ['plugin:plugin:acme-p:web=on/unknown']);
});

test('a server in managed disabledMcpjsonServers is forced off; managed approvals count in an untrusted folder', async () => {
  const m = await managed({ settings: { disabledMcpjsonServers: ['acme_no'], enabledMcpjsonServers: ['acme_yes'] } });
  const cold = { projects: { [A]: {} } };
  const r = projectInventory(src(cold, { mcpJson: ['acme_no', 'acme_yes', 'acme_new'], managed: m, settings: pickSettings({ enabledMcpjsonServers: ['acme_no', 'acme_new'] }) }), { path: A });
  assert.equal(r.trusted, false);
  assert.deepEqual(rows(r), ['mcpjson:acme_new=pending', 'mcpjson:acme_no=off/forced', 'mcpjson:acme_yes=on']);
  const all = await managed({ settings: { enableAllProjectMcpServers: true } });
  assert.deepEqual(rows(projectInventory(src(cold, { mcpJson: ['acme_new'], managed: all }), { path: A })), ['mcpjson:acme_new=on']);
});

test('a plugin set in managed enabledPlugins wins over every layer, and its row says so', async () => {
  const installed = pickInstalled({ plugins: { 'acme-p@mkt': [{ scope: 'user' }] } }), meta = new Map([['acme-p@mkt', { servers: ['web'] }]]);
  const m = await managed({ settings: { enabledPlugins: { 'acme-p@mkt': false } } });
  const r = projectInventory(src({}, { installed, meta, managed: m, settingsLocal: pickSettings({ enabledPlugins: { 'acme-p@mkt': true } }) }), { path: A });
  assert.deepEqual(r.plugins, [{ id: 'acme-p@mkt', on: false, setIn: 'managed', policy: true }]);
  assert.deepEqual(r.servers, [], 'a plugin managed off brings no servers');
});

test('policy: false is the inventory as it was before the policy step', async () => {
  const m = await managed({ mcp: { mcpServers: { acme_corp: {} } } });
  const r = projectInventory(src(base, { managed: m }), { path: A }, { policy: false });
  assert.deepEqual(rows(r), ['global:acme_global=on', 'global:acme_other=on', 'local:acme_local=on', 'cloud:claude.ai Acme Docs=off']);
});

test('readInventory applies the managed folder to every project, and with none given the rows are as they were', async () => {
  const home = join(tmp, 'home-ri'), dir = join(tmp, 'ri');
  put(join(home, '.claude.json'), { mcpServers: { acme_global: {} }, projects: { [A]: { ...trust } } });
  put(join(dir, 'managed-settings.json'), { deniedMcpServers: [{ serverName: 'acme_global' }], managedMcpServers: { acme_corp: {} } });
  const args = { home, projects: [{ key: 'tools/acme-one', path: A }], exclude: /(?!)/ };
  const on = await readInventory({ ...args, managedDir: dir }, {}, sharedState());
  assert.deepEqual(on.projects['tools/acme-one'].servers.map(s => s.id), ['managed:acme_corp']);
  assert.deepEqual(on.servers.map(s => s.id), ['managed:acme_corp']);
  const off = await readInventory(args, {}, sharedState());
  assert.deepEqual(off.projects['tools/acme-one'].servers.map(s => s.id), ['global:acme_global']);
});

test('a name on an allowlist that also has command or url entries is not proof: the row is unknown, a clean list still passes it, a managed row stays managed', async () => {
  const mixed = await managed({ settings: { allowedMcpServers: [{ serverName: 'acme_other' }, { serverUrl: 'https://acme.invalid/*' }], managedMcpServers: { acme_corp: {} } } });
  assert.deepEqual(rows(projectInventory(src(base, { managed: mixed }), { path: A })),
    ['managed:acme_corp=on/managed', 'global:acme_global=on/unknown', 'global:acme_other=on/unknown', 'local:acme_local=on/unknown', 'cloud:claude.ai Acme Docs=off/unknown']);
  const clean = await managed({ settings: { allowedMcpServers: byName(['acme_other']) } });
  assert.deepEqual(rows(projectInventory(src(base, { managed: clean }), { path: A })), ['global:acme_other=on']);
});

test('a claude.ai connector is remote: command entries leave it decided by name, url entries leave it unknown', async () => {
  const cmdDeny = await managed({ settings: { deniedMcpServers: [{ serverCommand: ['acme-cmd'] }] } });
  assert.deepEqual(rows(projectInventory(src(base, { managed: cmdDeny }), { path: A })),
    ['global:acme_global=on/unknown', 'global:acme_other=on/unknown', 'local:acme_local=on/unknown', 'cloud:claude.ai Acme Docs=off']);
  const urlAllow = await managed({ settings: { allowedMcpServers: [{ serverName: 'acme_other' }, { serverUrl: 'https://acme.invalid/*' }] } });
  assert.ok(rows(projectInventory(src(base, { managed: urlAllow }), { path: A })).includes('cloud:claude.ai Acme Docs=off/unknown'));
});
