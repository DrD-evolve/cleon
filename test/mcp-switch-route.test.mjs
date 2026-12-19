import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';

// An acme-* tree and home of its own, set before the server's modules read their settings (see mcp-route.test.mjs), so
// nothing here reads or writes this machine's ~/.claude.json.
const tmp = mkdtempSync(join(os.tmpdir(), 'cleon-mcpsw-'));
const root = join(tmp, 'dev'), proj = join(root, 'tools', 'acme-app'), bare = join(root, 'tools', 'acme-bare'), hidden = join(root, 'tools', 'acme-secret'), tru = join(root, 'tools', 'acme-tru');
const put = (p, o) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, typeof o === 'string' ? o : JSON.stringify(o)); };
const fwd = p => p.replace(/\\/g, '/');
for (const p of [proj, bare, hidden, tru]) put(join(p, 'README.md'), '# acme');
put(join(hidden, '.mcp.json'), { mcpServers: { acme_hidden_server: {} } });
for (const p of [proj, bare, tru]) put(join(p, '.mcp.json'), { mcpServers: { acme_repo: { command: 'acme-cmd' } } });
const CJ = join(tmp, '.claude.json');
const cj0 = `{\n  "mcpServers": {\n    "acme_global": { "command": "acme-cmd" }\n  },\n  "projects": {\n    ${JSON.stringify(fwd(tru))}: {\n      "hasTrustDialogAccepted": true\n    },\n    ${JSON.stringify(fwd(proj))}: {\n      "hasTrustDialogAccepted": true,\n      "mcpServers": {}\n    }\n  }\n}\n`;
put(CJ, cj0);

Object.assign(process.env, {
  MC_ROOT: root, MC_CATEGORIES: 'tools', MC_MANAGED_DIR: join(tmp, 'managed'), MC_EXCLUDE: 'acme-secret', USERPROFILE: tmp, HOME: tmp,
  MC_VAULT: join(tmp, 'vault'), MC_KNOWLEDGE_FOLDERS: 'docs=docs;comms=communications;outputs=outputs',
  MC_KNOWLEDGE_MATCH: '0', MC_HEADLESS: '1', MC_TODAY: '0', MC_SCAN: '0', MC_PROJECT_LIST: join(tmp, 'projects.json'),
});
mkdirSync(join(tmp, 'vault'));
const { server } = await import('../server.mjs');

let BASE, HOST;
before(() => new Promise(r => server.listen(0, '127.0.0.1', () => { HOST = `127.0.0.1:${server.address().port}`; BASE = `http://${HOST}`; r(); })));
after(() => { server.close(); rmSync(tmp, { recursive: true, force: true }); });

const post = (body, headers = {}) => fetch(`${BASE}/api/mcp/switch`, { method: 'POST', headers: { 'content-type': 'application/json', origin: BASE, ...headers }, body: JSON.stringify(body) });
const rowsOf = async key => Object.fromEntries((await (await fetch(`${BASE}/api/mcp`)).json()).projects[key].servers.map(s => [s.id, s.state]));

test('another origin, no origin and a non-JSON body are refused before anything is read', async () => {
  const body = { project: 'tools/acme-app', kind: 'server', id: 'global:acme_global', on: false };
  assert.equal((await post(body, { origin: 'http://evil.example' })).status, 403);
  assert.equal((await post(body, { origin: 'null' })).status, 403);
  assert.equal((await fetch(`${BASE}/api/mcp/switch`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, 403);
  assert.equal((await post(body, { 'content-type': 'text/plain' })).status, 403);
  assert.equal((await fetch(`${BASE}/api/mcp/switch`, { headers: { origin: BASE } })).status, 403, 'a GET is not an action');
  assert.equal(readFileSync(CJ, 'utf8'), cj0);
});

test('a path in the body is not taken, and an unknown, an excluded or a missing project is refused', async () => {
  const mk = project => ({ project, kind: 'server', id: 'global:acme_global', on: false });
  for (const p of [proj, fwd(proj), 'tools/acme-nope', 'tools/acme-secret', '../tools/acme-app', undefined, 7]) {
    const r = await post(mk(p));
    assert.equal(r.status, 404, String(p));
    assert.equal((await r.json()).ok, false);
  }
  const r = await post({ ...mk('tools/acme-bare'), path: proj, cwd: proj, home: tmp });
  assert.equal(r.status, 409, 'the key decides the project; this one has no entry');
  assert.equal(readFileSync(CJ, 'utf8'), cj0);
  assert.equal(existsSync(join(proj, '.claude')), false);
});

test('a server is switched off and on for one project, and the answer is that project\'s fresh inventory', async () => {
  const off = await post({ project: 'tools/acme-app', kind: 'server', id: 'global:acme_global', on: false });
  assert.equal(off.status, 200);
  const body = await off.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.project.servers.map(s => `${s.id}=${s.state}`), ['global:acme_global=off', 'mcpjson:acme_repo=pending']);
  assert.equal(body.project.recorded, true);
  assert.equal((await rowsOf('tools/acme-app'))['global:acme_global'], 'off');
  assert.equal(JSON.parse(readFileSync(CJ, 'utf8')).projects[fwd(proj)].disabledMcpServers[0], 'acme_global');
  assert.ok((await rowsOf('tools/acme-bare'))['global:acme_global'] === 'on', 'another project is not changed');
  assert.equal((await (await post({ project: 'tools/acme-app', kind: 'server', id: 'global:acme_global', on: true })).json()).project.servers[0].state, 'on');
  assert.equal(readFileSync(CJ, 'utf8'), cj0, 'back to the same bytes');
});

test('a .mcp.json server is approved by its switch, and an unknown id or a bad body is refused', async () => {
  const on = await post({ project: 'tools/acme-tru', kind: 'server', id: 'mcpjson:acme_repo', on: true });
  assert.equal(on.status, 200);
  assert.equal((await on.json()).project.servers[0].state, 'on');
  assert.deepEqual(JSON.parse(readFileSync(join(tru, '.claude', 'settings.local.json'), 'utf8')), { enabledMcpjsonServers: ['acme_repo'] });
  assert.equal((await post({ project: 'tools/acme-tru', kind: 'server', id: 'global:acme_nope', on: false })).status, 404);
  assert.equal((await post({ project: 'tools/acme-tru', kind: 'server', id: 'mcpjson:acme_repo', on: 'off' })).status, 400);
  const r = await post({ project: 'tools/acme-tru', kind: 'plugin', id: 'acme-nope@mkt', on: false });
  assert.deepEqual([r.status, (await r.json()).reason], [404, "Not one of this project's plugins"]);
});

test('no command, argument, url, env or header of a .mcp.json server is in /api/mcp or in a switch answer', async () => {
  const secrets = ['acme-secret-cmd-9f3', 'acme-secret-arg-77', 'https://acme-mcp.example.invalid/v1', 'acme-tok-0123456789abcdef', 'ACME_TOKEN', 'acme-hdr-value'];
  put(join(tru, '.mcp.json'), { mcpServers: { acme_repo: { command: secrets[0], args: [secrets[1]], url: secrets[2], env: { ACME_TOKEN: secrets[3] }, headers: { authorization: secrets[5] } } } });
  const get = await (await fetch(`${BASE}/api/mcp`)).text();
  const off = await (await post({ project: 'tools/acme-tru', kind: 'server', id: 'mcpjson:acme_repo', on: false })).text();
  const on = await (await post({ project: 'tools/acme-tru', kind: 'server', id: 'mcpjson:acme_repo', on: true })).text();
  assert.ok(get.includes('acme_repo') && JSON.parse(off).ok && JSON.parse(on).ok);
  for (const s of secrets) for (const text of [get, off, on]) assert.ok(!text.includes(s), s);
});
