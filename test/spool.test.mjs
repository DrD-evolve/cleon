import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fromRecord, readSpool, writeExclude } from '../lib/spool.mjs';

const rec = (over = {}) => ({ event: 'PreToolUse', sessionId: 'acme-1', tool: 'AskUserQuestion', at: 1, questions: [
  { header: 'Pick', question: 'Which ACME plan?', multiSelect: false, options: [{ label: 'A', description: 'first' }, { label: 'B', description: '' }] }], ...over });

test('fromRecord maps the first question to the dialog shape', () => {
  assert.deepEqual(fromRecord(rec()), { title: 'Pick', question: 'Which ACME plan?', options: ['A', 'B'], notes: ['first', ''], multi: false });
});

test('fromRecord: no header is a null title, several questions are multi, a long question is clipped', () => {
  const r = rec();
  r.questions[0].header = '';
  r.questions.push(r.questions[0]);
  r.questions[0].question = 'x'.repeat(4000);
  const d = fromRecord(r);
  assert.equal(d.title, null);
  assert.equal(d.multi, true);
  assert.equal(d.question.length, 3000);
});

test('fromRecord returns null without a usable question or options', () => {
  for (const r of [null, {}, rec({ questions: [] }), rec({ questions: [{ question: ' ', options: [{ label: 'A' }] }] }),
    rec({ questions: [{ question: 'Q?', options: [] }] }), rec({ questions: [{ question: 'Q?' }] })]) assert.equal(fromRecord(r), null);
});

test('readSpool reads each record by session id and skips bad files', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cleon-spool-read-'));
  writeFileSync(join(dir, 'acme-1.json'), JSON.stringify(rec()));
  writeFileSync(join(dir, 'bad.json'), '{nope');
  writeFileSync(join(dir, 'empty.json'), JSON.stringify(rec({ questions: [] })));
  writeFileSync(join(dir, 'notes.txt'), 'x');
  const m = await readSpool(dir);
  assert.deepEqual([...m.keys()], ['acme-1']);
  assert.equal(m.get('acme-1').question, 'Which ACME plan?');
  rmSync(dir, { recursive: true });
});

test('readSpool: a missing folder is an empty map', async () => {
  assert.equal((await readSpool(join(tmpdir(), 'cleon-no-such-spool-dir'))).size, 0);
});

test('writeExclude hands the hook the pattern as <spool>/.exclude, empty when unset, and readSpool skips it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'cleon-spool-excl-'));
  await writeExclude(dir, 'secret[-_ ]?project');
  assert.equal(readFileSync(join(dir, '.exclude'), 'utf8'), 'secret[-_ ]?project');
  await writeExclude(dir, null);
  assert.equal(readFileSync(join(dir, '.exclude'), 'utf8'), '');
  assert.equal((await readSpool(dir)).size, 0);
  rmSync(dir, { recursive: true });
});
