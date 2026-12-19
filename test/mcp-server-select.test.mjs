import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import { mcpUsers, mcpCountsText, kpMcpOf } from '../public/knowledge-panel.mjs';

const panel = await readFile(new URL('../public/project-panel.mjs', import.meta.url), 'utf8');
const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

// project-panel.mjs imports the page's absolute modules; a copy with those pointed at files (and the palette stubbed) runs here.
function loadPanel() {
  const src = panel.replace(/import \{ KM_SRC[^\n]*\n/, 'const KM_SRC = {}, KM_HOW = {}, PMAP_STATE = {}, pmapState = () => {};\n')
    .replace("'/knowledge-panel.mjs'", JSON.stringify(new URL('../public/knowledge-panel.mjs', import.meta.url).href));
  const dir = mkdtempSync(join(os.tmpdir(), 'cleon-srvsel-')), file = join(dir, 'panel.mjs');
  writeFileSync(file, src);
  return import(pathToFileURL(file).href).finally(() => rmSync(dir, { recursive: true, force: true }));
}
const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const pal = { ok: '#0f0', muted2: '#888', working: '#fa0' };
const { kpServerHtml, kpMcpHtml } = await loadPanel();
const srv = { id: 'global:acme', name: 'acme', source: 'global' };
const row = (id, state) => ({ servers: [{ id, name: id.split(':')[1], source: id.split(':')[0], ...(id.startsWith('mcpjson:') ? { approval: true } : {}), state }], plugins: [], recorded: true });
const all = { servers: [srv], plugins: [], projects: { 'tools/acme-b': row('global:acme', 'off'), 'tools/acme-a': row('global:acme', 'on'), 'tools/acme-c': row('global:other', 'on'), 'tools/acme-d': { ...row('global:acme', 'on'), recorded: false } } };

test('mcpUsers lists every project that has the server by key, and counts how many have it on', () => {
  const u = mcpUsers(all, 'global:acme');
  assert.deepEqual(u.rows.map(r => r.key), ['tools/acme-a', 'tools/acme-b', 'tools/acme-d']);
  assert.deepEqual([u.n, u.on], [3, 2]);
  assert.equal(u.rows[2].recorded, false);
  assert.deepEqual(mcpUsers(null, 'global:acme'), { rows: [], n: 0, on: 0 });
  assert.deepEqual(mcpUsers({ failed: true }, 'global:acme'), { rows: [], n: 0, on: 0 });
  assert.deepEqual(mcpUsers(all, 'global:nobody'), { rows: [], n: 0, on: 0 });
});

test('mcpCountsText says project once for one', () => {
  assert.equal(mcpCountsText({ n: 3, on: 2 }), 'used by 3 projects · on in 2');
  assert.equal(mcpCountsText({ n: 1, on: 0 }), 'used by 1 project · on in 0');
  assert.equal(mcpCountsText({ n: 0, on: 0 }), 'used by 0 projects · on in 0');
});

test('the server panel has a row and a switch per project, the approval sentence for a pending one, and the reason for a disabled one', () => {
  const names = new Map([['tools/acme-a', 'Acme <A>']]);
  const html = kpServerHtml({ esc, pal }, srv, mcpUsers(all, srv.id), names);
  assert.equal(html.match(/data-server="global:acme" data-project="/g).length, 3);
  assert.ok(html.includes('data-project="tools/acme-a" data-state="on"') && html.includes('data-project="tools/acme-b" data-state="off"'));
  assert.equal(html.match(/aria-checked="true"/g).length, 2, 'on in a and d');
  assert.ok(html.includes('aria-label="acme, Acme &lt;A&gt;"') && !html.includes('<A>'), 'names are escaped');
  assert.ok(html.includes('aria-label="acme, tools/acme-b"'), 'a project with no name falls back to its key');
  assert.ok(html.includes('MCP server · All projects') && html.includes('used by 3 projects · on in 2'));
  assert.ok(html.includes('data-srvback') && html.includes('Choose again to put the map back'));
  assert.equal(html.match(/<button[^>]*disabled/g).length, 1, 'only the unrecorded row');
  assert.ok(/<span class="kp-why">Claude has no record of this folder yet; start Claude there once<\/span>/.test(html));
  assert.ok(html.includes('A switch changes this project only.'));
  const pend = { id: 'mcpjson:acme_repo', name: 'acme_repo', source: 'mcpjson' };
  const p = kpServerHtml({ esc, pal }, pend, mcpUsers({ projects: { 'tools/acme-a': row('mcpjson:acme_repo', 'pending') } }, pend.id), new Map());
  assert.ok(p.includes("Approving lets Claude start acme_repo from this repo's .mcp.json when a session starts here."));
  assert.ok(!/disabled/.test(p) && p.includes('aria-checked="false"'));
  assert.ok(kpServerHtml({ esc, pal }, srv, mcpUsers(all, 'global:nobody'), names).includes('No project gets it now.'));
});

test('the project group draws the same switch markup as before (this project)', () => {
  const html = kpMcpHtml({ esc, kp: { open: new Set() }, pal, mcp: kpMcpOf(all, 'tools/acme-a') });
  assert.ok(html.includes('aria-label="acme, this project"') && html.includes('Turn acme off for this project'));
});

test('the page: an orbit click toggles the server, Esc undoes it first, and its switch goes through kpSwitch only', () => {
  assert.match(app, /if \(h\.type === 'mcp' && !h\.sat\) \{ if \(kp\.server === h\.id\) kpServerBack\(\); else kpServerSelect\(h\.id\); return; \}/);
  assert.match(app, /function kpBack\(\) \{\r?\n  if \(kpServerBack\(\)\) return true;/);
  assert.match(app, /d\.sw !== undefined && kp\.server\) \{ const key = b\.closest\('\[data-project\]'\)\?\.dataset\.project; if \(key\) kpSwitch\(b, key\); \}/);
  assert.equal(app.match(/\/api\/mcp\/switch/g), null, 'app.js has no write path of its own');
  assert.equal(app.match(/mcpSwitch\(/g).length, 1, 'one caller: kmMcpSwitch');
});

// The same bytes from both switches, on a temp home (see mcp-switch-route.test.mjs).
const tmp = mkdtempSync(join(os.tmpdir(), 'cleon-srvsw-'));
const root = join(tmp, 'dev'), proj = join(root, 'tools', 'acme-app');
const put = (p, o) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, typeof o === 'string' ? o : JSON.stringify(o)); };
const fwd = p => p.replace(/\\/g, '/');
put(join(proj, 'README.md'), '# acme');
put(join(proj, '.mcp.json'), { mcpServers: { acme_repo: { command: 'acme-cmd' } } });
put(join(root, 'tools', 'acme-two', 'README.md'), '# acme');
const CJ = join(tmp, '.claude.json');
put(CJ, `{\n  "mcpServers": {\n    "acme_global": { "command": "acme-cmd" }\n  },\n  "projects": {\n    ${JSON.stringify(fwd(proj))}: {\n      "hasTrustDialogAccepted": true,\n      "mcpServers": {}\n    }\n  }\n}\n`);
Object.assign(process.env, {
  MC_ROOT: root, MC_CATEGORIES: 'tools', USERPROFILE: tmp, HOME: tmp, MC_VAULT: join(tmp, 'vault'), MC_MANAGED_DIR: join(tmp, 'managed'),
  MC_KNOWLEDGE_FOLDERS: 'docs=docs;comms=communications;outputs=outputs', MC_KNOWLEDGE_MATCH: '0', MC_HEADLESS: '1', MC_TODAY: '0', MC_SCAN: '0',
  MC_PROJECT_LIST: join(tmp, 'projects.json'),
});
mkdirSync(join(tmp, 'vault'));
const { server } = await import('../server.mjs');
let BASE;
before(() => new Promise(r => server.listen(0, '127.0.0.1', () => { BASE = `http://127.0.0.1:${server.address().port}`; r(); })));
after(() => { server.close(); rmSync(tmp, { recursive: true, force: true }); });

const key = 'tools/acme-app';
const getAll = async () => (await fetch(`${BASE}/api/mcp`)).json();
const post = a => fetch(`${BASE}/api/mcp/switch`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE }, body: JSON.stringify({ kind: 'server', ...a }) }).then(r => r.json());
// What a click sends, from the markup: the row's ids and the other state than the switch shows (as mcpSwitchOf reads it). The
// server list's row names its project (data-project, as the page reads it); the project group's is the panel's project.
const unesc = s => s.replace(/&(lt|gt|quot|#39|amp);/g, (_, e) => ({ lt: '<', gt: '>', quot: '"', '#39': "'", amp: '&' }[e]));
const argsOf = (html, id, project) => {
  const rows = [...html.matchAll(new RegExp(`<div class="kp-mcp" data-server="${id}"(?: data-project="([^"]*)")?[^>]*>[\\s\\S]*?aria-checked="(true|false)"`, 'g'))];
  const row = project ? rows.find(r => unesc(r[1] ?? '') === project) : rows[0];
  assert.ok(row, id);
  return { id, project: project ? unesc(row[1]) : key, on: row[2] !== 'true' };
};
const fromServerList = async (id, project) => {
  const a = await getAll(), srvRow = a.servers.find(s => s.id === id);
  return argsOf(kpServerHtml({ esc, pal }, srvRow, mcpUsers(a, id), new Map()), id, project);
};
const fromProjectGroup = async id => {
  const a = await getAll();
  return argsOf(kpMcpHtml({ esc, kp: { open: new Set(['mcp']) }, pal, mcp: kpMcpOf(a, key) }), id);
};

test('the server list and the project group switch a recorded server to the same bytes', async () => {
  const before0 = readFileSync(CJ, 'utf8');
  assert.equal(mcpUsers(await getAll(), 'global:acme_global').n, 2, 'two rows: the click must take its own row\'s project');
  assert.equal((await post(await fromServerList('global:acme_global', key))).ok, true);
  const viaServer = readFileSync(CJ, 'utf8');
  assert.notEqual(viaServer, before0);
  assert.equal((await post(await fromServerList('global:acme_global', key))).ok, true);
  assert.equal(readFileSync(CJ, 'utf8'), before0, 'the opposite click puts the bytes back');
  assert.equal((await post(await fromProjectGroup('global:acme_global'))).ok, true);
  assert.equal(readFileSync(CJ, 'utf8'), viaServer);
});

test('the server list and the project group approve a .mcp.json server to the same bytes', async () => {
  const f = join(proj, '.claude', 'settings.local.json');
  assert.equal((await post(await fromServerList('mcpjson:acme_repo', key))).ok, true);
  const viaServer = readFileSync(f, 'utf8');
  assert.equal((await post(await fromServerList('mcpjson:acme_repo', key))).ok, true);
  const off = readFileSync(f, 'utf8');
  assert.notEqual(off, viaServer);
  assert.equal((await post(await fromProjectGroup('mcpjson:acme_repo'))).ok, true);
  assert.equal(readFileSync(f, 'utf8'), viaServer);
});

test('an untrusted project shows the Not trusted line and a disabled .mcp.json switch with the reason, not the approve sentence', () => {
  const mj = { servers: [{ id: 'mcpjson:acme_repo', name: 'acme_repo', source: 'mcpjson', approval: true, state: 'pending' }], plugins: [], recorded: true };
  const draw = trusted => kpMcpHtml({ esc, kp: { open: new Set() }, pal, mcp: kpMcpOf({ plugins: [], projects: { 'tools/acme-a': { ...mj, trusted } } }, 'tools/acme-a') });
  const no = draw(false), yes = draw(true);
  assert.ok(/<p class="kp-note" data-mcpg="trust">Not trusted: Claude Code hasn't been trusted in this folder/.test(no));
  assert.ok(/<button[^>]*data-sw[^>]*disabled/.test(no) && no.includes('This folder is not trusted: Claude Code ignores'));
  assert.ok(!no.includes('Approving lets'), 'it cannot approve here');
  assert.ok(!yes.includes('Not trusted') && !/disabled/.test(yes) && yes.includes('Approving lets Claude start acme_repo'));
  assert.ok(no.indexOf('data-mcpg="trust"') < no.indexOf('data-mcpg="note"'), 'the line comes before the switch note');
  const bare = kpMcpHtml({ esc, kp: { open: new Set() }, pal, mcp: kpMcpOf({ plugins: [], projects: { 'tools/acme-a': { servers: [{ id: 'global:acme_g', name: 'acme_g', source: 'global', state: 'on' }], plugins: [], recorded: true, trusted: false } } }, 'tools/acme-a') });
  assert.ok(!bare.includes('Not trusted'), 'no line where there is no .mcp.json server');
});

test('the server panel disables only the untrusted project\'s .mcp.json switch', () => {
  const pend = { id: 'mcpjson:acme_repo', name: 'acme_repo', source: 'mcpjson' };
  const r = trusted => ({ ...row('mcpjson:acme_repo', 'pending'), trusted });
  const users = mcpUsers({ projects: { 'tools/acme-a': r(true), 'tools/acme-b': r(false), 'tools/acme-c': row('mcpjson:acme_repo', 'on') } }, pend.id);
  assert.deepEqual(users.rows.map(x => x.trusted), [true, false, true]);
  const html = kpServerHtml({ esc, pal }, pend, users, new Map());
  assert.equal(html.match(/<button[^>]*disabled/g).length, 1);
  const b = html.slice(html.indexOf('data-project="tools/acme-b"'), html.indexOf('data-project="tools/acme-c"'));
  assert.ok(b.includes('disabled') && b.includes('This folder is not trusted') && !b.includes('Approving lets'));
  assert.ok(html.slice(html.indexOf('data-project="tools/acme-a"'), html.indexOf('data-project="tools/acme-b"')).includes('Approving lets'));
});
