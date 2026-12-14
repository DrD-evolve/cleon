import { test, after, before } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import os from 'node:os';

// The Week routes with the Today view on, driven by real requests. Every source is pointed at nothing before the server loads (a value
// already in the environment wins over .env), so nothing here reads Linear, a forge or a real project folder, and no test depends on
// .env. The state file is named by a port of its own and removed afterwards. /api/week/drift is never fetched here: it scans this
// machine's real transcripts into data/usage-ledger.json (lib/usage.mjs STORE), which a test must not read or write.
const DIR = await mkdtemp(join(os.tmpdir(), 'cleon-week-route-'));
Object.assign(process.env, {
  MC_TODAY: '1', MC_PORT: '59483', MC_ROOT: DIR, MC_RUNS_DIR: DIR, MC_PLANS_DIR: DIR, MC_PEERS: '', MC_EXCLUDE: 'acme-secret|[\\/]hidden[\\/]',
  LINEAR_API_KEY: '', MC_SCM: 'bitbucket', BITBUCKET_URL: '', BITBUCKET_TOKEN: '',
});
const FILE = fileURLToPath(new URL('../data/week-59483.json', import.meta.url));
await mkdir(join(FILE, '..'), { recursive: true });
await rm(FILE, { force: true });
// Project folders for the link tests; MC_EXCLUDE keeps the second out of every list by its name, and the third by its category's path.
await mkdir(join(DIR, 'cat', 'ACME-alpha'), { recursive: true });
await mkdir(join(DIR, 'cat', 'acme-secret-repo'), { recursive: true });
await mkdir(join(DIR, 'hidden', 'ACME-hush'), { recursive: true });
// Today's saved plan, read once on the first link: its projects (a Linear project and an opportunity's folder) may be linked though no outcome names them.
const TODAY_FILE = fileURLToPath(new URL('../data/today-59483.json', import.meta.url));
await writeFile(TODAY_FILE, JSON.stringify({ plan: { day: '2026-01-01', items: [{ id: 'linear:ACME-1', source: 'linear', project: 'ACME Linear Project' }], opportunities: [{ id: 'rule:x:1', source: 'rule:x', project: 'ACME-alpha' }], outcomes: [], boxes: [] } }));
const { server } = await import('../server.mjs');
const { readWeek, weekOf } = await import('../lib/week.mjs');
const { folderNames } = await import('../lib/projects.mjs');
const { EXCLUDE } = await import('../lib/config.mjs');

let base;
before(() => new Promise(r => server.listen(0, '127.0.0.1', () => { base = `http://127.0.0.1:${server.address().port}`; r(); })));
after(async () => { server.close(); await rm(FILE, { force: true }); await rm(TODAY_FILE, { force: true }); await rm(DIR, { recursive: true, force: true }); });

const post = (act, body, origin = base) => fetch(`${base}/api/week/${act}`, { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(body) });
const view = async () => (await fetch(`${base}/api/week`)).json();
const bytes = () => readFile(FILE, 'utf8');
const mine = async () => (await readWeek(FILE)).weeks[weekOf(Date.now())].outcomes;
const LAST = (() => { const d = new Date(`${weekOf(Date.now())}T12:00:00`); d.setDate(d.getDate() - 7); return weekOf(d.getTime()); })();

// First, while the server has not read the file yet: requests that arrive together share that read.
test('two adds at once on a fresh server are both kept, in the page and in the file', async () => {
  const outcome = (id, text) => ({ id, text, project: null, done: null, added: 1 });
  // Last week's entry is read here too (the server reads the file once) and used by the Carry and Drop test below.
  const last = [outcome('l1', 'Carry me'), outcome('l2', 'Drop me'), { ...outcome('l3', 'Excluded'), project: 'acme-secret' }, { ...outcome('l4', 'Linked later'), project: 'ACME Alpha Project' }];
  await writeFile(FILE, JSON.stringify({ v: 1, weeks: { [weekOf(Date.now())]: { outcomes: [outcome('a1', 'one'), outcome('a2', 'two')], settled: [] }, [LAST]: { outcomes: last, settled: [] } }, links: { 'ACME Alpha Project': 'acme-secret-repo', 'ACME Hush Project': 'ACME-hush' } }));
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
  assert.deepEqual((await view()).offered.map(o => o.id), ['l1', 'l2', 'l3', 'l4']);
  const ex = await post('carry', { id: 'l3' });
  assert.equal(ex.status, 409);
  assert.match((await ex.json()).reason, /excluded/, 'refused by MC_EXCLUDE, not as an unknown project');
  assert.equal((await post('carry', { id: 'l1' })).status, 200);
  assert.equal((await post('drop', { id: 'l2' })).status, 200);
  const v = await view();
  assert.deepEqual(v.outcomes.map(o => o.text), ['Carry me'], 'Carry added it; Drop added nothing');
  assert.deepEqual(v.offered.map(o => o.id), ['l3', 'l4']);
  assert.deepEqual((await readWeek(FILE)).weeks[LAST].settled, ['l1', 'l2'], 'both settled in the file');
  assert.equal((await post('carry', { id: 'l1' })).status, 404, 'not offered twice');
  for (const o of await mine()) await post('remove', { id: o.id });
});

test('only same-origin JSON posts get that far', async () => {
  const before = await bytes();
  for (const act of ['add', 'edit', 'tick', 'untick', 'remove', 'carry', 'drop', 'link']) assert.equal((await post(act, { id: 'x', text: 'a', project: 'x', folder: 'y' }, 'http://evil.example')).status, 403, act);
  assert.equal(await bytes(), before);
});

// Last, so the Carry test's offers are untouched: 'l4' is still offered from last week, with a project no folder carries.
test('a link to an excluded folder, hand-seeded in the file, is never sent: excluded by its name or by its category path', async () => {
  assert.equal((await readWeek(FILE)).links['ACME Alpha Project'], 'acme-secret-repo', 'the seed is still in the file');
  assert.equal((await readWeek(FILE)).links['ACME Hush Project'], 'ACME-hush');
  assert.deepEqual((await view()).links, {});
  const text = await (await fetch(`${base}/api/week`)).text();
  assert.ok(!text.includes('acme-secret-repo') && !text.includes('ACME-hush'));
  // The drift route's folder list is listProjects' names, read through the same folder walk.
  assert.deepEqual(await folderNames(DIR, EXCLUDE), ['ACME-alpha'], 'neither excluded folder is listed');
});

test('a project is linked to a listed folder, written to the file, and a fresh read has it', async () => {
  assert.equal((await post('link', { project: 'ACME Alpha Project', folder: 'ACME-alpha' })).status, 200);
  assert.deepEqual((await view()).links, { 'ACME Alpha Project': 'ACME-alpha' });
  assert.equal((await readWeek(FILE)).links['ACME Alpha Project'], 'ACME-alpha', 'restart survival');
});

test('a project of today\'s saved plan is linked and unlinked through the route; one in no plan is still refused', async () => {
  assert.equal((await post('link', { project: 'ACME Linear Project', folder: 'ACME-alpha' })).status, 200);
  assert.equal((await view()).links['ACME Linear Project'], 'ACME-alpha');
  assert.equal((await readWeek(FILE)).links['ACME Linear Project'], 'ACME-alpha');
  assert.equal((await post('link', { project: 'ACME Linear Project', folder: null })).status, 200);
  assert.equal((await view()).links['ACME Linear Project'], undefined);
  assert.equal((await post('link', { project: 'ACME Nowhere Project', folder: 'ACME-alpha' })).status, 409);
});

test('a link is refused for an excluded folder, an unlisted folder and an unknown project', async () => {
  const before = await bytes();
  for (const body of [{ project: 'ACME Alpha Project', folder: 'acme-secret-repo' }, { project: 'ACME Alpha Project', folder: 'nowhere' }, { project: 'No Such', folder: 'ACME-alpha' }]) {
    const r = await post('link', body);
    assert.equal(r.status, 409, JSON.stringify(body));
    assert.ok(!(await r.json()).reason.includes('acme-secret'));
  }
  assert.equal(await bytes(), before);
});

test('the link still applies after a Carry of that project, and Unlink removes it', async () => {
  assert.equal((await post('carry', { id: 'l4' })).status, 200);
  const v = await view();
  assert.deepEqual(v.outcomes.map(o => o.project), ['ACME Alpha Project']);
  assert.deepEqual(v.links, { 'ACME Alpha Project': 'ACME-alpha' });
  assert.equal((await post('link', { project: 'ACME Alpha Project', folder: null })).status, 200);
  assert.deepEqual((await view()).links, {});
  assert.ok(!('ACME Alpha Project' in (await readWeek(FILE)).links));
  for (const o of await mine()) await post('remove', { id: o.id });
});
