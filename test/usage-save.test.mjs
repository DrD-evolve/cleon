import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, appendFile, rm, readFile, readdir, utimes, open } from 'node:fs/promises';
import { join } from 'node:path';
import os from 'node:os';
import { scanUsage } from '../lib/usage.mjs';

const reply = (id, ts, o) => JSON.stringify({ type: 'assistant', timestamp: ts, requestId: `r${id}`,
  message: { id: `m${id}`, model: 'claude-opus-5-5', usage: { input_tokens: 1, output_tokens: o, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 }, content: [] } });
const user = (ts, content, cwd) => JSON.stringify({ type: 'user', timestamp: ts, cwd, message: { content } });

// A ledger scan over one transcript, in a temporary folder, with console.error collected.
async function withLedger(fn) {
  const dir = await mkdtemp(join(os.tmpdir(), 'cleon-usage-'));
  const store = join(dir, 'ledger.json'), tdir = join(dir, 'projects', 'C--dev-repo'), file = join(tdir, 's1.jsonl');
  await mkdir(tdir, { recursive: true });
  await writeFile(file, `${user('2026-11-03T10:00:00Z', 'hi', 'C:/dev/repo')}\n${reply(1, '2026-11-03T10:01:00Z', 1000)}\n`);
  const orig = console.error, logged = [];
  console.error = (...a) => logged.push(a.join(' '));
  try { await fn({ dir, store, file, projects: join(dir, 'projects'), logged }); } finally { console.error = orig; await rm(dir, { recursive: true, force: true }); }
}

test('a ledger save that fails leaves the old ledger whole, is logged once with its reason, and is tried again', async () => {
  await withLedger(async ({ store, file, projects, logged, dir }) => {
    await scanUsage({ dir: projects, store });
    const before = await readFile(store, 'utf8');
    await appendFile(file, `${reply(2, '2026-11-03T10:02:00Z', 500)}\n`);
    const half = async (p, data) => { await writeFile(p, data.slice(0, 10)); throw new Error('disk full'); };
    await scanUsage({ dir: projects, store, io: { writeFile: half } });
    await scanUsage({ dir: projects, store, io: { writeFile: half } });
    assert.equal(await readFile(store, 'utf8'), before);
    JSON.parse(await readFile(store, 'utf8'));
    assert.equal(logged.length, 1);
    assert.match(logged[0], /disk full/);
    await scanUsage({ dir: projects, store }); // nothing changed since, but the last save failed
    assert.notEqual(await readFile(store, 'utf8'), before);
    assert.deepEqual((await readdir(dir)).filter(n => n.endsWith('.tmp')), []);
  });
});

test('a ledger that does not parse is moved aside under a dated name, not overwritten', async () => {
  await withLedger(async ({ store, projects, logged, dir }) => {
    await writeFile(store, '{"version":4,"files":{"C--dev-gone/old.jsonl":{"offset":9');
    await scanUsage({ dir: projects, store });
    const aside = (await readdir(dir)).filter(n => /^ledger\.corrupt-\d{4}-\d{2}-\d{2}\.json$/.test(n));
    assert.equal(aside.length, 1);
    assert.ok((await readFile(join(dir, aside[0]), 'utf8')).includes('C--dev-gone'));
    assert.deepEqual(Object.keys(JSON.parse(await readFile(store, 'utf8')).files), ['C--dev-repo/s1.jsonl']);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /did not parse/);
  });
});

test("a missing ledger starts blank without comment, and a crash's old temporary file beside it is cleaned up", async () => {
  await withLedger(async ({ store, projects, logged, dir }) => {
    const stale = join(dir, 'ledger.json.1.1.tmp');
    await writeFile(stale, 'x');
    const past = new Date(Date.now() - 10 * 60e3);
    await utimes(stale, past, past);
    await scanUsage({ dir: projects, store });
    assert.deepEqual(logged, []);
    assert.deepEqual((await readdir(dir)).sort(), ['ledger.json', 'projects']);
  });
});

test('a ledger that cannot be moved aside is left in place and never saved over, until it can be', async () => {
  await withLedger(async ({ store, projects, logged, dir }) => {
    const text = '{"version":4,"files":{"C--dev-gone/old.jsonl":{"offset":9';
    await writeFile(store, text);
    const busy = async () => { throw Object.assign(new Error('busy'), { code: 'EBUSY' }); };
    await scanUsage({ dir: projects, store, io: { rename: busy } });
    await scanUsage({ dir: projects, store, io: { rename: busy } });
    assert.equal(await readFile(store, 'utf8'), text);
    assert.deepEqual((await readdir(dir)).filter(n => /corrupt|\.tmp$/.test(n)), []);
    await scanUsage({ dir: projects, store });
    assert.equal((await readdir(dir)).filter(n => /^ledger\.corrupt-/.test(n)).length, 1);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(store, 'utf8')).files), ['C--dev-repo/s1.jsonl']);
  });
});

test('a ledger that parses but has no files table is moved aside rather than crashing the scan or being overwritten', async () => {
  for (const body of ['{}', '[]', '{"version":4}', '{"version":4,"files":null}']) {
    await withLedger(async ({ store, projects, dir }) => {
      await writeFile(store, body);
      await scanUsage({ dir: projects, store });
      assert.equal((await readdir(dir)).filter(n => /^ledger\.corrupt-/.test(n)).length, 1, body);
      assert.deepEqual(Object.keys(JSON.parse(await readFile(store, 'utf8')).files), ['C--dev-repo/s1.jsonl']);
    });
  }
});

test('a ledger of another version is moved aside under a versioned name, logged once, and a new one started', async () => {
  await withLedger(async ({ store, projects, logged, dir }) => {
    await writeFile(store, '{"version":3,"files":{"C--dev-gone/old.jsonl":{"offset":9,"requests":7}}}');
    await scanUsage({ dir: projects, store });
    const aside = (await readdir(dir)).filter(n => /^ledger\.v3-\d{4}-\d{2}-\d{2}\.json$/.test(n));
    assert.equal(aside.length, 1);
    assert.equal(JSON.parse(await readFile(join(dir, aside[0]), 'utf8')).files['C--dev-gone/old.jsonl'].requests, 7);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(store, 'utf8')).files), ['C--dev-repo/s1.jsonl']);
    assert.equal(logged.length, 1);
    assert.match(logged[0], /version 3, not 4; moved to/);
  });
});

test('a transcript that vanishes between the listing and the read is skipped this scan and counted at the next', async () => {
  await withLedger(async ({ store, projects }) => {
    const second = join(projects, 'C--dev-repo', 's2.jsonl');
    await writeFile(second, `${user('2026-11-03T11:00:00Z', 'hi', 'C:/dev/repo')}
${reply(2, '2026-11-03T11:01:00Z', 500)}
`);
    const racy = (p, flags) => p.endsWith('s1.jsonl') ? Promise.reject(Object.assign(new Error('gone'), { code: 'ENOENT' })) : open(p, flags);
    const files = await scanUsage({ dir: projects, store, io: { open: racy } });
    assert.equal(files['C--dev-repo/s2.jsonl'].requests, 1);
    assert.equal(files['C--dev-repo/s1.jsonl']?.requests ?? 0, 0);
    assert.deepEqual(Object.keys(JSON.parse(await readFile(store, 'utf8')).files), ['C--dev-repo/s2.jsonl']);
    const again = await scanUsage({ dir: projects, store });
    assert.equal(again['C--dev-repo/s1.jsonl'].requests, 1);
    assert.equal(again['C--dev-repo/s2.jsonl'].requests, 1);
  });
});

test('two first scans at once share one load: the bad ledger is moved aside once, with no failed second move', async () => {
  await withLedger(async ({ store, projects, logged, dir }) => {
    await writeFile(store, '{"version":4,"files":{"C--dev-gone/old.jsonl":{"offset":9');
    await Promise.all([scanUsage({ dir: projects, store }), scanUsage({ dir: projects, store })]);
    assert.equal((await readdir(dir)).filter(n => /^ledger.corrupt-/.test(n)).length, 1);
    assert.ok(logged.length >= 1);
    for (const l of logged) assert.match(l, /moved to/);
    for (const l of logged) assert.doesNotMatch(l, /could not be moved/);
  });
});
