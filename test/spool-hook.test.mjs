import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readdirSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const SCRIPT = new URL('../hooks/cleon-spool.sh', import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1');
const hasBash = spawnSync('bash', ['-c', 'exit 0']).status === 0;
const hasTimeout = hasBash && spawnSync('bash', ['-c', 'command -v timeout']).status === 0;
const opts = { skip: !hasBash && 'bash not available' };

const tmp = () => mkdtempSync(join(tmpdir(), 'cleon-spool-'));
const run = (payload, env = {}, input = JSON.stringify(payload)) => {
  const t0 = Date.now();
  const r = spawnSync('bash', [SCRIPT], { input, env: { ...process.env, MC_EXCLUDE: '', ...env }, encoding: 'utf8' });
  return { ...r, ms: Date.now() - t0 };
};
const ask = (extra = {}) => ({
  session_id: 'sess-1', transcript_path: 'C:/x/t.jsonl', cwd: 'C:/dev/ACME/app', hook_event_name: 'PreToolUse', tool_name: 'AskUserQuestion',
  tool_input: { questions: [{ question: 'Which one?', header: 'Pick', multiSelect: false,
    options: [{ label: 'A', description: 'first' }, { label: 'B', description: 'second' }] }] },
  ...extra,
});
const silent = r => { assert.equal(r.status, 0); assert.equal(r.stdout, ''); assert.equal(r.stderr, ''); };
const files = dir => readdirSync(dir);

test('an AskUserQuestion PreToolUse writes a record with exactly the allowed keys', opts, () => {
  const dir = tmp();
  silent(run(ask(), { MC_SPOOL_DIR: dir }));
  assert.deepEqual(files(dir), ['sess-1.json']);
  const { at, ...rec } = JSON.parse(readFileSync(join(dir, 'sess-1.json'), 'utf8'));
  assert.equal(typeof at, 'number');
  assert.deepEqual(rec, { event: 'PreToolUse', sessionId: 'sess-1', tool: 'AskUserQuestion', questions: [
    { header: 'Pick', question: 'Which one?', multiSelect: false,
      options: [{ label: 'A', description: 'first' }, { label: 'B', description: 'second' }] }] });
  rmSync(dir, { recursive: true });
});

test('no other tool is recorded, and nothing outside the allowed fields reaches the spool', opts, () => {
  const dir = tmp();
  const M = 'ACME-MARKER-7f3a';
  silent(run({ session_id: 'sess-2', cwd: 'C:/x', hook_event_name: 'PreToolUse', tool_name: 'Bash', tool_input: { command: `echo ${M}` } }, { MC_SPOOL_DIR: dir }));
  assert.deepEqual(files(dir), []);
  const p = ask({ session_id: 'sess-3', cwd: `C:/dev/${M}`, transcript_path: `C:/t/${M}.jsonl` });
  p.tool_input.extra = M;
  p.tool_input.questions[0].options[0].preview = M;
  silent(run(p, { MC_SPOOL_DIR: dir }));
  assert.deepEqual(files(dir), ['sess-3.json']);
  for (const f of files(dir)) assert.ok(!readFileSync(join(dir, f), 'utf8').includes(M));
  rmSync(dir, { recursive: true });
});

test('a cwd matching MC_EXCLUDE writes nothing', opts, () => {
  const dir = tmp();
  const MC_EXCLUDE = String.raw`secret[\s_-]?project`;
  for (const cwd of ['C:\\dev\\ACME\\Secret Project', '/c/dev/acme/secret-project']) {
    silent(run(ask({ cwd }), { MC_SPOOL_DIR: dir, MC_EXCLUDE }));
  }
  assert.deepEqual(files(dir), []);
  rmSync(dir, { recursive: true });
});

test('PostToolUse AskUserQuestion, Stop and UserPromptSubmit delete the record', opts, () => {
  const dir = tmp();
  for (const ev of [{ hook_event_name: 'PostToolUse', tool_name: 'AskUserQuestion' }, { hook_event_name: 'Stop', tool_name: undefined }, { hook_event_name: 'UserPromptSubmit', tool_name: undefined }]) {
    writeFileSync(join(dir, 'sess-1.json'), '{}');
    silent(run({ session_id: 'sess-1', cwd: 'C:/x', ...ev }, { MC_SPOOL_DIR: dir }));
    assert.ok(!existsSync(join(dir, 'sess-1.json')), ev.hook_event_name);
  }
  rmSync(dir, { recursive: true });
});

test('failure paths exit 0 silently and fast', opts, () => {
  const dir = tmp();
  const blocker = join(dir, 'file');
  writeFileSync(blocker, 'x');
  const cases = [
    run(ask(), { MC_SPOOL_DIR: join(blocker, 'sub') }),
    run(null, { MC_SPOOL_DIR: dir }, '{not json'),
    run(null, { MC_SPOOL_DIR: dir }, ''),
  ];
  // Malformed and empty input never start node (1 s, the hook's budget). The unwritable folder does, and on a
  // slow Windows box node's own startup is 0.4-0.9 s, so that case gets a looser bound than the budget.
  cases.forEach((r, i) => { silent(r); const max = i === 0 ? 2000 : 1000; assert.ok(r.ms < max, `case ${i}: ${r.ms} ms`); });
  rmSync(dir, { recursive: true });
});

test('a hanging node is cut off, not waited for', { skip: !hasTimeout && 'bash or timeout not available' }, () => {
  const dir = tmp(), bin = join(dir, 'bin');
  mkdirSync(bin);
  writeFileSync(join(bin, 'node'), '#!/usr/bin/env bash\nsleep 5\n', { mode: 0o755 });
  const toBash = p => p.replace(/\\/g, '/').replace(/^([A-Za-z]):/, (_, d) => `/${d.toLowerCase()}`);
  const PATH = `${toBash(bin)}:${process.env.PATH}`;
  const r = run(ask(), { MC_SPOOL_DIR: join(dir, 'spool'), PATH });
  silent(r);
  // The hook cuts node off after 0.6 s; bash and timeout themselves cost up to ~0.5 s more on a slow Windows box.
  // The stand-in sleeps 5 s, so anything under 2.5 s shows it was cut off.
  assert.ok(r.ms < 2500, `${r.ms} ms`);
  rmSync(dir, { recursive: true });
});

test('a session id with a path separator writes nothing', opts, () => {
  const dir = tmp();
  silent(run(ask({ session_id: '../evil' }), { MC_SPOOL_DIR: join(dir, 'spool') }));
  silent(run(ask({ session_id: 'a/b' }), { MC_SPOOL_DIR: join(dir, 'spool') }));
  assert.deepEqual(files(dir), []);
  rmSync(dir, { recursive: true });
});
