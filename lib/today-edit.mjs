// Today view: the owner's edits to the saved plan. The page names a box and an item by id; the item is looked up again here,
// in the plan's own items and opportunities, so an item is only ever written as a reference to one of them. The page also
// sends minutes after midnight and an owner-typed box title: both are written only after the checks here (the title through
// plain(), the times against the day's hours, the meetings, the other boxes and the box length).
// Pure: each function takes the saved plan and answers { ok: true, plan } (a changed copy) or { ok: false, status, reason }.
// A task MC_EXCLUDE hides (hiddenIds) is not on the page, so no edit changes or drops it: a box whose tasks are all hidden is "no
// such box", a hidden item id is "no such item", and Clear or Remove on a box that also holds a hidden task take out only the shown
// ones (the box keeps the hidden ones, locked, and the page stops drawing it). `exclude` defaults to the configured MC_EXCLUDE.
import { atMinute, plain, MAX_BOXES, MIN_BOX, MAX_BOX, MAX_TASKS, boxItems, pairable, hiddenIds } from './today-plan.mjs';
import { EXCLUDE } from './config.mjs';
// today-plan.mjs defines these (it cannot import this file); re-exported here for the callers that edit a plan.
export { MAX_TASKS, boxItems, pairable };
const no = (status, reason) => ({ ok: false, status, reason });
const WHY = 'Put here by you.';
// After midnight the saved plan is yesterday's until the next run: the page draws it empty, and it is not edited.
const stale = (plan, day) => day !== undefined && plan.day !== day;
// The box the page shows under `boxId`: not one that holds tasks and has only hidden ones. `hidden` is the ids hiddenIds found.
const shownBox = (plan, boxId, hidden) => {
  const box = typeof boxId === 'string' ? plan.boxes.find(b => b.id === boxId) : null;
  return box && !(boxItems(box).length && boxItems(box).every(id => hidden.has(id))) ? box : null;
};
// What a box becomes when the shown tasks come out and the hidden ones stay: the same shape takeItem makes.
const keepHidden = (b, left) => { const { itemIds, ...single } = b; return { ...single, itemId: left[0], ...(left.length > 1 ? { itemIds: left } : {}), by: 'you', locked: true }; };

// A box the owner places (put, add, move or resize) is `locked`: a Replan keeps it and fills around it.
// What putting `item` (from plan.items, opportunities or outcomes) in `box` does: 'fill' (an empty box), 'add' (another task
// beside the box's own, when every task is orchestration-ready), 'swap' (a one-task box gives its task up), or { reason }.
// public/today-layout.mjs has the same rule for the page.
export function putMode(box, item, plan) {
  const held = boxItems(box);
  if (!held.length) return 'fill';
  const all = [...(plan.items ?? []), ...(plan.opportunities ?? []), ...(plan.outcomes ?? [])];
  const byId = id => all.find(i => i.id === id);
  if (box.kind === 'work' && pairable(item) && held.every(id => pairable(byId(id)))) return held.length >= MAX_TASKS ? { reason: `a box holds at most ${MAX_TASKS} tasks` } : 'add';
  if (held.length > 1) return { reason: 'a focus task gets a box of its own' };
  return 'swap';
}

// Put an item in a box: fills an empty box, adds a task to a box of orchestration-ready work, or swaps (the box's old item goes back to "Didn't fit").
export function putItem(plan, boxId, itemId, day, exclude = EXCLUDE) {
  if (!plan) return no(409, 'there is no plan to edit');
  if (stale(plan, day)) return no(409, "the saved plan is not today's");
  const hidden = hiddenIds(plan, exclude), box = shownBox(plan, boxId, hidden);
  if (!box) return no(404, 'no such box');
  const work = typeof itemId === 'string' ? plan.items.find(i => i.id === itemId) : null;
  const outcome = work || typeof itemId !== 'string' ? null : (plan.outcomes ?? []).find(i => i.id === itemId);
  const item = work ?? (typeof itemId === 'string' ? plan.opportunities.find(i => i.id === itemId) : null) ?? outcome;
  if (!item || hidden.has(item.id)) return no(404, 'no such item in the plan');
  if (plan.boxes.some(b => b.id !== box.id && boxItems(b).includes(item.id))) return no(409, 'that item is already in another box');
  const here = boxItems(box).includes(item.id);
  if (here && boxItems(box).length > 1) return no(409, 'that item is already in this box');
  const mode = here ? 'swap' : putMode(box, item, plan);
  if (typeof mode === 'object') return no(409, mode.reason);
  const boxes = plan.boxes.map(b => {
    if (b.id !== box.id) return b;
    if (mode === 'add') { const ids = [...boxItems(b), item.id]; return { ...b, itemId: ids[0], itemIds: ids, by: 'you', locked: true }; }
    const { itemIds, ...single } = b;
    b = single;
    const { title, ...rest } = b; // a custom box's own title gives way to the item
    return { ...rest, kind: work ? 'work' : outcome ? 'outcome' : 'opportunity', itemId: item.id, source: item.source, why: WHY, by: 'you', locked: true };
  });
  return { ok: true, plan: { ...plan, boxes, edited: true } };
}

// Clear a box: its item goes back to "Didn't fit" and the box stays, empty. A box that also holds a hidden task keeps that one.
export function clearBox(plan, boxId, day, exclude = EXCLUDE) {
  if (!plan) return no(409, 'there is no plan to edit');
  if (stale(plan, day)) return no(409, "the saved plan is not today's");
  const hidden = hiddenIds(plan, exclude), box = shownBox(plan, boxId, hidden);
  if (!box) return no(404, 'no such box');
  const kept = boxItems(box).filter(id => hidden.has(id));
  if (kept.length) return { ok: true, plan: { ...plan, boxes: plan.boxes.map(b => (b.id === box.id ? keepHidden(b, kept) : b)), edited: true } };
  // A cleared box is not locked: a Replan may reuse its time.
  const boxes = plan.boxes.map(b => { if (b.id !== box.id) return b; const { locked, itemIds, ...rest } = b; return { ...rest, itemId: null, source: 'cleared', why: 'Cleared by you.', by: 'you' }; });
  return { ok: true, plan: { ...plan, boxes, edited: true } };
}

// Take one task out of a box: it goes back to "Didn't fit". The last task out is a clear; otherwise the box stays, locked.
export function takeItem(plan, boxId, itemId, day, exclude = EXCLUDE) {
  if (!plan) return no(409, 'there is no plan to edit');
  if (stale(plan, day)) return no(409, "the saved plan is not today's");
  const hidden = hiddenIds(plan, exclude), box = shownBox(plan, boxId, hidden);
  if (!box) return no(404, 'no such box');
  const held = boxItems(box);
  if (typeof itemId !== 'string' || !held.includes(itemId) || hidden.has(itemId)) return no(404, 'no such task in that box');
  if (held.length === 1) return clearBox(plan, boxId, day, exclude);
  const rest = held.filter(id => id !== itemId);
  const boxes = plan.boxes.map(b => {
    if (b.id !== box.id) return b;
    const { itemIds, ...single } = b;
    return { ...single, itemId: rest[0], ...(rest.length > 1 ? { itemIds: rest } : {}), by: 'you', locked: true };
  });
  return { ok: true, plan: { ...plan, boxes, edited: true } };
}

// Whether Replan would reuse a box's time: some box is the owner's (by 'you') and not locked, i.e. one they cleared (or edited before locking existed).
// public/today-layout.mjs has the same rule for the page (it cannot import lib/).
export const hasCleared = plan => (plan?.boxes ?? []).some(b => b.by === 'you' && !b.locked);

const whole = n => Number.isInteger(n);
const byStart = boxes => [...boxes].sort((a, b) => a.start - b.start || a.end - b.end);
// Every control and invisible format character (bidi marks among them, U+061C included), on top of plain()'s CONTROL set.
export const INVISIBLE = /[\p{Cc}\p{Cf}]/gu;
// The next box id: above the counter and above every id in the plan, so an id is never given twice, even after a removal.
const nextId = plan => Math.max(plan.nextBox ?? 0, ...plan.boxes.map(b => Number(/^b(\d+)$/.exec(b.id)?.[1] ?? -1) + 1));

// The shared time checks for a new or moved box. `skip`: the box being moved, which does not clash with itself.
function checkTimes(plan, start, end, { day, now, hours }, skip) {
  if (!whole(start) || !whole(end)) return no(400, 'start and end must be whole minutes');
  if (start >= end) return no(400, 'the box must end after it starts');
  if (start < hours.start || end > hours.end) return no(409, 'outside the working hours');
  if (end - start < MIN_BOX) return no(409, `a box is at least ${MIN_BOX} minutes`);
  if (end - start > MAX_BOX) return no(409, `a box is at most ${MAX_BOX} minutes`);
  const s = atMinute(day, start), e = atMinute(day, end);
  if (e <= now) return no(409, 'that time has already passed');
  if ((plan.meetings ?? []).some(m => s < m.end && m.start < e)) return no(409, 'that overlaps a meeting');
  if (plan.boxes.some(b => b.id !== skip && s < b.end && b.start < e)) return no(409, 'that overlaps another box');
  return { ok: true, s, e };
}

// Add a box at the given minutes. With `item` (an id) it holds that item; with a `title` it is an owner-typed box; with
// neither it is an empty box. A typed title with no text left once cleaned is refused, not saved as an empty box.
export function addBox(plan, { start, end, title, item } = {}, ctx) {
  if (!plan) return no(409, 'there is no plan to edit');
  if (stale(plan, ctx.day)) return no(409, "the saved plan is not today's");
  if (title !== undefined && title !== null && typeof title !== 'string') return no(400, 'the title must be text');
  if (item !== undefined && item !== null && typeof item !== 'string') return no(400, 'the item must be an id');
  const t = checkTimes(plan, start, end, ctx, null);
  if (!t.ok) return t;
  if (plan.boxes.length >= MAX_BOXES) return no(409, `a plan holds at most ${MAX_BOXES} boxes`);
  let box;
  if (item) {
    const work = plan.items.find(i => i.id === item);
    const outcome = work ? null : plan.opportunities.find(i => i.id === item) ? null : (plan.outcomes ?? []).find(i => i.id === item);
    const it = work ?? plan.opportunities.find(i => i.id === item) ?? outcome;
    if (!it || hiddenIds(plan, ctx.exclude ?? EXCLUDE).has(it.id)) return no(404, 'no such item in the plan');
    if (plan.boxes.some(b => boxItems(b).includes(it.id))) return no(409, 'that item is already in another box');
    box = { kind: work ? 'work' : outcome ? 'outcome' : 'opportunity', itemId: it.id, source: it.source, why: WHY };
  } else {
    const name = plain(String(title ?? '').replace(INVISIBLE, ' '), 120);
    if (!name && String(title ?? '').trim()) return no(400, 'the title has no text left once cleaned');
    box = name ? { kind: 'task', itemId: null, title: name, source: 'you', why: 'Added by you.' } : { kind: 'work', itemId: null, source: 'you', why: 'Added by you.' };
  }
  const n = nextId(plan);
  const made = { id: `b${n}`, ...box, start: t.s, end: t.e, by: 'you', locked: true };
  return { ok: true, plan: { ...plan, boxes: byStart([...plan.boxes, made]), nextBox: n + 1, edited: true } };
}

// Move a box, or resize it: the same call, the new start and end in minutes.
export function moveBox(plan, boxId, start, end, ctx) {
  if (!plan) return no(409, 'there is no plan to edit');
  if (stale(plan, ctx.day)) return no(409, "the saved plan is not today's");
  if (typeof boxId !== 'string') return no(400, 'the box must be an id');
  const box = shownBox(plan, boxId, hiddenIds(plan, ctx.exclude ?? EXCLUDE));
  if (!box) return no(404, 'no such box');
  const t = checkTimes(plan, start, end, ctx, box.id);
  if (!t.ok) return t;
  const boxes = byStart(plan.boxes.map(b => (b.id === box.id ? { ...b, start: t.s, end: t.e, by: 'you', locked: true } : b)));
  return { ok: true, plan: { ...plan, boxes, edited: true } };
}

// Remove a box (any box): its item, if it had one, goes back to "Didn't fit". A box that also holds a hidden task keeps that one.
export function removeBox(plan, boxId, day, exclude = EXCLUDE) {
  if (!plan) return no(409, 'there is no plan to edit');
  if (stale(plan, day)) return no(409, "the saved plan is not today's");
  if (typeof boxId !== 'string') return no(400, 'the box must be an id');
  const hidden = hiddenIds(plan, exclude), box = shownBox(plan, boxId, hidden);
  if (!box) return no(404, 'no such box');
  const kept = boxItems(box).filter(id => hidden.has(id));
  if (kept.length) return { ok: true, plan: { ...plan, boxes: plan.boxes.map(b => (b.id === box.id ? keepHidden(b, kept) : b)), edited: true } };
  return { ok: true, plan: { ...plan, boxes: plan.boxes.filter(b => b.id !== boxId), nextBox: nextId(plan), edited: true } };
}

// Today view focus: the owner's chosen projects. The page sends names; only a name the candidates carry (`known`) or one already
// chosen is kept, so the saved list is never text the page made up. The rest of `current` (any other limit) is carried over unchanged.
export const MAX_FOCUS = 50;
export function setFocus(current, names, known = []) {
  if (!Array.isArray(names)) return no(400, 'projects must be a list of names');
  const allowed = new Set([...known, ...(current?.projects ?? [])]);
  const projects = [...new Set(names.filter(n => typeof n === 'string' && allowed.has(n)))].slice(0, MAX_FOCUS);
  return { ok: true, focus: { ...current, projects } };
}

// Today view limits beside the focus: `age` (null clears, else a whole number of days) and `states` (Linear state names, kept only if
// known or already chosen, like setFocus). A key left out (undefined) is left as it was; the rest of `current` is carried over.
export const MAX_AGE_DAYS = 3650;
export function setLimits(current, { age, states }, known = []) {
  const focus = { ...current };
  if (age !== undefined) {
    if (age !== null && !(Number.isInteger(age) && age >= 1 && age <= MAX_AGE_DAYS)) return no(400, `age must be a whole number of days, 1 to ${MAX_AGE_DAYS}, or null`);
    focus.age = age;
  }
  if (states !== undefined) {
    if (!Array.isArray(states)) return no(400, 'states must be a list of names');
    const allowed = new Set([...known, ...(current?.states ?? [])]);
    focus.states = [...new Set(states.filter(n => typeof n === 'string' && allowed.has(n)))].slice(0, MAX_FOCUS);
  }
  return { ok: true, focus };
}
