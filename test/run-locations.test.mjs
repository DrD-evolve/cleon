import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
// runLocations() reads ROOT and CATEGORIES at import and caches for a minute, so each case runs in its own node
// process. The child env pins every setting the lookup reads, so this machine's .env and home folder never matter
// (an existing env var wins over .env, and an empty one counts as unset).
const RUNS = pathToFileURL(join(import.meta.dirname, '..', 'lib', 'runs.mjs')).href;
const SRC = `
const { runLocations, verifyCommandFor } = await import(${JSON.stringify(RUNS)});
const dirs = JSON.parse(process.env.ASK_DIRS), cmd = {};
const { verify, repos, agents } = await runLocations();
for (const d of dirs) cmd[d] = await verifyCommandFor(d);
console.log(JSON.stringify({ verify, cmd, repos, agents }));
process.exit(0);`;

// repos: { 'ACME-a': config object (written as JSON), or a function of the temp folder returning one, or null (unreadable:
// a folder in the file's place), or undefined (no file) }, in readdir's (alphabetical) order. Returns { verify, cmd, repos, agents, global, key } for the global runs folder and any `ask` dirs.
async function lookup(repos, ask = []) {
  const tmp = await mkdtemp(join(os.tmpdir(), 'cleon-run-loc-'));
  try {
    const global = join(tmp, 'runs-global');
    const home = join(tmp, 'home');
    await mkdir(join(home, '.claude'), { recursive: true });
    await writeFile(join(home, '.claude', 'settings.json'),
      JSON.stringify({ pluginConfigs: { 'orchestration@acme': { options: { paths_runs_root: global } } } }));
    for (const [name, given] of Object.entries(repos)) {
      const dir = join(tmp, 'dev', 'acme', name);
      const cfg = typeof given === 'function' ? given(tmp) : given;
      await mkdir(join(dir, '.claude'), { recursive: true });
      const file = join(dir, '.claude', 'workflow.local.json');
      if (cfg === null) await mkdir(file); // a folder where the file should be: readFile fails
      else if (cfg !== undefined) await writeFile(file, typeof cfg === 'string' ? cfg : JSON.stringify(cfg));
    }
    const dirs = [global, ...ask.map(a => a(tmp))];
    const out = execFileSync(process.execPath, ['--input-type=module', '-e', SRC], {
      encoding: 'utf8', timeout: 30_000, windowsHide: true, // a sync child blocks node:test's own timeout
      env: {
        ...process.env, MC_ROOT: join(tmp, 'dev'), MC_CATEGORIES: 'acme', MC_EXCLUDE: '', MC_RUNS_DIR: '', MC_PLANS_DIR: '',
        MC_ORCH_ADAPTER: '', USERPROFILE: home, HOME: home, ASK_DIRS: JSON.stringify(dirs),
      },
    });
    const { verify, cmd, repos: counted, agents } = JSON.parse(out.trim().split('\n').pop());
    return { verify, cmd, repos: counted, agents, global, own: dirs.slice(1), tmp, key: d => resolve(d).toLowerCase() };
  } finally { await rm(tmp, { recursive: true, force: true }); }
}
const checks = c => ({ checks: { verify_command: c } });

test('runLocations: one repo on the global runs folder gives that folder its verify command', async () => {
  const r = await lookup({ 'ACME-a': checks('npm test') });
  assert.equal(r.cmd[r.global], 'npm test');
  assert.deepEqual(r.verify, { [r.key(r.global)]: 'npm test' });
});

test('runLocations: a repo with its own runs_root keys its command to that folder, whatever the letter case asked', async () => {
  const own = tmp => join(tmp, 'runs-acme-a');
  const r = await lookup({ 'ACME-a': tmp => ({ paths: { runs_root: own(tmp) }, ...checks('npm test') }) },
    [own, tmp => own(tmp).toUpperCase()]);
  const [dir, upper] = r.own;
  assert.equal(r.cmd[dir], 'npm test');
  assert.equal(r.cmd[upper], 'npm test');
  assert.equal(r.cmd[r.global], null); // the global folder is named by no repo
  assert.deepEqual(Object.keys(r.verify), [r.key(dir)]);
});

test('runLocations: two repos on the global runs folder with the same command agree', async () => {
  const r = await lookup({ 'ACME-a': checks('npm test'), 'ACME-b': checks('npm test') });
  assert.equal(r.cmd[r.global], 'npm test');
  assert.deepEqual(r.verify, { [r.key(r.global)]: 'npm test' });
});

test('runLocations: two repos on the global runs folder with different commands give null', async () => {
  const r = await lookup({ 'ACME-a': checks('npm test'), 'ACME-b': checks('pytest') });
  assert.equal(r.cmd[r.global], null);
  assert.deepEqual(r.verify, { [r.key(r.global)]: null });
});

test('runLocations: a repo with a command and one with no checks disagree, in either directory order', async () => {
  for (const repos of [{ 'ACME-a': checks('npm test'), 'ACME-b': {} }, { 'ACME-a': {}, 'ACME-b': checks('npm test') }]) {
    const r = await lookup(repos);
    assert.equal(r.cmd[r.global], null);
    assert.deepEqual(r.verify, { [r.key(r.global)]: null });
  }
});

test('runLocations: a repo whose config is unreadable is skipped, not counted as disagreeing', async () => {
  const r = await lookup({ 'ACME-a': checks('npm test'), 'ACME-b': null });
  assert.equal(r.cmd[r.global], 'npm test');
  assert.deepEqual(r.verify, { [r.key(r.global)]: 'npm test' });
  const s = await lookup({ 'ACME-a': null });
  assert.equal(s.cmd[s.global], null);
  assert.deepEqual(s.verify, {});
});

test('runLocations: a repo whose config is not valid JSON is skipped, not counted as disagreeing', async () => {
  const r = await lookup({ 'ACME-a': checks('npm test'), 'ACME-b': '{ not json' });
  assert.equal(r.cmd[r.global], 'npm test');
  assert.deepEqual(r.verify, { [r.key(r.global)]: 'npm test' });
});

test('runLocations: a repo whose config is not a JSON object is skipped, not counted as disagreeing', async () => {
  // null, false, 0 and "" parse to falsy values, which were skipped already; they are checked to stay that way.
  for (const raw of ['[]', '5', '"x"', 'true', 'null', 'false', '0', '""']) {
    const r = await lookup({ 'ACME-a': { agents: { planner: { model: 'm' } }, ...checks('npm test') }, 'ACME-b': raw });
    assert.equal(r.cmd[r.global], 'npm test', raw);
    assert.deepEqual(r.verify, { [r.key(r.global)]: 'npm test' }, raw);
    assert.deepEqual(r.repos.map(p => p.split(/[\\/]/).pop()), ['ACME-a'], raw); // ACME-b is not counted as a repo
    assert.equal(r.agents[r.key(r.global)]?.planner.model, 'm', raw); // and does not make the folder's agents unknown
  }
});

test('runLocations: a runs folder no repo names has no verify command', async () => {
  const r = await lookup({ 'ACME-a': checks('npm test') }, [tmp => join(tmp, 'runs-elsewhere')]);
  assert.equal(r.cmd[join(r.tmp, 'runs-elsewhere')], null);
  assert.deepEqual(Object.keys(r.verify), [r.key(r.global)]);
});
