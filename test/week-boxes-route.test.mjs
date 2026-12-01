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
// Last week holds many unfinished outcomes, so the last test can Drop one after another while a plan save runs.
const OFFERED = 200, LAST = (() => { const x = new Date(`${weekOf(Date.now())}T12:00:00`); x.setDate(x.getDate() - 7); return weekOf(x.getTime()); })();
await writeFile(WEEK_FILE, JSON.stringify({ v: 1, weeks: { [weekOf(Date.now())]: { outcomes: [outcome('o1', 'Ship the demo')], settled: [] },
  [LAST]: { outcomes: Array.from({ length: OFFERED }, (_, n) => outcome(`l${n}`, `Last week ${n}`)), settled: [] } } }));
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

test('week edits sent for the whole life of plan saves are all kept: no Drop that answered comes back', async () => {
  // Drops add up (each settles one of last week's outcomes), so one lost to a stale read of the week shows: it is offered again.
  // Each round puts the outcome in the box or clears it (so noteBoxes changes the week every time) and drops one after another until
  // that save has answered; several rounds, since where a drop lands against the save depends on timing.
  const dropped = [];
  let n = 0;
  for (let round = 0; round < 8; round++) {
    let done = false;
    const save = post(round % 2 ? '/api/today/clear' : '/api/today/put', { box: 'b1', item: 'outcome:o1' }).then(r => { done = true; return r; });
    while (!done && n < OFFERED) { const id = `l${n++}`; if ((await post('/api/week/drop', { id })).status === 200) dropped.push(id); }
    assert.equal((await save).status, 200);
  }
  assert.ok(dropped.length > 0, 'drops ran while the saves were in flight');
  const offered = (await (await fetch(`${base}/api/week`)).json()).offered.map(o => o.id);
  assert.deepEqual(dropped.filter(id => offered.includes(id)), [], 'every drop is kept in memory');
  const w = await readWeek(WEEK_FILE), settled = w.weeks[LAST].settled;
  assert.deepEqual(dropped.filter(id => !settled.includes(id)), [], 'every drop is kept on disk');
  assert.deepEqual((await mine()).find(o => o.id === 'o1').days, [], 'the last round cleared the box, and the file says so');
});
