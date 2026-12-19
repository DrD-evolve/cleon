import { test } from 'node:test';
import assert from 'node:assert/strict';
import { putItem, clearBox, addBox, moveBox, removeBox, setFocus, setLimits, hasCleared } from '../lib/today-edit.mjs';
import { unplaced } from '../public/today-layout.mjs';
import { atMinute, MAX_BOXES } from '../lib/today-plan.mjs';

const plan = () => ({
  v: 1, day: '2026-03-04',
  items: [{ id: 'linear:ACME-1', source: 'linear', kind: 'due', title: 'One' }, { id: 'linear:ACME-2', source: 'linear', kind: 'ready', title: 'Two' }],
  opportunities: [{ id: 'rule:x:1', source: 'rule:x', title: 'Opp' }],
  boxes: [{ id: 'b1', kind: 'work', itemId: 'linear:ACME-1', start: 1, end: 2, source: 'linear', why: 'due' },
    { id: 'b2', kind: 'opportunity', itemId: null, start: 3, end: 4, source: 'cleared', why: '' }],
});

test('put fills an empty box from the plan\'s own item, and marks the plan edited', () => {
  const r = putItem(plan(), 'b2', 'linear:ACME-2');
  assert.equal(r.ok, true);
  assert.deepEqual(r.plan.boxes[1], { id: 'b2', kind: 'work', itemId: 'linear:ACME-2', start: 3, end: 4, source: 'linear', why: 'Put here by you.', by: 'you', locked: true });
  assert.equal(r.plan.edited, true);
});

test('put into a full box swaps: the old item is simply no longer in a box', () => {
  const r = putItem(plan(), 'b1', 'rule:x:1');
  assert.deepEqual([r.plan.boxes[0].kind, r.plan.boxes[0].itemId, r.plan.boxes[0].source], ['opportunity', 'rule:x:1', 'rule:x']);
});

test('the input plan is not changed', () => {
  const p = plan();
  putItem(p, 'b2', 'linear:ACME-2');
  clearBox(p, 'b1');
  assert.deepEqual(p, plan());
});

test('an unknown box or item is refused, and so is anything that is not a string id', () => {
  for (const [b, i] of [['nope', 'linear:ACME-2'], ['b2', 'linear:NOPE'], [{ $ne: 1 }, 'linear:ACME-2'], ['b2', ['linear:ACME-2']], [undefined, undefined]]) {
    const r = putItem(plan(), b, i);
    assert.equal(r.ok, false);
    assert.equal(r.status, 404);
  }
});

test('an item already in another box is refused', () => {
  const r = putItem(plan(), 'b2', 'linear:ACME-1');
  assert.deepEqual([r.ok, r.status], [false, 409]);
});

test('no plan: refused', () => {
  assert.equal(putItem(null, 'b1', 'x').status, 409);
  assert.equal(clearBox(null, 'b1').status, 409);
});

test('clear empties the box, keeps its time, and marks the plan edited', () => {
  const r = clearBox(plan(), 'b1');
  assert.equal(r.ok, true);
  assert.deepEqual(r.plan.boxes[0], { id: 'b1', kind: 'work', itemId: null, start: 1, end: 2, source: 'cleared', why: 'Cleared by you.', by: 'you' });
  assert.equal(r.plan.edited, true);
  assert.equal(clearBox(plan(), 'zzz').status, 404);
});

test("yesterday's plan is not edited: with today's date given, a stale plan is refused", () => {
  assert.deepEqual([putItem(plan(), 'b2', 'linear:ACME-2', '2026-03-05').status, clearBox(plan(), 'b1', '2026-03-05').status], [409, 409]);
  assert.equal(putItem(plan(), 'b2', 'linear:ACME-2', '2026-03-04').ok, true);
  assert.equal(clearBox(plan(), 'b1', '2026-03-04').ok, true);
});

// The edits that take minutes: the day is 2026-03-04, hours 08:00-17:00, and it is 09:00 unless a test says otherwise.
const DAY = '2026-03-04', H = h => h * 60, at = min => atMinute(DAY, min);
const ctx = (over = {}) => ({ day: DAY, now: at(H(9)), hours: { start: H(8), end: H(17) }, ...over });
const timed = () => ({
  ...plan(), meetings: [{ subject: 'Standup', start: at(H(10)), end: at(H(11)), tentative: false }, { subject: 'Maybe', start: at(H(14)), end: at(H(15)), tentative: true }],
  boxes: [{ id: 'b1', kind: 'work', itemId: 'linear:ACME-1', start: at(H(12)), end: at(H(13)), source: 'linear', why: 'due' },
    { id: 'b2', kind: 'opportunity', itemId: null, start: at(H(15)), end: at(H(16)), source: 'cleared', why: '' }],
});
const refused = (r, status, re) => { assert.equal(r.ok, false); assert.equal(r.status, status, r.reason); if (re) assert.match(r.reason, re); };

test('add: a box with a title is the owner\'s own, with the next id, sorted by start, and the plan is edited', () => {
  const r = addBox(timed(), { start: H(9), end: H(9) + 30, title: 'Dentist' }, ctx());
  assert.equal(r.ok, true);
  assert.deepEqual(r.plan.boxes[0], { id: 'b3', kind: 'task', itemId: null, title: 'Dentist', start: at(H(9)), end: at(H(9) + 30), source: 'you', why: 'Added by you.', by: 'you', locked: true });
  assert.equal(r.plan.edited, true);
  assert.equal(r.plan.nextBox, 4);
});

test('add with an item references the plan\'s own item or opportunity, like put', () => {
  const w = addBox(timed(), { start: H(9), end: H(10), item: 'linear:ACME-2' }, ctx());
  assert.deepEqual(w.plan.boxes[0], { id: 'b3', kind: 'work', itemId: 'linear:ACME-2', start: at(H(9)), end: at(H(10)), source: 'linear', why: 'Put here by you.', by: 'you', locked: true });
  const o = addBox(timed(), { start: H(9), end: H(10), item: 'rule:x:1' }, ctx());
  assert.deepEqual([o.plan.boxes[0].kind, o.plan.boxes[0].source], ['opportunity', 'rule:x']);
  refused(addBox(timed(), { start: H(9), end: H(10), item: 'linear:ACME-1' }, ctx()), 409, /already in another box/);
  refused(addBox(timed(), { start: H(9), end: H(10), item: 'linear:NOPE' }, ctx()), 404);
});

test('add with no title, or a blank one, makes an empty box with no title key', () => {
  for (const title of [undefined, null, '', '   ']) {
    const r = addBox(timed(), { start: H(9), end: H(10), title }, ctx());
    assert.deepEqual(r.plan.boxes[0], { id: 'b3', kind: 'work', itemId: null, start: at(H(9)), end: at(H(10)), source: 'you', why: 'Added by you.', by: 'you', locked: true });
    assert.ok(!('title' in r.plan.boxes[0]));
  }
});

test('a title is saved as plain text: tags, control and bidi characters gone, at most 120 characters', () => {
  const evil = '<img src=x onerror=alert(1)>Review\u0007\u0000 ‮plan‬⁦x⁩‎‏؜' + 'y'.repeat(300);
  const t = addBox(timed(), { start: H(9), end: H(10), title: evil }, ctx()).plan.boxes[0].title;
  assert.ok(t.length <= 120);
  assert.match(t, /^Review plan/);
  assert.doesNotMatch(t, /[<>\u0000-\u001f؜​-‏‪-‮⁦-⁩]/);
  // invisible format characters go too, and a title with nothing left once cleaned is refused rather than saved as an empty box
  assert.equal(addBox(timed(), { start: H(9), end: H(10), title: 'a⁠b⁡c⁪d￹e­f' }, ctx()).plan.boxes[0].title, 'a b c d e f');
  for (const title of ['<img src=x onerror=alert(1)>', '<b></b>', '\u0007‮', '⁠​'])
    refused(addBox(timed(), { start: H(9), end: H(10), title }, ctx()), 400, /no text left/);
});

test('add refusals: stale day, no plan, overlap, hours, length, past, too many boxes', () => {
  const add = (start, end, over, p = timed()) => addBox(p, { start, end }, ctx(over));
  refused(addBox(null, { start: H(9), end: H(10) }, ctx()), 409, /no plan/);
  refused(add(H(9), H(10), { day: '2026-03-05' }), 409, /not today/);
  refused(add(H(9), H(10) + 30), 409, /overlaps a meeting/);
  refused(add(H(14), H(14) + 30), 409, /overlaps a meeting/);
  refused(add(H(11) + 30, H(12) + 30), 409, /overlaps another box/);
  refused(add(H(7), H(8) + 30), 409, /hours/);
  refused(add(H(16) + 30, H(17) + 30), 409, /hours/);
  refused(add(H(9), H(9) + 10), 409, /at least 15/);
  refused(add(H(8), H(8) + 241), 409, /at most 240/);
  refused(add(H(8), H(9), { now: at(H(9)) }), 409, /passed/);
  const many = timed();
  many.boxes = Array.from({ length: MAX_BOXES }, (_, i) => ({ id: `b${i + 1}`, kind: 'work', itemId: null, start: at(H(8)) + i, end: at(H(8)) + i + 1, source: 'x', why: '' }));
  many.meetings = [];
  refused(addBox(many, { start: H(11), end: H(12) }, ctx({ now: 0 })), 409, /at most 40/);
});

test('touching a meeting or a box is not an overlap, and a box may start before now if it ends after', () => {
  assert.equal(addBox(timed(), { start: H(11), end: H(12) }, ctx()).ok, true, 'between the meeting and the box');
  assert.equal(addBox(timed(), { start: H(9), end: H(10) }, ctx()).ok, true);
  assert.equal(addBox(timed(), { start: H(8), end: H(9) + 15 }, ctx()).ok, true, 'started before now, ends after');
});

test('bad types and values are 400: ids, minutes and titles', () => {
  const add = o => addBox(timed(), { start: H(9), end: H(10), ...o }, ctx());
  for (const o of [{ start: '540' }, { end: '600' }, { start: 540.5 }, { end: NaN }, { start: Infinity }, { start: null }, { start: undefined }, { start: H(10), end: H(9) }, { start: H(9), end: H(9) },
    { title: ['x'] }, { title: { a: 1 } }, { title: 5 }, { item: ['linear:ACME-2'] }]) refused(add(o), 400);
  refused(moveBox(timed(), { $ne: 1 }, H(9), H(10), ctx()), 400);
  refused(moveBox(timed(), 'b1', '540', H(10), ctx()), 400);
  refused(moveBox(timed(), 'b1', H(9), 600.5, ctx()), 400);
  refused(moveBox(timed(), 'b1', H(9), NaN, ctx()), 400);
  refused(removeBox(timed(), ['b1'], DAY), 400);
});

test('move and resize are one call: the box keeps everything but its time, and ignores itself when it overlaps', () => {
  const m = moveBox(timed(), 'b1', H(12) + 15, H(13) + 15, ctx());
  assert.equal(m.ok, true);
  assert.deepEqual(m.plan.boxes[0], { id: 'b1', kind: 'work', itemId: 'linear:ACME-1', start: at(H(12) + 15), end: at(H(13) + 15), source: 'linear', why: 'due', by: 'you', locked: true });
  assert.equal(m.plan.edited, true);
  assert.equal(moveBox(timed(), 'b1', H(12), H(12) + 45, ctx()).ok, true, 'resize shorter, within its own span');
  const first = moveBox(timed(), 'b2', H(8) + 30, H(9) + 30, ctx());
  assert.deepEqual(first.plan.boxes.map(b => b.id), ['b2', 'b1'], 'sorted by start');
});

test('move refusals: unknown box 404, overlap, meeting, hours, length, past, stale, no plan', () => {
  const mv = (id, a, b, over) => moveBox(timed(), id, a, b, ctx(over));
  refused(mv('zzz', H(9), H(10)), 404);
  refused(mv('b1', H(9), H(10) + 30), 409, /overlaps a meeting/);
  refused(mv('b1', H(14) + 30, H(15) + 30), 409, /overlaps/);
  refused(mv('b1', H(15), H(16)), 409, /overlaps another box/);
  refused(mv('b1', H(16) + 30, H(17) + 30), 409, /hours/);
  refused(mv('b1', H(12), H(12) + 10), 409, /at least 15/);
  refused(mv('b1', H(12), H(17)), 409);
  refused(mv('b1', H(8), H(8) + 30, { now: at(H(9)) }), 409, /passed/);
  refused(mv('b1', H(12), H(13), { day: '2026-03-05' }), 409, /not today/);
  refused(moveBox(null, 'b1', H(12), H(13), ctx()), 409);
});

test('remove deletes any box and its item returns to the rail; stale and unknown are refused', () => {
  const p = timed();
  assert.equal(unplaced(p).work.length, 1);
  const r = removeBox(p, 'b1', DAY);
  assert.equal(r.ok, true);
  assert.deepEqual(r.plan.boxes.map(b => b.id), ['b2']);
  assert.equal(r.plan.edited, true);
  assert.equal(unplaced(r.plan).work.length, 2, 'the item is back in Didn\'t fit');
  assert.equal(removeBox(p, 'b2', DAY).ok, true, 'an empty box too');
  refused(removeBox(p, 'zzz', DAY), 404);
  refused(removeBox(p, 'b1', '2026-03-05'), 409);
  refused(removeBox(null, 'b1', DAY), 409);
});

test('the input plan is not changed by add, move or remove', () => {
  const p = timed();
  addBox(p, { start: H(9), end: H(10), title: 'x' }, ctx());
  moveBox(p, 'b1', H(12) + 15, H(13), ctx());
  removeBox(p, 'b1', DAY);
  assert.deepEqual(p, timed());
});

test('ids are never reused, after a removal or beside the planner\'s own numbering', () => {
  let p = timed();
  p = addBox(p, { start: H(9), end: H(10) }, ctx()).plan;          // b3
  p = removeBox(p, 'b3', DAY).plan;
  p = addBox(p, { start: H(9), end: H(10) }, ctx()).plan;          // b4, not b3 again
  assert.deepEqual(p.boxes.map(b => b.id).sort(), ['b1', 'b2', 'b4']);
  const odd = timed();
  odd.boxes[1].id = 'b7';
  const r = addBox(odd, { start: H(9), end: H(10) }, ctx());
  assert.equal(r.plan.boxes[0].id, 'b8', 'above the highest planner id');
  assert.equal(r.plan.nextBox, 9);
  // a planner-made plan has no counter: removing its highest box, or every box, must not free those ids
  const top = addBox(removeBox(timed(), 'b2', DAY).plan, { start: H(9), end: H(10) }, ctx()).plan;
  assert.deepEqual(top.boxes.map(b => b.id).sort(), ['b1', 'b3']);
  let none = removeBox(removeBox(timed(), 'b1', DAY).plan, 'b2', DAY).plan;
  none = addBox(none, { start: H(9), end: H(10) }, ctx()).plan;
  none = addBox(none, { start: H(11) + 15, end: H(11) + 45 }, ctx()).plan;
  assert.deepEqual(none.boxes.map(b => b.id).sort(), ['b3', 'b4']);
});

test('every edit marks the plan edited and the box by you', () => {
  const a = addBox(timed(), { start: H(9), end: H(10) }, ctx()).plan;
  assert.deepEqual([a.edited, a.boxes[0].by], [true, 'you']);
  const m = moveBox(timed(), 'b2', H(15) + 15, H(16), ctx()).plan;
  assert.deepEqual([m.edited, m.boxes.find(b => b.id === 'b2').by], [true, 'you']);
  assert.equal(removeBox(timed(), 'b2', DAY).plan.edited, true);
});

test('put into a custom box replaces its title with the item', () => {
  const p = addBox(timed(), { start: H(9), end: H(10), title: 'Dentist' }, ctx()).plan;
  const r = putItem(p, 'b3', 'linear:ACME-2', DAY);
  assert.equal(r.ok, true);
  const b = r.plan.boxes.find(x => x.id === 'b3');
  assert.ok(!('title' in b));
  assert.deepEqual([b.kind, b.itemId, b.source, b.why, b.by], ['work', 'linear:ACME-2', 'linear', 'Put here by you.', 'you']);
});

test('setFocus keeps only names the candidates carry or already chosen, once each, and carries the other keys over', () => {
  const r = setFocus({ projects: ['Old'], age: 7 }, ['Acme', 'Acme', 'Nope', 'Old', 3, null], ['Acme', 'Web']);
  assert.deepEqual(r, { ok: true, focus: { projects: ['Acme', 'Old'], age: 7 } });
  assert.deepEqual(setFocus(undefined, [], ['Acme']).focus, { projects: [] });
  assert.equal(setFocus({ projects: [] }, 'Acme', ['Acme']).status, 400);
  assert.deepEqual(setFocus({ projects: ['Acme'] }, ['Gone'], []).focus.projects, [], 'a name that is neither known nor chosen is dropped');
});

test('setLimits: age is null or a whole number of days, 1 to 3650; anything else is a 400', () => {
  assert.deepEqual(setLimits({ projects: ['A'] }, { age: 14 }).focus, { projects: ['A'], age: 14 });
  assert.equal(setLimits({ age: 14 }, { age: null }).focus.age, null, 'null clears');
  assert.equal(setLimits({ age: 14 }, {}).focus.age, 14, 'a key left out is left alone');
  assert.equal(setLimits({}, { age: 3650 }).focus.age, 3650);
  for (const bad of [0, -1, 1.5, '7', 3651, NaN, true, [], {}]) assert.equal(setLimits({}, { age: bad }).status, 400, `age ${JSON.stringify(bad)}`);
});

test('setLimits: states keep only known or already chosen names, once each, capped, and a non-list is a 400', () => {
  const r = setLimits({ projects: ['A'], age: 3, states: ['Old'] }, { states: ['Todo', 'Todo', 'Nope', 'Old', 4, null] }, ['Todo', 'Done']);
  assert.deepEqual(r, { ok: true, focus: { projects: ['A'], age: 3, states: ['Todo', 'Old'] } });
  assert.deepEqual(setLimits(undefined, { states: [] }, ['Todo']).focus, { states: [] });
  assert.equal(setLimits({}, { states: 'Todo' }, ['Todo']).status, 400);
  const many = Array.from({ length: 80 }, (_, n) => `S${n}`);
  assert.equal(setLimits({}, { states: many }, many).focus.states.length, 50);
  assert.equal(setLimits({}, { age: 5, states: 'x' }).ok, false, 'a bad key refuses the whole change');
});

test('a box the owner places is locked: Put, Add and Move set it, Clear removes it (a cleared box is not kept by Replan), Remove touches none', () => {
  const put = putItem(plan(), 'b2', 'linear:ACME-2');
  assert.equal(put.plan.boxes[1].locked, true);
  const add = addBox(timed(), { start: H(16), end: H(16) + 30 }, ctx());
  assert.equal(add.ok, true);
  assert.equal(add.plan.boxes.find(b => b.id === 'b3').locked, true);
  assert.equal('locked' in timed().boxes[0], false);
  const mv = moveBox(timed(), 'b1', H(12) + 15, H(13) + 15, ctx());
  assert.equal(mv.plan.boxes[0].locked, true);
  const cleared = clearBox(put.plan, 'b2');
  assert.equal('locked' in cleared.plan.boxes[1], false, 'Clear deletes the key');
  assert.equal(cleared.plan.boxes[1].by, 'you');
  assert.equal(removeBox(put.plan, 'b1').plan.boxes.find(b => b.id === 'b2').locked, true, 'Remove leaves the other locks');
});

test('hasCleared: Replan asks only when one of the owner boxes is not locked', () => {
  const b = (o = {}) => ({ id: 'b1', ...o });
  assert.equal(hasCleared(null), false);
  assert.equal(hasCleared({ boxes: [b(), b({ by: 'you', locked: true })] }), false);
  assert.equal(hasCleared({ boxes: [b({ by: 'you' })] }), true, 'a box edited before locking existed, or one that was cleared');
  assert.equal(hasCleared(clearBox(putItem(plan(), 'b2', 'linear:ACME-2').plan, 'b2').plan), true);
});

test('an outcome item is put into an empty box, or added in a new one, as an outcome box', () => {
  const p = { ...plan(), outcomes: [{ id: 'outcome:x1', source: 'outcome', title: 'Ship it', project: null }] };
  const r = putItem(p, 'b2', 'outcome:x1');
  assert.equal(r.ok, true);
  assert.deepEqual(r.plan.boxes[1], { id: 'b2', kind: 'outcome', itemId: 'outcome:x1', start: 3, end: 4, source: 'outcome', why: 'Put here by you.', by: 'you', locked: true });
  assert.equal(putItem(plan(), 'b2', 'outcome:x1').status, 404, 'a plan without it refuses it');
  const day = '2026-03-04', a = addBox({ ...p, day }, { start: 600, end: 660, item: 'outcome:x1' }, { day, now: 0, hours: { start: 480, end: 1020 } });
  assert.equal(a.ok, true);
  assert.equal(a.plan.boxes.find(b => b.itemId === 'outcome:x1').kind, 'outcome');
});

// ---- a box holds 1 to 3 tasks ----
import { takeItem, putMode, boxItems, pairable, MAX_TASKS } from '../lib/today-edit.mjs';
const rdy = n => ({ id: `linear:R-${n}`, source: 'linear', kind: 'ready', title: `Ready ${n}` });
const multi = () => ({
  v: 1, day: '2026-03-04',
  items: [rdy(1), rdy(2), rdy(3), rdy(4), { id: 'pr:https://example.test/pr/1', source: 'pr', kind: 'due', title: 'PR' }, { id: 'linear:ACME-1', source: 'linear', kind: 'due', title: 'Due' }],
  opportunities: [{ id: 'rule:x:1', source: 'rule:x', title: 'Opp' }],
  boxes: [{ id: 'b1', kind: 'work', itemId: 'linear:R-1', itemIds: ['linear:R-1', 'linear:R-2', 'linear:R-3'], start: atMinute('2026-03-04', 600), end: atMinute('2026-03-04', 660), source: 'linear', why: 'x', by: 'you', locked: true },
    { id: 'b2', kind: 'work', itemId: null, start: atMinute('2026-03-04', 700), end: atMinute('2026-03-04', 740), source: 'cleared', why: '' }],
});
const CTX = { day: '2026-03-04', now: atMinute('2026-03-04', 0), hours: { start: 480, end: 1020 } };

test('boxItems reads itemIds, else itemId, else nothing; pairable is a PR or a ready Linear issue', () => {
  assert.deepEqual([boxItems({ itemId: 'a' }), boxItems({ itemId: 'a', itemIds: ['a', 'b'] }), boxItems({ itemId: null }), boxItems({}), boxItems(null)], [['a'], ['a', 'b'], [], [], []]);
  assert.deepEqual([rdy(1), { source: 'pr', kind: 'due' }, { source: 'linear', kind: 'due' }, { source: 'outcome' }, { source: 'rule:x' }, null].map(pairable), [true, true, false, false, false, false]);
});

test('put adds a ready task to a one-task box of ready work, locks it and keeps itemId as the first task', () => {
  const p = multi(), { itemIds, ...single } = p.boxes[0];
  const r = putItem({ ...p, boxes: [single, p.boxes[1]] }, 'b1', 'linear:R-2');
  assert.equal(r.ok, true);
  assert.deepEqual([r.plan.boxes[0].itemId, r.plan.boxes[0].itemIds, r.plan.boxes[0].locked], ['linear:R-1', ['linear:R-1', 'linear:R-2'], true]);
});

test('a 4th task is refused with a reason, and a focus task cannot join a multi-task box', () => {
  let r = putItem(multi(), 'b1', 'linear:R-4');
  assert.deepEqual([r.ok, r.status, r.reason], [false, 409, `a box holds at most ${MAX_TASKS} tasks`]);
  const two = takeItem(multi(), 'b1', 'linear:R-3').plan;
  r = putItem(two, 'b1', 'linear:ACME-1');
  assert.deepEqual([r.ok, r.reason], [false, 'a focus task gets a box of its own']);
  r = putItem(two, 'b1', 'rule:x:1');
  assert.equal(r.ok, false);
  assert.equal(putItem(two, 'b1', 'linear:R-1').ok, false, 'already in the box');
  assert.equal(putItem(two, 'b2', 'linear:R-1').ok, false, 'already in another box');
  assert.equal(putItem(two, 'b2', 'linear:R-4').ok, true, 'an empty box fills');
});

test('a focus task, or a due one, swaps in a one-task box as before; a ready task joins a PR box', () => {
  const p = multi();
  const one = { ...p, boxes: [{ ...p.boxes[0], itemId: 'linear:R-1' }, p.boxes[1]] }; delete one.boxes[0].itemIds;
  const r = putItem(one, 'b1', 'linear:ACME-1');
  assert.deepEqual([r.plan.boxes[0].itemId, r.plan.boxes[0].itemIds], ['linear:ACME-1', undefined]);
  assert.equal(putMode(one.boxes[0], p.items[4], one), 'add');
  assert.equal(putMode(one.boxes[0], p.opportunities[0], one), 'swap');
  assert.equal(putMode(p.boxes[1], p.opportunities[0], p), 'fill');
});

test('take puts one task back to Didn\'t fit: the box stays locked, goes back to one task, and the last one out is a clear', () => {
  const a = takeItem(multi(), 'b1', 'linear:R-2', '2026-03-04');
  assert.deepEqual([a.plan.boxes[0].itemId, a.plan.boxes[0].itemIds, a.plan.boxes[0].locked], ['linear:R-1', ['linear:R-1', 'linear:R-3'], true]);
  const b = takeItem(a.plan, 'b1', 'linear:R-1', '2026-03-04');
  assert.deepEqual([b.plan.boxes[0].itemId, b.plan.boxes[0].itemIds], ['linear:R-3', undefined]);
  assert.equal('itemIds' in b.plan.boxes[0], false);
  const c = takeItem(b.plan, 'b1', 'linear:R-3', '2026-03-04');
  assert.deepEqual([c.plan.boxes[0].itemId, c.plan.boxes[0].locked, c.plan.boxes[0].source], [null, undefined, 'cleared']);
  for (const [bx, it, status] of [['nope', 'linear:R-1', 404], ['b1', 'linear:R-4', 404], ['b1', 5, 404], [{}, 'linear:R-1', 404]]) assert.equal(takeItem(multi(), bx, it).status, status);
  assert.equal(takeItem(multi(), 'b1', 'linear:R-1', '2030-01-01').status, 409);
});

test('move, resize, clear and remove act on the whole 3-task box; clear drops itemIds; add refuses a task already in a box', () => {
  const day = '2026-03-04';
  const m = moveBox(multi(), 'b1', 800, 900, CTX);
  assert.deepEqual([m.ok, m.plan.boxes.find(b => b.id === 'b1').itemIds.length, m.plan.boxes.find(b => b.id === 'b1').locked], [true, 3, true]);
  const rz = moveBox(multi(), 'b1', 600, 690, CTX);
  assert.deepEqual([rz.ok, rz.plan.boxes[0].itemIds.length], [true, 3]);
  const c = clearBox(multi(), 'b1', day);
  assert.deepEqual([c.plan.boxes[0].itemId, 'itemIds' in c.plan.boxes[0]], [null, false]);
  assert.equal(removeBox(multi(), 'b1', day).plan.boxes.length, 1);
  assert.equal(addBox(multi(), { start: 800, end: 860, item: 'linear:R-2' }, CTX).status, 409);
  assert.equal(addBox(multi(), { start: 800, end: 860, item: 'linear:R-4' }, CTX).ok, true);
});

test('an old plan of one-item boxes is read and edited with no itemIds anywhere', () => {
  const r = putItem(plan(), 'b2', 'linear:ACME-2');
  assert.equal(JSON.stringify(r.plan).includes('itemIds'), false);
  assert.equal(JSON.stringify(clearBox(plan(), 'b1').plan).includes('itemIds'), false);
});

test('a hand-edited itemIds (empty, repeated, or leaving out itemId) never places one item twice', () => {
  const at = { id: 'b1', kind: 'work', itemId: 'linear:R-4', start: atMinute('2026-03-04', 600), end: atMinute('2026-03-04', 660), source: 'linear', why: 'x' };
  assert.deepEqual([boxItems({ itemId: 'a', itemIds: [] }), boxItems({ itemId: 'a', itemIds: ['a', 'a'] }), boxItems({ itemId: 'c', itemIds: ['a', 'b', 5] })], [['a'], ['a'], ['c', 'a', 'b']]);
  for (const itemIds of [[], ['linear:R-1', 'linear:R-2']]) {
    const p = { ...multi(), boxes: [{ ...at, itemIds }, multi().boxes[1]] };
    assert.equal(putItem(p, 'b2', 'linear:R-4').status, 409, `${itemIds}: already in another box`);
    assert.equal(unplaced(p, null, 0).work.some(i => i.id === 'linear:R-4'), false);
  }
  const dup = takeItem({ ...multi(), boxes: [{ ...at, itemId: 'linear:R-1', itemIds: ['linear:R-1', 'linear:R-1'] }] }, 'b1', 'linear:R-1');
  assert.deepEqual([dup.plan.boxes[0].itemId, dup.plan.boxes[0].source], [null, 'cleared'], 'a repeated id is one task: taking it clears the box');
});

// A task MC_EXCLUDE hides is not on the page: an edit on a box never changes or drops what the page did not show.
const PAT = /[\\/]acme-secret[\\/]/i;
const narrow = () => {
  const t = timed(), ready = (n, title) => ({ id: `linear:ACME-${n}`, source: 'linear', kind: 'ready', title });
  const bx = (id, h, ids) => ({ id, kind: 'work', itemId: ids[0], ...(ids.length > 1 ? { itemIds: ids } : {}), start: at(H(h)), end: at(H(h + 1)), source: 'linear', why: 'ok', by: 'you', locked: true });
  return { ...t, items: [ready(1, 'One'), ready(2, 'Two'), ready(3, 'Three'), ready(7, 'Fix the acme-secret build'), ready(8, 'Ship the acme-secret fix')],
    boxes: [bx('n1', 12, ['linear:ACME-1', 'linear:ACME-7']), bx('h1', 15, ['linear:ACME-7']), bx('h2', 16, ['linear:ACME-7', 'linear:ACME-8']),
      { id: 'e1', kind: 'work', itemId: null, start: at(H(8)), end: at(H(9)), source: 'cleared', why: '' }] };
};

test('clear and remove on a box that also holds a hidden task take out only the shown ones; the hidden one stays, locked', () => {
  const p = narrow(), before = structuredClone(p);
  const c = clearBox(p, 'n1', DAY, PAT);
  assert.equal(c.ok, true);
  const nb = c.plan.boxes.find(b => b.id === 'n1');
  assert.deepEqual([nb.itemId, nb.by, nb.locked, 'itemIds' in nb], ['linear:ACME-7', 'you', true, false]);
  assert.equal(c.plan.edited, true);
  const r = removeBox(p, 'n1', DAY, PAT);
  assert.equal(r.ok, true);
  assert.deepEqual(r.plan.boxes.find(b => b.id === 'n1').itemId, 'linear:ACME-7');
  assert.deepEqual(p, before, 'the input plan is not changed');
  const three = { ...p, items: [...p.items, { id: 'linear:ACME-9', source: 'linear', kind: 'ready', title: 'Nine' }], boxes: [{ ...p.boxes[0], itemIds: ['linear:ACME-1', 'linear:ACME-7', 'linear:ACME-8'] }] };
  const t = clearBox(three, 'n1', DAY, PAT);
  assert.deepEqual([t.plan.boxes[0].itemId, t.plan.boxes[0].itemIds], ['linear:ACME-7', ['linear:ACME-7', 'linear:ACME-8']], 'itemIds when 2+ hidden remain');
});

test('a box whose tasks are all hidden is not a box the page shows: put, clear, take, move and remove answer 404', () => {
  const p = narrow();
  for (const id of ['h1', 'h2']) {
    refused(putItem(p, id, 'linear:ACME-3', DAY, PAT), 404, /no such box/);
    refused(clearBox(p, id, DAY, PAT), 404, /no such box/);
    refused(takeItem(p, id, 'linear:ACME-7', DAY, PAT), 404, /no such box/);
    refused(removeBox(p, id, DAY, PAT), 404, /no such box/);
    refused(moveBox(p, id, H(9), H(10), ctx({ exclude: PAT })), 404, /no such box/);
  }
});

test('a hidden item id is not an item the page offers: put and add answer 404, and take answers 404 for a task it does not show', () => {
  const p = narrow();
  refused(putItem(p, 'e1', 'linear:ACME-7', DAY, PAT), 404, /no such item/);
  refused(addBox(p, { start: H(9), end: H(10), item: 'linear:ACME-7' }, ctx({ exclude: PAT })), 404, /no such item/);
  refused(takeItem(p, 'n1', 'linear:ACME-7', DAY, PAT), 404, /no such task/);
  assert.equal(takeItem(p, 'n1', 'linear:ACME-1', DAY, PAT).ok, true, 'a shown task still comes out');
});

test('with an exclude that matches nothing the edits behave as before', () => {
  const p = narrow(), none = /^$a/;
  assert.equal(putItem(p, 'e1', 'linear:ACME-3', DAY, none).ok, true);
  assert.equal(addBox(p, { start: H(9), end: H(10), item: 'linear:ACME-3' }, ctx({ exclude: none })).ok, true);
  assert.equal(takeItem(p, 'h2', 'linear:ACME-8', DAY, none).ok, true);
  assert.equal(moveBox(p, 'h1', H(9), H(10), ctx({ exclude: none })).ok, true);
  const c = clearBox(p, 'n1', DAY, none).plan.boxes.find(b => b.id === 'n1');
  assert.deepEqual([c.itemId, c.source, 'locked' in c], [null, 'cleared', false]);
  assert.equal(removeBox(p, 'h1', DAY, none).plan.boxes.some(b => b.id === 'h1'), false);
});
