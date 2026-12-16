import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = new URL('../hooks/cleon-spool.sh', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;
const opts = { skip: !hasBash && 'bash not available' };

const sleep = ms => new Promise(r => setTimeout(r, ms));
const tmp = () => mkdtempSync(join(tmpdir(), 'cleon-spool-'));
// A hung stand-in node may hold a handle on its folder for a moment on Windows: retry, then give up quietly.
const cleanup = dir => { try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); } catch {} };
// Spawn the hook and measure until 'close' (what Claude Code waits for), not until the background node is done.
// An env value of undefined removes that variable. `script` and `cwd` let a test call the hook by another path.
const run = (payload, env = {}, input = JSON.stringify(payload), { script = SCRIPT, cwd } = {}) => new Promise((resolve, reject) => {
  const t0 = Date.now();
  const e = { ...process.env, MC_EXCLUDE: '', ...env };
  for (const k of Object.keys(e)) if (e[k] === undefined) delete e[k];
  const c = spawn('bash', [script], { env: e, cwd });
  let stdout = '', stderr = '';
  c.stdout.on('data', d => { stdout += d; });
  c.stderr.on('data', d => { stderr += d; });
  c.on('error', reject);
  c.on('close', status => resolve({ status, stdout, stderr, ms: Date.now() - t0 }));
  c.stdin.on('error', () => {});
  c.stdin.end(input);
});
const ask = (extra = {}) => ({
  session_id: 'sess-1', transcript_path: 'C:/x/t.jsonl', cwd: 'C:/dev/ACME/app', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question: 'Which one?', header: 'Pick', multiSelect: false,
    options: [{ label: 'A', description: 'first' }, { label: 'B', description: 'second' }] }] },
  ...extra,
});
const silent = r => { assert.equal(r.status, 0); assert.equal(r.stdout, ''); assert.equal(r.stderr, ''); };
const files = dir => (existsSync(dir) ? readdirSync(dir) : []);
// The write is asynchronous: wait for a condition up to 5 s; for "nothing happens" wait a fixed 2.5 s.
const until = async (cond, ms = 5000) => { for (let t = Date.now(); Date.now() - t < ms; await sleep(50)) if (cond()) return true; return cond(); };
const NOTHING_MS = 2500;
const toBash = p => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);

test('an AskUserQuestion PreToolUse writes a record with exactly the allowed keys', opts, async () => {
  const dir = tmp();
  silent(await run(ask(), { MC_SPOOL_DIR: dir }));
  assert.ok(await until(() => files(dir).includes('sess-1.json')), 'record never written');
  assert.deepEqual(files(dir), ['sess-1.json']);
  const { at, ...rec } = JSON.parse(readFileSync(join(dir, 'sess-1.json'), 'utf8'));
  assert.equal(typeof at, 'number');
  assert.deepEqual(rec, { event: 'PreToolUse', sessionId: 'sess-1', tool: 'AskUserQuestion', questions: [
    { header: 'Pick', question: 'Which one?', multiSelect: false,
      options: [{ label: 'A', description: 'first' }, { label: 'B', description: 'second' }] }] });
  cleanup(dir);
});

test('no other tool is recorded, and nothing outside the allowed fields reaches the spool', opts, async () => {
  const dir = tmp();
  const M = 'ACME-MARKER-7f3a';
  silent(await run({ session_id: 'sess-2', cwd: 'C:/x', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `echo ${M}` } }, { MC_SPOOL_DIR: dir }));
  await sleep(NOTHING_MS);
  assert.deepEqual(files(dir), []);
  const p = ask({ session_id: 'sess-3', cwd: `C:/dev/${M}`, transcript_path: `C:/t/${M}.jsonl` });
  p.tool_input.extra = M;
  p.tool_input.questions[0].options[0].preview = M;
  silent(await run(p, { MC_SPOOL_DIR: dir }));
  assert.ok(await until(() => files(dir).includes('sess-3.json')), 'record never written');
  assert.deepEqual(files(dir), ['sess-3.json']);
  for (const f of files(dir)) assert.ok(!readFileSync(join(dir, f), 'utf8').includes(M));
  cleanup(dir);
});

test('a cwd matching MC_EXCLUDE writes nothing', opts, async () => {
  const dir = tmp();
  const MC_EXCLUDE = String.raw`secret[\s_-]?project`;
  for (const cwd of ['C:\\dev\\ACME\\Secret Project', '/c/dev/acme/secret-project']) {
    silent(await run(ask({ cwd }), { MC_SPOOL_DIR: dir, MC_EXCLUDE }));
  }
  await sleep(NOTHING_MS);
  assert.deepEqual(files(dir), []);
  cleanup(dir);
});

test('PostToolUse AskUserQuestion, Stop and UserPromptSubmit delete the record', opts, async () => {
  const dir = tmp();
  for (const ev of [{ hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion' }, { hook_event_name: 'Stop', tool_name: undefined }, { hook_event_name: 'UserPromptSubmit', tool_name: undefined }]) {
    writeFileSync(join(dir, 'sess-1.json'), '{}');
    silent(await run({ session_id: 'sess-1', cwd: 'C:/x', ...ev }, { MC_SPOOL_DIR: dir }));
    assert.ok(await until(() => !existsSync(join(dir, 'sess-1.json'))), ev.hook_event_name);
  }
  cleanup(dir);
});

// The hook's bound is 1 s. If this machine's bash startup alone makes that flaky, the bound is the measured
// baseline of an empty bash plus 0.5 s: the hook's own cost is what is under test, not bash's.
const bound = async () => {
  const t0 = Date.now();
  await new Promise(r => spawn('bash', ['-c', 'exit 0']).on('close', r));
  return Math.max(1000, Date.now() - t0 + 500);
};

test('failure paths exit 0 silently and return fast', opts, async () => {
  const dir = tmp();
  const blocker = join(dir, 'file');
  writeFileSync(blocker, 'x');
  const max = await bound();
  const cases = [
    await run(ask(), { MC_SPOOL_DIR: join(blocker, 'sub') }),
    await run(null, { MC_SPOOL_DIR: dir }, '{not json'),
    await run(null, { MC_SPOOL_DIR: dir }, ''),
  ];
  cases.forEach((r, i) => { silent(r); assert.ok(r.ms < max, `case ${i}: ${r.ms} ms (max ${max})`); });
  await sleep(500);
  cleanup(dir);
});

test('a hanging node is not waited for', { skip: !hasBash && 'bash not available' }, async () => {
  const dir = tmp(), bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'node'), '#!/usr/bin/env bash\nsleep 30\n', { mode: 0o755 });
  const PATH = `${toBash(bin)}:${process.env.PATH}`;
  const max = await bound();
  const r = await run(ask(), { MC_SPOOL_DIR: join(dir, 'spool'), PATH });
  silent(r);
  // The stand-in sleeps 30 s; closing under the bound shows the hook did not wait for it.
  assert.ok(r.ms < max, `${r.ms} ms (max ${max})`);
  // timeout (when present) reaps the stand-in after 3 s; either way it is not our process to wait for.
  cleanup(dir);
});

test('a session id with a path separator writes nothing', opts, async () => {
  const dir = tmp();
  silent(await run(ask({ session_id: '../evil' }), { MC_SPOOL_DIR: join(dir, 'spool') }));
  silent(await run(ask({ session_id: 'a/b' }), { MC_SPOOL_DIR: join(dir, 'spool') }));
  await sleep(NOTHING_MS);
  assert.deepEqual(files(dir), []);
  cleanup(dir);
});

test('with MC_EXCLUDE in neither the environment nor <spool>/.exclude, nothing is recorded', opts, async () => {
  const dir = tmp();
  silent(await run(ask(), { MC_SPOOL_DIR: dir, MC_EXCLUDE: undefined }));
  await sleep(NOTHING_MS);
  assert.deepEqual(files(dir), []);
  cleanup(dir);
});

test('<spool>/.exclude, as Cleon writes it, keeps a matching cwd out when the session has no MC_EXCLUDE', opts, async () => {
  const dir = tmp();
  writeFileSync(join(dir, '.exclude'), String.raw`secret[\s_-]?project`);
  silent(await run(ask({ cwd: 'C:\\dev\\ACME\\Secret Project' }), { MC_SPOOL_DIR: dir, MC_EXCLUDE: undefined }));
  await sleep(NOTHING_MS);
  assert.deepEqual(files(dir), ['.exclude']);
  silent(await run(ask({ session_id: 'sess-ok', cwd: 'C:\\dev\\ACME\\app' }), { MC_SPOOL_DIR: dir, MC_EXCLUDE: undefined }));
  assert.ok(await until(() => files(dir).includes('sess-ok.json')), 'a folder the pattern does not match was not recorded');
  cleanup(dir);
});

test('an empty <spool>/.exclude (MC_EXCLUDE unset in Cleon) records', opts, async () => {
  const dir = tmp();
  writeFileSync(join(dir, '.exclude'), '');
  silent(await run(ask(), { MC_SPOOL_DIR: dir, MC_EXCLUDE: undefined }));
  assert.ok(await until(() => files(dir).includes('sess-1.json')), 'record never written');
  cleanup(dir);
});

test('a Windows (backslash) script path runs the hook beside it, never a cleon-spool.cjs in the session folder', opts, async () => {
  const dir = tmp(), hooks = join(dir, 'hooks'), work = join(dir, 'work'), spool = join(dir, 'spool');
  mkdirSync(hooks); mkdirSync(work);
  for (const f of ['cleon-spool.sh', 'cleon-spool.cjs']) writeFileSync(join(hooks, f), readFileSync(new URL(`../hooks/${f}`, import.meta.url)));
  const marker = join(dir, 'decoy-ran');
  writeFileSync(join(work, 'cleon-spool.cjs'), `require('fs').writeFileSync(${JSON.stringify(marker)}, 'x');`);
  silent(await run(ask(), { MC_SPOOL_DIR: spool }, undefined, { script: join(hooks, 'cleon-spool.sh').replace(/\//g, '\\'), cwd: work }));
  assert.ok(await until(() => files(spool).includes('sess-1.json')), 'the hook beside the script did not run');
  assert.equal(existsSync(marker), false, 'the session folder\'s cleon-spool.cjs ran');
  cleanup(dir);
});

test('a relative MC_SPOOL_DIR writes nothing (it would land in the session\'s project)', opts, async () => {
  const dir = tmp();
  silent(await run(ask(), { MC_SPOOL_DIR: 'spool-rel' }, undefined, { cwd: dir }));
  await sleep(NOTHING_MS);
  assert.deepEqual(files(dir), []);
  cleanup(dir);
});

test('an answer whose PostToolUse lands before the background write leaves no record behind', opts, async () => {
  const dir = tmp();
  silent(await run({ session_id: 'sess-1', cwd: 'C:/x', hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_1' }, { MC_SPOOL_DIR: dir }));
  assert.ok(await until(() => files(dir).includes('.toolu_1.done')), 'no tombstone');
  silent(await run(ask({ tool_use_id: 'toolu_1' }), { MC_SPOOL_DIR: dir }));
  assert.ok(await until(() => files(dir).length === 0), `left: ${files(dir)}`);
  // The usual order (write, then answer) removes the record and leaves no tombstone.
  silent(await run(ask({ tool_use_id: 'toolu_2' }), { MC_SPOOL_DIR: dir }));
  assert.ok(await until(() => files(dir).includes('sess-1.json')), 'record never written');
  silent(await run({ session_id: 'sess-1', cwd: 'C:/x', hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion', tool_use_id: 'toolu_2' }, { MC_SPOOL_DIR: dir }));
  assert.ok(await until(() => files(dir).length === 0), `left: ${files(dir)}`);
  cleanup(dir);
});

test('a record is capped: 4 questions, 10 options, bounded text', opts, async () => {
  const dir = tmp();
  // Over every cap, yet under the 64 KB a pipe holds (a larger payload can be cut off once the hook exits: see the script).
  const x = n => 'x'.repeat(n);
  const q = { header: x(300), question: x(4500), multiSelect: false, options: Array.from({ length: 12 }, () => ({ label: x(300), description: x(1100) })) };
  const small = { header: 'h', question: 'q?', options: [{ label: 'A' }] };
  silent(await run(ask({ tool_input: { questions: [q, small, small, small, small, small] } }), { MC_SPOOL_DIR: dir }));
  assert.ok(await until(() => files(dir).includes('sess-1.json')), 'record never written');
  const rec = JSON.parse(readFileSync(join(dir, 'sess-1.json'), 'utf8'));
  assert.equal(rec.questions.length, 4);
  assert.equal(rec.questions[0].options.length, 10);
  assert.equal(rec.questions[0].header.length, 200);
  assert.equal(rec.questions[0].question.length, 4000);
  assert.equal(rec.questions[0].options[0].label.length, 200);
  assert.equal(rec.questions[0].options[0].description.length, 1000);
  cleanup(dir);
});
