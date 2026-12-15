import { test } from 'node:test';
import assert from 'node:assert/strict';
import { say, interrupt, looksLikeMergeAuth, checkText } from '../lib/say.mjs';

// A stub herdr: records every call and every log line. `status` is the agent's herdr status.
function stub({ status = 'idle', cwd = 'C:/dev/acme-app', alive = true, pane = true, excluded = false, fail = null } = {}) {
  const st = { calls: [], logs: [] };
  const sessions = [{ id: 'ACME-s1', cwd, alive }];
  const agent = pane ? { session: 'h1', pane_id: 'p1', agent_status: status } : null;
  return { st, deps: {
    sessions: async () => sessions,
    snapshot: async () => ({ online: true }),
    agentFor: async () => agent,
    excluded: () => excluded,
    prompt: async (a, text) => { st.calls.push(['prompt', a.pane_id, text]); return fail ?? { ok: true }; },
    key: async (a, k) => { st.calls.push(['key', a.pane_id, k]); return fail ?? { ok: true }; },
    log: async e => { st.logs.push(e); },
  } };
}
const refused = (r, why) => { assert.equal(r.ok, false); if (why) assert.match(r.reason, why); };
const untouched = st => { assert.deepEqual(st.calls, []); assert.deepEqual(st.logs, []); };

test('say sends exactly the text to an idle or done session and logs one line', async () => {
  for (const status of ['idle', 'done']) {
    const { st, deps } = stub({ status });
    assert.deepEqual(await say({ id: 'ACME-s1', text: 'please run the tests' }, deps), { ok: true });
    assert.deepEqual(st.calls, [['prompt', 'p1', 'please run the tests']]);
    assert.equal(st.logs.length, 1);
    assert.equal(st.logs[0].kind, 'say');
    assert.equal(st.logs[0].session, 'ACME-s1');
    assert.equal(st.logs[0].project, 'acme-app');
    assert.equal(st.logs[0].length, 20);
    assert.equal(st.logs[0].text, 'please run the tests');
    assert.match(st.logs[0].at, /^\d{4}-\d\d-\d\dT/);
  }
});

test('interrupt presses esc in a working session and logs one line without text', async () => {
  const { st, deps } = stub({ status: 'working' });
  assert.deepEqual(await interrupt({ id: 'ACME-s1' }, deps), { ok: true });
  assert.deepEqual(st.calls, [['key', 'p1', 'esc']]);
  assert.equal(st.logs.length, 1);
  assert.equal(st.logs[0].kind, 'interrupt');
  assert.ok(!('text' in st.logs[0]) && !('length' in st.logs[0]));
});

test('say refuses a working, blocked or unknown session; nothing is called or logged', async () => {
  for (const [status, why] of [['working', /mid-turn/], ['blocked', /question/], ['unknown', /unknown/], ['starting', /unknown/]]) {
    const { st, deps } = stub({ status });
    refused(await say({ id: 'ACME-s1', text: 'hello' }, deps), why);
    untouched(st);
  }
});

test('say and interrupt refuse a session that is not in a pane, excluded, not running or unknown', async () => {
  for (const [opts, id, why] of [[{ pane: false }, 'ACME-s1', /herdr pane/], [{ excluded: true }, 'ACME-s1', /excluded/],
    [{ alive: false }, 'ACME-s1', /isn't running/], [{}, 'ACME-nope', /isn't running/], [{}, undefined, /no session/]]) {
    const a = stub({ ...opts, status: 'idle' }), b = stub({ ...opts, status: 'working' });
    refused(await say({ id, text: 'hello' }, a.deps), why); untouched(a.st);
    refused(await interrupt({ id }, b.deps), why); untouched(b.st);
  }
});

test('interrupt refuses an idle, done or blocked session', async () => {
  for (const status of ['idle', 'done', 'blocked', 'unknown']) {
    const { st, deps } = stub({ status });
    refused(await interrupt({ id: 'ACME-s1' }, deps));
    untouched(st);
  }
});

test('say refuses empty, over-long and control-character text', async () => {
  for (const [text, why] of [['', /nothing/], ['   ', /nothing/], [undefined, /nothing/], [42, /nothing/], ['x'.repeat(2001), /too long/],
    ['a\nb', /one line/], ['a\tb', /one line/], ['a\x1b[A', /one line/], ['a\rb', /one line/]]) {
    const { st, deps } = stub();
    refused(await say({ id: 'ACME-s1', text }, deps), why);
    untouched(st);
  }
  assert.equal(checkText('x'.repeat(2000)), null);
  const ok = stub();
  assert.equal((await say({ id: 'ACME-s1', text: 'x'.repeat(2000) }, ok.deps)).ok, true);
});

// The plugin's matcher is /^\s*merge\s+#?(\d{1,9})\s*$/i; these forms are refused, and so is more.
const REFUSED = ['merge 12', 'merge #12', 'MERGE 12', 'Merge #0012', '  merge   12  ', 'merge\u00a012', 'merge\u2003#12',
  'merge 123456789', 'merge 1234567890', 'merge\u200b 12'];
const PASSING = ['merge 12 now', 'please merge 12', 'merge PR 12', 'merge #12.', 'merge12', 'merge', 'merge #', 'merge #-1',
  'Merge PR #12 for ACME-1.', 'merge \uff11\uff12'];

test('say refuses text that looks like a typed merge authorization, before herdr is called', async () => {
  for (const text of REFUSED) {
    assert.equal(looksLikeMergeAuth(text), true, JSON.stringify(text));
    const { st, deps } = stub();
    refused(await say({ id: 'ACME-s1', text }, deps), /merge authorization/);
    untouched(st);
  }
});

test('say lets near-misses of the merge authorization through', async () => {
  for (const text of PASSING) {
    assert.equal(looksLikeMergeAuth(text), false, JSON.stringify(text));
    const { st, deps } = stub();
    assert.equal((await say({ id: 'ACME-s1', text }, deps)).ok, true, JSON.stringify(text));
    assert.deepEqual(st.calls, [['prompt', 'p1', text]]);
    assert.equal(st.logs.length, 1);
  }
});

test('a herdr failure is reported, agent_blocked is mapped, and nothing is logged', async () => {
  const blocked = stub({ fail: { ok: false, out: JSON.stringify({ error: { code: 'agent_blocked' } }), reason: 'x' } });
  refused(await say({ id: 'ACME-s1', text: 'hello' }, blocked.deps), /question/);
  assert.deepEqual(blocked.st.logs, []);
  const other = stub({ status: 'working', fail: { ok: false, out: 'nope', reason: 'timed out' } });
  refused(await interrupt({ id: 'ACME-s1' }, other.deps), /herdr refused: timed out/);
  assert.deepEqual(other.st.logs, []);
});
