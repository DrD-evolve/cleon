// Today view: where the saved plan's blocks go on a day timeline, and the focus-mode rules. Pure: the page passes the plan
// (as /api/today saves it), the working hours, the pixel length of the time axis and the clock, and draws what comes back.
// `axis` says which way the time runs (across or down); positions are along that axis, and the cross axis is the
// fraction lane/lanes, so the two forms cannot disagree about when anything is.
export const MIN_LEN = 16;      // px: the shortest block drawn, so a 15-minute box stays clickable
const LABEL_PX = 36;            // fewer px an hour than this and the hour labels thin out to every second hour

const pad = n => String(n).padStart(2, '0');
export const hhmm = ms => { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };
export const localDay = ms => { const d = new Date(ms); return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`; };
const atMinute = (day, min) => { const [y, m, d] = day.split('-').map(Number); return new Date(y, m - 1, d, 0, min).getTime(); };
const snapTo = (n, snap) => Math.round(n / snap) * snap;
// Pure: a pixel offset along the time axis (0..size) as absolute minutes after midnight, snapped and held inside the hours.
export const minuteAt = (px, { size, hours, snap = 15 }) => {
  const min = hours.start + (px / Math.max(1, size)) * (hours.end - hours.start);
  return Math.max(hours.start, Math.min(hours.end, snapTo(min, snap)));
};
// Pure: a pixel distance along the time axis as a snapped number of minutes (negative going back).
export const deltaMinutes = (px, { size, hours, snap = 15 }) => snapTo((px / Math.max(1, size)) * (hours.end - hours.start), snap) || 0;
// A box holds 1 to MAX_TASKS tasks: { itemId } for one, plus itemIds (itemId is the first) for 2 or 3. These three mirror lib/today-plan.mjs and
// lib/today-edit.mjs (the page cannot import lib/); a test feeds both the same cases.
export const MAX_TASKS = 3;
export const boxItems = b => [...new Set([b?.itemId, ...(Array.isArray(b?.itemIds) ? b.itemIds : [])].filter(id => typeof id === 'string' && id))];
// Orchestration-ready: a PR, or a Linear issue that is not due. Only these may share a box.
export const pairable = i => !!i && (i.source === 'pr' || (i.source === 'linear' && i.kind === 'ready'));
// What putting `item` in `box` does: 'fill' (an empty box), 'add' (another task beside the box's own), 'swap' (a one-task box gives its task up), or { reason }.
export function putMode(box, item, plan) {
  const held = boxItems(box);
  if (!held.length) return 'fill';
  const all = [...(plan?.items ?? []), ...(plan?.opportunities ?? []), ...(plan?.outcomes ?? [])];
  const byId = id => all.find(i => i.id === id);
  if (box.kind === 'work' && pairable(item) && held.every(id => pairable(byId(id)))) return held.length >= MAX_TASKS ? { reason: `a box holds at most ${MAX_TASKS} tasks` } : 'add';
  if (held.length > 1) return { reason: 'a focus task gets a box of its own' };
  return 'swap';
}
const todays = (plan, now) => (plan && plan.day === localDay(now) ? plan : null);

// Pure: why today's plan has no boxes, or null. `free` is the minutes the planner had (checkPlan), kept on the plan.
// Any box (the planner's, or one the owner placed or moved, which is locked) means the plan is not empty.
// No free time can mean meetings, locked boxes or a run after the hours, so the note names no cause.
export function emptyNote(plan, now) {
  const mine = todays(plan, now);
  if (!mine || typeof mine.free !== 'number' || mine.boxes?.length) return null;
  if (mine.free === 0) return 'No free time left in today\'s working hours.';
  if (!mine.items?.length && !mine.opportunities?.length && !mine.outcomes?.length) return 'Nothing was open to box today.';
  return `No boxes made it onto the plan, though ${mine.free} min were free. Replan to try again.`;
}

// Pure: the day, laid out. `hours`: { start, end } minutes after midnight (used when the plan has none, and for the empty day).
// `open`: a Set of item ids the page still sees open, or null when it doesn't know (nothing is then flagged late).
// `done`: a Set of outcome item ids ("outcome:<id>") the week has ticked: such a box is drawn done and is never late.
export function dayLayout({ plan, hours, axis = 'across', size, now, open = null, done = null }) {
  const day = localDay(now), mine = todays(plan, now);
  const start = atMinute(day, hours.start), end = atMinute(day, hours.end);
  const span = Math.max(1, end - start), px = Number.isFinite(size) && size > 0 ? size : 0;
  const at = t => ((t - start) / span) * px;
  const out = { axis, day, range: { start, end }, size: px, empty: !mine || (!mine.boxes?.length && !mine.meetings?.length),
    stale: Boolean(plan) && !mine, ticks: [], items: [], bands: [], now: null };

  const perHour = px / (span / 3600e3), every = perHour >= LABEL_PX ? 1 : 2;
  for (let h = Math.ceil(hours.start / 60); h <= Math.floor(hours.end / 60); h++) {
    const t = atMinute(day, h * 60);
    out.ticks.push({ at: t, hour: h, pos: at(t), label: (h - Math.ceil(hours.start / 60)) % every === 0 });
  }
  if (now >= start && now < end) out.now = { at: now, pos: at(now) };
  if (!mine) return out;

  const byId = new Map([...(mine.items ?? []), ...(mine.opportunities ?? []), ...(mine.outcomes ?? [])].map(i => [i.id, i]));
  const raw = [];
  for (const m of mine.meetings ?? []) raw.push({ id: null, boxId: null, tone: 'meeting', itemId: null, title: m.subject ?? '', start: m.start, end: m.end, tentative: m.tentative === true });
  for (const b of mine.boxes ?? []) {
    const it = b.itemId ? byId.get(b.itemId) : null;
    const ids = boxItems(b), tasks = ids.map(id => { const t = byId.get(id); return { id, ref: t?.ref ?? null, title: t?.title ?? null, project: t?.project ?? null }; });
    const tone = !b.itemId ? (b.title ? 'custom' : 'empty') : b.kind === 'outcome' ? 'outcome' : b.kind === 'opportunity' ? 'opportunity' : ids.some(id => byId.get(id)?.kind === 'due') ? 'due' : 'ready';
    raw.push({ id: b.id, boxId: b.id, tone, itemId: b.itemId ?? null, title: it?.title ?? (b.itemId ? null : b.title ?? null), start: b.start, end: b.end, tentative: false, tasks,
      work: (b.kind === 'work' || b.kind === 'outcome') && Boolean(b.itemId), done: b.kind === 'outcome' && Boolean(done?.has(b.itemId)) });
  }
  const live = [];
  for (const r of raw) {
    if (!(r.end > r.start) || r.end <= start || r.start >= end) continue;
    if (r.tone === 'meeting' && r.start <= start && r.end >= end) { out.bands.push({ title: r.title, tentative: r.tentative, start: r.start, end: r.end }); continue; }
    live.push({ ...r, clipStart: r.start < start, clipEnd: r.end > end, cs: Math.max(r.start, start), ce: Math.min(r.end, end) });
  }
  // Lanes: blocks that overlap in time form a cluster and share the cross axis; a lane is reused once its block ended.
  live.sort((a, b) => a.cs - b.cs || a.ce - b.ce || (a.tone === 'meeting' ? 0 : 1) - (b.tone === 'meeting' ? 0 : 1));
  let cluster = [], clusterEnd = -Infinity, laneEnds = [];
  const close = () => { for (const c of cluster) c.lanes = laneEnds.length; cluster = []; laneEnds = []; clusterEnd = -Infinity; };
  for (const b of live) {
    if (b.cs >= clusterEnd) close();
    let lane = laneEnds.findIndex(e => e <= b.cs);
    if (lane < 0) lane = laneEnds.push(0) - 1;
    laneEnds[lane] = b.ce; b.lane = lane; cluster.push(b); clusterEnd = Math.max(clusterEnd, b.ce);
  }
  close();
  for (const b of live) {
    const len = Math.max(MIN_LEN, at(b.ce) - at(b.cs)), pos = Math.max(0, Math.min(at(b.cs), Math.max(0, px - len)));
    out.items.push({ id: b.id, boxId: b.boxId, tone: b.tone, itemId: b.itemId, title: b.title, start: b.cs, end: b.ce, boxStart: b.start, boxEnd: b.end, pos, len,
      tasks: b.tasks ?? [], lane: b.lane, lanes: b.lanes, tentative: b.tentative, clipStart: b.clipStart, clipEnd: b.clipEnd,
      past: b.ce <= now, done: Boolean(b.done), late: b.work && !b.done && open && b.end <= now && (b.tasks ?? []).some(t => open.has(t.id)) ? now - b.end : null });
  }
  out.items.sort((a, b) => a.start - b.start || (a.tone === 'meeting' ? 0 : 1) - (b.tone === 'meeting' ? 0 : 1));
  return out;
}

// Pure: whether the owner's focus (lib/today.mjs inFocus, the same rule) lets a project through. Nothing chosen lets all through.
export const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
export const inFocus = (project, focus) => {
  const want = (focus?.projects ?? []).map(norm);
  return !want.length || (norm(project) !== '' && want.includes(norm(project)));
};
// Pure: whether Replan would reuse some box's time: a box of the owner's (by 'you') that is not locked, i.e. one they cleared. Same rule as lib/today-edit.mjs hasCleared.
export const hasCleared = plan => (plan?.boxes ?? []).some(b => b.by === 'you' && !b.locked);
// Pure: why the owner's limits leave an item out (lib/today.mjs hiddenBy, the same rule): 'project', 'state', 'age' or null.
// An item with no `project` key at all comes from a plan made before items carried one: its project is not judged (one whose project
// is null is judged, and hidden). Only a Linear issue is judged by state. A missing or null `state` or `updatedAt` is not judged either; an opportunity
// (the one with an ageDays key) is judged by its ageDays.
const olderBy = (at, now, days) => now - at > days * 86400e3;
export const hiddenBy = (item, focus, now = Date.now()) => {
  if ('project' in item && !inFocus(item.project, focus)) return 'project';
  const states = (focus?.states ?? []).map(norm);
  if (states.length && item.source === 'linear' && item.state != null && states.includes(norm(item.state))) return 'state';
  const limit = focus?.age;
  if (typeof limit === 'number' && limit > 0) {
    if ('ageDays' in item) {
      if (item.ageDays != null && item.ageDays > limit) return 'age';
    } else {
      const at = item.updatedAt == null ? NaN : Date.parse(item.updatedAt);
      if (item.kind !== 'due' && !Number.isNaN(at) && olderBy(at, now, limit)) return 'age';
    }
  }
  return null;
};
// Pure: whether the owner's limits differ from the ones the plan's run cut its candidates with (`plan.limits`, saved by runPlanner).
// Names are compared with norm(), in any order. A plan saved before runs kept their limits has none: never "changed".
const limitsKey = f => JSON.stringify([(f?.projects ?? []).map(norm).sort(), f?.age ?? null, (f?.states ?? []).map(norm).sort()]);
export const limitsChanged = (plan, focus) => Boolean(plan?.limits) && limitsKey(plan.limits) !== limitsKey(focus);
// Pure: the saved plan's items and opportunities that are in no box: what "Didn't fit" lists. Items the limits hide are left out and
// counted in `hidden` (the total) and `why` (per reason, each once). A box already on the timeline is never touched by the limits.
// While the limits are the ones the run used, what they left out of its candidates (`plan.hidden`, never saved as items) is counted too,
// so the counts do not drop to 0 after a Replan; once they change, only the rail is counted, until the next Replan.
export function unplaced(plan, focus, now = Date.now()) {
  const none = { project: 0, state: 0, age: 0 };
  if (!plan) return { work: [], opportunities: [], outcomes: [], hidden: 0, why: none };
  const used = new Set((plan.boxes ?? []).flatMap(boxItems));
  const free = list => (list ?? []).filter(i => !used.has(i.id)), hb = i => (i.source === 'outcome' && i.project == null ? null : hiddenBy(i, focus, now)), shown = i => !hb(i); // a week outcome with no project is not project work: the focus keeps it
  const work = free(plan.items), opps = free(plan.opportunities), outs = free(plan.outcomes), why = { ...none };
  for (const i of [...work, ...opps, ...outs]) { const r = hb(i); if (r) why[r]++; }
  if (plan.hidden && plan.limits && !limitsChanged(plan, focus)) for (const r of Object.keys(none)) why[r] += Number.isInteger(plan.hidden[r]) && plan.hidden[r] > 0 ? plan.hidden[r] : 0;
  return { work: work.filter(shown), opportunities: opps.filter(shown), outcomes: outs.filter(shown), hidden: why.project + why.state + why.age, why };
}

const workBoxes = plan => (plan?.boxes ?? []).filter(b => (b.kind === 'work' && b.itemId) || (b.kind === 'task' && !b.itemId && b.title));
// Pure: focus mode is on while a work box with an item, or one the owner titled, is running in today's plan (an opportunity box, an empty one and a
// finished one don't count). { box, until } or null.
export function focusNow(plan, now) {
  const p = todays(plan, now);
  const box = p && workBoxes(p).find(b => b.start <= now && now < b.end);
  return box ? { box, until: box.end } : null;
}
// Pure: when focus next starts or ends (epoch ms), or null: when a timer should wake the page.
export function nextBoundary(plan, now) {
  const p = todays(plan, now);
  const ts = p ? workBoxes(p).flatMap(b => [b.start, b.end]).filter(t => t > now) : [];
  return ts.length ? Math.min(...ts) : null;
}
// Pure: the page's "needs you" alerts split for focus mode. Only plan gates (`gate: true`) come through while focus is on.
export function splitNotices(alerts, focus) {
  return focus ? { through: alerts.filter(a => a.gate), held: alerts.filter(a => !a.gate) } : { through: alerts, held: [] };
}
// Pure: the alert keys to record as seen after a notify pass. A held one is left out, so it counts as new when focus ends;
// one that was already delivered before focus stays in, so it is not delivered twice.
export function seenAfter(keys, held, seen) {
  return new Set([...keys].filter(k => !held.has(k) || Boolean(seen?.has(k))));
}

// Pure: the project folder of a box's task. `projects` is the Projects poll ([{ name, path }], excluded folders never listed);
// `links` is the week's project-to-folder links. A link to a folder not listed is ignored; otherwise the folder whose name
// matches the project's name ignoring case (the drift line's rule). `canLink`: a Linear task with a project and no folder.
export function taskProject(item, { projects = [], links = {} } = {}) {
  const name = typeof item?.project === 'string' && item.project ? item.project : null;
  if (!name) return { name: null, folder: null, path: null, linked: false, why: 'no project', canLink: false };
  const by = n => projects.find(p => p.name === n);
  const linkedTo = links?.[name] ? by(links[name]) : null;
  const hit = linkedTo ?? projects.find(p => p.name.toLowerCase() === name.toLowerCase()) ?? null;
  return { name, folder: hit?.name ?? null, path: hit?.path ?? null, linked: Boolean(linkedTo), why: hit ? null : `no folder named ${name}`,
    canLink: !hit && item.source === 'linear' };
}
