import { test } from 'node:test';
import assert from 'node:assert/strict';
import { weekOf, blankWeek, cleanOutcome, addOutcome, editOutcome, tickOutcome, removeOutcome, carryOutcome, dropOutcome, weekView, noteBoxes, MAX_OUTCOMES } from '../lib/week.mjs';

// Pure functions only: no disk, no .env. The exclude pattern is passed in, so the machine's MC_EXCLUDE never matters.
const EX = /acme-secret/i;
const ctx = { known: ['ACME-App', 'ACME-Docs'], exclude: EX };
const WED = new Date(2026, 11, 2, 10).getTime(); // Wednesday 2 Dec 2026, local
const NEXT = new Date(2026, 11, 9, 10).getTime(); // the Wednesday after
let n = 0;
const id = () => `o${++n}`;
const ok = r => { assert.ok(r.ok, r.reason); return r.state; };
const add = (s, text, project, now = WED) => ok(addOutcome(s, { text, project }, ctx, now, id));

test('weekOf is the local Monday, from any day of the week', () => {
  assert.equal(weekOf(WED), '2026-11-30');
  assert.equal(weekOf(new Date(2026, 10, 30, 0, 5).getTime()), '2026-11-30');
  assert.equal(weekOf(new Date(2026, 11, 6, 23, 59).getTime()), '2026-11-30', 'Sunday belongs to the week before');
  assert.equal(weekOf(new Date(2026, 11, 7, 0, 1).getTime()), '2026-12-07');
});

test('an outcome is added, edited, ticked, unticked and removed', () => {
  let s = add(blankWeek(), '  Ship the <b>demo</b>  ', 'ACME-App');
  const [o] = weekView(s, WED).outcomes;
  assert.deepEqual(o, { id: o.id, text: 'Ship the demo', project: 'ACME-App', done: null, added: WED });
  s = ok(editOutcome(s, o.id, { text: 'Ship the demo to ACME', project: null }, ctx, WED));
  assert.equal(weekView(s, WED).outcomes[0].project, null);
  s = ok(tickOutcome(s, o.id, true, WED + 5));
  assert.equal(weekView(s, WED).outcomes[0].done, WED + 5);
  s = ok(tickOutcome(s, o.id, false, WED + 9));
  assert.equal(weekView(s, WED).outcomes[0].done, null);
  s = ok(removeOutcome(s, o.id, WED));
  assert.deepEqual(weekView(s, WED).outcomes, []);
  for (const r of [editOutcome(s, 'x', { text: 'a' }, ctx, WED), tickOutcome(s, 'x', true, WED), removeOutcome(s, 'x', WED)]) assert.deepEqual([r.ok, r.status, r.reason], [false, 404, 'no such outcome this week']);
});

test('a sixth outcome in one week is refused and the state is unchanged', () => {
  let s = blankWeek();
  for (let i = 0; i < MAX_OUTCOMES; i++) s = add(s, `outcome ${i}`);
  const before = JSON.stringify(s);
  const r = addOutcome(s, { text: 'one more' }, ctx, WED, id);
  assert.deepEqual([r.ok, r.status, r.reason], [false, 409, 'a week holds at most 5 outcomes']);
  assert.equal(JSON.stringify(s), before);
});

test('text must say something, and nothing invisible or markup counts', () => {
  for (const text of [undefined, '', '   ']) assert.equal(cleanOutcome({ text }, ctx).reason, 'say what the outcome is');
  assert.equal(cleanOutcome({ text: '\u200b\u202e<br>' }, ctx).reason, 'the outcome has no text left once cleaned');
  assert.equal(cleanOutcome({ text: 'x'.repeat(500) }, ctx).fields.text.length, 200);
  assert.equal(cleanOutcome({ text: 'a\u202eb' }, ctx).fields.text, 'a b');
});

test('an outcome that names an excluded project is refused, without echoing the text', () => {
  for (const input of [{ text: 'finish acme-secret work' }, { text: 'fine', project: 'acme-secret' }]) {
    const r = cleanOutcome(input, { known: ['acme-secret'], exclude: EX });
    assert.equal(r.ok, false); assert.equal(r.status, 409);
    assert.ok(!r.reason.includes('acme-secret'));
  }
  assert.equal(cleanOutcome({ text: 'fine' }, ctx).ok, true);
});

test('a project the candidates do not carry is refused; the outcome\'s own current one is kept', () => {
  assert.equal(cleanOutcome({ text: 'a', project: 'Nope' }, ctx).reason, 'not a project the candidates carry');
  assert.equal(cleanOutcome({ text: 'a', project: 'Old' }, { ...ctx, current: 'Old' }).ok, true);
  assert.equal(cleanOutcome({ text: 'a', project: '' }, ctx).fields.project, null);
  assert.equal(cleanOutcome({ text: 'a', project: 5 }, ctx).ok, false);
});

test('next week: unfinished outcomes are offered, finished ones are not, and nothing carries over on its own', () => {
  let s = add(blankWeek(), 'open one', 'ACME-App');
  s = add(s, 'done one');
  const [open, done] = weekView(s, WED).outcomes;
  s = ok(tickOutcome(s, done.id, true, WED));
  const v = weekView(s, NEXT);
  assert.deepEqual(v.outcomes, [], 'the new week starts empty');
  assert.deepEqual(v.offered, [{ id: open.id, text: 'open one', project: 'ACME-App' }]);
  assert.equal(carryOutcome(s, done.id, ctx, NEXT, id).status, 404, 'a finished one is not offered');
});

test('Carry copies into this week with a new id and settles the offer; Drop only settles it', () => {
  let s = add(blankWeek(), 'carry me', 'ACME-Docs');
  s = add(s, 'drop me');
  const [a, b] = weekView(s, WED).outcomes;
  s = ok(tickOutcome(s, a.id, true, WED)); s = ok(tickOutcome(s, a.id, false, WED));
  s = ok(carryOutcome(s, a.id, ctx, NEXT, id));
  let v = weekView(s, NEXT);
  assert.equal(v.outcomes.length, 1);
  assert.deepEqual({ ...v.outcomes[0], id: 0 }, { id: 0, text: 'carry me', project: 'ACME-Docs', done: null, added: NEXT });
  assert.notEqual(v.outcomes[0].id, a.id);
  assert.deepEqual(v.offered.map(o => o.id), [b.id]);
  s = ok(dropOutcome(s, b.id, NEXT));
  v = weekView(s, NEXT);
  assert.deepEqual(v.offered, []);
  assert.equal(v.outcomes.length, 1, 'Drop adds nothing');
  assert.equal(dropOutcome(s, b.id, NEXT).status, 404, 'settled once');
  assert.equal(carryOutcome(s, a.id, ctx, NEXT, id).status, 404, 'carried once');
});

test('Carry is checked again: the cap, and a project that is excluded now', () => {
  let s = add(blankWeek(), 'late', 'ACME-App');
  const [o] = weekView(s, WED).outcomes;
  let t = s;
  for (let i = 0; i < MAX_OUTCOMES; i++) t = add(t, `new ${i}`, null, NEXT);
  assert.equal(carryOutcome(t, o.id, ctx, NEXT, id).reason, 'a week holds at most 5 outcomes');
  assert.equal(carryOutcome(s, o.id, { ...ctx, exclude: /acme-app/i }, NEXT, id).status, 409);
});

test('only this week and last week are kept', () => {
  let s = add(blankWeek(), 'old');
  const LATER = new Date(2026, 11, 16, 10).getTime();
  s = add(s, 'new', null, LATER);
  assert.deepEqual(Object.keys(s.weeks), ['2026-12-14'], 'the week of 30 Nov is two weeks back');
  s = add(s, 'newer', null, new Date(2026, 11, 22, 10).getTime());
  assert.deepEqual(Object.keys(s.weeks).sort(), ['2026-12-14', '2026-12-21']);
});

test('in the hour after midnight on the Monday after a lost daylight-saving hour, last week is still last week', () => {
  const tz = process.env.TZ;
  process.env.TZ = 'America/Chicago'; // clocks went forward on Sunday 8 Mar 2026, so that week was 167 hours long
  try {
    const s = add(blankWeek(), 'Unfinished', null, new Date(2026, 2, 3, 10).getTime());
    const t = new Date(2026, 2, 9, 0, 30).getTime();
    assert.equal(weekOf(t), '2026-03-09');
    assert.deepEqual(weekView(s, t).offered.map(o => o.text), ['Unfinished']);
    const kept = add(s, 'New this week', null, t);
    assert.deepEqual(Object.keys(kept.weeks).sort(), ['2026-03-02', '2026-03-09'], 'a write then keeps last week');
  } finally {
    if (tz === undefined) delete process.env.TZ; else process.env.TZ = tz;
  }
});

test('a damaged week file is read without failing: bad lists and outcomes are skipped', () => {
  for (const weeks of [{ '2026-11-30': { outcomes: 'x' } }, { '2026-11-23': { outcomes: [null, 7], settled: 5 } }, { '2026-11-30': null }]) {
    const s = { v: 1, weeks };
    assert.deepEqual(weekView(s, WED).offered, [], JSON.stringify(weeks));
    assert.deepEqual(weekView(add(s, 'Still works', null), WED).outcomes.map(o => o.text), ['Still works'], JSON.stringify(weeks));
  }
});

test('noteBoxes records the days an outcome has a box: adds today, drops it when the box is gone, keeps other days, and answers the same object when nothing changed', () => {
  let s = add(blankWeek(), 'One', null);
  s = add(s, 'Two', null);
  const [a, b] = weekView(s, WED).outcomes;
  const plan = (...ids) => ({ day: '2026-12-02', boxes: ids.map((id, n) => ({ id: `b${n}`, kind: 'outcome', itemId: `outcome:${id}` })).concat([{ id: 'bw', kind: 'work', itemId: 'linear:ACME-1' }]) });
  const one = noteBoxes(s, plan(a.id), WED);
  assert.notEqual(one, s);
  assert.deepEqual(weekView(one, WED).outcomes.map(o => o.days), [['2026-12-02'], undefined]);
  assert.equal(noteBoxes(one, plan(a.id), WED), one, 'unchanged: the same object');
  const two = noteBoxes(one, plan(a.id, b.id), WED);
  assert.deepEqual(weekView(two, WED).outcomes.map(o => o.days), [['2026-12-02'], ['2026-12-02']]);
  const earlier = { ...two, weeks: { ...two.weeks, [weekOf(WED)]: { ...two.weeks[weekOf(WED)], outcomes: two.weeks[weekOf(WED)].outcomes.map(o => ({ ...o, days: ['2026-12-01', ...o.days] })) } } };
  const gone = noteBoxes(earlier, plan(b.id), WED);
  assert.deepEqual(weekView(gone, WED).outcomes.map(o => o.days), [['2026-12-01'], ['2026-12-01', '2026-12-02']], 'today removed from the one with no box, earlier day kept');
  assert.equal(noteBoxes(s, { day: '2026-12-01', boxes: [{ kind: 'outcome', itemId: `outcome:${a.id}` }] }, WED), s, 'a plan that is not today\'s changes nothing');
  assert.equal(noteBoxes(s, null, WED), s);
});
