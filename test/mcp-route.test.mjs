import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import os from 'node:os';

// An acme-* tree and home of its own, set before the server's modules read their settings (an existing env var wins over
// .env, and static imports would load first), so nothing here reads this machine's files.
const tmp = mkdtempSync(join(os.tmpdir(), 'cleon-mcp-'));
const root = join(tmp, 'dev'), proj = join(root, 'tools', 'acme-app'), hidden = join(root, 'tools', 'acme-secret');
const put = (p, o) => { mkdirSync(join(p, '..'), { recursive: true }); writeFileSync(p, typeof o === 'string' ? o : JSON.stringify(o)); };
const TOKEN = 'acme-tok-0123456789abcdef', CMD = 'acme-secret-cmd-9f3', URL_ = 'https://acme-mcp.example.invalid/v1', ARG = 'acme-secret-arg-77';
const secrets = { command: CMD, args: [ARG, '--token', TOKEN], url: URL_, env: { ACME_TOKEN: TOKEN }, headers: { authorization: TOKEN } };
put(join(proj, 'README.md'), '# acme app');
put(join(hidden, 'README.md'), 'kept out by MC_EXCLUDE');
put(join(hidden, '.mcp.json'), { mcpServers: { acme_hidden_server: secrets } });
put(join(proj, '.mcp.json'), { mcpServers: { acme_repo: secrets, acme_unasked: secrets } });
put(join(proj, '.claude', 'settings.local.json'), { enabledMcpjsonServers: ['acme_repo'], enabledPlugins: { 'acme-plug@acme-market': true } });
put(join(tmp, '.claude.json'), { mcpServers: { acme_global: secrets }, projects: { [proj]: { hasTrustDialogAccepted: true, mcpServers: { acme_local: secrets }, disabledMcpServers: ['claude.ai Acme Docs'] } } });
const plug = join(tmp, '.claude', 'plugins', 'cache', 'acme-plug');
put(join(plug, 'skills', 'acme-skill', 'SKILL.md'), `token ${TOKEN}`);
put(join(plug, 'agents', 'acme-agent.md'), 'x');
put(join(tmp, '.claude', 'plugins', 'installed_plugins.json'), { version: 2, plugins: { 'acme-plug@acme-market': [{ scope: 'user', installPath: plug, version: '1.0.0' }] } });
// Session transcripts under the scratch home: one offering tools, one from an excluded folder (cwd and file path), which must contribute nothing.
const rec = (at, cwd, names, desc = {}) => `${JSON.stringify({ type: 'attachment', timestamp: at, cwd, attachment: { type: 'deferred_tools_delta', addedNames: names,
  surfacedDefinitions: Object.entries(desc).map(([name, description]) => ({ name, definition: { name, description, input_schema: { secret: TOKEN } } })) } })}\n`;
put(join(tmp, '.claude', 'projects', 'acme-app', 'x.jsonl'), rec('2026-12-03T10:00:00.000Z', proj, ['mcp__acme_global__get_thing', 'mcp__acme_global__create_thing', 'mcp__claude_ai_Acme_Docs__read_doc', 'CronCreate'], { mcp__acme_global__get_thing: 'Gets a thing' }));
put(join(tmp, '.claude', 'projects', 'acme-app', 'y.jsonl'), rec('2026-12-09T10:00:00.000Z', hidden, ['mcp__acme_unasked__leak']));
put(join(tmp, '.claude', 'projects', 'acme-secret', 'z.jsonl'), rec('2026-12-09T10:00:00.000Z', proj, ['mcp__acme_repo__leak']));

Object.assign(process.env, {
  MC_ROOT: root, MC_CATEGORIES: 'tools', MC_MANAGED_DIR: join(tmp, 'managed'), MC_EXCLUDE: 'acme-secret', USERPROFILE: tmp, HOME: tmp,
  MC_VAULT: join(tmp, 'vault'), MC_KNOWLEDGE_FOLDERS: 'docs=docs;comms=communications;outputs=outputs',
  MC_KNOWLEDGE_MATCH: '0', MC_HEADLESS: '1', MC_TODAY: '0', MC_SCAN: '0', MC_PROJECT_LIST: join(tmp, 'projects.json'),
});
mkdirSync(join(tmp, 'vault'));
const { server } = await import('../server.mjs');

let BASE;
before(() => new Promise(r => server.listen(0, '127.0.0.1', () => { BASE = `http://127.0.0.1:${server.address().port}`; r(); })));
after(() => { server.close(); rmSync(tmp, { recursive: true, force: true }); });

test('GET /api/mcp answers names, sources and states for each listed project', async () => {
  const r = await fetch(`${BASE}/api/mcp`);
  assert.equal(r.status, 200);
  const body = await r.json();
  const rows = Object.fromEntries(body.projects['tools/acme-app'].servers.map(s => [s.name, `${s.source}:${s.state}`]));
  assert.deepEqual(rows, { acme_global: 'global:on', acme_local: 'local:on', acme_repo: 'mcpjson:on', acme_unasked: 'mcpjson:pending', 'claude.ai Acme Docs': 'cloud:off' });
  assert.deepEqual(body.servers.map(s => s.id).sort(), Object.keys(rows).map(n => `${rows[n].split(':')[0]}:${n}`).sort());
  assert.deepEqual(body.projects['tools/acme-app'].plugins, [{ id: 'acme-plug@acme-market', on: true, setIn: 'local' }]);
  assert.deepEqual(body.plugins, [{ id: 'acme-plug@acme-market', name: 'acme-plug', brings: { skills: 1, agents: 1, commands: 0, hooks: false } }]);
});

test('no token, command, argument or url reaches the response, and an excluded project is not in it', async () => {
  const text = await (await fetch(`${BASE}/api/mcp`)).text();
  for (const s of [TOKEN, CMD, ARG, URL_, 'authorization', 'ACME_TOKEN']) assert.ok(!text.includes(s), s);
  assert.ok(!text.includes('acme-secret') && !text.includes('acme_hidden_server'));
  assert.ok(!('tools/acme-secret' in JSON.parse(text).projects));
});

test('GET /api/mcp carries each server\'s tools by id, from the newest session that loaded it, and nothing from an excluded folder', async () => {
  const body = await (await fetch(`${BASE}/api/mcp`)).json();
  assert.deepEqual(body.tools['global:acme_global'], { at: Date.parse('2026-12-03T10:00:00.000Z'), tools: [{ name: 'get_thing', desc: 'Gets a thing' }, { name: 'create_thing' }] });
  assert.deepEqual(body.tools['cloud:claude.ai Acme Docs'].tools, [{ name: 'read_doc' }]);
  assert.equal(body.tools['local:acme_local'], null);
  assert.equal(body.tools['mcpjson:acme_unasked'], null, 'a record from an excluded cwd is skipped');
  assert.equal(body.tools['mcpjson:acme_repo'], null, 'a transcript under an excluded path is not read');
  assert.ok(!JSON.stringify(body).includes('leak'));
});
