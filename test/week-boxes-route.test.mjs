import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

// A week edit and a plan save at the same moment, driven by real requests: the days an outcome is boxed (noteBoxes, called after every
// plan save) must not overwrite the edit, and the edit must not undo the days. Every source is pointed at nothing, the state files are
// named by a port of their own and seeded before the server loads, and no planner run is ever started: the seeded plan is today's, so
// no automatic run is due, and `last` is checked at the end. No test depends on .env.
const DIR = await mkdtemp(join(os.tmpdir(), 'cleon-week-boxes-'));
Object.assign(process.env, {
  MC_TODAY: '1', MC_PORT: '59491', MC_ROOT: DIR, MC_RUNS_DIR: DIR, MC_PLANS_DIR: DIR, MC_PEERS: '',
  LINEAR_API_KEY: '', MC_SCM: 'bitbucket', BITBUCKET_URL: '', BITBUCKET_TOKEN: '',
});
const TODAY_FILE = fileURLToPath(new URL('../data/today-59491.json', import.meta.url));
const WEEK_FILE = fileURLToPath(new URL('../data/week-59491.json', import.meta.url));
await mkdir(join(TODAY_FILE, '..'), { recursive: true });
const { weekOf, readWeek } = await import('../lib/week.mjs');
const d = new Date(), day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
const outcome = (id, text) => ({ id, text, project: null, done: null, added: 1 });
await writeFile(TODAY_FILE, JSON.stringify({ v: 1, focus: null, runs: [], last: null, attempts: { day, n: 0, at: 0 },
  plan: { v: 1, day, meetings: [], items: [], opportunities: [], nextBox: 2, edited: true,
    outcomes: [{ id: 'outcome:o1', source: 'outcome', title: 'Ship the demo', project: null }],
    boxes: [{ id: 'b1', kind: 'work', itemId: null, start: 1, end: 2, source: 'cleared', why: 'Cleared by you.', by: 'you' }] } }));
await writeFile(WEEK_FILE, JSON.stringify({ v: 1, weeks: { [weekOf(Date.now())]: { outcomes: [outcome('o1', 'Ship the demo')], settled: [] } } }));
const { server } = await import('../server.mjs');

let base;
before(() => new Promise(r => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(async () => { server.close(); await rm(TODAY_FILE, { force: true }); await rm(WEEK_FILE, { force: true }); await rm(DIR, { recursive: true, force: true }); });

const post = (path, body) => fetch(`${base}${path}`, { method: 'POST', headers: { 'content-type': 'application/json', origin: base }, body: JSON.stringify(body) });
const mine = async () => (await readWeek(WEEK_FILE)).weeks[weekOf(Date.now())].outcomes;

test('a week add and a plan save at the same time: both changes are in the page and in the file, and no run started', async () => {
  const rs = await Promise.all([post('/api/week/add', { text: 'Race outcome' }), post('/api/today/put', { box: 'b1', item: 'outcome:o1' })]);
  assert.deepEqual(rs.map(r => r.status), [200, 200]);
  const live = (await (await fetch(`${base}/api/week`)).json()).outcomes;
  assert.deepEqual(live.map(o => o.text).sort(), ['Race outcome', 'Ship the demo']);
  assert.deepEqual(live.find(o => o.id === 'o1').days, [day], 'the box is noted on the outcome');
  const onDisk = await mine();
  assert.deepEqual(onDisk.map(o => o.text).sort(), ['Race outcome', 'Ship the demo'], 'the file holds the add');
  assert.deepEqual(onDisk.find(o => o.id === 'o1').days, [day], 'the file holds the day');
  const t = await (await fetch(`${base}/api/today`)).json();
  assert.equal(t.last, null, 'no planner run ended');
  assert.equal(t.running, false);
});

test('a tick and a clear at the same time: the tick stays and the day is taken off', async () => {
  const rs = await Promise.all([post('/api/week/tick', { id: 'o1' }), post('/api/today/clear', { box: 'b1' })]);
  assert.deepEqual(rs.map(r => r.status), [200, 200]);
  const o = (await mine()).find(x => x.id === 'o1');
  assert.equal(typeof o.done, 'number', 'the tick is kept');
  assert.deepEqual(o.days, [], 'no box today any more');
  assert.equal((await (await fetch(`${base}/api/today`)).json()).last, null);
});
