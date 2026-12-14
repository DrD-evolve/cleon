// The Week strip: up to five outcomes you want from this week (text, an optional project, ticked when done), kept
// in data/week-<port>.json, per Cleon port, so a test Cleon never touches the real list. Only this week and last
// week are kept. Last week's unfinished outcomes are offered again, to Carry or Drop; nothing moves on its own.
// Pure: every function takes `now` and the state and answers { ok: true, state } or { ok: false, status, reason }.
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { writeFileAtomic } from './atomic.mjs';
import { localDate } from './scan.mjs';
import { plain } from './today-plan.mjs';
import { INVISIBLE } from './today-edit.mjs';
import { namesExcluded } from './today-excerpts.mjs';
import { EXCLUDE } from './config.mjs';

export const MAX_OUTCOMES = 5;
const no = (status, reason) => ({ ok: false, status, reason });
const newHex = () => randomBytes(6).toString('hex');
export const blankWeek = () => ({ v: 1, weeks: {}, links: {} });
// A project name linked to a project folder name: only string-to-string entries are read, so a damaged value is {}.
const linksOf = v => (v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter(([, f]) => typeof f === 'string')) : {});
export async function readWeek(file) {
  try { const s = JSON.parse(await readFile(file, 'utf8')); return { ...blankWeek(), ...s, weeks: s.weeks && typeof s.weeks === 'object' && !Array.isArray(s.weeks) ? s.weeks : {}, links: linksOf(s.links) }; } catch { return blankWeek(); }
}
export async function writeWeek(file, state) {
  await writeFileAtomic(file, JSON.stringify(state, null, 1));
}

// Pure: the local Monday of the week `now` falls in, "YYYY-MM-DD". Noon is used so a daylight-saving change never moves the day.
export function weekOf(now) {
  const d = new Date(now); d.setHours(12, 0, 0, 0);
  d.setDate(d.getDate() - ((d.getDay() + 6) % 7));
  return localDate(d.getTime());
}
// The Monday before this week's, counted in days: seven days in hours is two Mondays back in the hour after midnight on the
// Monday after a daylight-saving change that lost an hour, and keep() would then drop last week with its unfinished outcomes.
const lastWeekOf = now => { const d = new Date(`${weekOf(now)}T12:00:00`); d.setDate(d.getDate() - 7); return localDate(d.getTime()); };
// A hand-edited or damaged file can hold anything: only lists are read, and only outcomes that are objects with an id, so a
// bad entry is skipped instead of failing every read and edit of the strip.
const list = v => (Array.isArray(v) ? v : []);
const entry = (state, week) => ({ outcomes: list(state.weeks?.[week]?.outcomes).filter(o => o && typeof o === 'object' && typeof o.id === 'string'), settled: list(state.weeks?.[week]?.settled) });
// Only this week and the one before are kept: anything older is dropped from the state returned.
const keep = (state, now) => ({ ...state, weeks: Object.fromEntries(Object.entries(state.weeks ?? {}).filter(([k]) => k === weekOf(now) || k === lastWeekOf(now))) });
const setEntry = (state, now, week, e) => keep({ ...state, weeks: { ...state.weeks, [week]: e } }, now);

// Pure: what the panel sent, checked. `known`: the project names the candidates carry; `current`: the outcome's own
// project, kept even if no candidate carries it now (as the focus does). The reasons never echo the text.
export function cleanOutcome(input, { known = [], current = null, exclude = EXCLUDE } = {}) {
  const raw = String(input?.text ?? '').trim();
  const text = plain(String(input?.text ?? '').replace(INVISIBLE, ' '), 200);
  if (!raw) return no(400, 'say what the outcome is');
  if (!text) return no(400, 'the outcome has no text left once cleaned');
  const project = input?.project == null || input.project === '' ? null : input.project;
  if (project !== null && typeof project !== 'string') return no(400, 'the project must be a name');
  if (project !== null && !known.includes(project) && project !== current) return no(409, 'not a project the candidates carry');
  if (namesExcluded(text, exclude) || (project !== null && namesExcluded(project, exclude))) return no(409, 'that outcome is refused: it names an excluded project');
  return { ok: true, fields: { text, project } };
}

const find = (e, id) => e.outcomes.find(o => o.id === id);
const missing = () => no(404, 'no such outcome this week');
const full = () => no(409, `a week holds at most ${MAX_OUTCOMES} outcomes`);
const change = (state, now, mut) => { const w = weekOf(now); return { ok: true, state: setEntry(state, now, w, mut(entry(state, w))) }; };

export function addOutcome(state, input, ctx, now, newId = newHex) {
  const e = entry(state, weekOf(now));
  if (e.outcomes.length >= MAX_OUTCOMES) return full();
  const c = cleanOutcome(input, ctx);
  if (!c.ok) return c;
  return change(state, now, e0 => ({ ...e0, outcomes: [...e0.outcomes, { id: newId(), ...c.fields, done: null, added: now }] }));
}
export function editOutcome(state, id, input, ctx, now) {
  const had = find(entry(state, weekOf(now)), id);
  if (!had) return missing();
  const c = cleanOutcome(input, { ...ctx, current: had.project });
  if (!c.ok) return c;
  return change(state, now, e => ({ ...e, outcomes: e.outcomes.map(o => (o.id === id ? { ...o, ...c.fields } : o)) }));
}
export function tickOutcome(state, id, done, now) {
  if (!find(entry(state, weekOf(now)), id)) return missing();
  return change(state, now, e => ({ ...e, outcomes: e.outcomes.map(o => (o.id === id ? { ...o, done: done ? now : null } : o)) }));
}
export function removeOutcome(state, id, now) {
  if (!find(entry(state, weekOf(now)), id)) return missing();
  return change(state, now, e => ({ ...e, outcomes: e.outcomes.filter(o => o.id !== id) }));
}

// Last week's outcomes not finished and not yet Carried or Dropped.
const offeredFrom = (state, now) => { const e = entry(state, lastWeekOf(now)), s = new Set(e.settled); return e.outcomes.filter(o => !o.done && !s.has(o.id)); };
// Settling is recorded on last week's entry, so the offer goes away.
const settle = (state, now, id) => { const w = lastWeekOf(now), e = entry(state, w); return setEntry(state, now, w, { ...e, settled: [...e.settled, id] }); };
export function carryOutcome(state, id, ctx, now, newId = newHex) {
  const had = offeredFrom(state, now).find(o => o.id === id);
  if (!had) return no(404, 'no such outcome offered from last week');
  if (entry(state, weekOf(now)).outcomes.length >= MAX_OUTCOMES) return full();
  const c = cleanOutcome(had, { ...ctx, current: had.project });
  if (!c.ok) return c;
  const added = change(state, now, e => ({ ...e, outcomes: [...e.outcomes, { id: newId(), ...c.fields, done: null, added: now }] }));
  return { ok: true, state: settle(added.state, now, id) };
}
export function dropOutcome(state, id, now) {
  if (!offeredFrom(state, now).some(o => o.id === id)) return no(404, 'no such outcome offered from last week');
  return { ok: true, state: settle(state, now, id) };
}

// Pure: record on each of this week's outcomes the days it has a box ("YYYY-MM-DD", `days`). Today's entry is rewritten from today's
// plan (an outcome box is { kind: 'outcome', itemId: 'outcome:<id>' }) and the other days are kept. A plan that is not today's changes
// nothing. Answers the same state object when nothing changed, so a caller can skip the save.
export function noteBoxes(state, plan, now) {
  const today = localDate(now), w = weekOf(now);
  if (!plan || plan.day !== today) return state;
  // Boxed by any task of any box: the outcome's own box, or a work item in the outcome's project (same name rule as the planner's).
  const norm = s => String(s ?? '').toLowerCase().replace(/[^a-z0-9]/g, '');
  const ids = new Set((plan.boxes ?? []).filter(Boolean).flatMap(b => (Array.isArray(b.itemIds) ? b.itemIds : b.itemId ? [b.itemId] : [])).filter(id => typeof id === 'string'));
  const boxedProjects = new Set((plan.items ?? []).filter(i => ids.has(i?.id)).map(i => norm(i.project)).filter(Boolean));
  const e = entry(state, w);
  let changed = false;
  const outcomes = e.outcomes.map(o => {
    const had = list(o.days).filter(d => typeof d === 'string');
    const days = [...new Set([...had.filter(d => d !== today), ...(ids.has(`outcome:${o.id}`) || (norm(o.project) && boxedProjects.has(norm(o.project))) ? [today] : [])])].sort();
    if (days.length === had.length && days.every((d, n) => d === had[n]) && Array.isArray(o.days)) return o;
    if (!had.length && !days.length && o.days === undefined) return o;
    changed = true;
    return { ...o, days };
  });
  return changed ? setEntry(state, now, w, { ...e, outcomes }) : state;
}

// Pure: link a project (one of this week's outcomes, offered from last week, or in `known`: the projects of today's plan) to one of this machine's project folders, so the
// drift line measures every outcome on it against that folder. An empty folder removes the link. The reasons never echo the text.
export function linkProject(state, input, { folders = [], exclude = EXCLUDE, known = [] } = {}, now) {
  const project = input?.project;
  if (typeof project !== 'string' || !project) return no(409, "not a project of this week's outcomes");
  const mine = [...entry(state, weekOf(now)).outcomes, ...offeredFrom(state, now)];
  if (!mine.some(o => o.project === project) && !known.includes(project)) return no(409, "not a project of this week's outcomes");
  const links = { ...linksOf(state.links) };
  if (input.folder == null || input.folder === '') {
    delete links[project];
    return { ok: true, state: keep({ ...state, links }, now) };
  }
  const folder = input.folder;
  if (typeof folder !== 'string' || !folders.includes(folder)) return no(409, "not one of this machine's project folders");
  if (namesExcluded(folder, exclude) || namesExcluded(project, exclude)) return no(409, 'that link is refused: it names an excluded project');
  links[project] = folder;
  return { ok: true, state: keep({ ...state, links }, now) };
}

// Pure: the strip's view: this week's outcomes and what last week leaves to Carry or Drop, and the project links still allowed.
// `folders`, when given, are this machine's folder names now (listed with MC_EXCLUDE tested on the full path): a link to any other
// folder is left out, so a folder a category- or path-shaped pattern now excludes, or one renamed or removed, is never named.
export function weekView(state, now, exclude = EXCLUDE, folders = null) {
  const w = weekOf(now);
  const links = Object.fromEntries(Object.entries(linksOf(state.links)).filter(([p, f]) => !namesExcluded(f, exclude) && !namesExcluded(p, exclude)
    && (!folders || folders.includes(f))));
  return { week: w, outcomes: entry(state, w).outcomes, offered: offeredFrom(state, now).map(({ id, text, project }) => ({ id, text, project })), links, max: MAX_OUTCOMES };
}
