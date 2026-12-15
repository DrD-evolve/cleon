import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, rm } from 'node:fs/promises';
import { join } from 'node:path';
import os from 'node:os';

// Say with MC_SAY unset: both routes answer 409 and nothing runs. As a second guard PATH is an empty folder before the server
// loads, so even a regression could not reach a herdr; the test is skipped unless that is proven. MC_SAY is removed from the
// environment (whatever .env or the shell holds) and the sources are pointed at nothing, as in today-replan-route.test.mjs.
const DIR = await mkdtemp(join(os.tmpdir(), 'cleon-say-route-'));
const NOBIN = join(DIR, 'no-bin');
await mkdir(NOBIN, { recursive: true });
delete process.env.MC_SAY;
Object.assign(process.env, {
  MC_PORT: '59756', MC_ROOT: DIR, MC_RUNS_DIR: DIR, MC_PLANS_DIR: DIR, MC_PEERS: '', MC_TODAY: '0', MC_SCAN: '0', MC_KNOWLEDGE_MATCH: '0',
  LINEAR_API_KEY: '', MC_SCM: 'bitbucket', BITBUCKET_URL: '', BITBUCKET_TOKEN: '', PATH: NOBIN,
});
const unreachable = spawnSync('herdr', ['--version'], { env: process.env, windowsHide: true }).error?.code === 'ENOENT';
const { server } = await import('../server.mjs');

let base;
before(() => new Promise(r => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(async () => { server.close(); await rm(DIR, { recursive: true, force: true }); });

const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });

test('with MC_SAY unset, /api/say is off and both Say routes answer 409 without calling herdr', { skip: !unreachable && 'herdr is reachable from this test env' }, async () => {
  assert.deepEqual(await (await fetch(`${base}/api/say`)).json(), { on: false });
  for (const [path, body] of [['/api/session/say', { id: 'ACME-s1', text: 'hello' }], ['/api/session/interrupt', { id: 'ACME-s1' }]]) {
    const r = await post(path, body);
    assert.equal(r.status, 409);
    const j = await r.json();
    assert.equal(j.ok, false);
    assert.match(j.reason, /Say is off/);
  }
});
