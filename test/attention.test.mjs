import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
// Independent of this machine's .env: pin the exclusion pattern before the modules read it
// (an existing env var wins over .env, and static imports would load first).
process.env.MC_EXCLUDE = String.raw`secret[\s_-]?project`;
const { parseDialog, listAttention } = await import('../lib/attention.mjs');

const screen = name => readFileSync(new URL(`./fixtures/screens/${name}.txt`, import.meta.url), 'utf8');
const PLAN_GATE = screen('plan-gate');

test('parseDialog reads a plan-gate question and its options off a pane screen', () => {
  const d = parseDialog(PLAN_GATE);
  assert.equal(d.title, 'Plan gate');
  assert.match(d.question, /^ACME-175 plan written to .* Approve\?$/);
  assert.deepEqual(d.options, ['Approve (Recommended)', 'Put it on ADR-0034 instead', 'Revise', 'Abort']);
  assert.deepEqual(d.notes, [
    'Implement as written: ADR-0033 A2, Proposed status, regenerate the index, open the PR.',
    'Make it ADR-0034 A1, amending D3, where the config-key escalation was last stated.',
    'Change something else in the plan before any code is written.',
    'Stop; the worktree stays and nothing is committed.',
  ]);
  assert.equal(d.multi, false);
  assert.equal(d.cursor, 0);
});

test('parseDialog reads the 2.1.348 single-question screen (lowercase footer, "Ask · title", plain question)', () => {
  const d = parseDialog(screen('ask-single'));
  assert.equal(d.title, 'Plan gate');
  assert.equal(d.question, 'Approve the plan for ACME-1 (widget refactor)?');
  assert.deepEqual(d.options, ['Approve', 'Revise', 'Abort']);
  assert.deepEqual(d.notes, ['Start implementing as planned', 'Change the plan first', 'Stop here']);
  assert.equal(d.cursor, 0);
  assert.equal(d.multi, false);
  assert.equal(parseDialog(screen('ask-single-down')).cursor, 1);
});

test('parseDialog joins a 2.1.348 │-bordered long question', () => {
  const d = parseDialog(screen('ask-long'));
  assert.equal(d.title, 'Plan gate');
  assert.match(d.question, /^Approve the plan for ACME-2\? It refactors the widget loader .* Reply Approve to start\.$/);
  assert.deepEqual(d.options, ['Approve (Recommended)', 'Revise']);
  assert.equal(d.multi, false);
});

test('parseDialog flags the 2.1.348 multi-question dialog', () => {
  const d = parseDialog(screen('ask-multi'));
  assert.equal(d.multi, true);
  assert.deepEqual(d.options, ['Red', 'Blue']);
});

test('parseDialog ignores screens without a live dialog', () => {
  assert.equal(parseDialog('Next:\n1. (you) do a thing\n2. (me) do another\n❯ '), null);
  assert.equal(parseDialog(''), null);
});

test('parseDialog ignores a dialog quoted in session output: the footer must be the real one, at the bottom', () => {
  const idle = ['', '────', '❯ ', '────', '  ~/acme tokens: 1K', '  ⏸ manual mode on'];
  // Prose quoting the footer under an "Ask · Plan gate" list.
  assert.equal(parseDialog(['⏺ The dialog looks like:', '  Ask · Plan gate', '', '  Approve?', '  ❯ 1. Approve', '  2. Revise',
    '  Its footer reads "↑/↓ to navigate · enter to select · esc to cancel".', ...idle].join('\n')), null);
  // A fixture printed in full, with a different prompt open below it.
  assert.equal(parseDialog([screen('ask-single'), '', '⏺ Bash(rm -rf build)', '  Do you want to proceed?', '  ❯ 1. Yes', '    2. No', '',
    '  Esc to cancel · Tab to amend'].join('\n')), null);
  assert.equal(parseDialog([screen('ask-single'), ...idle].join('\n')), null);
});

test('parseDialog flags a multi-question dialog by its tab bar or its footer alone, wrapped or not', () => {
  const body = ['', '  Which colour?', '  ❯ 1. Red', '    2. Blue', '    3. Type something else', ''];
  const single = '  ↑/↓ to navigate · enter to select · esc to cancel';
  for (const bar of [['  Ask  Colour   Size   Submit'], ['  Ask  Colour of the widget   Size of the widget   Material of the', '  widget   Submit']]) {
    assert.equal(parseDialog([...bar, ...body, single].join('\n')).multi, true, bar.join('|'));
  }
  assert.equal(parseDialog(['  Ask · Colour', ...body, '  ↑/↓ to navigate · ←/→ to switch ·', '  enter to select · esc to cancel'].join('\n')).multi, true);
  assert.equal(parseDialog(['  Ask · Colour', ...body, single].join('\n')).multi, false);
});

test('listAttention flags waiting or blocked sessions, with the question when herdr can show it', async () => {
  const sessions = [
    { id: 'a', name: 'ACME-175', alive: true, status: 'waiting', cwd: 'C:/dev/Development/Project Acme' },
    { id: 'b', name: 'other', alive: true, status: 'idle', cwd: 'C:/x' },
    { id: 'c', name: 'vscode-only', alive: true, status: 'waiting', cwd: 'C:/y' },
    { id: 'd', name: 'vault', alive: true, status: 'waiting', cwd: 'C:/dev/Development/Secret Project' },
  ];
  const snap = { online: true, agents: [
    { agent_session: { value: 'a' }, session: 'acme', pane_id: 'w4:p1', agent_status: 'blocked', terminal_title_stripped: 'ACME-175 implement' },
    { agent_session: { value: 'd' }, session: 'acme', pane_id: 'w5:p1', agent_status: 'blocked', terminal_title_stripped: 'vault' },
  ] };
  const reads = [];
  const r = await listAttention(sessions, snap, async (s, p) => { reads.push(p); return PLAN_GATE; });
  assert.deepEqual(r.map(x => [x.name, x.title, x.options.length]), [['ACME-175', 'Plan gate', 4], ['vscode-only', null, 0], ['vault', null, 0]]);
  // The excluded session is flagged, but its screen is never read.
  assert.deepEqual(reads, ['w4:p1']);
});

test('listAttention: an idle session whose last turn handed you something counts, with its items', async () => {
  const sessions = [
    { id: 'idle-asked', name: 'review', alive: true, status: 'idle', cwd: 'C:/x' },
    { id: 'idle-done', name: 'done', alive: true, status: 'idle', cwd: 'C:/y' },
  ];
  const handedOff = async s => s.id === 'idle-asked' ? { why: 'action', ask: 'Ratify ADR-0040', items: ['Ratify ADR-0040', 'Decide D11'] } : null;
  const r = await listAttention(sessions, { online: false }, async () => null, async () => [], handedOff);
  assert.deepEqual(r.map(a => [a.name, a.question, a.items.length]), [['review', 'Ratify ADR-0040', 2]]);
});

test('listAttention marks a plan-gate dialog as a gate, and any other question as not', async () => {
  const sessions = [{ id: 'a', name: 'ACME-175', alive: true, status: 'waiting', cwd: 'C:/x' }, { id: 'c', name: 'plain', alive: true, status: 'waiting', cwd: 'C:/y' }];
  const snap = { online: true, agents: [{ agent_session: { value: 'a' }, session: 'acme', pane_id: 'w4:p1', agent_status: 'blocked', terminal_title_stripped: 'x' }] };
  const r = await listAttention(sessions, snap, async () => PLAN_GATE);
  assert.deepEqual(r.map(x => [x.name, x.gate]), [['ACME-175', true], ['plain', false]]);
});

// Spool (MC_SPOOL=1): a hook-recorded question stands in for the screen scrape. The provider is passed in explicitly.
const spoolDialog = { title: 'Pick', question: 'Which ACME plan?', options: ['A', 'B'], notes: ['first', ''], multi: false };
const spoolOf = async () => new Map([['a', spoolDialog], ['d', spoolDialog]]);

test('listAttention: a spool record gives the question, and the pane is not read', async () => {
  const sessions = [{ id: 'a', name: 'ACME-1', alive: true, status: 'waiting', cwd: 'C:/x' }];
  const snap = { online: true, agents: [{ agent_session: { value: 'a' }, session: 'acme', pane_id: 'w4:p1', agent_status: 'blocked', terminal_title_stripped: 'x' }] };
  let reads = 0;
  const r = await listAttention(sessions, snap, async () => { reads++; return PLAN_GATE; }, async () => [], async () => null, spoolOf);
  assert.deepEqual(r.map(x => [x.title, x.question, x.options, x.notes, x.gate]), [['Pick', 'Which ACME plan?', ['A', 'B'], ['first', ''], false]]);
  assert.equal(r[0].pane.id, 'w4:p1');
  assert.equal(reads, 0);
});

test('listAttention: a spool record needs no herdr agent', async () => {
  const sessions = [{ id: 'a', name: 'ACME-1', alive: true, status: 'waiting', cwd: 'C:/x' }];
  const r = await listAttention(sessions, { online: false }, async () => assert.fail('read'), async () => [], async () => null, spoolOf);
  assert.deepEqual(r.map(x => [x.name, x.pane, x.question, x.options]), [['ACME-1', null, 'Which ACME plan?', ['A', 'B']]]);
});

test('listAttention: an excluded folder ignores its spool record and is not read', async () => {
  const sessions = [{ id: 'd', name: 'vault', alive: true, status: 'waiting', cwd: 'C:/dev/Development/Secret Project' }];
  const snap = { online: true, agents: [{ agent_session: { value: 'd' }, session: 'acme', pane_id: 'w5:p1', agent_status: 'blocked', terminal_title_stripped: 'vault' }] };
  const r = await listAttention(sessions, snap, async () => assert.fail('read'), async () => [], async () => null, spoolOf);
  assert.deepEqual(r.map(x => [x.name, x.title, x.question, x.options]), [['vault', null, null, []]]);
});

test('listAttention: without a spool record the screen is still scraped', async () => {
  const sessions = [{ id: 'z', name: 'ACME-2', alive: true, status: 'waiting', cwd: 'C:/x' }];
  const snap = { online: true, agents: [{ agent_session: { value: 'z' }, session: 'acme', pane_id: 'w6:p1', agent_status: 'blocked', terminal_title_stripped: 'x' }] };
  const reads = [];
  const r = await listAttention(sessions, snap, async (s, p) => { reads.push(p); return PLAN_GATE; }, async () => [], async () => null, spoolOf);
  assert.deepEqual(reads, ['w6:p1']);
  assert.equal(r[0].title, 'Plan gate');
});
