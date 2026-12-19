import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, appendFileSync, rmSync } from 'node:fs';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import os from 'node:os';
import { blank, scanToolLines, scanTools, mcpKey, toolsFor, mergeTools } from '../lib/mcp-tools.mjs';

const delta = (at, names, extra = {}, cwd = 'C:\\dev\\acme-app') => JSON.stringify({ type: 'attachment', timestamp: at, cwd, sessionId: 's1',
  attachment: { type: 'deferred_tools_delta', addedNames: names, addedLines: ['secret line'], removedNames: [], surfacedNames: names,
    surfacedDefinitions: Object.entries(extra).map(([name, description]) => ({ name, listing: 'abc', definition: { name, description, input_schema: { type: 'object', secret: 'schema' } } })) } });
const NONE = /(?!)/;

test('mcpKey normalizes a server name as Claude Code does', () => {
  assert.equal(mcpKey('acme_global'), 'acme_global');
  assert.equal(mcpKey('claude.ai Acme Docs'), 'claude_ai_Acme_Docs');
  assert.equal(mcpKey('claude.ai  Acme (Docs) '), 'claude_ai_Acme_Docs');
  assert.equal(mcpKey('plugin:acme-plug:srv'), 'plugin_acme-plug_srv');
});

test('the newest session that offered a server wins, per server, and ties keep the later one', () => {
  const one = names => scanToolLines([delta(names[0], names.slice(1))], blank(), NONE);
  const states = [one(['2026-12-02T10:00:00Z', 'mcp__acme_global__old', 'mcp__other__x', 'CronCreate']), one(['2026-12-03T10:00:00Z', 'mcp__acme_global__new_a', 'mcp__acme_global__new_b']),
    one(['2026-12-01T10:00:00Z', 'mcp__acme_global__older']), one(['2026-12-03T10:00:00Z', 'mcp__acme_global__tie'])];
  const m = mergeTools(states);
  assert.deepEqual(toolsFor('acme_global', m), { at: Date.parse('2026-12-03T10:00:00Z'), tools: [{ name: 'tie' }] });
  assert.deepEqual(toolsFor('other', m).tools, [{ name: 'x' }]);
  assert.equal(toolsFor('acme_none', m), null);
});

test('within one session a later record adds to a server\'s tools and removes the ones it names, rather than replacing them', () => {
  const st = blank(), gone = JSON.parse(delta('2026-12-04T10:00:00Z', ['mcp__acme__d']));
  gone.attachment.removedNames = ['mcp__acme__b', 'CronCreate'];
  scanToolLines([delta('2026-12-02T10:00:00Z', ['mcp__acme__a', 'mcp__acme__b', 'mcp__other__x']), delta('2026-12-03T10:00:00Z', ['mcp__acme__c', 'mcp__acme__a']),
    JSON.stringify(gone)], st, NONE);
  const m = mergeTools([st]);
  assert.deepEqual(toolsFor('acme', m), { at: Date.parse('2026-12-04T10:00:00Z'), tools: [{ name: 'a' }, { name: 'c' }, { name: 'd' }] });
  assert.deepEqual(toolsFor('other', m), { at: Date.parse('2026-12-02T10:00:00Z'), tools: [{ name: 'x' }] });
});

test('a connector and a plugin server are found by their normalized names', () => {
  const st = blank();
  scanToolLines([delta('2026-12-03T10:00:00Z', ['mcp__claude_ai_Acme_Docs__read', 'mcp__plugin_p_s__go'])], st, NONE);
  const m = mergeTools([st]);
  assert.deepEqual(toolsFor('claude.ai Acme Docs', m).tools, [{ name: 'read' }]);
  assert.deepEqual(toolsFor('plugin:p:s', m).tools, [{ name: 'go' }]);
});

test('descriptions are kept by full name, trimmed to 200 characters, newest first', () => {
  const st = blank();
  scanToolLines([delta('2026-12-02T10:00:00Z', ['mcp__acme__a'], { mcp__acme__a: 'old text' }),
    delta('2026-12-03T10:00:00Z', ['mcp__acme__a', 'mcp__acme__b'], { mcp__acme__a: `${'x'.repeat(300)}`, mcp__acme__b: '  hello  ' }),
    delta('2026-12-01T10:00:00Z', ['mcp__acme__a'], { mcp__acme__a: 'oldest' })], st, NONE);
  const t = toolsFor('acme', mergeTools([st])).tools;
  assert.equal(t[0].desc.length, 200);
  assert.deepEqual(t[1], { name: 'b', desc: 'hello' });
});

test('malformed lines, other records and an excluded cwd are skipped', () => {
  const st = blank();
  scanToolLines(['{"type":"attachment","attachment":{"type":"deferred_tools_delta"', 'not json "deferred_tools_delta"', JSON.stringify({ type: 'user', text: 'deferred_tools_delta' }),
    delta('2026-12-03T10:00:00Z', ['mcp__acme_hidden__x'], {}, 'C:\\dev\\acme-secret'), delta('2026-12-03T10:00:00Z', ['mcp__acme_ok__x'])], st, /acme-secret/);
  const m = mergeTools([st]);
  assert.equal(toolsFor('acme_hidden', m), null);
  assert.deepEqual(toolsFor('acme_ok', m).tools, [{ name: 'x' }]);
});

test('the kept state holds names, descriptions and times only', () => {
  const st = blank();
  scanToolLines([delta('2026-12-03T10:00:00Z', ['mcp__acme__a'], { mcp__acme__a: 'does a' })], st, NONE);
  const text = JSON.stringify(st);
  for (const s of ['secret', 'schema', 'abc', 'C:', 's1', 'acme-app']) assert.ok(!text.includes(s), s);
});

test('scanTools reads only what a transcript gained, skips excluded paths and never opens them', async () => {
  const tmp = mkdtempSync(join(os.tmpdir(), 'cleon-tools-'));
  try {
    const mk = (d, f) => { mkdirSync(join(tmp, d), { recursive: true }); return join(tmp, d, f); };
    const a = mk('acme-app', 'one.jsonl'), hidden = mk('acme-secret', 'two.jsonl');
    writeFileSync(a, `${delta('2026-12-03T10:00:00Z', ['mcp__acme__a'])}\n`);
    writeFileSync(hidden, `${delta('2026-12-04T10:00:00Z', ['mcp__acme_hidden__a'])}\n`);
    const opened = [];
    const io = async (p, m) => { opened.push(p); return open(p, m); };
    let t = 0;
    const state = new Map(), args = { dir: tmp, exclude: /acme-secret/, now: () => t, state, open: io };
    let m = await scanTools(args);
    assert.deepEqual(toolsFor('acme', m).tools, [{ name: 'a' }]);
    assert.equal(toolsFor('acme_hidden', m), null);
    assert.deepEqual(opened, [a], 'the excluded transcript is never opened');
    t = 40_000; // nothing changed: statted, not opened
    await scanTools(args);
    assert.equal(opened.length, 1);
    appendFileSync(a, `${delta('2026-12-05T10:00:00Z', ['mcp__acme__a', 'mcp__acme__b'])}\n{"half`);
    t = 50_000; // within 30 s of the last read: the old answer
    assert.equal(toolsFor('acme', await scanTools(args)).tools.length, 1);
    t = 80_000;
    m = await scanTools(args);
    assert.deepEqual(toolsFor('acme', m).tools, [{ name: 'a' }, { name: 'b' }]);
    appendFileSync(a, `":1}\n${delta('2026-12-06T10:00:00Z', ['mcp__acme__c'])}\n`); // the unfinished line is read again, whole
    t = 200_000;
    assert.deepEqual(toolsFor('acme', await scanTools(args)).tools, [{ name: 'a' }, { name: 'b' }, { name: 'c' }]);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});

test('a record whose folder cannot be checked against the exclusion is skipped', () => {
  const st = blank(), bare = JSON.parse(delta('2026-12-03T10:00:00Z', ['mcp__acme_hidden__x']));
  delete bare.cwd;
  scanToolLines([JSON.stringify(bare)], st, /acme-secret/);
  assert.equal(toolsFor('acme_hidden', mergeTools([st])), null);
});

test('a server whose key holds a double underscore or ends in one gets its own tools back', () => {
  const st = blank();
  scanToolLines([delta('2026-12-03T10:00:00Z', ['mcp__acme__dev___get', 'mcp__my-srv___list', 'mcp__acme__plain'], { mcp__acme__dev___get: 'gets' })], st, NONE);
  const m = mergeTools([st]);
  assert.equal(mcpKey('acme (dev)'), 'acme__dev_');
  assert.deepEqual(toolsFor('acme (dev)', m).tools, [{ name: 'get', desc: 'gets' }]);
  assert.deepEqual(toolsFor('my-srv.', m).tools, [{ name: 'list' }]);
});

test('two scans at once share one read, so a transcript is read once and its offset moves once', async () => {
  const tmp = mkdtempSync(join(os.tmpdir(), 'cleon-tools-'));
  try {
    mkdirSync(join(tmp, 'p'));
    const f = join(tmp, 'p', 'one.jsonl');
    writeFileSync(f, `${delta('2026-12-03T10:00:00Z', ['mcp__acme__a'])}\n`);
    let n = 0, t = 0;
    const args = { dir: tmp, exclude: NONE, now: () => t, state: new Map(), open: async (p, m) => { n++; return open(p, m); } };
    await scanTools(args);
    appendFileSync(f, `${delta('2026-12-04T10:00:00Z', ['mcp__acme__b'])}\n`);
    t = 40_000;
    const [x, y] = await Promise.all([scanTools(args), scanTools(args)]);
    assert.equal(n, 2);
    assert.equal(x, y);
    appendFileSync(f, `${delta('2026-12-05T10:00:00Z', ['mcp__acme__c'])}\n`);
    t = 80_000;
    assert.deepEqual(toolsFor('acme', await scanTools(args)).tools, [{ name: 'a' }, { name: 'b' }, { name: 'c' }]);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
