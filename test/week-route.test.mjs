import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

// The Week routes with the Today view on, driven by real requests. Every source is pointed at nothing before the server loads (a value
// already in the environment wins over .env), so nothing here reads Linear, a forge or a real project folder, and no test depends on
// .env. The state file is named by a port of its own and removed afterwards.
const DIR = await mkdtemp(join(os.tmpdir(), 'cleon-week-route-'));
Object.assign(process.env, {
  MC_TODAY: '1', MC_PORT: '59483', MC_ROOT: DIR, MC_RUNS_DIR: DIR, MC_PLANS_DIR: DIR, MC_PEERS: '', MC_EXCLUDE: 'acme-secret',
  LINEAR_API_KEY: '', MC_SCM: 'bitbucket', BITBUCKET_URL: '', BITBUCKET_TOKEN: '',
});
const FILE = fileURLToPath(new URL('../data/week-59483.json', import.meta.url));
await mkdir(join(FILE, '..'), { recursive: true });
await rm(FILE, { force: true });
const { server } = await import('../server.mjs');
const { readWeek, weekOf } = await import('../lib/week.mjs');

let base;
before(() => new Promise(r => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(async () => { server.close(); await rm(FILE, { force: true }); await rm(DIR, { recursive: true, force: true }); });

const post = (act, body, origin = base) => fetch(`${base}/api/week/${act}`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) });
const view = async () => (await fetch(`${base}/api/week`)).json();
const bytes = () => readFile(FILE, 'utf8');
const mine = async () => (await readWeek(FILE)).weeks[weekOf(Date.now())].outcomes;
const LAST = (() => { const d = new Date(`${weekOf(Date.now())}T12:00:00`); d.setDate(d.getDate() - 7); return weekOf(d.getTime()); })();

// First, while the server has not read the file yet: requests that arrive together share that read.
test('two adds at once on a fresh server are both kept, in the page and in the file', async () => {
  const outcome = (id, text) => ({ id, text, project: null, done: null, added: 1 });
  // Last week's entry is read here too (the server reads the file once) and used by the Carry and Drop test below.
  const last = [outcome('l1', 'Carry me'), outcome('l2', 'Drop me'), { ...outcome('l3', 'Excluded'), project: 'acme-secret' }];
  await writeFile(FILE, JSON.stringify({ v: 1, weeks: { [weekOf(Date.now())]: { outcomes: [outcome('a1', 'one'), outcome('a2', 'two')], settled: [] }, [LAST]: { outcomes: last, settled: [] } } }));
  const rs = await Promise.all(['race A', 'race B', 'race C'].map(text => post('add', { text })));
  assert.deepEqual(rs.map(r => r.status), [200, 200, 200]);
  const texts = o => o.map(x => x.text).sort();
  assert.deepEqual(texts((await view()).outcomes), ['one', 'race A', 'race B', 'race C', 'two']);
  assert.deepEqual(texts(await mine()), ['one', 'race A', 'race B', 'race C', 'two'], 'the file holds every answered add');
  for (const o of await mine()) await post('remove', { id: o.id });
});

test('add, edit, tick, untick and remove are written to the file and read back the same by a fresh read', async () => {
  assert.deepEqual((await view()).outcomes, [], 'blank to begin with');
  assert.equal((await post('add', { text: 'Ship the demo' })).status, 200);
  let [o] = (await view()).outcomes;
  assert.deepEqual(await mine(), [o], 'the file holds what the page reads');
  assert.equal((await post('edit', { id: o.id, text: 'Ship the demo today', project: null })).status, 200);
  assert.equal((await post('tick', { id: o.id })).status, 200);
  [o] = (await view()).outcomes;
  assert.equal(o.text, 'Ship the demo today');
  assert.equal(typeof o.done, 'number');
  assert.deepEqual(await mine(), [o], 'restart survival: a fresh read of the file is the same');
  assert.equal((await post('untick', { id: o.id })).status, 200);
  assert.equal((await mine())[0].done, null);
  assert.equal((await post('remove', { id: o.id })).status, 200);
  assert.deepEqual(await mine(), []);
  assert.equal((await post('remove', { id: o.id })).status, 404);
});

test('a sixth outcome is refused with a reason and the file bytes are unchanged', async () => {
  for (let i = 0; i < 5; i++) assert.equal((await post('add', { text: `outcome ${i}` })).status, 200);
  const before = await bytes();
  const r = await post('add', { text: 'one more' });
  assert.equal(r.status, 409);
  assert.match((await r.json()).reason, /at most 5/);
  assert.equal(await bytes(), before);
  for (const o of await mine()) await post('remove', { id: o.id });
});

test('excluded text or project, an unknown project and bad input are refused, and nothing is saved', async () => {
  await post('add', { text: 'first' });
  const before = await bytes();
  for (const body of [{ text: 'work on acme-secret' }, { text: 'fine', project: 'acme-secret' }, { text: 'fine', project: 'Not A Project' }]) {
    const r = await post('add', body);
    assert.equal(r.status, 409, JSON.stringify(body));
    assert.ok(!(await r.json()).reason.includes('acme-secret'));
  }
  assert.equal((await post('add', { text: '  ' })).status, 400);
  const [o] = await mine();
  assert.equal((await post('edit', { id: o.id, text: 'x', project: 'Not A Project' })).status, 409);
  assert.equal(await bytes(), before);
});

test('Carry copies an outcome from last week into this one and Drop only settles it; an excluded project is refused on Carry', async () => {
  for (const o of await mine()) await post('remove', { id: o.id });
  assert.deepEqual((await view()).offered.map(o => o.id), ['l1', 'l2', 'l3']);
  const ex = await post('carry', { id: 'l3' });
  assert.equal(ex.status, 409);
  assert.match((await ex.json()).reason, /excluded/, 'refused by MC_EXCLUDE, not as an unknown project');
  assert.equal((await post('carry', { id: 'l1' })).status, 200);
  assert.equal((await post('drop', { id: 'l2' })).status, 200);
  const v = await view();
  assert.deepEqual(v.outcomes.map(o => o.text), ['Carry me'], 'Carry added it; Drop added nothing');
  assert.deepEqual(v.offered.map(o => o.id), ['l3']);
  assert.deepEqual((await readWeek(FILE)).weeks[LAST].settled, ['l1', 'l2'], 'both settled in the file');
  assert.equal((await post('carry', { id: 'l1' })).status, 404, 'not offered twice');
  for (const o of await mine()) await post('remove', { id: o.id });
});

test('only same-origin JSON posts get that far', async () => {
  const before = await bytes();
  for (const act of ['add', 'edit', 'tick', 'untick', 'remove', 'carry', 'drop']) assert.equal((await post(act, { id: 'x', text: 'a' }, 'http://evil.example')).status, 403, act);
  assert.equal(await bytes(), before);
});
