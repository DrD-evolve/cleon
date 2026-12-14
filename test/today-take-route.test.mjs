import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

// The take route with the Today view on, driven by real requests, like the focus route's test: every source is pointed at nothing before
// the server loads, no planner run is ever started (the seeded plan is today's, so none is due), the state file is named by a port of its
// own and removed afterwards. No test depends on .env.
const DIR = await mkdtemp(join(os.tmpdir(), 'cleon-take-route-'));
Object.assign(process.env, {
  MC_TODAY: '1', MC_PORT: '59495', MC_ROOT: DIR, MC_RUNS_DIR: DIR, MC_PLANS_DIR: DIR, MC_PEERS: '',
  LINEAR_API_KEY: '', MC_SCM: 'bitbucket', BITBUCKET_URL: '', BITBUCKET_TOKEN: '',
});
const FILE = fileURLToPath(new URL('../data/today-59495.json', import.meta.url));
await mkdir(join(FILE, '..'), { recursive: true });
const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const item = n => ({ id: `linear:ACME-${n}`, source: 'linear', kind: 'ready', ref: `ACME-${n}`, title: `Task ${n}` });
await writeFile(FILE, JSON.stringify({ v: 1, focus: { projects: [], age: null, states: [] }, runs: [], last: null, attempts: { day, n: 2, at: Date.now() },
  plan: { v: 1, day, meetings: [], items: [item(1), item(2), item(3)], opportunities: [], outcomes: [], nextBox: 2,
    boxes: [{ id: 'b1', kind: 'work', itemId: 'linear:ACME-1', itemIds: ['linear:ACME-1', 'linear:ACME-2', 'linear:ACME-3'], start: 1, end: 2, source: 'linear', why: 'x', by: 'you', locked: true }] } }));
const { server } = await import('../server.mjs');

let base;
before(() => new Promise(r => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(async () => { server.close(); await rm(FILE, { force: true }); await rm(DIR, { recursive: true, force: true }); });

const post = (body, origin = base) => fetch(`${base}/api/today/take`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) });
const box = async () => JSON.parse(await readFile(FILE, 'utf8')).plan.boxes[0];

test('take refuses a task that is not in the box, and another origin', async () => {
  assert.equal((await post({ box: 'b1', item: 'linear:ACME-9' })).status, 404);
  assert.equal((await post({ box: 'b1', item: 'linear:ACME-2' }, 'http://evil.example')).status, 403);
  assert.deepEqual((await box()).itemIds, ['linear:ACME-1', 'linear:ACME-2', 'linear:ACME-3'], 'nothing refused was saved');
});

test('take saves the box without that task, and the last one out clears the box', async () => {
  assert.equal((await post({ box: 'b1', item: 'linear:ACME-1' })).status, 200);
  let b = await box();
  assert.deepEqual([b.itemId, b.itemIds, b.locked], ['linear:ACME-2', ['linear:ACME-2', 'linear:ACME-3'], true]);
  assert.equal((await post({ box: 'b1', item: 'linear:ACME-3' })).status, 200);
  b = await box();
  assert.deepEqual([b.itemId, b.itemIds], ['linear:ACME-2', undefined], 'back to the one-task shape');
  assert.equal((await post({ box: 'b1', item: 'linear:ACME-2' })).status, 200);
  b = await box();
  assert.deepEqual([b.itemId, b.itemIds, b.locked], [null, undefined, undefined]);
});
