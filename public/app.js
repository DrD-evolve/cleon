import { marked, mdHtml, showFile } from '/viewer.mjs';
import { PREVIEW_ESC, PREVIEW_CMDK } from '/view-lib.mjs';
import { createPacer } from '/pace.mjs';
import { withAlpha, mix } from '/palette.mjs';
import { PAL, onPalette, catColor, PMAP_STATE, pmapState, KM_SRC, KM_HOW, kmStatusC, kmColors } from '/page-palette.mjs';
import { rankCommands } from '/command-rank.mjs';
import { radialLayout, placeLabels, placeTags, inwardSpots, aroundSpots, sectorBounds, LABEL_PAD } from '/radial-layout.mjs';
import { defaultPlacement, clampRect, clampRects, dragRect, resizeRect, readFloatState, writeFloatState, narrowScreen } from '/window-layout.mjs';
import { dayLayout, emptyNote, unplaced, limitsChanged, hasCleared, taskProject, boxItems, pairable, putMode, MAX_TASKS, norm, inFocus, focusNow, nextBoundary, splitNotices, seenAfter, localDay, minuteAt, deltaMinutes, MIN_LEN, hhmm as hm } from '/today-layout.mjs';
import { applySeen, nodeSteps, pipClass, stepArtifact, stepTimes, stepDurations, nodeTiming, fmtClock, fmtDur, pipsLabel, NODE_LOOP } from '/flow-pips.mjs';
import { fanLayout, fanRoom, fanSeq, fitName, FAN } from '/fan-layout.mjs';
import { liveRecents, relatedProjects, linkReasons, linkWhy, panelIndex, kpMcpOf, mcpSatWhyNot, mcpUsers, mcpCountsText } from '/knowledge-panel.mjs';
import { attachMcpCard, mcpCardOpen } from '/mcp-card.mjs';
import { KM_GROUP, KP_PAGE, PMAP_APPS, kpProjectHtml, kpMcpHtml, kpServerHtml, MCP_SOURCES, mcpSwitch, mcpSwitchOf, kpGitHtml, kpRelHtml, kpRowsHtml, kpCopyPath, pmapOpen } from '/project-panel.mjs';

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ago = ms => {
  if (!ms) return '—';
  const s = (Date.now() - ms) / 1000;
  return s < 60 ? `${s | 0}s ago` : s < 3600 ? `${(s / 60) | 0}m ago` : s < 86400 ? `${(s / 3600) | 0}h ago` : `${(s / 86400) | 0}d ago`;
};
// Server down (e.g. mid-restart) yields null, so panels keep their last state instead of throwing.
// While the server restarts or stops, polls stand down: they'd fill the browser's six connections to the
// server with cold-cache requests and hold up the check for the new server.
let standDown = false;
const api = p => standDown ? Promise.resolve(null) : fetch(p).then(r => r.ok ? (r.headers.get('content-type')?.includes('json') ? r.json() : r.text()) : null).catch(() => null);
// A timed poll runs one at a time: a tick that comes while the last one is still waiting on a busy
// server is skipped, not stacked on top of it (stacked polls are what piled requests up on the server).
const single = fn => { let running = false; return async () => { if (running) return; running = true; try { await fn(); } finally { running = false; } }; };
// As single(), but a call that arrives while it runs is not dropped: it runs once more when the current run ends.
// For a poll that decides what to read when it starts (pollSlow: the tab shown, or Side opened, mid-read).
const singleAgain = fn => {
  let running = false, again = false;
  const go = async () => {
    if (running) { again = true; return; }
    running = true;
    try { await fn(); } finally { running = false; }
    if (again) { again = false; await go(); }
  };
  return go;
};

// A timed poll slows or stops while the tab is hidden (`hiddenMs`; 0 = stops) and every one runs at once when the tab
// shows again. Only what feeds a notice keeps a hidden rate (the main poll, CI checks, GitHub review requests, Groom's
// tab count, Waiting's overdue items); what is only drawn stops. `fn` should be a single() so a slow server never stacks them.
const { paced, visibilityChanged } = createPacer();
document.addEventListener('visibilitychange', visibilityChanged);

/* ---------- Palette: the colours and fonts JavaScript draws with ---------- */
// PAL, onPalette and the map's colour tables live in public/page-palette.mjs, shared with the project page.
// A colour with an opacity (kept times the token's own), and one colour part-way to another; the canvases' and favicon's helpers.
const kmClamp = (v, a, b) => Math.max(a, Math.min(b, v));
const kmRgba = withAlpha, kmMix = mix;

/* ---------- Theme and motion: the choices in the ＋ Panels menu ---------- */
// The theme (data-theme on the root: horizon or neon) and the motion (data-motion: full, calm, or absent to follow the
// system) are set before first paint by the script in each page's <head>, from localStorage mc.theme and mc.motion.
const THEMES = [['horizon', 'Horizon'], ['neon', 'Neon']];
const MOTIONS = [['system', 'Follow the system'], ['full', 'Full'], ['calm', 'Calm']];
const rootEl = document.documentElement;
const currentTheme = () => (rootEl.dataset.theme === 'neon' ? 'neon' : 'horizon');
const currentMotion = () => rootEl.dataset.motion ?? 'system';
function setTheme(t) {
  rootEl.dataset.theme = t === 'neon' ? 'neon' : 'horizon';
  try { localStorage.setItem('mc.theme', rootEl.dataset.theme); } catch { /* not remembered */ }
  document.dispatchEvent(new Event('cleon:theme-changed')); // the map, Activity, favicon and charts draw again from the new tokens
}
function setMotion(m) {
  if (m === 'full' || m === 'calm') rootEl.dataset.motion = m; else delete rootEl.dataset.motion;
  try { if (rootEl.dataset.motion) localStorage.setItem('mc.motion', m); else localStorage.removeItem('mc.motion'); } catch { /* not remembered */ }
}
// Whether to hold still: Calm always, Full never, otherwise what the system asks for (read each time it matters).
const motionStill = () => currentMotion() === 'calm' || (currentMotion() !== 'full' && matchMedia('(prefers-reduced-motion: reduce)').matches);

// Blur behind the Map backdrop windows: Neon's 3 px (Horizon has none) unless switched off here, in either theme. It only
// sets data-blur; the --float-blur token carries the value.
const blurOff = () => { try { return localStorage.getItem('mc.blur') === 'off'; } catch { return false; } };
function setBlurOff(off) {
  if (off) rootEl.dataset.blur = 'off'; else delete rootEl.dataset.blur;
  try { if (off) localStorage.setItem('mc.blur', 'off'); else localStorage.removeItem('mc.blur'); } catch { /* not remembered */ }
}
if (blurOff()) rootEl.dataset.blur = 'off';

/* ---------- Tiles: draggable floating windows ---------- */
let tileZ = 10, tileN = 0;
const openTiles = new Map();
// Info tiles open as stacking pop-ups or in one side drawer from the right (a new item replaces
// the last). The choice is per-browser; it applies to tiles opened after it changes.
let tileMode = (() => { try { return localStorage.getItem('mc.tileMode') === 'drawer' ? 'drawer' : 'popup'; } catch { return 'popup'; } })();
function setTileMode(m) {
  tileMode = m;
  try { localStorage.setItem('mc.tileMode', m); } catch { /* not remembered */ }
  if (m === 'popup') closeDrawer();
}
// Where the click that opens a view came from. A view opened from inside another (a task's output
// from a ticket's detail) gets "← back". Window capture runs before every other click handler.
let openedFrom = null;
addEventListener('click', e => { openedFrom = e.target.closest?.('.tile') ?? null; }, true);

// The drawer has the same .tile-bar/.tile-body structure as a pop-up, so every tile view works in it.
// Views opened from inside it stack: the one they replace is kept whole (its nodes, so its buttons and
// live sections still work) and comes back with "← back".
const drawerBack = [];
function showDrawerBack(el) {
  const b = el.querySelector('.back');
  b.hidden = !drawerBack.length;
  b.title = drawerBack.length ? `Back to ${drawerBack.at(-1).title}` : '';
}
function drawerGoBack() {
  const el = $('#drawer'), v = drawerBack.pop();
  if (!el || !v) return;
  el.dataset.key = v.key;
  el.querySelector('.title').textContent = v.title;
  el.querySelector('.sub').textContent = v.sub;
  const body = el.querySelector('.tile-body');
  body.replaceChildren(...v.nodes);
  body.scrollTop = v.scroll;
  showDrawerBack(el);
  refreshTiles(); pollTaskTiles(); // it missed refreshes while it was put aside
}
function drawer(key, title, sub, html) {
  let el = $('#drawer');
  if (!el) {
    el = document.createElement('div');
    el.id = 'drawer';
    el.className = 'tile drawer';
    el.innerHTML = '<div class="tile-bar"><button class="back" hidden>← back</button><span class="title"></span><span class="sub"></span><button class="close" title="Close (Esc)">✕</button></div><div class="tile-body"></div>';
    el.querySelector('.close').onclick = closeDrawer;
    el.querySelector('.back').onclick = drawerGoBack;
    document.body.append(el);
  }
  if (el.dataset.key !== key || !el.classList.contains('open')) {
    const body = el.querySelector('.tile-body');
    if (openedFrom === el && el.classList.contains('open') && el.dataset.key)
      drawerBack.push({ key: el.dataset.key, title: el.querySelector('.title').textContent, sub: el.querySelector('.sub').textContent,
        nodes: [...body.childNodes], scroll: body.scrollTop });
    else drawerBack.length = 0;
    showDrawerBack(el);
    el.dataset.key = key; // late async content checks this before writing (see fileTile)
    el.querySelector('.title').textContent = title;
    el.querySelector('.sub').textContent = sub;
    el.querySelector('.tile-body').innerHTML = html;
    el.querySelector('.tile-body').scrollTop = 0;
  }
  drawerFilled = true; // tells the click-outside handler this click opened the drawer
  requestAnimationFrame(() => el.classList.add('open'));
  return el;
}
function closeDrawer() {
  const el = $('#drawer');
  if (!el) return;
  el.classList.remove('open');
  delete el.dataset.key;
  drawerBack.length = 0;
  el.querySelector('.tile-body').innerHTML = ''; // drop its live sections so refreshes stop touching them
}
addEventListener('keydown', e => { if (e.key === 'Escape') closeDrawer(); });
// A click in the board closes the drawer — unless that same click opened something in it (a card,
// a flow node). The capture listener runs before any handler, the bubble one after them all.
let drawerFilled = false;
addEventListener('click', () => { drawerFilled = false; }, true);
addEventListener('click', e => {
  const el = $('#drawer');
  if (!el?.classList.contains('open') || drawerFilled || el.contains(e.target) || !e.target.closest?.('main')) return;
  closeDrawer();
});

function tile(key, title, sub, html) {
  if (tileMode === 'drawer') return drawer(key, title, sub, html);
  if (openTiles.has(key)) { const t = openTiles.get(key); t.style.zIndex = ++tileZ; t.animate([{ filter: 'brightness(2)' }, {}], 300); return t; }
  const el = document.createElement('div');
  el.className = 'tile';
  el.dataset.key = key;
  const off = (tileN++ % 6) * 28;
  el.style.left = `${Math.max(16, innerWidth / 2 - 280 + off)}px`;
  el.style.top = `${80 + off}px`;
  el.style.zIndex = ++tileZ;
  // Opened from inside another pop-up: "← back" closes this one and brings that one forward.
  const parent = openedFrom && openedFrom.id !== 'drawer' ? openedFrom : null;
  el.innerHTML = `<div class="tile-bar">${parent ? '<button class="back">← back</button>' : ''}<span class="title">${esc(title)}</span><span class="sub">${esc(sub)}</span><button class="close" title="Close">✕</button></div><div class="tile-body">${html}</div>`;
  const close = () => { el.remove(); openTiles.delete(key); };
  el.querySelector('.close').onclick = close;
  if (parent) el.querySelector('.back').onclick = () => {
    close();
    if (parent.isConnected) { parent.style.zIndex = ++tileZ; parent.animate([{ filter: 'brightness(1.6)' }, {}], 300); }
  };
  el.addEventListener('pointerdown', () => { el.style.zIndex = ++tileZ; });
  const bar = el.querySelector('.tile-bar');
  bar.addEventListener('pointerdown', e => {
    if (e.target.tagName === 'BUTTON') return;
    document.body.classList.add('tile-dragging');
    const sx = e.clientX - el.offsetLeft, sy = e.clientY - el.offsetTop;
    const move = m => { el.style.left = `${m.clientX - sx}px`; el.style.top = `${Math.max(0, m.clientY - sy)}px`; };
    addEventListener('pointermove', move);
    addEventListener('pointerup', () => { removeEventListener('pointermove', move); document.body.classList.remove('tile-dragging'); }, { once: true });
  });
  $('#tiles').append(el);
  openTiles.set(key, el);
  return el;
}
async function fileTile(key, title, sub, url) {
  const t = tile(key, title, sub, '<p class="placeholder">loading…</p>');
  const text = await api(url);
  if (t.dataset.key !== key) return; // the drawer has moved on to another item while this loaded
  t.querySelector('.tile-body').innerHTML = mdHtml(text);
}
const dl = obj => `<dl>${Object.entries(obj).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;

/* ---------- Sessions + Herdr ---------- */
let state = { sessions: [], runs: null, herdr: null, projects: [] };

const attentionFor = id => (state.attention ?? []).find(a => a.sessionId === id);
const dialogLine = a => a && (a.title || a.question)
  ? `${a.title ? `${a.title}: ` : ''}${a.question ?? ''}`.replace(/\s+/g, ' ').slice(0, 160) : null;

function renderSessions() {
  const live = state.sessions.filter(s => s.alive);
  $('#sessions-count').textContent = `${live.length} live`;
  $('#sessions').innerHTML = state.sessions.map((s, i) => `
    <div class="card ${esc(s.status)} ${s.alive ? '' : 'dead'} ${attentionFor(s.id) ? 'needs' : ''}" data-i="${i}">
      <div class="t"><span>${esc(s.name)}${machineChip(s.machine)}</span><span class="t-right">${s.alive ? jumpBtn(s) : ''}<span class="chip c-${esc(s.status)}" title="${esc(statusHint(s))}">${esc(s.alive ? statusLabel(s) : 'gone')}</span></span></div>
      <div class="s">${esc(s.cwd)}</div>
      <div class="s">${s.ticket ? `ticket ${esc(s.ticket)} · ` : ''}updated ${ago(s.updatedAt)}</div>
      ${(state.sessionPrs?.[s.id] ?? []).map(prLine).join('')}
      ${s.alive ? sessionActLine(s.id) : ''}
      ${(a => a ? `<div class="s wk-needs" title="${esc([dialogLine(a), ...[...a.options, ...(a.items ?? [])].map((o, n) => `${n + 1}. ${o}`)].filter(Boolean).join('\n'))}">◆ awaiting you${dialogLine(a) ? ` · ${esc(dialogLine(a))}` : ' · a question is open'}</div>` : '')(attentionFor(s.id))}
    </div>`).join('') || '<div class="placeholder">No sessions.</div>';
  bindJumps($('#sessions'));
  $('#sessions').querySelectorAll('.card').forEach(c => c.onclick = () => {
    const s = state.sessions[c.dataset.i];
    const t = s.ticket && findTicket(ref(s.machine, s.ticket));
    const el = tile(`session:${s.id}`, s.name, s.machine ? `claude session · ${s.machine}` : 'claude session', dl({
      ...(s.machine ? { machine: esc(s.machine) } : {}),
      status: esc(s.status === 'shell' ? `watching (${statusHint(s).toLowerCase()})` : s.status), alive: s.alive ? 'yes' : 'no (stale session file)', cwd: esc(s.cwd), pid: esc(s.pid),
      kind: esc(s.kind), started: esc(new Date(s.startedAt).toLocaleString()), updated: ago(s.updatedAt), 'session id': esc(s.id),
      ...(t ? { 'flow step': `${stepChip(t)} in ${esc(t.epic)}` } : {}),
      ...(s.alive ? { focus: jumpBtn(s, true) } : {}),
    }) + (s.alive ? `<div class="tile-sact" data-session="${esc(s.id)}">${sessionActSection(s.id)}</div>` : '')
      + (prs => prs.length ? `<div class="checks"><div class="ck-head">Pull requests</div>${prs.map(prSection).join('')}</div>` : '')(state.sessionPrs?.[s.id] ?? []));
    bindJumps(el);
  });
}
// Claude Code reports "shell" when a session's turn is over but background work it started is still
// running (a watcher on CI, a backgrounded command): the session wakes when that work reports.
const statusLabel = s => s.status === 'shell' ? 'watching' : s.status;
const statusHint = s => s.status === 'shell' ? 'Turn ended; its background work is still running and will wake it' : s.status;
// Under a session: its latest message, then each open background task.
function sessionActLine(id) {
  const a = state.sessionAct?.[id];
  if (!a) return '';
  return (a.intent ? `<div class="s sa-line"><span class="wk-say">${esc(a.intent)}</span></div>` : '')
    + a.tasks.map(k => `<div class="s">${taskChip(k, 'wk-task', true)}</div>`).join('');
}
// Tile section: the latest message in full width, open background tasks, then the recent feed.
function sessionActSection(id) {
  const a = state.sessionAct?.[id];
  if (!a) return '';
  return `<div class="ck-title">Activity</div>`
    + (a.tasks.length ? `<div class="ck-head">Background tasks</div><div class="wk-tasks">${a.tasks.map(k => taskChip(k)).join(' ')}</div>` : '')
    + feedHtml(a.events);
}
// A PR a session is on, in one line: number, CI state, mutation progress while it runs.
function prLine(url) {
  const ci = ciState(url), m = state.checks?.[`pr:${url}`]?.mutations;
  const mut = m && m.done < m.total ? ` · <span class="pr-mut">🧬 ${m.done}/${m.total}${m.running ? ` · ${m.running} running` : ''}</span>` : '';
  return `<div class="s pr-line">PR #${esc(prNumber(url))}${ci ? ` · <span class="chip c-${esc(ci.state)}">CI ${esc(ci.state)}</span>` : ''}${mut}</div>`;
}
// Tile section for a PR outside any ticket: its link and, while CI isn't green, every check.
const prSection = url => `<div class="pr-title"><a href="${esc(url)}" target="_blank" rel="noopener">${(p => p ? `${esc(p.repository.name)}#${esc(p.number)}</a> ${esc(p.title)}` : `${esc(url)}</a>`)(state.github?.myPrs?.find(p => p.url === url))}${(ci => ci ? ` <span class="chip c-${esc(ci.state)}">CI ${esc(ci.state)}</span>` : '')(ciState(url))}</div>`
  + `<div class="tile-checks" data-ticket="${esc(`pr:${url}`)}">${checksSection(`pr:${url}`)}</div>`;
const jumpBtn = (s, label) => `<button class="jump-btn" data-session="${esc(s.id)}"${s.machine ? ` data-machine="${esc(s.machine)}"` : ''} data-what="${esc(s.name)}" title="Focus this session">⏵${label ? ' focus session' : ''}</button>`;

function renderHerdr() {
  const h = state.herdr;
  if (!h) return;
  if (!h.online) {
    $('#herdr-count').textContent = 'offline';
    $('#herdr').innerHTML = `<div class="placeholder">${esc(h.reason)}</div>`;
    return;
  }
  $('#herdr-count').textContent = `${h.workspaces.length} ws · ${h.agents.length} agents`;
  // A peer's workspaces (`machine`) sit beside this machine's; herdr is off here when only theirs show.
  $('#herdr').innerHTML = (h.localReason ? `<div class="placeholder">This machine: ${esc(h.localReason)}</div>` : '') + h.workspaces.map(w => {
    const agents = h.agents.filter(a => a.session === w.session && a.machine === w.machine && a.workspace_id === w.workspace_id);
    const on = w.machine ? ` data-machine="${esc(w.machine)}"` : '';
    return `<div class="card ${esc(w.agent_status)}">
      <div class="t"><span>${esc(w.label || w.workspace_id)}${machineChip(w.machine)}</span><span class="chip c-${esc(w.agent_status)}">${esc(w.agent_status)}</span></div>
      <div class="s">${w.machine ? `${esc(w.machine)} · ` : ''}${esc(w.session)} · ${w.tab_count} tabs · ${w.pane_count} panes${w.worktree ? ' · worktree' : ''}</div>
      ${agents.map(a => `<div class="s jump" data-pane="${esc(a.pane_id)}"${on} data-label="${esc(w.label ?? '')}" data-what="${esc(`${w.label || w.workspace_id} · ${a.agent || a.pane_id}`)}" title="focus in herdr">▸ ${esc(a.agent || a.pane_id)} <span class="chip c-${esc(a.agent_status)}">${esc(a.agent_status)}</span></div>`).join('')}
    </div>`;
  }).join('') || '<div class="placeholder">No workspaces.</div>';
  bindJumps($('#herdr'));
}

/* Close sessions… (Windows only): this machine's Claude sessions, each ticked; Close ends the idle ones now and the
   busy ones once their session file says idle. The page sends session ids only; the server finds each pid itself and
   checks it is still that claude before ending it. The reopen list is saved before anything ends. */
const csUi = { data: null, picked: null, seen: null, msg: null, timer: null };
const csTile = () => document.querySelector('.tile-close-sessions');
// The ticked sessions still offered (one closed since drops out).
const csPicked = () => (csUi.data?.sessions ?? []).filter(s => !s.where && csUi.picked?.has(s.id)).map(s => s.id);
const csState = { waiting: 'waiting for idle', closing: 'closing…', closed: 'closed', failed: 'failed' };
async function pollCloseSessions() {
  clearTimeout(csUi.timer);
  const d = await api('/api/close-sessions');
  if (d) csUi.data = d;
  $('#close-sessions').hidden = !csUi.data?.supported;
  if (!csTile()) return;
  renderCloseSessions();
  csUi.timer = setTimeout(pollCloseSessions, 2000); // while the tile is open
}
function renderCloseSessions() {
  const el = csTile(), d = csUi.data;
  if (!el || !d) return;
  const job = d.job ?? [], running = job.some(j => j.state === 'waiting' || j.state === 'closing');
  csUi.picked ??= new Set();
  csUi.seen ??= new Set();
  for (const s of d.sessions) if (!csUi.seen.has(s.id)) { csUi.seen.add(s.id); if (!s.where) csUi.picked.add(s.id); } // a new one starts ticked
  const n = csPicked().length;
  const choose = running ? '' : (d.sessions.length ? d.sessions.map(s => `<div class="cs-row">
      <label><input type="checkbox" class="cs-pick" data-id="${esc(s.id)}" ${s.where ? 'disabled' : csUi.picked.has(s.id) ? 'checked' : ''}>
      <span><b>${esc(s.name ?? s.id)}</b> <span class="chip c-${esc(s.status)}">${esc(s.status)}</span><div class="s">${esc(s.cwd)}</div></span></label>
      ${s.where === 'vscode' ? '<span class="res-dim">close it in VS Code</span>' : ''}</div>`).join('')
    + `<p class="res-dim">Idle sessions end now; busy ones end when their turn is over. Ending an idle session also stops any background work it is still running: untick it to keep that.</p>
      <div class="gate-opt"><button class="cs-go" ${n ? '' : 'disabled'}>Close ${n} session${n === 1 ? '' : 's'}</button></div>`
    : '<p class="placeholder">No running sessions on this machine.</p>');
  const progress = job.length ? `<div class="ck-head">${running ? 'Closing' : 'Last close'}</div>${job.map(j => `<div class="cs-row"><span><b>${esc(j.name ?? j.id)}</b>
      <span class="chip c-${j.state === 'closed' ? 'idle' : j.state === 'failed' ? 'blocked' : 'busy'}">${esc(csState[j.state] ?? j.state)}</span>
      ${j.reason ? `<span class="res-dim">${esc(j.reason)}</span>` : ''}</span>
      ${j.state === 'waiting' ? `<button class="cs-now" data-id="${esc(j.id)}">Close now</button>` : ''}</div>`).join('')}` : '';
  const r = d.reopen;
  const reopen = r?.sessions?.length ? `<div class="ck-head">Reopen (last close ${esc(new Date(r.at).toLocaleString())})</div>${r.sessions.map(s =>
    `<div class="cs-line"><code>${esc(s.line)}</code><button class="cs-copy" data-text="${esc(s.line)}" title="Copy">⧉</button></div>`).join('')}` : '';
  el.innerHTML = choose + progress + (csUi.msg ? `<div class="gate-msg ${csUi.msg.ok ? '' : 'bad'}">${esc(csUi.msg.text)}</div>` : '') + reopen;
}
$('#close-sessions').onclick = e => {
  e.stopPropagation();
  Object.assign(csUi, { picked: null, seen: null, msg: null });
  tile('close-sessions', 'Close sessions', 'this machine', '<div class="tile-close-sessions"><p class="placeholder">loading…</p></div>');
  pollCloseSessions();
};
const csPost = (path, body) => fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  .then(r => r.json()).catch(() => ({ ok: false, reason: 'no response from the server' }));
document.addEventListener('click', async e => {
  const t = e.target;
  if (!t.closest?.('.tile-close-sessions')) return;
  if (t.matches('.cs-pick')) { t.checked ? csUi.picked.add(t.dataset.id) : csUi.picked.delete(t.dataset.id); return renderCloseSessions(); }
  if (t.matches('.cs-copy')) {
    const ok = await navigator.clipboard.writeText(t.dataset.text).then(() => true, () => false);
    csUi.msg = { ok, text: ok ? 'Copied.' : 'Couldn\u2019t copy; select the line instead.' };
    return renderCloseSessions();
  }
  if (!t.matches('.cs-go, .cs-now') || t.disabled) return;
  t.disabled = true;
  const r = t.matches('.cs-go') ? await csPost('/api/close-sessions/start', { ids: csPicked() })
    : await csPost('/api/close-sessions/now', { id: t.dataset.id });
  csUi.msg = r.ok ? null : { ok: false, text: r.reason ?? r.error ?? 'refused' };
  if (r.ok) Object.assign(csUi, { picked: null, seen: null });
  pollCloseSessions();
});
pollCloseSessions(); // shows the button where it works

/* herdr updates: a badge in the Herdr panel when herdr's own update check found a newer version, or when
   running servers are still on an older one. Its tile says what's new and has an update button that works
   only at a pause; the server checks the pause again before doing anything. */
let herdrVer = null, herdrVerAt = 0;
const hvUi = { armedUntil: 0, busy: false, msg: null };
const hvTile = () => document.querySelector('.tile-herdr-update');
async function pollHerdrVersion() {
  // Once a minute for the badge; every 10 s while the tile is open, so its pause reading stays current.
  if (!hvTile() && !(isOpen('herdr') && Date.now() - herdrVerAt > 55_000)) return;
  herdrVer = await api('/api/herdr/version') ?? herdrVer;
  herdrVerAt = Date.now();
  renderHerdrVer();
}
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
const andList = xs => xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs.at(-1)}`;
function renderHerdrVer() {
  const v = herdrVer, b = $('#herdr-ver'), show = Boolean(v?.update || v?.behind?.length);
  b.hidden = !show;
  if (show) {
    b.textContent = v.update ? `⬆ ${v.latest}` : `⟳ ${plural(v.behind.length, 'server')} on old`;
    b.title = v.update ? `herdr ${v.latest} is available (you have ${v.installed})` : `${v.behind.join(', ')}: still on an older herdr than ${v.installed}`;
  }
  const el = hvTile(), html = el && herdrUpdateHtml();
  if (el && html !== el._html) el.innerHTML = el._html = html;
}
// herdr's release notes, as Markdown: raw HTML is already escaped (markdownSafety, in viewer.mjs); parsed inertly, so
// nothing loads, then images dropped and links kept only when they're https.
function notesHtml(md) {
  const doc = new DOMParser().parseFromString(marked.parse(md), 'text/html');
  doc.querySelectorAll('img').forEach(i => i.remove());
  doc.querySelectorAll('a').forEach(a => /^https:\/\//.test(a.getAttribute('href') ?? '')
    ? Object.assign(a, { target: '_blank', rel: 'noopener' }) : a.removeAttribute('href'));
  return doc.body.innerHTML;
}
function herdrUpdateHtml() {
  const v = herdrVer;
  if (!v) return '<div class="placeholder">Reading herdr…</div>';
  if (!v.installed) return `<div class="placeholder">${esc(v.reason ?? 'herdr not found')}</div>`;
  const due = v.update || v.behind.length > 0;
  // An update restarts every running server (all are on the old version); otherwise just the ones behind.
  const restarts = v.update ? v.servers.length : v.behind.length;
  const what = v.update ? `Update herdr to ${v.latest}` : `Restart ${plural(v.behind.length, 'server')}`;
  const armed = Date.now() < hvUi.armedUntil;
  const action = !due ? '<span class="res-dim">herdr is up to date.</span>'
    : hvUi.busy || v.updating ? '<button class="dk-btn busy" disabled>updating… (a minute or two)</button>'
    : !v.pause.ok ? `<button class="dk-btn" disabled title="Only at a pause">${esc(what)}</button>`
    : `<button class="dk-btn hv-go ${armed ? 'armed' : ''}" title="${armed ? 'Click again to go ahead' : esc(what)}">${armed ? `confirm: restarts ${plural(restarts, 'server')}` : esc(what)}</button>`;
  const pause = !due ? '' : v.pause.ok ? '<p class="gate-q">Nothing is working or waiting in herdr, and no orchestration is running: a good time.</p>'
    : `<p class="gate-q">Wait for a pause. Still running:</p><ul class="hv-why">${v.pause.why.map(w => `<li>${esc(w)}</li>`).join('')}</ul>`;
  const servers = v.servers.map(s => `${esc(s.session)} <span class="${v.behind.includes(s.session) ? 'hv-old' : 'res-dim'}">${esc(s.version ?? '?')}</span>`).join(' · ') || 'none running';
  return `<div class="gate"><div class="gate-title">${v.update ? `herdr ${esc(v.latest)} is available` : due ? 'Servers on an older herdr' : 'herdr'}</div>
    ${dl({ installed: esc(v.installed), latest: esc(v.latest ?? '—'), channel: esc(v.channel ?? '—'), 'running servers': servers })}
    ${pause}
    ${due ? `<p class="res-dim">${v.update ? 'Runs <code>herdr update</code>, then restarts' : 'Restarts'} each running server: its agents stop, and herdr restores the workspaces and resumes the Claude panes. Windows Cleon opened on them are reopened where they were.</p>` : ''}
    <div class="gate-opt">${action}</div>
    ${hvUi.msg ? `<div class="gate-msg ${hvUi.msg.ok ? '' : 'bad'}">${esc(hvUi.msg.text)}</div>` : ''}</div>
    ${v.notes ? `<div class="hv-notes"><div class="ck-head">What's new in ${esc(v.latest)}</div>${notesHtml(v.notes)}</div>` : ''}
    <p><a href="https://github.com/herdrdev/herdr/releases" target="_blank" rel="noopener">All herdr releases ↗</a></p>`;
}
$('#herdr-ver').onclick = e => {
  e.stopPropagation();
  tile('herdr-update', 'herdr update', herdrVer?.update ? `${herdrVer.installed} → ${herdrVer.latest}` : 'servers', '<div class="tile-herdr-update"></div>');
  renderHerdrVer();
  pollHerdrVersion();
};
document.addEventListener('click', async e => {
  const b = e.target.closest?.('.hv-go');
  if (!b || b.disabled) return;
  if (Date.now() > hvUi.armedUntil) {
    hvUi.armedUntil = Date.now() + 4000;
    renderHerdrVer();
    setTimeout(renderHerdrVer, 4100);
    return;
  }
  Object.assign(hvUi, { armedUntil: 0, busy: true, msg: null });
  renderHerdrVer();
  const r = await fetch('/api/herdr/update', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    .then(r => r.json()).catch(() => ({ ok: false, reason: 'no response from the server' }));
  const restarted = r.restarted ?? [], windows = restarted.reduce((a, x) => a + x.windows, 0);
  const text = !r.to ? `Not updated: ${r.reason}`
    : [r.from !== r.to ? `herdr ${r.from} → ${r.to}.` : '',
      restarted.length ? `Restarted ${andList(restarted.map(x => x.session))}${windows ? `, and reopened ${plural(windows, 'window')}` : ''}.` : '',
      r.reason ?? ''].filter(Boolean).join(' ');
  Object.assign(hvUi, { busy: false, msg: { ok: r.ok, text } });
  toast(text, !r.ok);
  herdrVerAt = 0;
  await pollHerdrVersion();
  renderHerdrVer();
});

// A pane is live when herdr lists it in the run's workspace (matched by label, since ids like
// "w2" repeat across sessions).
const livePane = (pane, label, machine) => state.herdr?.online && state.herdr.agents.some(a => a.pane_id === pane && a.machine === machine
  && (!label || state.herdr.workspaces.some(w => w.session === a.session && w.machine === machine && w.workspace_id === a.workspace_id && w.label === label)));
// Any element with data-pane or data-ws becomes a jump into herdr.
// Elements with data-session jump to a Claude session (its herdr pane, or its VS Code window).
// data-machine: the row is a peer's, so the jump is that machine's.
function bindJumps(root) {
  root.querySelectorAll('[data-pane], [data-ws], [data-session]').forEach(el => el.onclick = e => {
    e.stopPropagation(); // a jump inside a card shouldn't also open the card's tile
    const m = onMachine(el.dataset.machine);
    if (el.dataset.session) return jump('/api/session/focus', { id: el.dataset.session, ...m }, el, el.dataset.what);
    jump('/api/herdr/focus', { pane: el.dataset.pane || undefined, workspace: el.dataset.ws || undefined, label: el.dataset.label || undefined, ...m },
      el, el.dataset.what);
  });
}
async function jump(url, body, el, what) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(r => r.json()).catch(() => ({ ok: false, reason: 'no response' }));
  el.classList.toggle('jump-fail', !r.ok);
  el.classList.add('jump-flash');
  setTimeout(() => el.classList.remove('jump-flash'), 900);
  // herdr focus switches the pane; the window raise brings VS Code forward. A plain VS Code terminal
  // can only have its window raised — VS Code can't be told which terminal tab to show.
  // A peer's pane: focused there, and the herdr window here switched to that machine raised (`here`), or which
  // saved machine to switch one to. A hint stays up long enough to read.
  const here = r.ok && r.machine ? r.here : null;
  toast(!r.ok ? `Couldn't focus ${what}${r.machine ? ` on ${r.machine}` : ''}: ${r.reason}`
    : here?.raised ? `Focused ${what} on ${r.machine} — raised your herdr window showing it`
    : here?.switchTo ? `Focused ${what} in herdr (${r.session}) on ${r.machine}. To see it here, switch a herdr window to ${here.switchTo} in its sidebar.`
    : here?.setup ? `Focused ${what} in herdr (${r.session}) on ${r.machine}. To see it here, save it as a herdr machine (${here.setup}), then switch a herdr window to it.`
    // A peer whose jump didn't land in herdr, or any machine run with MC_HEADLESS: no window was touched.
    : r.machine || r.headless ? `Focused ${what} in herdr (${r.session ?? 'its session'}) on ${r.machine ?? 'this machine'}; no window was opened there. Open it with herdr's saved machine.`
    : r.via === 'vscode' ? `Raised ${r.raised} — ${what} is in one of its terminals`
    : r.attached ? `No window showed herdr session ${r.session}, so one was opened on ${what}${r.raised ? '' : ' — check the taskbar'}`
    : r.raised ? `Focused ${what} — raised ${r.raised}` : `Focused ${what} in herdr (${r.session}) — switch to your herdr terminal`, !r.ok,
  here && !here.raised ? 10_000 : undefined);
}
function toast(text, bad, ms = 3500) {
  const t = document.createElement('div');
  t.className = `toast ${bad ? 'bad' : ''}`;
  t.textContent = text;
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

/* ---------- Projects ---------- */
function renderProjects() {
  $('#projects-count').textContent = state.projects.length;
  $('#projects').innerHTML = state.projects.map((p, i) => `
    <div class="card ${p.dirty ? 'busy' : 'idle'}" data-i="${i}">
      <div class="t"><span>${esc(p.name)}</span><span class="chip c-${p.dirty ? 'busy' : 'idle'}">${p.repo ? (p.dirty ? `${p.dirty} changed` : 'clean') : 'no repo'}</span></div>
      <div class="s">${esc(p.category)}${p.branch ? ` · ${esc(p.branch)}` : ''} · ${ago(p.lastCommitAt)}</div>
      ${p.lastSubject ? `<div class="s">${esc(p.lastSubject)}</div>` : ''}
    </div>`).join('');
  $('#projects').querySelectorAll('.card').forEach(c => c.onclick = () => {
    const p = state.projects[c.dataset.i];
    tile(`project:${p.path}`, p.name, p.category, dl({ path: esc(p.path), branch: esc(p.branch ?? '—'),
      'uncommitted files': esc(p.dirty ?? '—'), 'last commit': `${esc(p.lastSubject ?? '—')} (${ago(p.lastCommitAt)})` }));
  });
}

/* ---------- Orchestration flows ---------- */
// A PR's number from its address on either host (…/pull/12, …/pull-requests/12/overview).
const prNumber = url => url.match(/\/pull(?:-requests)?\/(\d+)/)?.[1] ?? url.split('/').pop();
// The source-control host the server reads (MC_SCM): GitHub or Bitbucket.
const scmName = () => state.github?.scm ?? 'GitHub';
// One CI verdict per PR. The per-ticket checks feed (≤~60s old) wins over the GitHub summary
// (≤~2min old), so a check that failed and was re-run doesn't linger as "failing".
function ciState(prUrl) {
  const c = Object.values(state.checks ?? {}).find(c => c.url === prUrl);
  if (c) {
    const bad = c.checks.filter(k => k.bucket === 'fail' || k.bucket === 'cancel');
    const verdict = bad.length ? 'failing' : c.checks.some(k => k.bucket === 'pending') ? 'pending' : c.checks.length ? 'passing' : 'none';
    return { state: verdict, failed: bad.map(k => k.name) };
  }
  const p = state.github?.myPrs?.find(p => p.url === prUrl);
  return p ? { state: p.checks, failed: [] } : null;
}
// One chip for a ticket's step everywhere it appears; a held ticket reads "held", not the step it waits for.
// At review·merge, a merge you've already handed to the orchestrator (your prompt, after review
// finished, naming the PR or ticket) is the orchestrator's to finish — not something waiting on you.
function mergeApproved(t, epic = t.epic, machine = t.machine) {
  if (t.step !== 'human-review' || !t.pr) return false;
  const n = Number(prNumber(t.pr));
  // An approval from any session that looks like this epic's orchestrator (on the ticket's machine) counts.
  return (state.orch ?? []).filter(o => o.epic === epic && o.machine === machine).some(o => o.approvals?.some(a => (a.prs.includes(n) || a.tickets.includes(t.ticket)) && (!t.since || a.t >= t.since)));
}
// At review·merge, a PR whose CI is still running can't be merged yet, so it isn't waiting on you.
// It flags you once CI finishes, or as soon as a check fails.
const awaitingCi = t => t.step === 'human-review' && Boolean(t.pr) && ciState(t.pr)?.state === 'pending';
const stepChip = t => t.held ? '<span class="chip c-held">⏸ held</span>'
  : mergeApproved(t) ? '<span class="chip c-busy">merge approved</span>'
  : awaitingCi(t) ? '<span class="chip c-busy">awaiting CI</span>'
  : `<span class="chip c-${esc(t.step)}">${esc(t.fixRound ? 'implementing (fix round)' : t.step)}</span>`;
// Peers (MC_PEERS): another machine's rows carry `machine`. Ticket and epic ids can sit on both machines,
// and herdr ids repeat on every machine, so a peer's go by `<machine>|<id>` wherever the page keys them,
// and every action on a peer's row names its machine (the server hands it to that peer).
const ref = (machine, id) => (machine ? `${machine}|${id}` : id);
const unref = key => { const i = String(key).indexOf('|'); return i < 0 ? [undefined, key] : [key.slice(0, i), key.slice(i + 1)]; };
const onMachine = m => (m ? { machine: m } : {});
const machineChip = m => (m ? ` <span class="chip c-machine" title="Runs on ${esc(m)}">${esc(m)}</span>` : '');
// A ticket by its key (`ref`): this machine's when the key names none.
function findTicket(key) {
  const [machine, id] = unref(key);
  for (const r of state.runs?.runs ?? []) {
    if (r.machine !== machine) continue;
    const t = r.tickets.find(t => t.ticket === id);
    if (t) return { ...t, epic: r.epic, wsId: r.workspace, wsLabel: r.label, machine: r.machine, ref: ref(r.machine, t.ticket) };
  }
  return null;
}
// A ticket by its plain id on any machine, this one first (Linear lists tickets, not machines).
const findTicketAnywhere = id => findTicket(id)
  ?? (state.runs?.runs ?? []).filter(r => r.machine && r.tickets.some(t => t.ticket === id)).map(r => findTicket(ref(r.machine, id)))[0] ?? null;

// Flowchart geometry (SVG user units; the svg scales to the panel width).
const FC = { y: 78, x0: 50, dx: 150, r: 15 };
const fcX = i => FC.x0 + i * FC.dx;
const LOOPS = [ // feedback paths from a gate back to an earlier step
  { from: 'plan-gate', to: 'planning', label: 'redirect', lift: 46, taken: () => false },
  { from: 'human-review', to: 'implementing', label: 'changes requested', lift: 58, taken: t => t.fixRound },
];
const shape = (f, x, cls) => f.you
  ? `<polygon class="${cls}" points="${x},${FC.y - 19} ${x + 19},${FC.y} ${x},${FC.y + 19} ${x - 19},${FC.y}"/>`
  : `<circle class="${cls}" cx="${x}" cy="${FC.y}" r="${FC.r}"/>`;
const particle = path => `<circle class="fc-particle" r="3.5"><animateMotion dur="1.3s" repeatCount="indefinite" path="${path}"/></circle>`;

// One row of pips under a node's label, a pip per step in its state. No steps (a ticket from an older Cleon): no row.
const PIP = { y: FC.y + 48, pitch: 12 };
function pipsSvg(f, x, steps) {
  if (!steps.length) return '';
  const at = k => x + (k - (steps.length - 1) / 2) * PIP.pitch;
  const marks = steps.map((s, k) => `<g class="${pipClass(s.state, f.you)}">${s.state === 'current' ? `<circle class="halo" cx="${at(k)}" cy="${PIP.y}" r="8"/>` : ''}<circle class="dot" cx="${at(k)}" cy="${PIP.y}" r="3.5"/></g>`).join('');
  return `<g class="fc-pips" data-node="${f.id}" tabindex="0" role="group" aria-label="${esc(pipsLabel(f.label, steps))}">
    <rect class="hit" x="${x - 34}" y="${PIP.y - 10}" width="68" height="20"/><g aria-hidden="true">${marks}</g></g>`;
}

function flowSvg(flow, t, key) { // `key`: the ticket's ref, which /api/step-models goes by
  const idx = flow.findIndex(f => f.id === t.step);
  const subs = applySeen(t.subSteps, state.stepModels?.tickets?.[key]?.seen);
  const stepsOf = f => nodeSteps(state.runs?.subSteps, subs, f.id);
  const pipped = flow.some(f => stepsOf(f).length);
  const done = t.step === 'done';
  const parts = [];
  // Forward edges
  for (let i = 0; i < flow.length - 1; i++) {
    const a = fcX(i) + 21, b = fcX(i + 1) - 21, d = `M${a},${FC.y} L${b},${FC.y}`;
    const into = i + 1 === idx && !done; // the edge arriving at the current step
    const live = into && !t.fixRound && !t.held;
    parts.push(`<path class="fc-edge ${into && t.held ? 'held' : i + 1 <= idx ? (live ? 'live' : 'past') : ''}" d="${d}"/>`);
    if (live && !t.stale) parts.push(particle(d));
  }
  // Held: the ticket stopped on the edge before its next step — a pause marker there (reason on hover;
  // the row's info column shows it in full).
  if (t.held && idx > 0) {
    const x = (fcX(idx - 1) + fcX(idx)) / 2, why = t.blockedOn ?? 'blocked';
    parts.push(`<g class="fc-node fc-held" data-step="${esc(t.step)}"><title>Held: ${esc(why)}</title>
      <circle class="held-dot" cx="${x}" cy="${FC.y}" r="11"/>
      <text class="glyph" x="${x}" y="${FC.y}">⏸</text>
      <text class="held-label" x="${x}" y="${FC.y + 30}">HELD</text></g>`);
  }
  // Feedback loops, arcing above the line
  for (const l of LOOPS) {
    const a = fcX(flow.findIndex(f => f.id === l.from)), b = fcX(flow.findIndex(f => f.id === l.to));
    const top = FC.y - 20, c = FC.y - 20 - l.lift;
    const d = `M${a},${top} C${a},${c} ${b},${c} ${b},${top}`;
    const taken = l.taken(t) && !done;
    parts.push(`<path class="fc-loop ${taken ? 'taken' : ''}" d="${d}"/>`,
      `<text class="fc-loop-label ${taken ? 'taken' : ''}" x="${(a + b) / 2}" y="${FC.y - 20 - l.lift * 0.75 - 4}">↺ ${esc(l.label)}</text>`);
    if (taken && !t.stale) parts.push(particle(d));
  }
  // Nodes
  flow.forEach((f, i) => {
    const x = fcX(i);
    const past = i < idx || done, current = i === idx && !done && !t.held;
    const glyph = current ? (t.failed ? '✕' : f.you && !t.approved ? '!' : i + 1) : past ? '✓' : i + 1;
    const label = current && t.fixRound ? 'Fix round' : f.label;
    const rings = current && !t.stale ? ['r1', 'r2', 'r3'].map(r => shape(f, x, `ring ${r}`)).join('') : '';
    parts.push(`<g class="fc-node ${past ? 'past' : ''} ${current ? 'current' : ''}" data-step="${f.id}">
      ${rings}${shape(f, x, 'shape')}
      <text class="glyph" x="${x}" y="${FC.y}">${glyph}</text>
      <text class="label" x="${x}" y="${FC.y + 36}">${esc(label)}${f.you ? ' ◆' : ''}</text>
      ${current ? mutationTag(t.ticket, x, pipped) : ''}</g>${pipsSvg(f, x, stepsOf(f))}`);
  });
  return `<svg class="flowchart${pipped ? ' pipped' : ''}" viewBox="0 0 1000 ${pipped ? 164 : 148}" preserveAspectRatio="xMidYMid meet">${parts.join('')}</svg>`;
}

// Small tag under the current step while the PR's mutation-testing jobs run: pulses while
// pending, then settles red (any failed) or green (all done).
function mutationTag(ticket, x, pipped) {
  const m = state.checks?.[ticket]?.mutations;
  if (!m) return '';
  const cls = m.failed ? 'fail' : m.done < m.total ? 'pending' : 'pass';
  const text = m.failed ? `🧬 ${m.failed} failed` : `🧬 mutations ${m.done}/${m.total}${m.running ? ` · ${m.running} running` : ''}`;
  return `<text class="fc-mut ${cls}" x="${x}" y="${FC.y + (pipped ? 68 : 54)}">${esc(text)}</text>`;
}

/* ---------- The hover card: a node's steps as a mini workflow ---------- */
// One card, on <body> outside #flows (renderFlows rebuilds #flows). `flowCard.key` names what it shows (ticket ref and
// node); updateFlowCard() redraws it in place after every rebuild and poll, and closes it when its pips are gone.
const flowCard = { el: null, key: null, open: 0, close: 0, quiet: false };
const CARD_DELAY = 280, CARD_LINGER = 160;
// Focus moved by code, or a focused element replaced by a redraw, isn't the user moving focus: the focus handlers
// skip what happens before the current task's microtasks run (focus events fire synchronously).
const hushFocus = () => { flowCard.quiet = true; queueMicrotask(() => { flowCard.quiet = false; }); };
const splitKey = key => { const i = key.lastIndexOf('|'); return [key.slice(0, i), key.slice(i + 1)]; };
const pipAnchor = key => {
  const [tk, node] = splitKey(key);
  return [...document.querySelectorAll('#flows .tk')].find(r => r.dataset.ticket === tk)?.querySelector(`.fc-pips[data-node="${CSS.escape(node)}"]`) ?? null;
};
const cardKeyOf = g => `${g.closest('.tk').dataset.ticket}|${g.dataset.node}`;
const artifactLabel = (plain, n) => n === 'plan' ? `PLANS/${plain}-plan.md` : n;
// The time slot of a step: its file's clock time and how long since the step before. A dash when no file gives one.
const stepTimeText = (time, dur) => time == null ? '–' : `${fmtClock(time)}${dur != null ? ` · ${fmtDur(dur)}` : ''}`;
function flowCardHtml(key) {
  const [tk, node] = splitKey(key), t = findTicket(tk);
  const f = state.runs?.flow?.find(f => f.id === node);
  const seen = state.stepModels?.tickets?.[tk]?.seen, steps = t && f ? nodeSteps(state.runs?.subSteps, applySeen(t.subSteps, seen), node) : [];
  if (!steps.length) return null;
  const times = stepTimes(steps, t.fileTimes, seen), durs = stepDurations(steps, times);
  const { start, ran } = nodeTiming(steps, times, t.step === node && node !== 'done', Date.now());
  const rows = state.stepModels?.tickets?.[tk]?.steps?.[node] ?? [];
  const cell = (list, fmt) => list?.length ? list.map(fmt).join(' · ') : '';
  const who = rows.map(r => [cell(r.model, modelName), cell(r.effort, v => v)].filter(Boolean).join(' · ')).filter(Boolean).join(' / ');
  const range = steps.length > 1 ? `steps ${steps[0].n}–${steps.at(-1).n}` : `step ${steps[0].n}`;
  const loop = NODE_LOOP[node];
  const mini = steps.map(s => {
    const art = stepArtifact(s.n, node, state.runs?.stepFiles, t.files, s.state);
    const body = `<svg class="cs-pip" viewBox="-9 -9 18 18" aria-hidden="true"><g class="${pipClass(s.state, f.you)}">${s.state === 'current' ? '<circle class="halo" r="8"/>' : ''}<circle class="dot" r="3.5"/></g></svg><span class="cs-n">${s.n}</span><span class="cs-name">${esc(s.label)}</span><span class="cs-time">${esc(stepTimeText(times[s.n], durs[s.n]))}</span>`;
    return art ? `<li class="cs-step ${s.state}"><button type="button" class="cs-open" data-art="${esc(art)}" title="Open ${esc(artifactLabel(t.ticket, art))}">${body}</button></li>`
      : `<li class="cs-step ${s.state}"><span class="cs-plain">${body}</span></li>`;
  }).join('');
  return `<div class="cs-head"><b>${esc(f.label)}</b> <span class="cs-dim">${esc(t.ticket)} · ${range}</span></div>
    <div class="cs-meta"><span>started <b>${esc(fmtClock(start))}</b></span><span>ran <b>${esc(fmtDur(ran))}</b></span><span>${who ? esc(who) : 'model –'}</span></div>
    <ol class="cs-flow">${mini}</ol>${loop ? `<div class="cs-loop">${esc(loop)}</div>` : ''}
    <table class="cs-table"><thead><tr><th>Step</th><th>Who</th><th>What</th><th>Known by</th></tr></thead><tbody>${steps.map(s =>
      `<tr><td>${s.n} ${esc(s.label)}</td><td>${esc(s.who)}</td><td>${esc(s.what)}</td><td><span class="cs-tag ${esc(s.signal)}">${esc(s.signal === 'none' ? 'none' : s.signal)}</span></td></tr>`).join('')}</tbody></table>`;
}
function placeFlowCard(g) {
  const el = flowCard.el, r = g.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight, m = 8;
  const left = Math.max(m, Math.min(r.left + r.width / 2 - w / 2, innerWidth - w - m));
  const below = r.bottom + 6 + h <= innerHeight - m || r.top - 6 - h < m;
  el.style.left = `${left}px`;
  el.style.top = `${Math.max(m, below ? r.bottom + 6 : r.top - 6 - h)}px`;
}
function showFlowCard(g) {
  clearTimeout(flowCard.close);
  const key = cardKeyOf(g), html = flowCardHtml(key);
  if (!html) return hideFlowCard();
  if (!flowCard.el) {
    const el = flowCard.el = document.createElement('div');
    el.id = 'flow-card'; el.className = 'flow-card'; el.setAttribute('role', 'dialog'); el.hidden = true;
    el.onpointerenter = () => clearTimeout(flowCard.close);
    el.onpointerleave = () => scheduleFlowCardClose();
    el.onfocusout = e => { if (!flowCard.quiet && !el.contains(e.relatedTarget) && !e.relatedTarget?.closest?.('.fc-pips')) hideFlowCard(); };
    // Tab past either end of the card goes back to its pips: Shift+Tab lands on them, Tab moves on from them.
    el.onkeydown = e => {
      const bs = el.querySelectorAll('.cs-open');
      if (e.key !== 'Tab' || document.activeElement !== (e.shiftKey ? bs[0] : bs[bs.length - 1])) return;
      const back = pipAnchor(flowCard.key);
      hideFlowCard();
      if (!back) return;
      hushFocus(); back.focus({ preventScroll: true });
      if (e.shiftKey) e.preventDefault();
    };
    el.onclick = e => {
      const b = e.target.closest('.cs-open'), t = flowCard.key && findTicket(splitKey(flowCard.key)[0]);
      if (b && t) openArtifact(t, b.dataset.art);
    };
    document.body.append(el);
  }
  const el = flowCard.el, fresh = el.hidden || flowCard.key !== key;
  flowCard.key = key;
  el.setAttribute('aria-label', `${g.dataset.node} steps`);
  if (el.innerHTML !== html) el.innerHTML = html;
  el.hidden = false;
  if (fresh) { el.classList.remove('in'); void el.offsetWidth; el.classList.add('in'); }
  placeFlowCard(g);
}
function hideFlowCard() {
  clearTimeout(flowCard.open); clearTimeout(flowCard.close);
  if (flowCard.el) flowCard.el.hidden = true;
  flowCard.key = null;
}
const scheduleFlowCardClose = () => { clearTimeout(flowCard.open); clearTimeout(flowCard.close); flowCard.close = setTimeout(hideFlowCard, CARD_LINGER); };
// After a rebuild or poll: redraw what changed, move it to the new pips, close it if its ticket or node is gone.
function updateFlowCard() {
  if (!flowCard.el || flowCard.el.hidden) return;
  const g = pipAnchor(flowCard.key), html = g?.getClientRects().length && flowCardHtml(flowCard.key);
  if (!html) return hideFlowCard();
  if (flowCard.el.innerHTML !== html) {
    const had = flowCard.el.contains(document.activeElement) ? document.activeElement.dataset.art : null;
    hushFocus();
    flowCard.el.innerHTML = html;
    if (had) flowCard.el.querySelector(`.cs-open[data-art="${CSS.escape(had)}"]`)?.focus();
  }
  placeFlowCard(g);
}
(() => {
  const host = $('#flows'), pipsOf = e => e.target.closest?.('.fc-pips');
  const arm = g => {
    const key = cardKeyOf(g);
    clearTimeout(flowCard.close); clearTimeout(flowCard.open);
    flowCard.open = setTimeout(() => { const a = g.isConnected ? g : pipAnchor(key); if (a) showFlowCard(a); }, CARD_DELAY); // a rebuild replaces g
  };
  host.addEventListener('pointerover', e => { const g = pipsOf(e); if (g) arm(g); });
  host.addEventListener('pointerout', e => { if (pipsOf(e) && !e.relatedTarget?.closest?.('.fc-pips')) scheduleFlowCardClose(); });
  host.addEventListener('focusin', e => { const g = pipsOf(e); if (g && !flowCard.quiet) arm(g); });
  host.addEventListener('focusout', e => {
    if (flowCard.quiet || !pipsOf(e) || e.relatedTarget?.closest?.('.fc-pips') || flowCard.el?.contains(e.relatedTarget)) return;
    hideFlowCard();
  });
  host.addEventListener('keydown', e => {
    const g = pipsOf(e); if (!g || (e.key !== 'Enter' && e.key !== ' ')) return;
    e.preventDefault(); showFlowCard(g);
    flowCard.el?.querySelector('.cs-open')?.focus();
  });
  host.addEventListener('click', e => { const g = pipsOf(e); if (g) showFlowCard(g); });
  addEventListener('scroll', updateFlowCard, { capture: true, passive: true }); // #flows, or the board around it
  addEventListener('resize', updateFlowCard);
  // Esc closes the card. It is the card's own only when focus is on the card or its pips; otherwise it goes on too.
  addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !flowCard.el || flowCard.el.hidden) return;
    const inCard = flowCard.el.contains(document.activeElement), onPips = document.activeElement?.closest?.('#flows .fc-pips');
    if (inCard || onPips) e.stopImmediatePropagation();
    const back = inCard ? pipAnchor(flowCard.key) : null;
    hideFlowCard();
    if (back) { hushFocus(); back.focus({ preventScroll: true }); }
  }, true);
})();

let flowsKey = '';
function renderFlows() {
  if (!state.runs) return;
  const { flow, runs } = state.runs;
  const showStale = $('#show-stale').checked;
  // Re-rendering restarts the CSS animations, so only redraw when something visible changed.
  const checksKey = Object.entries(state.checks ?? {}).map(([k, c]) => [k, c.mutations, ciState(c.url)]);
  const approvalsKey = (state.orch ?? []).map(o => [o.machine, o.epic, o.approvals]);
  const seenKey = Object.entries(state.stepModels?.tickets ?? {}).map(([k, m]) => [k, m.seen]);
  const key = JSON.stringify([runs, showStale, approvalsKey, seenKey, state.linear?.issues?.length, state.github?.myPrs, checksKey, Math.floor(Date.now() / 60000)]);
  if (key === flowsKey) return;
  flowsKey = key;
  const issue = id => state.linear?.issues?.find(i => i.identifier === id);
  const focused = document.activeElement?.closest?.('#flows .fc-pips'); // a rebuild drops focus: put it back after
  const focusKey = focused && cardKeyOf(focused);
  if (focused) hushFocus(); // the rebuild removes the focused pips; putting focus back reopens nothing
  // Epics and tickets go by ref: the same epic can have a run on each machine.
  const visible = runs.filter(r => showStale || r.active || orchFor(ref(r.machine, r.epic)));
  const orphans = (state.orch ?? []).filter(o => !runs.some(r => r.epic === o.epic && r.machine === o.machine));
  $('#flows').innerHTML = visible.map(r => {
    const merged = r.tickets.filter(t => t.step === 'done');
    const open = r.tickets.filter(t => t.step !== 'done' && (showStale || !t.stale));
    const key = ref(r.machine, r.epic);
    return `<div class="epic" data-epic="${esc(key)}">
      <div class="epic-head">${esc(r.epic)}${machineChip(r.machine)}<small>${esc(r.label ?? '')}${r.workspace ? ` · herdr ${esc(r.workspace)}` : ''} · ${ago(r.updatedAt)}</small>
        ${merged.length ? `<span class="merged">merged ${merged.map(t => `<span class="chip" data-ticket="${esc(ref(r.machine, t.ticket))}">✓ ${esc(t.ticket)}</span>`).join('')}</span>` : ''}</div>
      <div class="orch" data-epic="${esc(key)}"></div>
      ${open.map(t => {
        const f = flow.find(f => f.id === t.step);
        const approved = mergeApproved(t, r.epic, r.machine);
        const ciWait = !approved && awaitingCi(t);
        const where = approved ? 'merge approved · orchestrator merging' : ciWait ? 'review · merge · awaiting CI' : t.held ? `held before ${(f?.label ?? t.step).toLowerCase()}` : t.fixRound ? 'fix round' : f?.label ?? t.step;
        const stepText = `${where}${t.since ? ` · ${ago(t.since).replace(' ago', '')}` : ''}`;
        const awaitsYou = f?.you && !t.held && !t.stale && !approved && !ciWait;
        return `<div class="tk ${awaitsYou ? 'you' : ''} ${t.held ? 'held' : ''} ${t.failed ? 'failed' : ''} ${t.stale ? 'stale' : ''}" data-ticket="${esc(ref(r.machine, t.ticket))}">
          <div class="tk-info">
            <div class="id">${esc(t.ticket)}</div>
            <div class="title">${esc(issue(t.ticket)?.title ?? '')}</div>
            <div class="step">${awaitsYou ? '<span class="await">◆ awaiting you</span> · ' : ''}${esc(stepText)}${t.stale ? ' · inactive' : ''}</div>
            ${t.held && t.blockedOn ? `<div class="blocked-on">⏸ ${esc(t.blockedOn)}</div>` : ''}
            <div class="tk-act" data-ticket="${esc(ref(r.machine, t.ticket))}"></div>
            ${t.pr ? `<div class="pr"><a href="${esc(t.pr)}" target="_blank" rel="noopener">PR #${esc(prNumber(t.pr))}</a>${(ci => ci ? ` <span class="chip c-${esc(ci.state)}" title="${esc(ci.failed.length ? `failed: ${ci.failed.join(', ')}` : '')}">CI ${esc(ci.state)}</span>` : '')(ciState(t.pr))}</div>` : ''}
          </div>${flowSvg(flow, approved || ciWait ? { ...t, approved: true } : t, ref(r.machine, t.ticket))}</div>`;
      }).join('')}
    </div>`;
  }).join('') + orphans.map(o => `<div class="epic" data-epic="${esc(ref(o.machine, o.epic))}">
      <div class="epic-head">${esc(o.epic)}${machineChip(o.machine)}<small>orchestrator running · no run folder yet</small></div>
      <div class="orch" data-epic="${esc(ref(o.machine, o.epic))}"></div></div>`).join('')
    || '<div class="placeholder">No active orchestration runs. Tick “show inactive” for history.</div>';

  $('#flows').querySelectorAll('.epic').forEach(ep => {
    const epic = ep.dataset.epic;
    ep.querySelectorAll('.merged .chip').forEach(c => c.onclick = () => ticketTile(epic, c.dataset.ticket, null));
    ep.querySelectorAll('.tk').forEach(row => {
      row.querySelector('.id').onclick = () => ticketTile(epic, row.dataset.ticket, null);
      row.querySelectorAll('.fc-node').forEach(n => n.onclick = () => ticketTile(epic, row.dataset.ticket, n.dataset.step));
    });
  });
  renderOrch(); renderWorkers();
  if (focusKey) pipAnchor(focusKey)?.focus({ preventScroll: true });
  updateFlowCard();
}

/* ---------- Orchestrators: what the session driving each epic is doing ---------- */
// More than one live session can look like an epic's orchestrator; the one in a herdr pane is the real one.
// `key`: the epic's ref, so a peer's epic finds the orchestrator on its own machine.
const orchFor = key => { const [machine, epic] = unref(key); const all = (state.orch ?? []).filter(o => o.epic === epic && o.machine === machine); return all.find(o => o.pane) ?? all[0]; };
const mins = ms => `${Math.max(0, Math.round(ms / 60000))}m`;
// Strip under each epic's header: status, latest intent, background work, jump to its pane.
function orchStrip(key) {
  const o = orchFor(key), [machine, epic] = unref(key);
  // With tickets still open, the dead orchestrator can be restarted from here (on its machine).
  const open = state.runs?.runs?.find(r => r.epic === epic && r.machine === machine)?.tickets.some(t => t.step !== 'done');
  if (!o) return state.orch ? `<div class="orch-none">no live orchestrator session for this epic${open ? ` <button class="restart-btn" data-epic="${esc(key)}"
    title="Start a new orchestrator for ${esc(epic)} in its repo's herdr session, as an “orchestrator” tab beside its workers (or in a space of its own if theirs is gone), in the permission mode the last one had. It rebuilds the epic from Linear, its PRs and worktrees.">▸ restart in herdr</button>` : ''}</div>` : '';
  const working = !o.turnEnded && o.status !== 'done' && o.status !== 'idle';
  const needs = o.needsYou;
  const phase = needs ? `◆ awaiting you · ${ago(o.lastAt)}` : working ? 'working' : `turn ended · ${ago(o.lastAt)}`;
  const said = needs ? (needs.ask ?? dialogLine(attentionFor(o.sessionId)) ?? 'a question is open in its pane') : o.intent ?? '';
  // Each watcher names what it watches (the epic, one PR's CI…); full text on hover.
  const short = d => (d.length > 34 ? `${d.slice(0, 33)}…` : d);
  const tasks = o.tasks.map(k => taskChip({ ...k, desc: k.kind === 'watch' ? short(k.desc) : k.desc }, `orch-task ${k.kind}`)).join('');
  return `<div class="orch-strip ${needs ? 'needs' : working ? 'working' : 'idle'}" data-epic="${esc(key)}" title="Open the orchestrator's activity">
    <span class="orch-dot"></span><span class="orch-who">ORCHESTRATOR <b>${esc(o.name)}</b></span><span class="orch-state">${esc(phase)}</span>
    <span class="orch-intent" title="${esc([said, ...(needs?.items ?? []).slice(needs?.why === 'action' ? 1 : 0).map(i => `(you) ${i}`)].join('\n'))}">${esc(said)}${(n => n > 0 ? ` <span class="orch-more">+${n} (you) item${n > 1 ? 's' : ''}</span>` : '')((needs?.items?.length ?? 0) - (needs?.why === 'action' ? 1 : 0))}</span>${tasks}
    <button class="jump-btn" data-session="${esc(o.sessionId)}"${o.machine ? ` data-machine="${esc(o.machine)}"` : ''} data-what="${esc(`${epic} orchestrator`)}" title="Focus the orchestrator">⏵</button></div>`;
}
function renderOrch() {
  document.querySelectorAll('#flows .orch').forEach(el => {
    const html = orchStrip(el.dataset.epic);
    if (html === el._html) return; // only touch the DOM on change, so the pulse isn't restarted
    el.innerHTML = el._html = html;
    bindJumps(el);
    el.querySelector('.orch-strip')?.addEventListener('click', () => orchTile(el.dataset.epic));
    el.querySelector('.restart-btn')?.addEventListener('click', e => restartOrch(e.currentTarget));
  });
}
// The server finds the epic's repo, opens a new workspace in that repo's herdr session running the
// orchestrator, and shows the session's window. The strip goes live once the new session shows up.
async function restartOrch(b) {
  const [machine, epic] = unref(b.dataset.epic);
  b.disabled = true;
  const r = await fetch('/api/runs/restart', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ epic, ...onMachine(machine) }) })
    .then(r => r.json()).catch(() => ({ ok: false, reason: 'no response' }));
  b.disabled = false;
  const where = machine ? ` on ${machine}` : '';
  toast(!r.ok ? `Couldn't restart ${epic}'s orchestrator${where}: ${r.reason ?? r.error}`
    : !r.ran ? `Opened ${r.project}'s herdr session${where}, but herdr didn't take the orchestrator command`
    : `Restarted ${epic}'s orchestrator in ${r.project}'s herdr session${where}, space “${r.space}”${r.mode ? ` (${r.mode} mode)` : ''}${r.raised || machine || r.headless ? '' : ' — check the taskbar'}`, !r.ok || !r.ran);
}
/* ---------- Background tasks: progress from each task's output file ---------- */
// A task is "quiet" after 10 minutes with no new output (or none at all): dimmed, no pulse, so a
// stuck or buffering command stands out from one that's printing.
const QUIET_MS = 10 * 60_000;
// `narrow`: the flow lane's column. A result usually sits at the end of a line ("… 7 passed, 0 failed"),
// so there the line keeps its end and loses its start.
function taskChip(k, cls = 'wk-task', narrow = false) {
  const o = k.out, now = Date.now();
  const lastOut = o?.size ? o.at : null;
  const quiet = k.kind !== 'watch' && now - (lastOut ?? k.t) > QUIET_MS;
  const age = k.kind === 'watch' && k.until ? `${mins(k.until - now)} left` : mins(now - k.t);
  // Two parts: what it is, then its latest output. In a narrow lane each part is its own line.
  const progress = o == null ? '' : !o.size ? `<span class="tk-prog">no output yet${quiet ? ` · quiet ${mins(now - k.t)}` : ''}</span>`
    : `<span class="tk-prog">› <span class="tk-when">${quiet ? `quiet ${mins(now - o.at)}` : ago(o.at).replace(' ago', '')}</span> · <span class="tk-out">${esc((l => narrow && l.length > 26 ? `…${l.slice(-25)}` : l)(o.lines.at(-1) ?? ''))}</span></span>`;
  const icon = k.kind === 'watch' ? '◎' : '◉';
  return `<span class="${cls} task-chip ${k.kind} ${quiet ? 'quiet' : ''}" data-task="${esc(k.id)}"${k.machine ? ` data-machine="${esc(k.machine)}"` : ''} data-desc="${esc(k.desc)}"
    title="${esc(`${k.desc}\nstarted ${ago(k.t)}${o?.size ? `\nlast output ${ago(o.at)}: ${o.lines.at(-1) ?? ''}` : ''}\nClick for live output`)}"><span class="tk-desc">${icon} ${esc(k.desc)} · ${age}</span>${progress}</span>`;
}
// Tile: the task's last 60 output lines, kept live by pollTaskTiles().
// A peer's task (`machine`) is read on its machine, through the server.
function taskTile(id, desc, machine) {
  tile(`task:${ref(machine, id)}`, desc, machine ? `background task output · ${machine}` : 'background task output',
    `<pre class="tile-task" data-task="${esc(id)}"${machine ? ` data-machine="${esc(machine)}"` : ''}><span class="placeholder">loading…</span></pre>`);
  pollTaskTiles();
}
async function pollTaskTiles() {
  for (const el of document.querySelectorAll('.tile-task')) {
    const r = await api(`/api/task-output?id=${encodeURIComponent(el.dataset.task)}${el.dataset.machine ? `&machine=${encodeURIComponent(el.dataset.machine)}` : ''}`);
    const html = !r ? '<span class="placeholder">The task has finished or is no longer listed.</span>'
      : !r.size ? '<span class="placeholder">No output yet.</span>'
      : `${esc(r.lines.join('\n'))}\n<span class="placeholder">· last output ${ago(r.at)}</span>`;
    if (html !== el._html) { el.innerHTML = el._html = html; const box = el.closest(".tile-body") ?? el; box.scrollTop = box.scrollHeight; }
  }
}
// Capture phase: a chip inside the orchestrator strip opens its own tile, not the strip's.
document.addEventListener('click', e => {
  const c = e.target.closest?.('.task-chip[data-task]');
  if (!c) return;
  e.stopPropagation();
  taskTile(c.dataset.task, c.dataset.desc, c.dataset.machine);
}, true);

// Activity feed: narration, tool calls (✓/✕, never their output), your prompts, background notices.
const ORCH_ICON = { say: '›', tool: '⚙', note: '◆', you: 'you' };
const hhmm = t => t ? new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hour12: false }) : '';
const feedHtml = events => `<div class="feed">${events.slice().reverse().map(e => `<div class="fe ${e.kind} ${e.ok === false ? 'bad' : ''}">
    <span class="fe-t">${hhmm(e.t)}</span><span class="fe-i">${ORCH_ICON[e.kind]}${e.ok === true ? ' ✓' : e.ok === false ? ' ✕' : ''}</span>
    <span class="fe-x">${esc(e.text)}</span></div>`).join('')}</div>`;
function orchFeed(epic) {
  const o = orchFor(epic);
  if (!o) return '<p class="placeholder">No live orchestrator session.</p>';
  const n = o.needsYou;
  const wants = n ? `<div class="orch-wants"><div class="ck-title">Waiting on you</div>
    ${n.ask && n.why !== 'action' ? `<div class="wk-needs">◆ ${esc(n.ask)}</div>` : ''}
    ${n.items.map(i => `<div class="wk-needs">◆ (you) ${esc(i)}</div>`).join('')}
    ${n.why === 'dialog' && !n.ask ? '<div class="wk-needs">◆ a question is open in its pane</div>' : ''}</div>` : '';
  return wants + feedHtml(o.events);
}

// The ticket's step already flags it as yours (plan gate, review/merge you haven't handed off).
function atGate(ticket) {
  const t = findTicket(ticket);
  return Boolean(t && !t.held && !mergeApproved(t) && (t.step === 'plan-gate' || t.step === 'human-review'));
}

/* ---------- Workers: what each in-flight ticket's pane (and its subagents) is doing ---------- */
// One line under the ticket's step. A subagent doing the work is named, with what it's running,
// so "implementing" isn't all you see while a mutation run grinds in the background.
function workerLine(ticket) {
  const w = state.workers?.[ticket];
  if (!w) return '';
  if (w.needsYou && !atGate(ticket))
    return `<span class="wk-needs">◆ awaiting you</span> <span class="wk-say">${esc(w.needsYou.ask ?? dialogLine(attentionFor(w.sessionId)) ?? 'a question is open in its pane')}</span>`;
  const task = k => taskChip(k, 'wk-task', true);
  const subs = w.subagents.map(s => `<span class="wk-sub">▸ subagent “${esc(s.desc)}” · ${mins(Date.now() - s.since)}</span>`
    + (s.tasks.length ? ` → ${s.tasks.map(task).join(' ')}` : s.intent ? ` <span class="wk-say">${esc(s.intent)}</span>` : '')).join('<br>');
  if (subs) return subs;
  if (w.tasks.length) return w.tasks.map(task).join(' ');
  const last = w.events.at(-1);
  return last ? `<span class="wk-say">${esc(last.text)}</span>` : '';
}
function renderWorkers() {
  document.querySelectorAll('#flows .tk-act').forEach(el => {
    const html = workerLine(el.dataset.ticket);
    if (html !== el._html) el.innerHTML = el._html = html;
  });
}
// Tile section: the worker pane's feed, then each running subagent's recent steps.
function workerSection(ticket) {
  const w = state.workers?.[ticket];
  if (!w) return '';
  return `<div class="ck-title">Worker activity <small>${esc(w.role)} pane ${esc(w.pane)} · ${esc(w.status)}</small></div>`
    + w.subagents.map(s => `<div class="ck-head">Subagent “${esc(s.desc)}” · running ${mins(Date.now() - s.since)}${s.waiting ? ' · waiting on its background work' : ''}</div>`
      + (s.tasks.length ? `<div class="wk-tasks">${s.tasks.map(k => taskChip(k)).join(' ')}</div>` : '')
      + feedHtml(s.events)).join('')
    + (w.tasks.length ? `<div class="ck-head">Background tasks</div><div class="wk-tasks">${w.tasks.map(k => taskChip(k)).join(' ')}</div>` : '')
    + `<div class="ck-head">Worker pane</div>${feedHtml(w.events.slice(-12))}`;
}
function orchTile(key) {
  const o = orchFor(key), [machine, epic] = unref(key);
  const el = tile(`orch:${key}`, `${epic} orchestrator${machine ? ` · ${machine}` : ''}`, o?.name ?? '', `<div class="tile-orch" data-epic="${esc(key)}">${orchFeed(key)}</div>`
    + (o ? `<div class="artifacts"><button class="jump-btn" data-session="${esc(o.sessionId)}"${machine ? ` data-machine="${esc(machine)}"` : ''} data-what="${esc(`${epic} orchestrator`)}">⏵ focus orchestrator</button></div>` : ''));
  bindJumps(el);
}

// CI checks from GitHub for the ticket's PR: mutation jobs first, then the rest; failures lead each group.
// Icons: ✓ pass · ✕ fail · ⊘ cancelled · – skipped · hollow ring queued · ring with a pulsing heartbeat running.
const HEARTBEAT = '<svg class="ck-beat" viewBox="0 0 16 16"><circle cx="8" cy="8" r="6.5"/><polyline points="3,8.5 5.5,8.5 7,5 9,11 10.5,8.5 13,8.5"/></svg>';
function checkIcon(k) {
  // Running vs queued comes from GitHub's state: queued jobs have a start time too.
  if (k.bucket === 'pending') return k.running
    ? `<span class="ck-ico running" title="running">${HEARTBEAT}</span>`
    : '<span class="ck-ico queued" title="queued — waiting for a runner">◯</span>';
  const [glyph, cls] = { pass: ['✓', 'pass'], fail: ['✕', 'fail'], cancel: ['⊘', 'fail'], skipping: ['–', 'skip'] }[k.bucket] ?? ['?', 'skip'];
  return `<span class="ck-ico ${cls}" title="${esc(k.bucket)}">${glyph}</span>`;
}
function checksSection(id) {
  const c = state.checks?.[id];
  if (!c) return '';
  const dur = k => {
    if (k.bucket === 'pending' && !k.running) return 'queued';
    if (!k.startedAt) return '';
    const s = ((k.completedAt ? Date.parse(k.completedAt) : Date.now()) - Date.parse(k.startedAt)) / 1000;
    return `${s >= 60 ? `${(s / 60) | 0}m` : ''}${(s % 60) | 0}s`;
  };
  const group = (title, list) => !list.length ? '' : `<div class="ck-group"><div class="ck-head">${esc(title)}</div>${list.map(k =>
    `<a class="ck ${k.bucket === 'pending' && !k.running ? 'is-queued' : ''}" href="${esc(k.link)}" target="_blank" rel="noopener">${checkIcon(k)}`
    + `<span class="ck-name">${esc(k.name.replace(/^mutations\s*·\s*/i, ''))}</span><span class="ck-dur">${dur(k)}</span></a>`).join('')}</div>`;
  const m = c.mutations;
  return `<div class="checks"><div class="ck-title">CI checks <small>${esc(scmName())} · ${ago(c.at)}</small></div>`
    + group(m ? `Mutations · ${m.done}/${m.total} done${m.running ? ` · ${m.running} running` : ''}${m.total - m.done - m.running > 0 ? ` · ${m.total - m.done - m.running} queued` : ''}${m.failed ? ` · ${m.failed} failed` : ''}` : '', c.checks.filter(k => k.mutation))
    + group('Other', c.checks.filter(k => !k.mutation)) + '</div>';
}

// Live panes jump to the pane; closed ones fall back to the run's herdr workspace.
function panesHtml(t) {
  const lbl = esc(t.wsLabel ?? ''), on = t.machine ? ` data-machine="${esc(t.machine)}"` : '';
  return t.panes.map(p => livePane(p.pane, t.wsLabel, t.machine)
    ? `<button class="jump-btn" data-pane="${esc(p.pane)}"${on} data-label="${lbl}" data-what="${esc(`${t.ticket} · ${p.role}`)}">⏵ ${esc(p.role)} ${esc(p.pane)}</button>`
    : t.wsId
      ? `<button class="jump-btn gone" data-ws="${esc(t.wsId)}"${on} data-label="${lbl}" data-what="${esc(t.wsLabel || t.wsId)}" title="pane closed — opens the run's workspace">⏵ ${esc(p.role)} ${esc(p.pane)} · gone → ${esc(t.wsLabel || t.wsId)}</button>`
      : `<span class="pane-gone">${esc(p.role)} ${esc(p.pane)} (gone)</span>`).join(' ') || '—';
}
// Open ticket tiles track live state: panes on every poll, CI checks whenever they refresh.
function refreshTiles() {
  document.querySelectorAll('.tile-panes').forEach(el => {
    const t = findTicket(el.dataset.ticket), html = t && panesHtml(t);
    if (html && html !== el._html) { el.innerHTML = el._html = html; bindJumps(el); }
  });
  document.querySelectorAll('.tile-sact').forEach(el => {
    const html = sessionActSection(el.dataset.session);
    if (html !== el._html) el.innerHTML = el._html = html;
  });
  document.querySelectorAll('.tile-checks').forEach(el => {
    const html = checksSection(el.dataset.ticket);
    if (html !== el._html) el.innerHTML = el._html = html;
  });
  document.querySelectorAll('.tile-merge').forEach(el => {
    const html = mergeSection(el.dataset.ticket);
    if (html !== el._html) el.innerHTML = el._html = html;
  });
  document.querySelectorAll('.tile-gate').forEach(el => {
    const html = gateSection(el.dataset.ticket);
    if (html !== el._html) { el.innerHTML = el._html = html; bindJumps(el); }
  });
  document.querySelectorAll('.tile-models').forEach(el => {
    const html = modelsHtml(el.dataset.ticket, el.dataset.step || null);
    if (html !== el._html) el.innerHTML = el._html = html;
  });
  document.querySelectorAll('.tile-work').forEach(el => {
    const html = workerSection(el.dataset.ticket);
    if (html !== el._html) el.innerHTML = el._html = html;
  });
  document.querySelectorAll('.tile-orch').forEach(el => {
    const html = orchFeed(el.dataset.epic);
    if (html !== el._html) el.innerHTML = el._html = html;
  });
}

// Plan gate: the question the worker's pane is showing, read off its screen, beside the plan it asks about.
// Read-only: it is answered in the pane, which the button jumps to.
// `id`: the ticket's ref (a peer's goes by machine|ticket).
function gateSection(id) {
  const t = findTicket(id);
  if (!t || t.step !== 'plan-gate' || t.held || t.stale) return '';
  const w = state.workers?.[id], a = w && attentionFor(w.sessionId);
  const jump = w?.sessionId ? `<button class="jump-btn" data-session="${esc(w.sessionId)}"${t.machine ? ` data-machine="${esc(t.machine)}"` : ''} data-what="${esc(`${t.ticket} worker`)}">⏵ answer in its pane</button>` : '';
  if (!a?.options?.length) return `<div class="gate"><div class="gate-title">◆ Plan gate</div>
    <p class="placeholder">The plan is ready for your approval. Its question can't be read here: it isn't open in a herdr pane yet, or the worker runs outside herdr.</p>
    <div class="gate-foot">${jump}</div></div>`;
  return `<div class="gate"><div class="gate-title">◆ ${esc(a.title ?? 'Plan gate')}</div>
    <p class="gate-q">${esc(a.question ?? '')}</p>
    <ol class="gate-opts">${a.options.map((o, n) => `<li class="${/\(Recommended\)/i.test(o) ? 'rec' : ''}"><b>${esc(o)}</b>
        ${a.notes?.[n] ? `<span>${esc(a.notes[n])}</span>` : ''}</li>`).join('')}</ol>
    <div class="gate-foot">${jump}</div></div>`;
}
// Review·merge: hand the merge to the orchestrator with one fixed prompt, sent by the server. Allowed
// while CI is still running: then the prompt says "when its CI is green" (only then, or when CI couldn't
// be read). Once the orchestrator's transcript
// shows the prompt, the ticket reads "merge approved".
const mergeUi = { armed: null, armedUntil: 0, busy: null, msg: null };
function mergeSection(id) {
  const t = findTicket(id);
  const m = mergeUi.msg && mergeUi.msg.ticket === id && Date.now() - mergeUi.msg.at < 60_000
    ? `<div class="gate-msg ${mergeUi.msg.ok ? '' : 'bad'}">${esc(mergeUi.msg.text)}</div>` : '';
  if (!t || t.step !== 'human-review' || t.held || t.stale || !t.pr) return m;
  const pr = prNumber(t.pr), ci = ciState(t.pr);
  // No checks entry: CI couldn't be read (no SCM access, or the lookup failed).
  const ciUnknown = !state.checks?.[id];
  const ciChip = ci ? `<span class="chip c-${esc(ci.state)}">CI ${esc(ci.state)}</span>`
    : ciUnknown ? `<span class="chip c-unknown" title="Cleon couldn't read this PR's CI, so the prompt asks the orchestrator to wait for green">CI unknown</span>` : '';
  if (mergeApproved(t)) return `<div class="gate merged-ok"><div class="gate-title">✓ Merge approved</div>
    <p class="gate-q">The orchestrator has it and merges PR #${esc(pr)} when CI is green. ${ciChip}</p>${m}</div>`;
  const armed = mergeUi.armed === id && Date.now() < mergeUi.armedUntil, busy = mergeUi.busy === id;
  // Same rule as the server: mention CI while checks are still running or failing, or couldn't be read.
  const gated = ciUnknown || (state.checks[id].checks ?? []).some(k => ['pending', 'fail', 'cancel'].includes(k.bucket));
  const text = `Merge PR #${pr} for ${t.ticket}${gated ? ' when its CI is green' : ''}.`, o = orchFor(ref(t.machine, t.epic));
  // In a herdr pane the server sends it. Anywhere else nothing can type into the session safely, so the
  // prompt goes on the clipboard and its window comes forward: paste, Enter, and it reads as approved.
  const action = !o ? '<span class="res-dim">No live orchestrator for this epic.</span>'
    : o.pane ? `<button class="dk-btn merge-go ${armed ? 'armed' : ''} ${busy ? 'busy' : ''}" data-ticket="${esc(id)}" ${mergeUi.busy ? 'disabled' : ''}
        title="${armed ? 'Click again to send' : 'Approve the merge'}">${busy ? 'sending…' : armed ? 'confirm' : gated ? 'merge when green' : 'merge'}</button>`
    : `<button class="dk-btn merge-copy" data-ticket="${esc(id)}" data-sid="${esc(o.sessionId)}"${t.machine ? ` data-machine="${esc(t.machine)}"` : ''} data-text="${esc(text)}"
        title="The orchestrator isn't in herdr: copies the prompt and brings its window forward">copy &amp; open</button>`;
  return `<div class="gate"><div class="gate-title">◆ Review · merge</div>
    <p class="gate-q">PR #${esc(pr)} is reviewed and waiting on you. ${ciChip}</p>
    <div class="gate-opt"><span class="res-dim">${o && !o.pane ? 'Paste into the orchestrator' : 'Sends the orchestrator'}: “${esc(text)}”</span>${action}</div>
    ${m}</div>`;
}
document.addEventListener('click', async e => {
  const c = e.target.closest?.('.merge-copy');
  if (!c) return;
  e.stopPropagation();
  const copied = await navigator.clipboard.writeText(c.dataset.text).then(() => true, () => false);
  mergeUi.msg = { ticket: c.dataset.ticket, at: Date.now(), ok: copied,
    text: copied ? "Copied. Paste it into the orchestrator's window and press Enter." : `Couldn't copy; type it: “${c.dataset.text}”` };
  refreshTiles();
  jump("/api/session/focus", { id: c.dataset.sid, ...onMachine(c.dataset.machine) }, c, "the orchestrator");
}, true);
document.addEventListener('click', async e => {
  const b = e.target.closest?.('.merge-go');
  if (!b || b.disabled) return;
  const id = b.dataset.ticket;
  if (mergeUi.armed !== id || Date.now() > mergeUi.armedUntil) {
    Object.assign(mergeUi, { armed: id, armedUntil: Date.now() + 4000 });
    refreshTiles();
    setTimeout(() => { if (mergeUi.armed === id && Date.now() >= mergeUi.armedUntil) { mergeUi.armed = null; refreshTiles(); } }, 4100);
    return;
  }
  Object.assign(mergeUi, { armed: null, busy: id, msg: null });
  refreshTiles();
  const [machine, ticket] = unref(id);
  const r = await fetch('/api/merge/approve', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ ticket, ...onMachine(machine) }) })
    .then(r => r.json()).catch(() => ({ ok: false, reason: 'no response from the server' }));
  mergeUi.busy = null;
  mergeUi.msg = { ticket: id, at: Date.now(), ok: r.ok, text: !r.ok ? `Not sent: ${r.reason ?? r.error}`
    : `Sent to the orchestrator: “${r.sent}”${r.ciUnknown ? " Cleon couldn't read this PR's CI, so it asked the orchestrator to wait for green." : ''}` };
  refreshTiles();
});
// Model and effort for a step (or, with no step, each role): what ran it, read from its transcripts, or the role's
// configured values for a step not reached, marked "configured". Nothing known shows "—", with the reason when the
// ticket runs on another machine whose answer isn't in. A row with `why` (what ran it can't be read: a step Codex
// ran) shows "—" and that reason, never a model. `state.stepModels` is polled only while Flows is open.
function modelsHtml(id, step) {
  const sm = state.stepModels, data = sm?.tickets?.[id], t = findTicket(id);
  if (!data) {
    const peer = t?.machine && sm?.peers?.find(p => p.machine === t.machine);
    const why = !sm ? 'reading…' : peer && !peer.counted ? `${t.machine}: ${peer.reason}` : 'not read for this ticket';
    return dl({ Model: `— <span class="res-dim">${esc(why)}</span>`, Effort: '—' });
  }
  const rows = step ? data.steps?.[step] ?? [] : data.roles ?? [];
  const cell = (list, name) => list.length ? list.map(v => esc(name(v))).join(' · ') : '—';
  const tag = (r, list) => r.source === 'configured' && list.length ? ' <span class="res-dim">configured</span>' : '';
  if (!rows.length) return dl({ Model: '—', Effort: '—' });
  return rows.map(r => (rows.length > 1 || !step ? `<div class="ck-head">${esc(r.role)}</div>` : '')
    + (r.why ? dl({ Model: `— <span class="res-dim">${esc(r.why)}</span>`, Effort: '—' }) : dl({ Model: `${cell(r.model, modelName)}${tag(r, r.model)}`, Effort: `${cell(r.effort, v => v)}${tag(r, r.effort)}` }))).join('');
}
async function pollStepModels() {
  if (!isOpen('flows')) return;
  state.stepModels = await api('/api/step-models') ?? state.stepModels;
  renderFlows(); refreshTiles(); updateFlowCard();
}
// `id`: the ticket's ref. The tile names the plain ticket and, for a peer's, its machine.
function ticketTile(epicKey, id, step) {
  const t = findTicket(id);
  if (!t) return;
  if (!state.stepModels) stepModelsTick();
  const epic = t.epic, plain = t.ticket, on = t.machine ? `&machine=${encodeURIComponent(t.machine)}` : '';
  const names = step ? state.runs?.stepFiles?.[step] ?? [] : ['plan', ...t.files];  // the adapter's, from /api/runs
  const avail = names.filter(n => n === 'plan' || t.files.includes(n));
  const prLink = t.pr ? `<a href="${esc(t.pr)}" target="_blank" rel="noopener">${esc(t.pr)}</a>` : '—';
  const atPlanGate = t.step === 'plan-gate' && (!step || step === 'plan-gate');
  const atMerge = t.step === 'human-review' && (!step || step === 'human-review');
  const el = tile(`ticket:${id}:${step}`, `${plain}${step ? ` · ${step}` : ''}`, t.machine ? `${epic} · ${t.machine}` : epic,
    (atPlanGate ? `<div class="tile-gate" data-ticket="${esc(id)}">${gateSection(id)}</div>` : '')
    + (atMerge ? `<div class="tile-merge" data-ticket="${esc(id)}">${mergeSection(id)}</div>` : '') + dl({
    'current step': `${stepChip(t)}${t.held ? ` before ${esc(t.step)} · ${esc(t.blockedOn ?? 'blocked')}` : ''}${t.failed ? ' <span class="chip" style="color:var(--danger)">failed</span>' : ''}${t.stale ? ' (inactive)' : ''}`,
    'STAGE file': esc(t.stage ?? '—'), 'REVIEW_STAGE': esc(t.reviewStage ?? '—'), PR: `${prLink} ${esc(t.prState ?? '')}`,
    panes: `<span class="tile-panes" data-ticket="${esc(id)}">${panesHtml(t)}</span>`,
  }) + `<div class="tile-models" data-ticket="${esc(id)}" data-step="${esc(step ?? '')}">${modelsHtml(id, step)}</div>`
    + `<div class="tile-work checks" data-ticket="${esc(id)}">${workerSection(id)}</div>`
    + `<div class="tile-checks" data-ticket="${esc(id)}">${checksSection(id)}</div>`
    + `<div class="artifacts">${avail.map(n => `<button data-n="${esc(n)}">${n === 'plan' ? 'PLANS/' + esc(plain) + '-plan.md' : esc(n)}</button>`).join('') || '<span class="placeholder">No artifacts for this step yet.</span>'}</div>`);
  bindJumps(el.querySelector('.tile-panes'));
  if (atPlanGate && !el.querySelector('.gate-plan')) { // a re-opened tile already has its plan
    bindJumps(el.querySelector('.tile-gate'));
    // The plan itself, inline under the question it's about.
    const key = el.dataset.key, plan = document.createElement('div');
    plan.className = 'gate-plan';
    plan.innerHTML = '<p class="placeholder">loading the plan…</p>';
    el.querySelector('.tile-body').append(plan);
    api(`/api/run-file?epic=${encodeURIComponent(epic)}&ticket=${encodeURIComponent(plain)}&name=plan${on}`)
      .then(text => { if (el.dataset.key === key) plan.innerHTML = `<div class="gate-plan-h">Plan</div>${mdHtml(text)}`; });
  }
  el.querySelectorAll('.artifacts button').forEach(b => b.onclick = () => openArtifact(t, b.dataset.n));
}
// A ticket's artifact in the file tile. `t` is findTicket's row; `n` an artifact name ('plan' is the plans-dir plan).
function openArtifact(t, n) {
  const epic = t.epic, plain = t.ticket, on = t.machine ? `&machine=${encodeURIComponent(t.machine)}` : '';
  fileTile(`rf:${ref(t.machine, epic)}:${plain}:${n}`, `${plain} · ${artifactLabel(plain, n)}`, t.machine ? `${epic} · ${t.machine}` : epic,
    `/api/run-file?epic=${encodeURIComponent(epic)}&ticket=${encodeURIComponent(plain)}&name=${encodeURIComponent(n)}${on}`);
}
$('#show-stale').onchange = renderFlows;

/* ---------- Right-column tabs ---------- */
document.querySelectorAll('.tabs button').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tabs button').forEach(x => x.classList.toggle('on', x === b));
  document.querySelectorAll('.tab-body').forEach(x => { x.hidden = x.id !== b.dataset.tab; });
});
const offline = r => `<div class="placeholder">${esc(r?.reason ?? 'loading…')}</div>`;
const linkOut = url => `<p><a href="${esc(url)}" target="_blank" rel="noopener">${esc(url)}</a></p>`;
const mdTile = (key, title, sub, meta, body) => tile(key, title, sub, meta + (body ? marked.parse(body) : '<p class="placeholder">No description.</p>'));

/* ---------- Linear ---------- */
const PRI = { 1: '⚠', 2: '▲', 3: '■', 4: '▽', 0: '·' };
function renderLinear() {
  const l = state.linear;
  if (!l?.online) { $('#linear-count').textContent = ''; $('#linear').innerHTML = offline(l); return; }
  $('#linear-count').textContent = l.issues.length;
  let lastState = null;
  $('#linear').innerHTML = l.issues.map((i, n) => {
    const head = i.state.name !== lastState ? `<div class="group-h">${esc(lastState = i.state.name)}</div>` : '';
    const run = findTicketAnywhere(i.identifier);
    return `${head}<div class="card p${i.priority}" data-i="${n}">
      <div class="t"><span><span class="pri" title="${esc(i.priorityLabel)}">${PRI[i.priority] ?? '·'}</span>${esc(i.identifier)}</span>${run && run.step !== 'done' ? stepChip(run) : ''}</div>
      <div class="s" style="white-space:normal">${esc(i.title)}</div>
      <div class="s">${esc(i.project?.name ?? i.team.key)} · ${ago(Date.parse(i.updatedAt))}</div>
    </div>`;
  }).join('') || '<div class="placeholder">Nothing assigned.</div>';
  $('#linear').querySelectorAll('.card').forEach(c => c.onclick = () => openLinearTile(l.issues[c.dataset.i]));
}
// A Linear issue's tile; the card and the command bar open it the same way.
function openLinearTile(i) {
  mdTile(`linear:${i.identifier}`, `${i.identifier} · ${i.title}`, 'linear', dl({
    state: esc(i.state.name), priority: esc(i.priorityLabel), project: esc(i.project?.name ?? '—'), updated: ago(Date.parse(i.updatedAt)),
  }) + linkOut(i.url), i.description);
}

/* ---------- Inbox (lib/scan.mjs) ---------- */
// Teams meetings the calendar scan matched to a project whose transcript isn't filed there yet, grouped by
// project, plus the ones it couldn't match. A flag drops off by itself once a transcript for that day is in the
// project. New flags notify once: the first load only records what's already there.
let inboxSeen = null, inboxTimer = null;
const clock = ms => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
function renderInbox() {
  const b = state.inbox, el = $('#inbox');
  if (!b) return;
  $('#inbox-count').textContent = b.flags.length || '';
  renderViewTabs();
  if (!b.on && !b.last) {
    el.innerHTML = `<div class="placeholder">The scan is off. With <code>MC_SCAN=1</code> in .env, Cleon checks your calendar a few times a day
      (read-only, through Claude's Microsoft 365 connector) for Teams meetings whose transcript isn't filed in their project yet. See docs/PORTING.md.</div>`;
    return;
  }
  const l = b.last;
  const status = b.scanning ? 'Scanning your calendar…' : !l ? 'No scan yet.'
    : l.ok ? `Scanned ${ago(l.at)}: ${plural(l.found, 'meeting')}${l.complete === false ? ', not every page (read again next time)' : ''} · ${money(l.usd)}`
    : `The last scan failed ${ago(l.at)}: ${l.reason}`;
  const next = b.on && b.next && !b.scanning ? ` · next ${clock(b.next)}` : '';
  const access = { ok: 'Transcripts can be fetched: Ingest opens a Claude session that files one.',
    disabled: "Transcripts can't be fetched yet: Teams has transcript access through Microsoft Graph turned off (EnableGraphTranscriptAccess, set by IT). Download the VTT from the meeting's Recap.",
    error: `The transcript check failed (${b.transcriptError ?? 'no reason given'}). Download the VTT from the meeting's Recap.` }[b.transcripts]
    ?? 'Transcript access is checked on the next scan.';
  const card = (f, matched) => `<div class="card inbox-card${matched ? ' blocked' : ''}" data-id="${esc(f.id)}">
      <div class="t"><span class="inbox-subj" title="${esc(f.subject)}">${esc(f.subject)}</span><span class="s">${esc(day(f.start))} ${esc(clock(f.start))}</span></div>
      <div class="s">${esc(f.organizer ?? '')}${f.why ? ` · ${esc(f.why)}` : ''}</div>
      ${matched ? `<div class="s" title="${esc(`${f.folder}/${f.file}`)}: the folder holding most of this project's transcripts">file as ${esc(f.folder)}/${esc(f.file)}</div>` : ''}
      <div class="inbox-acts">${f.link ? `<a href="${esc(f.link)}" target="_blank" rel="noopener" title="Open the meeting in Outlook">Outlook</a>` : ''}
        ${matched && b.transcripts === 'ok' ? '<button class="ingest" title="Open a Claude session in the project that fetches and files this transcript">Ingest</button>' : ''}
        <button class="dismiss" title="Hide this one; it won't come back">Dismiss</button></div>
    </div>`;
  const groups = new Map();
  for (const f of b.flags) (groups.get(f.project) ?? groups.set(f.project, []).get(f.project)).push(f);
  const spent = b.month?.scans ? ` · ${plural(b.month.scans, 'scan')} in 30 days, ${money(b.month.usd)}` : '';
  el.innerHTML = `<div class="inbox-status"><span>${esc(status)}${esc(next)}</span>
      ${b.on ? `<button class="scan-now" ${b.scanning ? 'disabled' : ''} title="Scan now (a minute or two; it costs about what a scheduled one does)">Scan now</button>` : ''}</div>
    <div class="inbox-note">${esc(access)}${esc(spent)}</div>
    ${b.flags.length ? '' : '<div class="placeholder">No meetings waiting for a transcript.</div>'}
    ${[...groups].map(([p, fs]) => `<div class="group-h">${esc(p)} (${fs.length})</div>${fs.map(f => card(f, true)).join('')}`).join('')}
    ${b.unmatched.length ? `<details class="inbox-unmatched"><summary class="group-h">Not matched to a project (${b.unmatched.length})</summary>${b.unmatched.map(f => card(f, false)).join('')}</details>` : ''}`;
  el.querySelector('.scan-now')?.addEventListener('click', async e => {
    e.currentTarget.disabled = true;
    const r = await inboxAct('/api/inbox/scan', {});
    toast(r.ok ? 'Scanning your calendar: a minute or two' : `Couldn't scan: ${r.reason}`, !r.ok);
    pollInbox();
  });
  el.querySelectorAll('.inbox-card').forEach(c => {
    c.querySelector('.dismiss').onclick = async () => {
      const r = await inboxAct('/api/inbox/dismiss', { id: c.dataset.id });
      if (!r.ok) toast(`Couldn't dismiss: ${r.reason}`, true);
      pollInbox();
    };
    const ingest = c.querySelector('.ingest');
    if (ingest) ingest.onclick = async () => {
      ingest.disabled = true;
      const r = await inboxAct('/api/inbox/ingest', { id: c.dataset.id });
      toast(r.ok ? `Opened a Claude session in herdr (${r.session}) to file the transcript` : `Couldn't start it: ${r.reason}`, !r.ok);
      ingest.disabled = false;
    };
  });
}
const inboxAct = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
  .then(r => r.json()).catch(() => ({ ok: false, reason: 'no response' }));
async function pollInbox() {
  clearTimeout(inboxTimer);
  const b = await api('/api/inbox');
  if (b) {
    state.inbox = b;
    renderInbox();
    const ids = new Set(b.flags.map(f => f.id));
    const fresh = inboxSeen ? b.flags.filter(f => !inboxSeen.has(f.id)) : [];
    if (fresh.length) {
      const text = fresh.length === 1 ? `Transcript not filed: ${fresh[0].subject} (${fresh[0].project})` : `${fresh.length} meetings need their transcript filed`;
      toast(`Inbox: ${text}`, false, 8000);
      if (notifyOn && 'Notification' in window && Notification.permission === 'granted') {
        const n = new Notification('Cleon — Inbox', { body: text, tag: `inbox:${fresh[0].id}` });
        n.onclick = () => { window.focus(); n.close(); };
      }
    }
    inboxSeen = ids;
  }
  // Its new flags are a notice, so it keeps polling while hidden, once a minute (a running scan still every 5 s).
  inboxTimer = setTimeout(pollInbox, state.inbox?.scanning ? 5000 : document.hidden ? 60000 : 30000);
}

/* ---------- Waiting on (lib/waiting.mjs) ---------- */
// What you're waiting for from someone, overdue first. Each Inbox scan looks for the answer in mail and Teams; a
// likely one shows as "maybe answered" with a link, and only you close the item. An overdue item notifies once a
// day; a new "maybe answered" notifies once.
let waitEditing = null, waitMaybeSeen = null;
const dueText = d => new Date(`${d}T12:00:00`).toLocaleDateString([], { month: 'short', day: 'numeric' });
function waitNotify(text, tag) {
  toast(text, false, 8000);
  if (notifyOn && 'Notification' in window && Notification.permission === 'granted') {
    const n = new Notification('Cleon — Waiting on', { body: text, tag });
    n.onclick = () => { window.focus(); n.close(); };
  }
}
function renderWaiting() {
  const w = state.waiting;
  if (!w) return;
  $('#waiting-count').textContent = w.items.length || '';
  renderViewTabs();
  const sel = $('#wait-form select[name="project"]');
  const opts = w.projects.map(p => p.id).join('|');
  if (sel.dataset.opts !== opts) {
    const keep = sel.value;
    sel.innerHTML = '<option value="">No project</option>' + w.projects.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
    sel.dataset.opts = opts;
    sel.value = keep;
  }
  const names = new Map(w.projects.map(p => [p.id, p.name]));
  const note = !w.scanOn ? "The Inbox scan is off (MC_SCAN), so nothing looks for answers: close items yourself."
    : `Each Inbox scan looks for answers in mail and Teams${w.lastScan ? ` (last ${ago(w.lastScan)})` : ''}.`;
  $('#waiting').innerHTML = `<div class="inbox-note">${esc(note)}</div>` + (w.items.map(i => `<div class="card wait-card ${i.overdue ? 'blocked' : i.maybe ? 'idle' : ''}" data-id="${esc(i.id)}">
      <div class="t"><span class="inbox-subj" title="${esc(i.what)}">${esc(i.what)}</span><span class="s">${i.days ? `${plural(i.days, 'day')}` : 'today'}</span></div>
      <div class="s">from ${esc(i.who)}${i.project ? ` · ${esc(names.get(i.project) ?? i.project)}` : ''}${i.due ? ` · <span class="${i.overdue ? 'wait-late' : ''}">${i.overdue ? 'overdue, ' : ''}due ${esc(dueText(i.due))}</span>` : ''}</div>
      ${i.maybe ? `<div class="s wait-maybe">Maybe answered${i.maybe.from ? ` by ${esc(i.maybe.from)}` : ''}${i.maybe.at ? ` ${ago(i.maybe.at)}` : ''}${i.maybe.why ? `: ${esc(i.maybe.why)}` : ''}</div>` : ''}
      <div class="inbox-acts">${i.maybe?.link ? `<a href="${esc(i.maybe.link)}" target="_blank" rel="noopener" title="Open the message">Message</a>` : ''}
        <button class="close" title="Done: you have it">Close</button>${i.maybe ? '<button class="not-yet" title="That message wasn\'t the answer: keep waiting">Not yet</button>' : ''}
        <button class="edit dismiss">Edit</button></div>
    </div>`).join('') || '<div class="placeholder">Nothing you\'re waiting on. Add what you\'re waiting for above.</div>');
  $('#waiting').querySelectorAll('.wait-card').forEach(c => {
    const i = w.items.find(x => x.id === c.dataset.id);
    c.querySelector('.close').onclick = () => waitAct('/api/waiting/close', { id: i.id }, 'close');
    const ny = c.querySelector('.not-yet');
    if (ny) ny.onclick = () => waitAct('/api/waiting/not-yet', { id: i.id }, 'clear');
    c.querySelector('.edit').onclick = () => {
      const f = $('#wait-form');
      waitEditing = i.id;
      f.what.value = i.what; f.who.value = i.who; f.project.value = i.project ?? ''; f.due.value = i.due ?? '';
      f.querySelector('[type="submit"]').textContent = 'Save';
      f.querySelector('.cancel').hidden = false;
      f.what.focus();
    };
  });
}
function waitFormReset() {
  const f = $('#wait-form');
  f.reset();
  waitEditing = null;
  f.querySelector('[type="submit"]').textContent = 'Add';
  f.querySelector('.cancel').hidden = true;
}
async function waitAct(url, body, what) {
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(r => r.json()).catch(() => ({ ok: false, reason: 'no response' }));
  if (!r.ok) toast(`Couldn't ${what} it: ${r.reason}`, true);
  await pollWaiting();
  return r;
}
$('#wait-form').addEventListener('submit', async e => {
  e.preventDefault();
  const f = e.currentTarget;
  const r = await waitAct('/api/waiting/save', { id: waitEditing ?? undefined, what: f.what.value, who: f.who.value, project: f.project.value, due: f.due.value }, 'save');
  if (r.ok) waitFormReset();
});
$('#wait-form .cancel').onclick = waitFormReset;
async function pollWaiting() {
  const w = await api('/api/waiting');
  if (!w) return;
  state.waiting = w;
  renderWaiting();
  // Notices: each overdue item once a day, and each newly maybe-answered one once (not on the first load).
  const today = new Date().toDateString();
  let told = {};
  try { told = JSON.parse(localStorage.getItem('mc.waitNotified')) ?? {}; } catch { /* nothing remembered */ }
  for (const i of w.items.filter(i => i.overdue && told[i.id] !== today)) { waitNotify(`Overdue: ${i.what} (from ${i.who})`, `wait:${i.id}`); told[i.id] = today; }
  try { localStorage.setItem('mc.waitNotified', JSON.stringify(Object.fromEntries(Object.entries(told).filter(([id]) => w.items.some(i => i.id === id))))); } catch { /* not remembered */ }
  const maybe = new Set(w.items.filter(i => i.maybe).map(i => i.id));
  if (waitMaybeSeen) for (const i of w.items.filter(i => i.maybe && !waitMaybeSeen.has(i.id))) waitNotify(`Maybe answered: ${i.what}${i.maybe.from ? ` (${i.maybe.from})` : ''}`, `wait-maybe:${i.id}`);
  waitMaybeSeen = maybe;
}

/* ---------- Groom queue (lib/groom.mjs) ---------- */
// Everything waiting to be set up, grouped by kind, with the same actions on each item where they apply. The server
// works out what an action does from the item's key; the page only names the action.
const GROOM_GROUPS = { waiting: 'Waiting on', review: 'Review requests', transcript: 'Meetings to file', linear: 'Linear to fill out' };
function renderGroom() {
  const g = state.groom;
  if (!g) return;
  $('#groom-count').textContent = g.items.length || '';
  renderViewTabs();
  const card = i => `<div class="card groom-card" data-key="${esc(i.key)}">
      <div class="t"><span class="inbox-subj" title="${esc(i.title)}">${esc(i.title)}</span><span class="s">${ago(i.at)}</span></div>
      <div class="s" title="${esc(i.sub)}">${esc(i.sub)}</div>
      <div class="inbox-acts">
        ${i.actions.includes('do') ? (i.doLabel === 'Ingest' ? '<button data-act="do" title="Open a Claude session in the project that fetches and files the transcript">Ingest</button>'
          : `<a href="${esc(i.link)}" target="_blank" rel="noopener">${esc(i.doLabel)}</a>`) : ''}
        ${i.actions.includes('ticket') ? '<button data-act="ticket" title="Open a Claude session in its project running /new-task; you say what the ticket is for">Make a ticket</button>' : ''}
        ${i.actions.includes('wait') ? `<button data-act="wait" title="Track it in Waiting on, from ${esc(i.who)}">Wait on it</button>` : ''}
        ${i.actions.includes('snooze') ? '<span class="groom-snooze">snooze <button data-act="snooze-tomorrow" title="Hide until 8:00 tomorrow">Tomorrow</button><button data-act="snooze-monday" title="Hide until 8:00 next Monday">Monday</button></span>' : ''}
        ${i.actions.includes('dismiss') ? `<button class="dismiss" data-act="dismiss" title="${i.kind === 'waiting' ? 'Close it in Waiting on' : 'Hide it for good'}">${i.kind === 'waiting' ? 'Close' : 'Dismiss'}</button>` : ''}
      </div></div>`;
  const groups = Object.entries(GROOM_GROUPS).map(([k, label]) => [label, g.items.filter(i => i.kind === k)]).filter(([, is]) => is.length);
  $('#groom').innerHTML = (g.missing.length ? `<div class="inbox-note">Not read: ${esc(g.missing.join('; '))}.</div>` : '')
    + (groups.map(([label, is]) => `<div class="group-h">${esc(label)} (${is.length})</div>${is.map(card).join('')}`).join('')
      || '<div class="placeholder">Nothing to groom.</div>');
  $('#groom').querySelectorAll('.groom-card [data-act]').forEach(b => b.onclick = async () => {
    const key = b.closest('.groom-card').dataset.key, action = b.dataset.act;
    b.disabled = true;
    const r = await fetch('/api/groom/act', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, action }) })
      .then(r => r.json()).catch(() => ({ ok: false, reason: 'no response' }));
    if (!r.ok) toast(`Couldn't ${b.textContent.toLowerCase()}: ${r.reason}`, true);
    else if (r.session) toast(`Opened a Claude session in herdr (${r.session})${action === 'ticket' ? ' running /new-task' : ''}`);
    else if (action === 'wait') toast('Added to Waiting on');
    await Promise.all([pollGroom(), pollInbox(), pollWaiting()]);
  });
}
async function pollGroom() {
  const g = await api('/api/groom');
  if (!g) return;
  state.groom = g;
  renderGroom();
}

/* ---------- Today (lib/today-plan.mjs, public/today-layout.mjs) ---------- */
// The saved plan as a day timeline, across (a ribbon under the header, on every view) or down (the Today panel), chosen by
// mc.todayAxis. Every string from the plan (a meeting's subject, an item's title, a reason) came from outside Cleon (calendar
// invites are written by other people), so this section builds its elements with textContent only: no markup is parsed and nothing becomes a link.
// The page sends the server a box's id, an item's id, minutes after midnight and a title the owner typed; the server checks
// the times and cleans the title before anything is saved. Replan runs only from its button: nothing here repeats it.
// Boxes are made and edited with pointer gestures (drag empty time, drag a box, drag its end grip, drag a row from Didn't fit): the
// time always comes from the pointer against the track's rectangle, never from a drawn block, and a redraw is held while a gesture runs.
const td = { sel: null, armed: false, busy: false, replanning: false, msg: '', keys: {}, last: 0, focus: 0, sizes: {}, rh: 0, clock: 0, fast: 0, armTimer: 0, focusTimer: 0, drag: null, dirty: false, suppress: false, pick: false, avail: [], availStates: [], week: null, availAt: 0, drift: null, folders: [], driftAt: 0 };
// The Week strip's drafts (what is typed and chosen, kept across redraws), the outcome being edited.
const wk = { add: { text: '', project: '' }, edit: null };
let todayAxis = (() => { try { return localStorage.getItem('mc.todayAxis') === 'down' ? 'down' : 'across'; } catch { return 'across'; } })();
const TODAY_HOUR_PX = [60, 80]; // the down form's pixels an hour, from the panel's own height
const todayOn = () => state.today?.on === true;
const todayPanelShown = () => isOpen('today') && !wins.get('today')?.classList.contains('min'); // minimizing doesn't close it
const ribbonShown = () => todayOn() && todayAxis === 'across';
const timelineShown = () => ribbonShown() || (todayPanelShown() && todayAxis === 'down');
const todayHours = () => state.today?.hours ?? { start: 8 * 60, end: 17 * 60 };
// The owner's limits: chosen projects, an age limit in days (null = none) and Linear states to leave out (not focus mode, which is a running box).
const todayFocusSet = () => { const f = state.today?.focus; return { projects: f?.projects ?? [], age: f?.age ?? null, states: f?.states ?? [] }; };
const todayLimited = () => { const f = todayFocusSet(); return f.projects.length > 0 || f.age != null || f.states.length > 0; };
const todayFocus = () => (todayOn() ? focusNow(state.today.plan, Date.now()) : null);
const tEl = (tag, cls, text, attrs) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  for (const [k, v] of Object.entries(attrs ?? {})) e.setAttribute(k, v);
  return e;
};
const tDur = min => (min >= 60 ? `${Math.floor(min / 60)}h${min % 60 ? String(min % 60).padStart(2, '0') : ''}` : `${min}m`);
const tMin = (a, b) => Math.round((b - a) / 60e3);
// The item ids the page sees open (Linear issues not done or canceled, PRs on your list), or null before either has loaded.
function todayOpen() {
  if (!state.linear && !state.github) return null;
  const s = new Set();
  for (const o of td.week?.outcomes ?? []) if (!o.done) s.add(`outcome:${o.id}`); // an outcome is open until it is ticked
  for (const i of state.linear?.issues ?? []) if (!['completed', 'canceled'].includes(i.state?.type)) s.add(`linear:${i.identifier}`);
  for (const p of [...(state.github?.reviewRequests ?? []), ...(state.github?.myPrs ?? [])]) s.add(`pr:${p.url}`);
  return s;
}
// The outcome item ids (outcome:<id>) the week has ticked: their boxes are drawn done and are never late.
const todayDone = () => new Set((td.week?.outcomes ?? []).filter(o => o.done).map(o => `outcome:${o.id}`));
// What did not fit, less the plan's copies of outcomes the week has since ticked or removed: those are not offered to Put or counted.
const todayUnplaced = plan => { const u = unplaced(plan, todayFocusSet()), live = new Set((td.week?.outcomes ?? []).filter(o => !o.done).map(o => `outcome:${o.id}`)); return { ...u, outcomes: u.outcomes.filter(i => live.has(i.id)) }; };
const todaySource = s => (s === 'outcome' ? 'Week outcome' : s === 'linear' ? 'Linear' : s === 'pr' ? 'Pull request' : String(s ?? '').startsWith('claude:') ? 'Claude suggestion'
  : String(s ?? '').startsWith('rule:') ? `Rule: ${String(s).slice(5).replace(/-/g, ' ')}` : String(s ?? ''));
const todayItems = plan => new Map([...(plan?.items ?? []), ...(plan?.opportunities ?? []), ...(plan?.outcomes ?? [])].map(i => [i.id, i]));
function todayItemSub(it) {
  if (!it) return '';
  if (it.detail) return it.detail;
  return [it.state, it.dueDate && `due ${it.dueDate}`, ...(it.why ?? [])].filter(Boolean).join(' · ');
}

async function pollToday() {
  if (state.today?.on === false) return; // off is read once: it takes a restart to change
  const t = await api('/api/today');
  if (!t) return;
  state.today = t;
  td.last = Date.now();
  if (t.on) await pollWeek();
  renderToday();
  clearTimeout(td.fast);
  if (t.running && !document.hidden) td.fast = setTimeout(pollToday, 3000); // a run is going: look every 3 s until it ends
}
// The Week strip (lib/week.mjs): up to five outcomes for the week, from /api/week. Outcome text is owner-typed: it is drawn with textContent only,
// and the server checks it before saving. The project choices are the candidates' names, read once a minute at most.
async function pollWeek() {
  const w = await api('/api/week');
  if (w) td.week = w;
  // Not awaited: on a cold server the candidates read takes a while, and the strip and timeline draw without it (td.avail is in the redraw key).
  if (td.week?.on && Date.now() - td.availAt > 60_000) {
    td.availAt = Date.now();
    api('/api/today/candidates').then(c => { if (Array.isArray(c?.available)) { td.avail = c.available; renderToday(); } });
  }
  // Also not awaited: the drift line reads the usage ledger, which a cold server takes ~10 s to scan.
  if (td.week?.on && Date.now() - td.driftAt > 60_000) {
    td.driftAt = Date.now();
    api('/api/week/drift').then(r => { if (r?.on) { td.drift = r.drift ?? null; td.folders = r.folders ?? []; renderToday(); } });
  }
}
// Posts go through todayPost (its refusal shows in the detail line and a toast, then both are polled again).
const weekPost = (act, body, what) => todayPost(`/api/week/${act}`, body, what);
const weekKey = () => JSON.stringify([td.week, wk.edit?.id, td.drift, td.folders, td.sel ? state.projects.map(p => p.path) : null]);
// Today's drift line: the server's text, drawn with textContent only. Spend, not time.
function driftLine() {
  const d = td.drift;
  if (!d) return null;
  return tEl('span', 'tdy-wk-drift', `${d.today.line}${d.note ? ` (${d.note})` : ''}`,
    { title: "The share of this machine's priced spend in your own sessions (not agent sessions, not Cleon's own runs). A stand-in for attention, not time." });
}
// The project choices: none, the candidates' names, and the outcome's own (it stays choosable once no candidate carries it).
function weekProject(draft, key) {
  const sel = tEl('select', 'tdy-wk-proj', null, { 'aria-label': 'Project', 'data-k': key });
  for (const n of ['', ...new Set([...td.avail, ...(draft.project ? [draft.project] : [])])].sort((a, b) => a.localeCompare(b))) sel.append(tEl('option', null, n || 'No project', { value: n }));
  sel.value = draft.project; sel.onchange = () => { draft.project = sel.value; };
  return sel;
}
// A text box and a project choice over one draft; Enter saves, Escape (when `cancel` is given) cancels.
function weekFields(draft, k, save, cancel) {
  const inp = tEl('input', 'tdy-wk-text', null, { type: 'text', maxlength: '200', placeholder: 'An outcome for the week', 'aria-label': 'Outcome', 'data-k': `${k}-text` });
  inp.value = draft.text; inp.oninput = () => { draft.text = inp.value; };
  inp.onkeydown = e => { if (e.key === 'Enter') { e.preventDefault(); save(); } else if (e.key === 'Escape' && cancel) { e.preventDefault(); cancel(); } };
  return [inp, weekProject(draft, `${k}-proj`)];
}
function weekStrip() {
  const w = td.week;
  if (!w?.on) return null;
  if (wk.edit && !w.outcomes.some(o => o.id === wk.edit.id)) wk.edit = null; // it was removed meanwhile
  const box = tEl('div', 'tdy-week'), going = td.busy, full = w.outcomes.length >= w.max;
  const head = tEl('span', 'tdy-wk-head');
  head.append(tEl('span', 'tdy-wk-title', `Week of ${new Date(`${w.week}T12:00:00`).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })}`), tEl('span', 'tdy-wk-count', `${w.outcomes.length}/${w.max}`));
  box.append(head);
  const drift = driftLine();
  if (drift) {
    box.append(drift, tEl('span', 'tdy-wk-daysrow', td.drift.days.map(x => `${new Date(`${x.day}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' })} ${x.share == null ? '—' : `${Math.round(x.share * 100)}%`}`).join(' · ')));
  }
  for (const o of w.outcomes) {
    if (wk.edit?.id === o.id) {
      const stop = () => { wk.edit = null; renderToday(true); };
      const save = () => weekPost('edit', { id: o.id, text: wk.edit.text, project: wk.edit.project || null }, 'save the outcome').then(ok => { if (ok) stop(); });
      const row = tEl('span', 'tdy-wk-row editing');
      row.append(...weekFields(wk.edit, 'wk-edit', save, stop), todayButton('', 'Save', save, { 'data-k': 'wk-save' }), todayButton('', 'Cancel', stop, { 'data-k': 'wk-cancel' }));
      for (const b of row.querySelectorAll('button')) b.disabled = going; // the fields stay enabled, so a redraw keeps the caret in them
      box.append(row);
      continue;
    }
    const row = tEl('span', `tdy-wk-row${o.done ? ' done' : ''}`), lab = tEl('label', 'tdy-wk-lab'), cb = tEl('input', null, null, { type: 'checkbox', 'aria-label': 'Done', 'data-k': `wk-tick:${o.id}` });
    cb.checked = o.done != null; cb.disabled = going;
    cb.onchange = () => weekPost(cb.checked ? 'tick' : 'untick', { id: o.id }, 'tick the outcome');
    lab.append(cb, tEl('span', 'tdy-wk-t', o.text));
    row.append(lab);
    if (o.project) row.append(tEl('span', 'tdy-chip', o.project));
    const days = (o.days ?? []).map(d => new Date(`${d}T12:00:00`).toLocaleDateString(undefined, { weekday: 'short' }));
    if (days.length) row.append(tEl('span', 'tdy-wk-days', `boxed ${days.join(' · ')}`, { title: 'The days the planner or you gave this outcome a box' }));
    if (o.project && !o.done && !inFocus(o.project, todayFocusSet())) row.append(tEl('span', 'tdy-wk-days', 'your focus hides this project: not sent to the planner'));
    const linked = o.project ? w.links?.[o.project] : null;
    if (linked) {
      const un = todayButton('', 'Unlink', () => weekPost('link', { project: o.project, folder: null }, 'unlink the project'), { 'data-k': `wk-unlink:${o.id}` });
      un.disabled = going;
      row.append(tEl('span', 'tdy-wk-days', `measured as ${linked}`), un);
    } else if (o.project && td.folders.length && (td.drift?.unmeasured ?? []).some(n => n.toLowerCase() === o.project.toLowerCase())) {
      const sel = tEl('select', 'tdy-wk-proj', null, { 'aria-label': 'Measure as', 'data-k': `wk-measure:${o.id}`, title: "Count this project's spend under one of this machine's project folders, for every outcome on it" });
      for (const n of ['', ...td.folders]) sel.append(tEl('option', null, n || 'Measure as…', { value: n }));
      sel.disabled = going;
      sel.onchange = () => { if (sel.value) weekPost('link', { project: o.project, folder: sel.value }, 'link the project'); };
      row.append(sel);
    }
    const edit = todayButton('', 'Edit', () => { wk.edit = { id: o.id, text: o.text, project: o.project ?? '' }; renderToday(true); }, { 'data-k': `wk-edit:${o.id}` });
    const rm = todayButton('', 'Remove', () => weekPost('remove', { id: o.id }, 'remove the outcome'), { 'data-k': `wk-rm:${o.id}` });
    edit.disabled = rm.disabled = going;
    row.append(edit, rm);
    box.append(row);
  }
  if (!full) {
    const save = () => weekPost('add', { text: wk.add.text, project: wk.add.project || null }, 'add the outcome').then(ok => { if (ok) { wk.add.text = ''; renderToday(true); } });
    const form = tEl('span', 'tdy-wk-row adding');
    form.append(...weekFields(wk.add, 'wk-new', save), todayButton('', 'Add', save, { 'data-k': 'wk-add' }));
    for (const b of form.querySelectorAll('button')) b.disabled = going;
    box.append(form);
  }
  box.append(tEl('span', 'tdy-wk-note', 'Outcome text and its project name are sent to the planner.'));
  if (w.offered.length) {
    const from = tEl('span', 'tdy-wk-from');
    from.append(tEl('span', 'tdy-wk-sub', 'From last week'));
    for (const o of w.offered) {
      const row = tEl('span', 'tdy-wk-row offered');
      row.append(tEl('span', 'tdy-wk-t', o.text));
      if (o.project) row.append(tEl('span', 'tdy-chip', o.project));
      const carry = todayButton('', 'Carry', () => weekPost('carry', { id: o.id }, 'carry the outcome'), { title: 'Copy it into this week', 'data-k': `wk-carry:${o.id}` });
      const drop = todayButton('', 'Drop', () => weekPost('drop', { id: o.id }, 'drop the outcome'), { title: 'Let it go', 'data-k': `wk-drop:${o.id}` });
      carry.disabled = going || full; drop.disabled = going;
      row.append(carry, drop);
      from.append(row);
    }
    box.append(from);
  }
  return box;
}
const todayTick = single(async () => {
  if (state.today?.on === false) return;
  const quiet = state.today && !ribbonShown() && !todayPanelShown();
  if (quiet && Date.now() - td.last < 300_000) return; // closed or minimized, and no ribbon: only a look every 5 minutes (a new plan, focus mode)
  await pollToday();
});

function setTodayAxis(a) {
  todayAxis = a;
  try { localStorage.setItem('mc.todayAxis', a); } catch { /* not remembered */ }
  // Down shows the day in the Today panel: it takes the top-left of the board (the tile layout moves down) or opens as a window.
  if (a === 'down' && todayOn() && !isOpen('today')) { if (backdrop) setPeek(false); mountPanel(PANELS.find(p => p.id === 'today'), { x: 0, y: 0, w: 3, h: 8 }); saveLayout(); saveFloat(); }
  renderToday(true);
}
function todaySelect(id) {
  td.sel = td.sel === id ? null : id;
  td.msg = '';
  renderToday(true);
  if (td.sel) tick.slow(); // the box detail matches its task's project to the repo list, which is read while a box is selected
}
async function todayPost(path, body, what) {
  if (td.busy) return;
  td.busy = true; td.msg = '';
  renderToday(true);
  const r = await fetch(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
    .then(r => r.json()).catch(() => ({ ok: false, reason: 'no response' }));
  td.busy = false;
  if (!r.ok) { td.msg = r.reason ?? `couldn't ${what}`; toast(`Couldn't ${what}: ${td.msg}`, true); }
  if (r.needsConfirm) todayArm();
  if (path.startsWith('/api/week/')) td.driftAt = 0; // an outcome or its project changed: the drift line is read again now
  await pollToday();
  renderToday(true);
  return r.ok === true;
}
// Arm Replan for 5 s, from a press or from the server saying the plan holds edits this tab hadn't seen.
function todayArm() {
  td.armed = Date.now();
  clearTimeout(td.armTimer);
  td.armTimer = setTimeout(() => { td.armed = false; renderToday(true); }, 5000);
}
// Replan keeps the boxes the owner placed and refills around them, so only a cleared box (its time is reused) makes the first press ask (and the second goes, saying so).
// A press within half a second of arming is the same gesture (a double click), not a confirm.
// This is the only place the page starts a run.
function todayReplan() {
  const t = state.today;
  if (!t?.on || t.running || td.busy || td.replanning) return;
  if (hasCleared(t.plan) && (!td.armed || Date.now() - td.armed < 500)) {
    if (!td.armed) { todayArm(); renderToday(true); }
    return;
  }
  const discard = hasCleared(t.plan);
  td.armed = false; clearTimeout(td.armTimer); td.replanning = true;
  todayPost('/api/today/replan', discard ? { discard: true } : {}, 'replan').finally(() => { td.replanning = false; renderToday(true); });
}
const todayButton = (cls, text, on, attrs) => { const b = tEl('button', `tdy-btn ${cls}`, text, { type: 'button', ...attrs }); b.onclick = on; return b; };
function todayReplanButton() {
  const t = state.today, going = t.running || td.replanning;
  const b = todayButton(td.armed ? 'armed' : '', going ? 'Planning…' : td.armed ? 'Replan without your cleared boxes?' : 'Replan', todayReplan,
    { title: going ? 'A planner run is going' : 'Run the planner again. It costs a little and refills the day around the boxes you placed.', 'data-k': 'replan' });
  b.disabled = going || td.busy;
  if (going) b.setAttribute('aria-busy', 'true');
  return b;
}
function todayStatus(t) {
  const p = t.plan, bits = [];
  if (t.running) bits.push('planning…');
  else if (p) bits.push(`drafted ${hm(Date.parse(p.generatedAt))} by ${p.trigger === 'replan' ? 'a replan' : 'the morning run'}${p.edited ? ' · edited by you' : ''}`);
  else bits.push(`no plan for today yet; the morning run starts at ${String(t.hour).padStart(2, '0')}:00, or press Replan`);
  if (p && (todayLimited() || limitsChanged(p, todayFocusSet()))) bits.push('boxes already on the timeline stay as they are; a Replan refills the day within your limits');
  if (t.last && t.last.ok === false) bits.push(`last run failed: ${t.last.reason}`);
  return bits.join(' · ');
}
function todayStats(l, plan) {
  const u = todayUnplaced(plan);
  const meet = l.items.filter(i => i.tone === 'meeting').reduce((n, i) => n + tMin(i.start, i.end), 0);
  const boxed = l.items.filter(i => i.tone !== 'meeting' && (i.itemId || i.tone === 'custom')).reduce((n, i) => n + tMin(i.start, i.end), 0);
  return [[tDur(meet), 'meetings'], [tDur(boxed), 'boxed'], [(plan?.items ?? []).filter(i => i.kind === 'due').length, 'due'], [u.work.length + u.opportunities.length + u.outcomes.length, "didn't fit"]]
    .map(([n, label]) => { const s = tEl('span', 'tdy-stat'); s.append(tEl('b', null, String(n)), label); return s; });
}
function todayHead(t, l, plan, ribbon) {
  const head = tEl('div', 'tdy-head');
  if (ribbon) head.append(tEl('span', 'tdy-title', 'Today'));
  head.append(tEl('span', 'tdy-date', new Date().toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })));
  if (plan && !l.stale) head.append(...todayStats(l, plan));
  const why = ribbon && emptyNote(plan, Date.now());
  if (why) head.append(tEl('span', 'tdy-hint', why));
  const focus = todayFocus();
  if (focus) head.append(tEl('span', 'tdy-focus', `focus until ${hm(focus.until)}`, { title: 'A work box is running: notices are held until it ends, except plan gates' }));
  const chosen = todayFocusSet().projects, lim = todayFocusSet();
  if (todayLimited()) {
    const u = unplaced(plan, lim), hid = u.hidden, parts = [];
    if (chosen.length) parts.push(`${chosen.length} project${chosen.length === 1 ? '' : 's'}`);
    if (lim.age != null) parts.push(`${lim.age} day${lim.age === 1 ? '' : 's'} old at most`);
    if (lim.states.length) parts.push(`${lim.states.length} state${lim.states.length === 1 ? '' : 's'} left out`);
    head.append(tEl('span', 'tdy-chip', `Focus: ${parts.join(', ')}${plan ? ` · ${hid} hidden` : ''}`,
      { title: `${chosen.length ? `Only ${chosen.join(', ')} are offered. ` : ''}${plan ? `${hid} item${hid === 1 ? '' : 's'} left out of Didn't fit. ` : ''}Boxes already on the timeline stay; a Replan refills the day.`, 'data-k': 'chip' }));
    if (plan) head.append(tEl('span', 'tdy-why', `${u.why.project} by project, ${u.why.age} by age, ${u.why.state} by state`, { 'data-k': 'why' }));
  }
  head.append(tEl('span', 'tdy-status', todayStatus(t)));
  const acts = tEl('span', 'tdy-acts');
  acts.append(todayButton(td.pick ? 'armed' : '', todayLimited() ? 'Focus…' : 'Focus on…', todayTogglePick, { title: 'Choose the projects, the age limit and the Linear states the Today view offers work from', 'data-k': 'pick', 'aria-expanded': String(td.pick) }));
  acts.append(todayReplanButton());
  if (ribbon) acts.append(todayButton('', `Didn't fit ${(u => u.work.length + u.opportunities.length + u.outcomes.length)(todayUnplaced(plan))}`, () => commandPanel('today'), { title: 'Open the Today panel: what did not fit, and Put at', 'data-k': 'fit' }));
  acts.append(todayButton('', todayAxis === 'across' ? 'Down' : 'Across', () => setTodayAxis(todayAxis === 'across' ? 'down' : 'across'),
    { title: todayAxis === 'across' ? 'Show the day down the Today panel' : 'Show the day across a ribbon under the header', 'data-k': 'axis' }));
  head.append(acts);
  if (td.pick) head.append(todayPicker(t));
  return head;
}
// The project picker: the names in today's candidates (before focus) plus any chosen name no longer there. A change posts the whole list.
async function todayTogglePick() {
  td.pick = !td.pick;
  renderToday(true);
  if (!td.pick) return;
  const c = await api('/api/today/candidates');
  td.avail = Array.isArray(c?.available) ? c.available : [];
  td.availStates = Array.isArray(c?.availableStates) ? c.availableStates : [];
  renderToday(true);
}
function todayPicker(t) {
  const box = tEl('div', 'tdy-pick'), chosen = todayFocusSet().projects, going = t.running || td.busy;
  // compared as the server compares them (inFocus): a chosen name stands in for any spelling of it in today's candidates
  const mine = n => chosen.length > 0 && inFocus(n, { projects: chosen });
  const names = [...chosen, ...td.avail.filter(n => !mine(n))].sort((a, b) => a.localeCompare(b));
  box.append(tEl('div', 'tdy-hint', "Choose the projects to work on. Work from the others is left out of Didn't fit and of the next Replan; nothing chosen shows everything. Items with no project count as another project."));
  if (!names.length) box.append(tEl('div', 'tdy-hint', "No projects found in today's candidates yet."));
  for (const n of names) {
    const lab = tEl('label', 'tdy-opt'), cb = tEl('input', null, null, { type: 'checkbox', 'data-k': `proj:${n}` });
    cb.checked = chosen.includes(n); cb.disabled = going;
    cb.onchange = () => { const next = cb.checked ? [...chosen, n] : chosen.filter(x => !inFocus(x, { projects: [n] })); todayPost('/api/today/focus', { projects: next }, 'set the focus'); };
    lab.append(cb, document.createTextNode(` ${n}`));
    box.append(lab);
  }
  if (chosen.length) {
    const clear = todayButton('', 'Clear focus', () => todayPost('/api/today/focus', { projects: [] }, 'clear the focus'), { 'data-k': 'unfocus' });
    clear.disabled = going;
    box.append(clear);
  }
  box.append(todayLimits(going));
  return box;
}
// The age limit and the Linear states to leave out, beside the project picker. Each change posts only its own key.
function todayLimits(going) {
  const box = tEl('div', 'tdy-limits'), lim = todayFocusSet();
  box.append(tEl('div', 'tdy-hint', "Leave out old things: work items (not due ones) not updated for more days than the limit, and suggestions older than it, are left out of Didn't fit and of the next Replan; due work and anything from today stay. Linear states ticked here hide their issues, due ones too. Nothing set hides nothing."));
  const lab = tEl('label', 'tdy-opt'), inp = tEl('input', null, null, { type: 'number', min: '1', max: '3650', step: '1', 'data-k': 'age', placeholder: 'no limit' });
  inp.value = lim.age ?? ''; inp.disabled = going;
  inp.onchange = () => {
    // A number field reads '' for text it can't parse: that is a typo, not "no limit", so it is refused here instead of clearing the limit.
    if (inp.validity.badInput) { inp.value = lim.age ?? ''; toast("Couldn't set the age limit: type a whole number of days, or empty it for no limit", true); return; }
    const next = inp.value.trim() === '' ? null : Number(inp.value); todayPost('/api/today/focus', { age: next }, 'set the age limit');
  };
  lab.append(document.createTextNode('Older than '), inp, document.createTextNode(' days: leave out'));
  box.append(lab);
  // compared as the server compares them (norm): a chosen name stands in for any spelling of it in today's candidates
  const mine = n => lim.states.some(x => norm(x) === norm(n));
  const names = [...lim.states, ...td.availStates.filter(n => !mine(n))].sort((a, b) => a.localeCompare(b));
  for (const n of names) {
    const l = tEl('label', 'tdy-opt'), cb = tEl('input', null, null, { type: 'checkbox', 'data-k': `state:${n}` });
    cb.checked = lim.states.includes(n); cb.disabled = going;
    cb.onchange = () => { const next = cb.checked ? [...lim.states, n] : lim.states.filter(x => norm(x) !== norm(n)); todayPost('/api/today/focus', { states: next }, 'set the states'); };
    l.append(cb, document.createTextNode(` ${n}`));
    box.append(l);
  }
  return box;
}
function todayBlock(i, focus, byId) {
  const box = i.tone !== 'meeting', mine = box && i.boxId === td.sel;
  const e = tEl(box ? 'button' : 'div', `tdy-blk tone-${i.tone}${i.tentative ? ' tent' : ''}${i.past ? ' past' : ''}${i.done ? ' done' : ''}${mine ? ' sel' : ''}${focus?.box.id === i.boxId && box ? ' live' : ''}`);
  if (box) { e.type = 'button'; e.setAttribute('aria-pressed', String(mine)); e.dataset.k = `box:${i.boxId}`; e.onclick = () => todaySelect(i.boxId); }
  e.style.setProperty('--p', i.pos); e.style.setProperty('--l', i.len); e.style.setProperty('--lane', i.lane); e.style.setProperty('--lanes', i.lanes);
  if (i.tasks?.length > 1) {
    // Two or three tasks at once: one line each (ref, title, project), stacked in the box.
    e.classList.add('multi'); e.style.setProperty('--n', i.tasks.length);
    if (i.lanes > 1) e.classList.add('squeeze'); // sharing lanes (a meeting over it): one lane tall across, the hover lists every task
    for (const t of i.tasks) {
      const row = tEl('span', 'tdy-row');
      if (t.ref) row.append(tEl('span', 'tdy-rref', t.ref));
      row.append(tEl('span', 'tdy-t', t.title ?? t.id));
      if (t.project) row.append(tEl('span', 'tdy-rproj', t.project));
      e.append(row);
    }
  } else e.append(tEl('span', 'tdy-t', i.title ?? `Open box · ${tDur(tMin(i.start, i.end))}`));
  if (i.late != null) e.append(tEl('span', 'tdy-flag', `${Math.max(1, Math.round(i.late / 60e3))}m past end`));
  if (i.done) e.append(tEl('span', 'tdy-flag', 'done'));
  const project = i.itemId ? byId?.get(i.itemId)?.project : null;
  e.title = i.tasks?.length > 1 ? `${hm(i.start)}–${hm(i.end)} · ${i.tasks.length} tasks at once${i.tasks.map(t => `\n${t.ref ? `${t.ref} · ` : ''}${t.title ?? t.id}${t.project ? ` · ${t.project}` : ''}`).join('')}`
    : `${hm(i.start)}–${hm(i.end)}${i.tentative ? ' · tentative' : ''}${i.title ? ` · ${i.title}` : ''}${project ? ` · ${project}` : ''}`;
  if (box && !i.clipEnd) e.append(tEl('span', 'tdy-grip', null, { 'aria-hidden': 'true' })); // the end edge: drag it to resize
  return e;
}
function todayTrack(l, axis, size) {
  const track = tEl('div', `tdy-track tdy-${axis}`), focus = todayFocus();
  track.style.setProperty('--rows', Math.max(1, ...l.items.map(i => i.lane + 1)));
  track.style.setProperty('--tall', Math.max(0, ...l.items.map(i => (i.tasks?.length > 1 && i.lanes === 1 ? i.tasks.length : 0)))); // across: the track grows to fit the tallest multi-task box
  track.style[axis === 'across' ? 'width' : 'height'] = `${size}px`;
  for (const t of l.ticks) {
    const e = tEl('div', 'tdy-hour');
    e.style.setProperty('--p', t.pos);
    if (t.label) e.append(tEl('span', null, String(t.hour).padStart(2, '0')));
    track.append(e);
  }
  const byId = todayItems(state.today?.plan);
  for (const i of l.items) track.append(todayBlock(i, focus, byId));
  if (l.now) { const n = tEl('div', 'tdy-now', null, { title: `Now ${hm(l.now.at)}` }); n.style.setProperty('--p', l.now.pos); track.append(n); }
  return track;
}
function todayBands(l) {
  if (!l.bands.length) return null;
  const row = tEl('div', 'tdy-bands');
  for (const b of l.bands) row.append(tEl('span', `tdy-band${b.tentative ? ' tent' : ''}`, `All day: ${b.title}`));
  return row;
}
// The selected box's task: its id, title, project and source; with a project folder, hovering or focusing the row shows
// the three open buttons and the path; a Linear project with no folder can be linked to one here. Plain text throughout.
function todayTask(box, it, going) {
  const row = tEl('div', 'tdy-task', null, { tabindex: '0', 'data-k': 'task' });
  const tp = taskProject(it, { projects: state.projects ?? [], links: td.week?.links ?? {} });
  const head = tEl('div', 'tdy-thead');
  if (it?.ref) head.append(tEl('span', 'tdy-tid', it.ref));
  if (it?.title) head.append(tEl('span', 'tdy-ttitle', it.title));
  const meta = tEl('div', 'tdy-tmeta');
  if (tp.name) meta.append(tEl('span', 'tdy-tproj', `▣ ${tp.name}`), ' · ');
  meta.append(todaySource(it?.source ?? box.source));
  if (box.kind === 'work' && it) {
    const orch = pairable(it);
    meta.append(' · ', tEl('span', `tdy-tag ${orch ? 'orch' : 'solo'}`, orch ? 'orchestrate' : 'focus', { title: orch ? 'Ready to hand to orchestration: it can share a box with other ready tasks' : 'Needs your own focus: it stays alone in its box' }));
  }
  if (it) {
    const out = todayButton('tdy-x', '✕', () => todayPost('/api/today/take', { box: box.id, item: it.id }, 'take the task out'),
      { title: 'Take this task out of the box; it goes back to Didn\'t fit', 'aria-label': `Take ${it.title ?? 'this task'} out of the box`, 'data-k': `take:${it.id}` });
    out.disabled = going;
    head.append(out);
  }
  row.append(...(head.childNodes.length ? [head] : []), meta);
  if (tp.path) {
    const open = tEl('div', 'tdy-open');
    for (const [app, label, title] of [['herdr', '▸ herdr', 'Focus the herdr pane in this folder, or add it as a workspace with Claude to your herdr window (the default session), opening one if none is open'],
      ['bash', '▸ bash', 'Open Git Bash in this folder, running Claude Code'], ['vscode', '▸ VS Code', 'Open this folder in VS Code']]) {
      const b = tEl('button', null, label, { type: 'button', 'data-app': app, 'data-k': `task-open:${app}`, title });
      b.onclick = () => pmapOpen({ name: tp.folder, path: tp.path }, app, b, { toast });
      open.append(b);
    }
    open.append(tEl('span', 'tdy-tpath', tp.path));
    row.append(open);
  } else if (tp.why) row.title = tp.why;
  if (tp.linked) {
    const un = todayButton('', 'Unlink', () => weekPost('link', { project: tp.name, folder: null }, 'unlink the project'), { 'data-k': 'task-unlink' });
    un.disabled = going;
    const line = tEl('div', 'tdy-tlink', `linked to ${tp.folder}`);
    line.append(un);
    row.append(line);
  } else if (tp.canLink && td.folders.length) {
    const sel = tEl('select', 'tdy-wk-proj', null, { 'aria-label': 'Link to folder', 'data-k': 'task-link', title: `Open ${tp.name} in one of this machine's project folders` });
    for (const n of ['', ...td.folders]) sel.append(tEl('option', null, n || 'Link to folder…', { value: n }));
    sel.disabled = going;
    sel.onchange = () => { if (sel.value) weekPost('link', { project: tp.name, folder: sel.value }, 'link the project'); };
    row.append(sel);
  }
  return row;
}
// The selected box: what it is, why it is there, and what you can do with it. Plain text throughout.
function todayDetail(plan, l, ribbon) {
  const box = td.sel && plan?.boxes.find(b => b.id === td.sel);
  const d = tEl('div', 'tdy-detail');
  if (td.msg) d.append(tEl('div', 'tdy-note bad', td.msg, { role: 'alert' }));
  if (!box) { if (!ribbon) d.append(tEl('div', 'tdy-hint', 'Select a box in the day plan to see why it is there, then clear it or put an item from Didn\'t fit in it.')); return d.childNodes.length ? d : null; }
  const byId = todayItems(plan), ids = boxItems(box), it = box.itemId ? byId.get(box.itemId) : null;
  const going = state.today.running || td.busy;
  d.append(tEl('div', 'tdy-dtitle', ids.length > 1 ? `${ids.length} tasks at once` : it?.title ?? (box.itemId ? null : box.title) ?? 'Open box'), tEl('div', 'tdy-dtime', `${hm(box.start)}–${hm(box.end)} · ${tDur(tMin(box.start, box.end))}${box.by === 'you' ? ' · set by you' : ''}`));
  if (box.why) d.append(tEl('div', 'tdy-why', box.why));
  if (box.locked) d.append(tEl('div', 'tdy-src', 'Locked: Replan keeps this box.'));
  for (const id of ids) d.append(todayTask(box, byId.get(id), going));
  const acts = tEl('div', 'tdy-dacts');
  if (box.itemId) {
    const c = todayButton('', 'Clear box', () => todayPost('/api/today/clear', { box: box.id }, 'clear the box'), { title: 'Send its item back to Didn\'t fit', 'data-k': 'clear' });
    c.disabled = going;
    acts.append(c);
  }
  const rm = todayButton('', 'Remove box', () => todayPost('/api/today/remove', { box: box.id }, 'remove the box'), { title: 'Delete this box; its item goes back to the list of what did not fit', 'data-k': 'remove' });
  rm.disabled = going;
  acts.append(rm);
  const full = ids.length >= MAX_TASKS, alone = ids.some(id => !pairable(byId.get(id)));
  const more = todayButton('', full ? `Add a task (${ids.length} of ${MAX_TASKS})` : 'Add a task', () => {
    if (ribbon) { commandPanel('today'); return; }
    const rail = document.querySelector('#today-panel .tdy-rail');
    rail?.scrollIntoView({ block: 'nearest' });
    rail?.querySelector('button[data-mode="add"]:not(:disabled), button[data-mode="fill"]:not(:disabled)')?.focus(); // never a Put that would swap the task out
  }, { title: full ? `A box holds at most ${MAX_TASKS} tasks` : alone ? 'A focus task stays alone in its box' : ribbon ? 'Open the Today panel to choose a task' : 'Choose a task from Didn\'t fit', 'data-k': 'more' });
  more.disabled = going || full || alone;
  acts.append(more);
  d.append(acts);
  if (ids.length) d.append(tEl('div', 'tdy-hint', `Up to ${MAX_TASKS} ready tasks can share a box. Put one from Didn't fit here, or drag it onto the box. A focus task needs a box of its own.`));
  return d;
}
// The Add box form: start time, length and an optional title. Its values live in td.form so a redraw keeps what was typed.
function todayAddForm() {
  const hours = todayHours(), going = state.today.running || td.busy;
  if (!td.form) {
    const d = new Date(), next = Math.ceil((d.getHours() * 60 + d.getMinutes() + 1) / 15) * 15, at = Math.max(hours.start, Math.min(hours.end - 15, next));
    td.form = { start: hhmmMin(at), len: '30', title: '' };
  }
  const f = td.form, form = tEl('div', 'tdy-add');
  const field = (k, e, key) => { e.dataset.k = k; e.value = f[key]; e.oninput = () => { f[key] = e.value; }; return e; };
  const start = field('add-start', tEl('input', null, null, { type: 'time', 'aria-label': 'Start time' }), 'start');
  const len = field('add-len', tEl('input', null, null, { type: 'number', min: '15', max: '240', step: '15', 'aria-label': 'Length in minutes' }), 'len');
  const title = field('add-title', tEl('input', null, null, { type: 'text', maxlength: '120', placeholder: 'Title (optional)', 'aria-label': 'Box title' }), 'title');
  const add = todayButton('', 'Add box', () => {
    const [h, m] = f.start.split(':').map(Number), mins = Number(f.len);
    if (!Number.isInteger(h) || !Number.isInteger(m) || !Number.isInteger(mins)) { td.msg = 'enter a start time and a length in whole minutes'; renderToday(true); return; }
    const at = h * 60 + m, body = { start: at, end: at + mins };
    if (f.title.trim()) body.title = f.title;
    todayPost('/api/today/add', body, 'add the box').then(ok => { if (ok) { f.title = ''; renderToday(true); } });
  }, { title: 'Add a box at this time; a title makes it your own box', 'data-k': 'add' });
  add.disabled = going;
  form.append(start, len, title, add);
  return form;
}
const hhmmMin = min => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;
function todayRail(plan) {
  const rail = tEl('div', 'tdy-rail'), u = todayUnplaced(plan), box = td.sel && plan?.boxes.find(b => b.id === td.sel);
  const going = state.today.running || td.busy;
  rail.append(tEl('div', 'tdy-rh', "Didn't fit"));
  const group = (label, list) => {
    rail.append(tEl('div', 'tdy-gh', label));
    if (!list.length) rail.append(tEl('div', 'tdy-hint', 'Everything here is on the plan.'));
    for (const it of list) {
      const row = tEl('div', `tdy-item tone-${it.source === 'outcome' ? 'outcome' : it.kind === 'due' ? 'due' : it.kind === 'ready' ? 'ready' : 'opportunity'}`), txt = tEl('div', 'tdy-itext');
      row.dataset.item = it.id;
      txt.append(tEl('div', 'tdy-src', todaySource(it.source)), tEl('div', 'tdy-it', it.title), tEl('div', 'tdy-is', todayItemSub(it)));
      const mode = box ? putMode(box, it, plan) : null, why = typeof mode === 'object' && mode ? mode.reason : null;
      const put = todayButton('put', box ? `${mode === 'add' || (why && boxItems(box).length > 1 && why.startsWith('a box holds at most')) ? 'Add to' : 'Put at'} ${hm(box.start)}` : 'Put here', () => todayPost('/api/today/put', { box: box.id, item: it.id }, 'put it there'),
        { title: !box ? 'Select a box first' : why ?? (mode === 'add' ? 'Add this task to the selected box' : 'Put this item in the selected box'), 'data-k': `put:${it.id}`, ...(typeof mode === 'string' ? { 'data-mode': mode } : {}) });
      put.disabled = !box || going || Boolean(why);
      row.append(tEl('i', 'tdy-bar'), txt, put);
      rail.append(row);
    }
  };
  group('Coming due & ready', u.work);
  group('Opportunities', u.opportunities);
  if (plan?.outcomes?.length) group('Week outcomes', u.outcomes);
  return rail;
}
function todayNotes(plan) {
  const n = tEl('div', 'tdy-notes'), note = emptyNote(plan, Date.now());
  if (note) n.append(tEl('div', 'tdy-hint', note));
  if (plan?.dropped?.length) {
    const why = new Map();
    for (const d of plan.dropped) why.set(d.reason, (why.get(d.reason) ?? 0) + 1);
    n.append(tEl('div', 'tdy-hint', `The check dropped ${plan.dropped.length} proposed box${plan.dropped.length === 1 ? '' : 'es'}: ${[...why].map(([r, c]) => `${r}${c > 1 ? ` (${c})` : ''}`).join('; ')}.`));
  }
  n.append(tEl('div', 'tdy-hint', 'Boxes are placed around the meetings the planner listed. It can miss one, so the calendar has the last word.'));
  return n;
}

function drawTodayRibbon(force) {
  const ribbon = $('#today-ribbon'), t = state.today, plan = t.plan;
  const w = Math.max(680, ribbon.clientWidth - 52), l = dayLayout({ plan, hours: todayHours(), axis: 'across', size: w, now: Date.now(), open: todayOpen(), done: todayDone() });
  const key = JSON.stringify([w, l.empty, l.stale, l.now != null, l.bands.map(b => b.title), l.items.map(i => [i.id, i.title, i.tone, i.pos, i.len, i.lane, i.past, i.done, i.late == null ? null : Math.round(i.late / 6e4)]),
    td.sel, td.armed, td.busy, td.msg, t.running, plan?.edited, plan?.generatedAt, plan?.free, t.last?.at, todayFocus()?.until, plan?.boxes.map(boxItems), td.pick, td.avail, td.availStates, t.focus, weekKey()]);
  if (!force && key === td.keys.ribbon) return moveNow(ribbon, l);
  td.keys.ribbon = key;
  const scroll = tEl('div', 'tdy-scroll'), x = ribbon.querySelector('.tdy-scroll')?.scrollLeft ?? 0;
  scroll.append(todayTrack(l, 'across', w));
  ribbon.replaceChildren(todayHead(t, l, plan, true), ...[weekStrip(), todayBands(l), scroll, todayDetail(plan, l, true)].filter(Boolean));
  scroll.scrollLeft = x;
}
function drawTodayPanel(force) {
  const host = $('#today-panel'), t = state.today;
  const set = (key, ...nodes) => { if (!force && td.keys.panel === key) return false; td.keys.panel = key; host.replaceChildren(...nodes); return true; };
  if (!t) return set('load', tEl('div', 'placeholder', 'loading…'));
  if (!t.on) return set('off', tEl('div', 'placeholder', "The Today view is off. Turn it on with MC_TODAY=1 in Cleon's .env, then restart the server."));
  const plan = t.plan, down = todayAxis === 'down', hours = todayHours(), n = (hours.end - hours.start) / 60;
  const perHour = Math.max(TODAY_HOUR_PX[0], Math.min(TODAY_HOUR_PX[1], Math.floor((host.clientHeight - 130) / n))), size = perHour * n;
  const l = dayLayout({ plan, hours, axis: todayAxis, size, now: Date.now(), open: todayOpen(), done: todayDone() });
  const key = JSON.stringify([down, size, l.empty, l.stale, l.now != null, l.bands.map(b => b.title), l.items.map(i => [i.id, i.title, i.tone, i.pos, i.len, i.lane, i.lanes, i.past, i.done, i.late == null ? null : Math.round(i.late / 6e4)]),
    td.sel, td.armed, td.busy, td.msg, t.running, plan?.edited, plan?.generatedAt, t.last?.at, todayFocus()?.until, plan?.boxes.map(boxItems), plan?.dropped?.length, td.pick, td.avail, td.availStates, t.focus, weekKey()]);
  if (!force && key === td.keys.panel) return moveNow(host, l);
  td.keys.panel = key;
  const main = tEl('div', `tdy-main${down ? ' has-line' : ''}`), side = tEl('div', 'tdy-side');
  if (down) { const sc = tEl('div', 'tdy-scroll-v'); sc.append(todayTrack(l, 'down', size)); main.append(sc); }
  const detail = todayDetail(plan, l, false);
  side.append(...[detail].filter(Boolean), ...(plan && !l.stale ? [todayAddForm()] : []), todayRail(plan || { items: [], opportunities: [], outcomes: [], boxes: [] }), todayNotes(plan));
  main.append(side);
  // One Week strip on screen: in the Across form the ribbon holds it, so the panel (opened from the ribbon) doesn't draw a second.
  host.replaceChildren(todayHead(t, l, plan, false), ...[ribbonShown() ? driftLine() : weekStrip(), todayBands(l)].filter(Boolean), main);
}
// The current-time line moves; nothing else redraws unless a block's flags changed.
function moveNow(el, l) {
  const n = el.querySelector('.tdy-now');
  if (n && l.now) n.style.setProperty('--p', l.now.pos);
}

function renderToday(force = false) {
  if (td.drag) { td.dirty = true; return; } // a gesture is running: the redraw waits for its end
  clearTimeout(td.clock);
  const ribbon = $('#today-ribbon'), want = ribbonShown();
  const plan = state.today?.plan;
  // A replan can drop the box, and after midnight yesterday's plan is drawn empty: nothing in it can be selected or edited.
  if (td.sel && (plan?.day !== localDay(Date.now()) || !plan.boxes.some(b => b.id === td.sel))) td.sel = null;
  if (ribbon.hidden === want) { ribbon.hidden = !want; force = true; }
  // A redraw replaces the controls: keyboard focus goes back to the same one (or, after Put, to the selected box).
  const had = document.activeElement?.closest?.('#today-ribbon, #today-panel') ? document.activeElement.dataset.k : null;
  if (want) drawTodayRibbon(force);
  if (todayPanelShown()) drawTodayPanel(force);
  if (had && !document.activeElement?.closest?.('#today-ribbon, #today-panel')) {
    // A shown one only: a hidden ribbon keeps its last controls (the Week strip's text box among them), which can't take focus.
    const find = k => k && [...document.querySelectorAll(`#today-ribbon [data-k="${CSS.escape(k)}"], #today-panel [data-k="${CSS.escape(k)}"]`)].find(e => e.getClientRects().length);
    (find(had) ?? find(td.sel && `box:${td.sel}`))?.focus();
  }
  const rh = want ? ribbon.offsetHeight : 0; // the ribbon takes its height from <main>; off, it takes none
  if (rh !== td.rh) { td.rh = rh; document.documentElement.style.setProperty('--ribbon-h', `${rh}px`); dispatchEvent(new Event('resize')); }
  if (timelineShown() && !document.hidden) td.clock = setTimeout(() => renderToday(), 60_000 - (Date.now() % 60_000) + 50); // the minute: the now line, and boxes that just ended
  armFocus();
}
// Focus mode follows the saved plan and the clock: one timer to the next work-box start or end (and the main poll, which
// already runs hidden), so a held notice is delivered when the box ends without any new polling.
function armFocus() {
  clearTimeout(td.focusTimer);
  const f = todayFocus(), until = f?.until ?? 0;
  if (until !== td.focus) { td.focus = until; renderStats(); } // header stat, favicon and held notices follow
  const next = todayOn() ? nextBoundary(state.today.plan, Date.now()) : null;
  if (next) td.focusTimer = setTimeout(armFocus, Math.min(next - Date.now() + 250, 2 ** 31 - 1));
}
const todayWatch = new ResizeObserver(() => {
  const r = $('#today-ribbon'), p = $('#today-panel'), now = { rw: r.clientWidth, pw: p.clientWidth, ph: p.clientHeight };
  const same = Object.keys(now).every(k => now[k] === td.sizes[k]);
  td.sizes = now;
  if (!same && state.today && (now.rw || now.pw)) requestAnimationFrame(() => renderToday(true));
});
todayWatch.observe($('#today-ribbon')); todayWatch.observe($('#today-panel'));
// Shown again during a run: look now, which restarts the 3 s run poll (it stopped while hidden).
document.addEventListener('visibilitychange', () => { if (document.hidden) { clearTimeout(td.clock); clearTimeout(td.fast); } else if (state.today?.on) { renderToday(); if (state.today.running) pollToday(); } });

// Gestures. One press starts at most one: on empty track (a new box), on a box (move), on its end grip (resize) or on a row of
// Didn't fit (put it on a box, or on empty time as a new box). td.drag holds the redraw until it ends; Esc cancels it with no post.
const TODAY_DRAG_PX = 4, TODAY_NEW_MIN = 30, TODAY_MIN_BOX = 15, TODAY_MAX_BOX = 240;
const tMinuteOf = ms => { const d = new Date(ms); return d.getHours() * 60 + d.getMinutes(); };
const todayCanEdit = () => { const t = state.today; return Boolean(t?.on && !t.running && !td.busy && !td.replanning && t.plan?.day === localDay(Date.now())); };
function todayGeo(g, e) {
  const r = g.track.getBoundingClientRect(), down = g.axis === 'down';
  return { size: down ? r.height : r.width, px: down ? e.clientY - r.top : e.clientX - r.left };
}
// The minutes a drag over empty time makes: both ends snapped and ordered, and a drag under a snap step is a plain click: 30 minutes.
function todayNewRange(a, b, h) {
  let s = Math.min(a, b), n = Math.max(a, b);
  if (n - s < TODAY_MIN_BOX) { s = Math.min(s, h.end - TODAY_NEW_MIN); n = s + TODAY_NEW_MIN; }
  return [s, n];
}
function todayDragApply(g, e) {
  if (g.kind === 'rail') { g.ghost.style.left = `${e.clientX + 12}px`; g.ghost.style.top = `${e.clientY + 12}px`; return; }
  const h = g.hours, { size, px } = todayGeo(g, e), ppm = size / (h.end - h.start);
  const put = (el, s, n) => { el.style.setProperty('--p', (s - h.start) * ppm); el.style.setProperty('--l', Math.max(MIN_LEN, (n - s) * ppm)); };
  if (g.kind === 'new') { g.range = todayNewRange(g.a0, minuteAt(px, { size, hours: h }), h); put(g.prev, ...g.range); }
  else if (g.kind === 'move') {
    let dm = deltaMinutes(px - g.px0, { size, hours: h });
    const lo = h.start - g.s, hi = h.end - g.n;
    if (lo <= hi) dm = Math.max(lo, Math.min(hi, dm));
    g.range = [g.s + dm, g.n + dm];
    g.el.style.setProperty('--p', g.p0 + dm * ppm);
  } else {
    const n = Math.max(g.s + TODAY_MIN_BOX, Math.min(g.s + TODAY_MAX_BOX, minuteAt(px, { size, hours: h })));
    g.range = [g.s, n];
    g.el.style.setProperty('--l', Math.max(MIN_LEN, (n - g.s) * ppm));
  }
}
// What the release posts: a function that does it, or null for nothing.
function todayDragCommit(g, e) {
  if (g.kind === 'rail') {
    if (!g.moved) return null;
    const at = document.elementFromPoint(e.clientX, e.clientY), blk = at?.closest('.tdy-blk'), track = at?.closest('.tdy-track');
    const boxId = blk?.dataset.k?.startsWith('box:') ? blk.dataset.k.slice(4) : null;
    if (boxId) return () => todayPost('/api/today/put', { box: boxId, item: g.item }, 'put it there');
    if (!track || blk) return null;
    const down = track.classList.contains('tdy-down'), r = track.getBoundingClientRect(), h = g.hours, size = down ? r.height : r.width;
    const s = Math.min(minuteAt(down ? e.clientY - r.top : e.clientX - r.left, { size, hours: h }), h.end - TODAY_NEW_MIN);
    return () => todayPost('/api/today/add', { item: g.item, start: s, end: s + TODAY_NEW_MIN }, 'add the box');
  }
  if (g.kind === 'new') {
    if (g.moved) todayDragApply(g, e); else g.range = todayNewRange(g.a0, g.a0, g.hours);
    return () => todayPost('/api/today/add', { start: g.range[0], end: g.range[1] }, 'add the box');
  }
  if (!g.moved) return null; // a press on a box without a drag is a click: it selects
  todayDragApply(g, e);
  if (g.range[0] === g.s && g.range[1] === g.n) return null;
  return () => todayPost('/api/today/move', { box: g.box, start: g.range[0], end: g.range[1] }, g.kind === 'move' ? 'move the box' : 'resize the box');
}
function todayDragEnd(g, e, cancel) {
  g.stop();
  td.drag = null; td.dirty = false;
  if (g.moved || cancel) { td.suppress = true; setTimeout(() => { td.suppress = false; }, 50); } // the click that follows a drag selects nothing
  const post = cancel ? null : todayDragCommit(g, e);
  if (post) post();
  else if (g.moved || cancel) renderToday(true);
  else setTimeout(() => renderToday(true), 0); // a press without a drag: the click that follows lands on this very box, so the redraw comes after it
}
function todayDragStart(e) {
  if (e.button !== 0 || !e.isPrimary || td.drag || !(e.target instanceof Element) || !todayCanEdit()) return;
  const t = e.target, plan = state.today.plan, hours = todayHours();
  const track = t.closest('.tdy-track'), blk = t.closest('button.tdy-blk'), row = t.closest('.tdy-item');
  const g = { el: null, pid: e.pointerId, x0: e.clientX, y0: e.clientY, moved: false, hours, track, axis: track?.classList.contains('tdy-down') ? 'down' : 'across', range: null };
  if (blk && track) {
    const box = plan.boxes.find(b => b.id === blk.dataset.k?.slice(4));
    if (!box) return;
    Object.assign(g, { kind: t.closest('.tdy-grip') ? 'resize' : 'move', el: blk, box: box.id, s: tMinuteOf(box.start), n: tMinuteOf(box.start) + tMin(box.start, box.end),
      p0: Number(blk.style.getPropertyValue('--p')), px0: todayGeo(g, e).px });
  } else if (row && !t.closest('button') && row.dataset.item) {
    Object.assign(g, { kind: 'rail', el: row, item: row.dataset.item });
  } else if (track && t === track) {
    const { size, px } = todayGeo(g, e);
    Object.assign(g, { kind: 'new', el: track, a0: minuteAt(px, { size, hours }) });
  } else return;
  const move = ev => {
    if (ev.pointerId !== g.pid) return;
    if (!g.moved) {
      if (Math.hypot(ev.clientX - g.x0, ev.clientY - g.y0) <= TODAY_DRAG_PX) return;
      g.moved = true;
      if (g.kind === 'new') { g.prev = tEl('div', 'tdy-prev'); g.track.append(g.prev); }
      else if (g.kind === 'rail') {
        g.ghost = tEl('div', 'tdy-ghost', todayItems(plan).get(g.item)?.title ?? '');
        document.body.append(g.ghost);
      } else g.el.classList.add('dragging');
    }
    todayDragApply(g, ev);
  };
  const up = ev => { if (ev.pointerId === g.pid) todayDragEnd(g, ev, ev.type === 'pointercancel'); };
  const lost = () => { if (td.drag === g) todayDragEnd(g, e, true); };
  const hooks = [['pointermove', move], ['pointerup', up], ['pointercancel', up], ['lostpointercapture', lost]];
  g.stop = () => {
    for (const [n, f] of hooks) g.el.removeEventListener(n, f);
    try { g.el.releasePointerCapture(g.pid); } catch { /* already released */ }
    g.ghost?.remove();
  };
  td.drag = g;
  try { g.el.setPointerCapture(g.pid); } catch { /* the press still works without capture */ }
  for (const [n, f] of hooks) g.el.addEventListener(n, f);
}
for (const id of ['today-ribbon', 'today-panel']) {
  const host = document.getElementById(id);
  host.addEventListener('pointerdown', todayDragStart);
  host.addEventListener('click', e => { if (td.suppress) { e.stopPropagation(); e.preventDefault(); } }, true);
}
document.addEventListener('keydown', e => { if (e.key === 'Escape' && td.drag) { e.stopImmediatePropagation(); e.preventDefault(); todayDragEnd(td.drag, e, true); } }, true);

/* ---------- Exec summary (lib/exec.mjs) ---------- */
// One card per decision: the number, last week's, the change (green when it moved the good way), what to do about it,
// and where it comes from. Read only while the panel is on the board.
function renderExec() {
  const e = state.exec;
  if (!e) return;
  $('#exec-at').textContent = `built ${ago(e.at)}`;
  const tone = c => !c.change || ['same', 'new'].includes(c.change) || !c.good ? '' : (c.change.startsWith('-') === (c.good === 'down') ? 'exec-good' : 'exec-bad');
  $('#exec').innerHTML = e.cards.map(c => `<div class="exec-card" data-card="${esc(c.id)}">
      <div class="res-label">${esc(c.title)}</div>
      <div class="exec-value">${esc(c.value)}${c.change ? ` <span class="exec-change ${tone(c)}">${esc(c.change)}</span>` : ''}</div>
      <div class="res-sub">${c.prev != null ? `last week ${esc(c.prev)}` : 'last week: not recorded yet'}</div>
      ${c.sub ? `<div class="res-sub" title="${esc(c.sub)}">${esc(c.sub)}</div>` : ''}
      <div class="exec-action">${esc(c.action)}</div>
      <div class="exec-source">${esc(c.source)}</div>
    </div>`).join('');
}
async function pollExec() {
  if (!isOpen('exec')) return;
  state.exec = await api('/api/exec') ?? state.exec;
  renderExec();
}

/* ---------- GitHub ---------- */
function renderGithub() {
  const g = state.github;
  $('button[data-tab="github"]').firstChild.textContent = `${scmName()} `;
  if (!g?.online) { $('#github-count').textContent = ''; $('#github').innerHTML = offline(g); return; }
  $('#github-count').textContent = g.myPrs.length + g.reviewRequests.length + g.issues.length;
  const all = [];
  const card = (item, kind) => {
    const n = all.push({ item, kind }) - 1;
    const chips = kind === 'mine' ? [
      item.isDraft ? '<span class="chip c-draft">draft</span>' : '',
      `<span class="chip c-${item.checks}">CI ${item.checks}</span>`,
      item.reviewDecision ? `<span class="chip c-${esc(item.reviewDecision)}">${esc(item.reviewDecision.toLowerCase().replace('_', ' '))}</span>` : '',
    ].join('') : '';
    const cls = kind === 'mine' ? { failing: 'blocked', pending: 'busy', passing: 'idle' }[item.checks] ?? '' : kind === 'review' ? 'blocked' : '';
    return `<div class="card ${cls}" data-n="${n}">
      <div class="t"><span>${esc(item.repository.name)}#${item.number}</span><span class="s">${ago(Date.parse(item.updatedAt))}</span></div>
      <div class="s" style="white-space:normal">${esc(item.title)}</div>
      ${chips ? `<div class="chips">${chips}</div>` : ''}</div>`;
  };
  const section = (title, items, kind) => items.length ? `<div class="group-h">${title} (${items.length})</div>${items.map(i => card(i, kind)).join('')}` : '';
  $('#github').innerHTML = section('Review requested', g.reviewRequests, 'review') + section('My pull requests', g.myPrs, 'mine')
    + section('Assigned issues', g.issues, 'issue') || '<div class="placeholder">Nothing open.</div>';
  $('#github').querySelectorAll('.card').forEach(c => c.onclick = () => openGithubTile(all[c.dataset.n].item, all[c.dataset.n].kind));
}
// A pull request's or issue's tile (`kind`: mine, review or issue); the card and the command bar open it the same way.
function openGithubTile(item, kind) {
  mdTile(`gh:${item.url}`, `${item.repository.name}#${item.number}`, kind === 'issue' ? 'issue' : 'pull request', dl({
    title: esc(item.title), ...(kind === 'mine' ? { CI: esc(item.checks), review: esc(item.reviewDecision ?? '—'), branch: esc(item.branch ?? '—') } : {}),
    updated: ago(Date.parse(item.updatedAt)),
  }) + linkOut(item.url) + (kind === 'mine' ? `<div class="tile-checks" data-ticket="${esc(`pr:${item.url}`)}">${checksSection(`pr:${item.url}`)}</div>` : ''), item.body);
}

/* ---------- Waiting on you: one list, shown in the header count and the tab title, and notified ---------- */
// Everything that needs your input: plan/review gates you haven't handed off, orchestrators and
// workers asking you something or listing "(you)" items, and GitHub review requests.
function alerts() {
  const out = [];
  // A peer's items say which machine they're on (` · worker`) and are keyed by ref.
  const on = m => (m ? ` · ${m}` : '');
  for (const r of state.runs?.runs ?? []) for (const t of r.tickets) {
    if (t.stale || t.held || mergeApproved(t, r.epic, r.machine) || awaitingCi(t) || !['plan-gate', 'human-review'].includes(t.step)) continue;
    out.push({ key: `gate:${ref(r.machine, t.ticket)}:${t.step}`, gate: t.step === 'plan-gate', text: `${t.ticket}${on(r.machine)}: ${t.step === 'plan-gate' ? 'plan ready for your approval' : 'PR ready for your review/merge'}` });
  }
  const ask = (n, id) => n.ask ?? dialogLine(attentionFor(id)) ?? 'a question is open in its pane';
  for (const o of state.orch ?? []) if (o.needsYou)
    out.push({ key: `orch:${ref(o.machine, o.epic)}:${ask(o.needsYou, o.sessionId)}`, gate: attentionFor(o.sessionId)?.gate === true, text: `${o.epic} orchestrator${on(o.machine)}: ${ask(o.needsYou, o.sessionId)}` });
  for (const [k, w] of Object.entries(state.workers ?? {})) if (w.needsYou && !atGate(k))
    out.push({ key: `work:${k}:${ask(w.needsYou, w.sessionId)}`, gate: attentionFor(w.sessionId)?.gate === true, text: `${unref(k)[1]}${on(w.machine)}: ${ask(w.needsYou, w.sessionId)}` });
  const covered = new Set([...(state.orch ?? []).map(o => o.sessionId), ...Object.values(state.workers ?? {}).map(w => w.sessionId)]);
  for (const a of state.attention ?? []) if (!covered.has(a.sessionId))
    out.push({ key: `ask:${a.sessionId}:${a.question ?? a.items?.[0] ?? 'open'}`, gate: a.gate === true,
      text: `${a.name}${on(a.machine)}: ${dialogLine(a) ?? a.items?.[0] ?? 'a question is open in its pane'}${a.items?.length > 1 ? ` (+${a.items.length - 1} more)` : ''}` });
  for (const p of state.github?.reviewRequests ?? [])
    out.push({ key: `review:${p.url}`, text: `Review requested: ${p.repository?.name ?? ''}#${p.number} ${p.title}` });
  return out;
}

// Desktop notifications are opt-in (＋ Panels). Each alert notifies once; the first poll only
// records what's already there, so opening the dashboard doesn't replay old items.
let notifyOn = (() => { try { return localStorage.getItem('mc.notify') === 'on'; } catch { return false; } })();
let alertSeen = null;
async function setNotify(on) {
  if (on && 'Notification' in window && Notification.permission !== 'granted') on = (await Notification.requestPermission()) === 'granted';
  notifyOn = on;
  try { localStorage.setItem('mc.notify', on ? 'on' : 'off'); } catch { /* not remembered */ }
}
// Keep the screen awake (opt-in, ＋ Panels): a browser screen wake lock. The browser drops it whenever this
// window is hidden or minimized, so it's taken again each time the window shows.
let wakeOn = (() => { try { return localStorage.getItem('mc.wake') === 'on'; } catch { return false; } })();
let wakeLock = null, wakePending = false;
async function holdWake() {
  if (!wakeOn || wakeLock || wakePending || document.visibilityState !== 'visible' || !('wakeLock' in navigator)) return;
  wakePending = true;
  try {
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => { wakeLock = null; });
  } catch { /* refused (e.g. battery saver); tried again the next time the window shows */ }
  wakePending = false;
}
async function setWake(on) {
  wakeOn = on;
  try { localStorage.setItem('mc.wake', on ? 'on' : 'off'); } catch { /* not remembered */ }
  if (on) await holdWake(); else { await wakeLock?.release(); wakeLock = null; }
}
document.addEventListener('visibilitychange', holdWake);
holdWake();

function notifyAlerts(list) {
  document.title = list.length ? `(${list.length}) Cleon` : 'Cleon';
  if (state.alertCount !== list.length) { state.alertCount = list.length; renderViewTabs(); }
  // Focus mode (a work box is running): only plan gates ring the eye and notify; the rest wait, and are delivered when it ends.
  const { through, held } = splitNotices(list, todayFocus());
  const heldKeys = new Set(held.map(a => a.key));
  setFaviconWaiting(through.length);
  // Wait until every source has loaded once, or half the list would look "new" on the next poll.
  if (!state.runs || !state.orch || !state.workers || !state.attention) return;
  const keys = new Set(list.map(a => a.key));
  if (alertSeen && notifyOn && 'Notification' in window && Notification.permission === 'granted') {
    for (const a of through) if (!alertSeen.has(a.key)) {
      const n = new Notification('Cleon — needs you', { body: a.text, tag: a.key });
      n.onclick = () => { window.focus(); n.close(); };
    }
  }
  alertSeen = seenAfter(keys, heldKeys, alertSeen); // held ones count as new when focus ends; delivered ones stay seen
}

/* ---------- Window icon: the eye, drawn live ---------- */
// Calm: a cyan eye, drawn once. Something waiting on you: the eye turns magenta and a sonar ping pulses
// out from the pupil, 4 frames a second (1 hidden), only while there's something waiting. It pulses, never spins.
// Mirrors scripts/make-icon.py.
const favCanvas = document.createElement('canvas');
favCanvas.width = favCanvas.height = 64;
let favWaiting = 0, favTimer = null, favLast = '';
function drawFavicon(t) {
  const c = favCanvas.getContext('2d'), S = 64, C = S / 2, k = S * 0.58, lc = 0.448 * k, lr = 0.848 * k, la = Math.atan2(0.448, 0.72);
  const color = favWaiting ? PAL.attention : PAL.accent;
  c.clearRect(0, 0, S, S);
  c.shadowBlur = 0;                                     // the last draw's glow (and its colour) is still set; the plate takes none
  const plate = c.createLinearGradient(0, 0, 0, S);
  plate.addColorStop(0, PAL.surface3); plate.addColorStop(1, PAL.surface4);
  c.fillStyle = plate; c.beginPath(); c.roundRect(1, 1, S - 2, S - 2, 13); c.fill();
  c.beginPath();                                        // the eye: two lid arcs meeting at the corners
  c.arc(C, C + lc, lr, -Math.PI + la, -la);
  c.arc(C, C - lc, lr, la, Math.PI - la);
  c.closePath();
  c.fillStyle = PAL.surface2; c.fill();
  c.strokeStyle = color; c.lineWidth = 3.5; c.shadowColor = color; c.shadowBlur = 6; c.stroke();
  c.save(); c.clip();
  c.fillStyle = kmRgba(color, 0.18); c.beginPath(); c.arc(C, C, 0.28 * k, 0, 2 * Math.PI); c.fill();
  c.lineWidth = 4; c.beginPath(); c.arc(C, C, 0.28 * k, 0, 2 * Math.PI); c.stroke();  // iris
  c.shadowBlur = 0;
  c.fillStyle = PAL.bg; c.beginPath(); c.arc(C, C, 0.12 * k, 0, 2 * Math.PI); c.fill();  // pupil
  c.restore();
  if (favWaiting && !motionStill()) {                  // sonar ping from the pupil (none under Calm or reduced motion: the eye stays magenta)
    const p = (t % 1200) / 1200;
    c.strokeStyle = kmRgba(PAL.attention, 1 - p); c.lineWidth = 2;
    c.beginPath(); c.arc(C, C, 0.3 * k + p * 0.6 * k, 0, 2 * Math.PI); c.stroke();
  }
  const url = favCanvas.toDataURL('image/png');
  if (url !== favLast) { $('#favicon').href = favLast = url; }
}
function setFaviconWaiting(n) {
  if (n === favWaiting && (favTimer || !n)) return;
  favWaiting = n;
  if (n) drawFavicon(performance.now());
  else drawFavicon(0);
  favArm();
}
// 4 frames a second is a pulse at tab-icon size; hidden, once a second (browsers hold a hidden tab's timers to that anyway).
function favArm() {
  clearTimeout(favTimer); favTimer = null;
  if (favWaiting && !motionStill()) favTimer = setTimeout(() => { drawFavicon(performance.now()); favArm(); }, document.hidden ? 1000 : 250);
}
document.addEventListener('visibilitychange', favArm);
drawFavicon(0);
onPalette(() => { favLast = ''; drawFavicon(favWaiting ? performance.now() : 0); });

/* ---------- Header stats ---------- */
function renderStats() {
  const live = state.sessions.filter(s => s.alive);
  const waiting = alerts();
  notifyAlerts(waiting);
  const failing = (state.github?.myPrs ?? []).filter(p => ciState(p.url)?.state === 'failing').length;
  const stats = [
    ...(todayFocus() ? [[hm(todayFocus().until), 'focus until', false]] : []), // first: the header clips from the right
    [live.filter(s => s.status === 'busy').length, 'working', false],
    [live.length, 'sessions', false],
    [waiting.length, 'waiting on you', waiting.length > 0],
    [(state.runs?.runs ?? []).filter(r => r.active).length, 'active epics', false],
    [(state.linear?.issues ?? []).filter(i => i.state.type === 'started').length, 'in progress', false],
    [state.github?.myPrs?.length ?? 0, 'open PRs', false],
    ...(failing ? [[failing, 'CI failing', true]] : []),
  ];
  $('#stats').innerHTML = stats.map(([n, l, hot]) => `<span class="stat ${hot ? 'hot' : ''}" ${l === 'waiting on you' && waiting.length ? `title="${esc(waiting.map(a => a.text).join('\n'))}"` : ''}><b>${n}</b>${l}</span>`).join('')
    // Each peer (MC_PEERS): up, or why not. While one is down its rows aren't shown, so this says so.
    // Each links to that peer's own Cleon page (through its tunnel).
    + (state.peers ?? []).map(p => { const tag = p.url ? 'a' : 'span';
      return `<${tag} class="stat peer ${p.online ? '' : 'off'}"${p.url ? ` href="${esc(p.url)}/" target="_blank" rel="noopener"` : ''} title="${esc(peerNote(p))}"><b>${p.online ? '●' : '○'}</b>${esc(p.name)}${p.online ? '' : ' offline'}</${tag}>`; }).join('');
}
// A peer's tooltip. Up, it can still lack an endpoint (an older Cleon) or fail one: those rows alone are left out.
const peerNote = p => (!p.online ? `${p.name}'s Cleon at ${p.url ?? '(no port yet)'} isn't answering (${p.error}). Its rows are hidden until it does.`
  : `${p.name}'s Cleon at ${p.url}: its rows show here, tagged ${p.name}. Click to open its page.`
    + (p.missing?.length ? `\nIt's on an older Cleon, without ${p.missing.join(', ')}. Update it to show those here too.` : '')
    + (p.failing?.some(f => f.status) ? `\n${p.failing.filter(f => f.status).map(f => `${f.path} answered HTTP ${f.status}`).join(', ')}, so those rows are left out.` : '')
    + (p.failing?.some(f => f.error) ? `\n${p.failing.filter(f => f.error).map(f => `${f.path}: ${f.error}`).join('; ')}. Their last answer shows until it is 15 s old.` : ''))
  + (p.tunnel ? `\n${tunnelNote(p.tunnel)}` : '');
// The SSH tunnel this Cleon runs to a peer (MC_PEERS name=ssh://<host>): running, or why not and when it tries again.
const tunnelNote = t => `SSH tunnel to ${t.target}, on port ${t.port}: ${t.state === 'running' ? 'running'
  : t.state === 'waiting' ? `down, trying again ${t.retryAt > Date.now() ? `in ${Math.ceil((t.retryAt - Date.now()) / 1000)} s` : 'now'}` : t.state}`
  + (t.error && (t.state !== 'running' || t.restarts) ? `. ssh said: ${t.error}` : '')
  + (t.state === 'waiting' && /permission denied/i.test(t.error ?? '') ? " (a refused key: tried again once a minute, so the peer's sshd doesn't block this machine)" : '');
setInterval(() => { $('#clock').textContent = new Date().toLocaleTimeString([], { hour12: false }); }, 1000);

/* ---------- Knowledge map: the whole workspace at once, radially ---------- */
// MC_ROOT's CLAUDE.md at the centre, a sector per category, project hubs on the first ring, each project's documents
// fanned outward newest first, and the vault pages and stray memory notes on the rim. Positions come from radialLayout
// (public/radial-layout.mjs); this draws them on a plain canvas, only when something changes (a pan, a zoom, a fly, a
// hover, new data), so an idle map costs nothing. A hub has its category's colour, brighter the newer its newest
// document, and an amber ring when its repo has uncommitted changes (git state comes from the Projects poll,
// /api/projects, every 60 s). A fainter mark is an older document.
// Sector colours, the git states, the vault and memory colours and the match categories (catColor, PMAP_STATE, KM_SRC,
// KM_HOW, kmStatusC) come from page-palette.mjs, filled from PAL now and on each theme change (kmColors).
// How recent a time is: 1 now, about a third at two months, 0 for none.
const kmRecency = ms => (ms ? Math.exp(-Math.max(0, Date.now() - ms) / 864e5 / 55) : 0);
const kmHue = catColor;
const kmItems = n => `${n} item${n === 1 ? '' : 's'}`;

const km = {
  canvas: null, ctx: null, W: 0, H: 0, dpr: 1, root: '', shape: '', tree: null, lay: null,
  byId: new Map(), byKey: new Map(), hubRim: [], how: [], shares: new Map(), links: new Map(), hubLinks: [], // see kmIndex
  cam: { x: 0, y: 0, k: 1 }, home: true, hist: [], anim: null, flash: null, raf: 0, last: 0,
  hover: null, dim: 0, hits: [], labels: [], widths: new Map(), glows: new Map(), hex: null, tested: null, // the camera the pointer was last tested at
  lift: 0, pickId: null, fan: null, fanBoxes: [], // the selected project's coming forward (0-1), its tree id while it eases out, its fan, and its names' boxes
  mcp: null, mcpJson: '', // /api/mcp's answer for every project, and its text (to see a change)
  flew: false, // a fly began in this task (kmRoom)
  ptr: { x: 0, y: 0, in: false, down: false, drag: false, sx: 0, sy: 0, lx: 0, ly: 0 }, dragged: false, active: false,
};
// A project's description and git state from the Projects poll, found by path; until it arrives, what the tree says.
let kmProjOf = null, kmProjBy = new Map();
function kmProject(t) {
  if (kmProjOf !== state.projects) { kmProjOf = state.projects; kmProjBy = new Map(state.projects.map(p => [p.path, p])); }
  return kmProjBy.get(t.path) ?? { name: t.name, category: t.category, path: t.path };
}
// What the layout's entries are for: tree ids to hubs and items (a group's id to its project's hub), project keys to
// hubs, each hub's rim items, each rim item's orbits by project, the belt items each pair of projects shares, the
// documents each pair links, and each hub's linked hubs ([hub, n], heaviest first, at most KM_LINKS): panelIndex.
function kmIndex() { Object.assign(km, panelIndex(km.lay, km.tree)); }

// The camera: world point (x, y) at the canvas's middle, k pixels per world unit. Home fits the whole map.
// The MCP orbit: a ring past the frame holding every server any project sees; home widens to fit it.
const kmOrbitR = () => km.lay.rings.frame + 36;
const kmExtent = () => (km.lay && km.mcp?.servers?.length ? Math.max(km.lay.extent, kmOrbitR() + 40) : km.lay?.extent ?? 400);
const kmHomeCam = () => ({ x: 0, y: 0, k: Math.max(0.05, Math.min(km.W, km.H) / (2 * kmExtent())) });
const kmLimits = () => { const h = kmHomeCam().k; return [h * 0.6, Math.max(16, h * 40)]; };
const kmToS = (x, y) => [(x - km.cam.x) * km.cam.k + km.W / 2, (y - km.cam.y) * km.cam.k + km.H / 2];
const kmToW = (sx, sy) => [(sx - km.W / 2) / km.cam.k + km.cam.x, (sy - km.H / 2) / km.cam.k + km.cam.y];
// Fly the camera to `to`, remembering where it was so Esc can come back (unless push is false). During a fly, that's
// where the fly was going, not the camera in mid-air; and nothing, when it's going to `to` already (a double-click).
function kmFly(to, { push = true, home = false } = {}) {
  const was = km.anim?.to ?? km.cam;
  if (push && !(km.anim && was.x === to.x && was.y === to.y && was.k === to.k)) {
    km.hist.push({ ...was });
    if (km.hist.length > 30) km.hist.shift();
  }
  km.home = home;
  // A fly made in this task: a selection that follows it (kpFly, a search hit) re-aims it to make room for the fan
  // rather than adding a step of its own, even when Calm has already landed it (kmRoom).
  km.flew = true; queueMicrotask(() => { km.flew = false; });
  if (motionStill()) { km.cam = { ...to }; km.anim = null; }
  else {
    const from = { ...km.cam }, far = Math.hypot(to.x - from.x, to.y - from.y) * Math.min(from.k, to.k);
    km.anim = { from, to: { ...to }, t0: performance.now(), ms: 700, dip: kmClamp(far / (Math.min(km.W, km.H) * 2.4), 0, 0.35) };
  }
  kmRequest();
}
function kmStep(now) {
  const a = km.anim;
  if (!a) return;
  const u = kmClamp((now - a.t0) / a.ms, 0, 1), e = u < 0.5 ? 4 * u ** 3 : 1 - (-2 * u + 2) ** 3 / 2;
  km.cam = { x: a.from.x + (a.to.x - a.from.x) * e, y: a.from.y + (a.to.y - a.from.y) * e,
    k: Math.exp(Math.log(a.from.k) + (Math.log(a.to.k) - Math.log(a.from.k)) * e) * (1 - a.dip * Math.sin(Math.PI * u)) };
  if (u >= 1) { km.cam = { ...a.to }; km.anim = null; }
}
function kmGoHome() { km.hist = []; kmFly(kmHomeCam(), { push: false, home: true }); }
// Esc: back to where the last fly started, and from there to the whole map.
function kmBack() {
  if (!km.hist.length) { if (!km.home) kmGoHome(); return; }
  const c = km.hist.pop(), h = kmHomeCam();
  kmFly(c, { push: false, home: Math.abs(c.k - h.k) < 1e-9 && Math.hypot(c.x, c.y) < 1e-9 });
}
// Fly to a world point at zoom k (at least), with a pulse there once it arrives. Esc then steps back, as after a click
// in the map.
function kmFlyTo(x, y, k) {
  km.active = true;
  kmFly({ x, y, k: kmClamp(Math.max(km.cam.k, k), ...kmLimits()) });
  km.flash = { x, y, t0: performance.now() + (motionStill() ? 0 : 500) };
}

// Frames: drawn only while something changes, and only while the panel is open.
function kmRequest() {
  if (km.raf || !km.ctx || !isOpen('knowledge')) return;
  km.raf = requestAnimationFrame(kmFrame);
}
function kmFrame(now) {
  km.raf = 0;
  const dt = km.last ? Math.min(64, now - km.last) : 16;
  kmStep(now);
  const want = kmFocus() ? 1 : 0;
  km.dim += (want - km.dim) * (1 - Math.exp(-dt * 0.012));
  if (Math.abs(want - km.dim) < 0.01) km.dim = want;
  // The selected project comes forward (or goes back) on the same ease; at once under Calm or reduced motion.
  const wantLift = kpHubIndex() !== undefined ? 1 : 0, lifted = km.lift;
  // Another project chosen while one is forward: the new one comes forward from the start (the old one goes at once).
  if (kp.sel && km.pickId && kp.sel !== km.pickId) km.lift = 0;
  if (kp.sel) km.pickId = kp.sel;
  if (motionStill()) km.lift = wantLift;
  else { km.lift += (wantLift - km.lift) * (1 - Math.exp(-dt * 0.012)); if (Math.abs(wantLift - km.lift) < 0.01) km.lift = wantLift; }
  if (!wantLift && !km.lift) km.pickId = null;
  kmDraw();
  // A move under a still pointer changes what it's over: tested again when the camera or the layout has moved (the
  // fan opening or closing too), not when only the hover has. A hover moves labels (the hovered hub's comes first), and
  // testing again then could hand the hover to the label now under the pointer and back, every frame.
  if (km.ptr.in && !km.ptr.drag && (km.tested !== km.cam || km.lift !== lifted)) kmSetHover(kmHitAt(km.ptr.x, km.ptr.y));
  km.tested = km.cam;
  const more = km.anim || km.flash || km.dim !== want || km.lift !== wantLift;
  km.last = more ? now : 0;
  if (more) kmRequest();
}

// Drawing helpers: a soft glow (one cached sprite per colour), the faint hex grid, and the marks.
function kmGlow(c) {
  let s = km.glows.get(c);
  if (!s) {
    s = document.createElement('canvas'); s.width = s.height = 128;
    const g = s.getContext('2d'), grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
    grd.addColorStop(0, kmRgba(c, 0.85)); grd.addColorStop(0.15, kmRgba(c, 0.4)); grd.addColorStop(0.4, kmRgba(c, 0.1)); grd.addColorStop(1, kmRgba(c, 0));
    g.fillStyle = grd; g.fillRect(0, 0, 128, 128);
    km.glows.set(c, s);
  }
  return s;
}
function kmGlowAt(c, x, y, r, alpha) {
  const ctx = km.ctx;
  ctx.globalCompositeOperation = 'lighter'; ctx.globalAlpha = kmClamp(alpha, 0, 1);
  ctx.drawImage(kmGlow(c), x - r, y - r, 2 * r, 2 * r);
  ctx.globalCompositeOperation = 'source-over'; ctx.globalAlpha = 1;
}
function kmHexPattern() {
  const s = 17, th = Math.sqrt(3) * s, c = document.createElement('canvas');
  c.width = Math.round(3 * s); c.height = Math.round(th);
  const g = c.getContext('2d');
  g.strokeStyle = kmRgba(PAL.muted2, 0.05); g.lineWidth = 1;
  for (let col = -1; col <= 3; col++) for (let row = -1; row <= 2; row++) {
    const cx = col * 1.5 * s, cy = row * th + (Math.abs(col) % 2 ? th / 2 : 0);
    g.beginPath();
    for (let i = 0; i <= 6; i++) { const a = i * Math.PI / 3; g[i ? 'lineTo' : 'moveTo'](cx + s * Math.cos(a), cy + s * Math.sin(a)); }
    g.stroke();
  }
  return km.ctx.createPattern(c, 'repeat');
}
// A document's mark: ● doc, ◆ decision record, ■ comms, ▲ memory, ○ output; on the rim, ▮ vault page, ◎ memory note.
function kmMark(shape, x, y, s, color, alpha) {
  const ctx = km.ctx;
  ctx.globalAlpha = kmClamp(alpha, 0, 1);
  if (shape === 'ring' || shape === 'note') {
    ctx.strokeStyle = color; ctx.lineWidth = Math.max(0.8, s * (shape === 'ring' ? 0.42 : 0.32));
    ctx.beginPath(); ctx.arc(x, y, shape === 'ring' ? s * 0.85 : s, 0, 2 * Math.PI); ctx.stroke();
    if (shape === 'note') { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, y, s * 0.38, 0, 2 * Math.PI); ctx.fill(); }
    ctx.globalAlpha = 1;
    return;
  }
  ctx.fillStyle = color; ctx.beginPath();
  if (shape === 'square') ctx.rect(x - s * 0.82, y - s * 0.82, s * 1.64, s * 1.64);
  else if (shape === 'diamond') { ctx.moveTo(x, y - s * 1.25); ctx.lineTo(x + s * 1.25, y); ctx.lineTo(x, y + s * 1.25); ctx.lineTo(x - s * 1.25, y); ctx.closePath(); }
  else if (shape === 'triangle') { ctx.moveTo(x, y - s * 1.2); ctx.lineTo(x + s * 1.1, y + s * 0.8); ctx.lineTo(x - s * 1.1, y + s * 0.8); ctx.closePath(); }
  else if (shape === 'page') ctx.rect(x - s * 0.75, y - s, s * 1.5, s * 2);
  else ctx.arc(x, y, s, 0, 2 * Math.PI);
  ctx.fill(); ctx.globalAlpha = 1;
}

// Labels: each frame asks for its labels, then placeLabels (radial-layout.mjs) keeps the ones that fit without
// overlapping, the most important first. `parts` are runs of text in their own colours. `more` may add `own` (the mark
// the label belongs to, which it may touch) and `alts` (shorter `parts`, or a smaller `size` with its `font`, to try when the label fits nowhere).
function kmLabel(pri, parts, size, weight, alpha, anchors, hit, more = {}) {
  size = Math.max(size, PAL.min);
  if (alpha > 0.04) km.labels.push({ pri, parts, size, font: `${weight} ${size}px ${PAL.font.ui}`, alpha, anchors, hit, ...more });
}
function kmTextW(font, s) {
  const key = `${font}\u0001${s}`;
  let w = km.widths.get(key);
  if (w === undefined) { km.ctx.font = font; w = km.ctx.measureText(s).width; if (km.widths.size > 8000) km.widths.clear(); km.widths.set(key, w); }
  return w;
}
function kmDrawLabels(taken) {
  const ctx = km.ctx, wOf = (font, parts) => parts.reduce((a, p) => a + kmTextW(font, p.t), 0);
  const reqs = km.labels.map(l => ({ ...l, w: wOf(l.font, l.parts), h: Math.ceil(l.size * 1.3),
    alts: l.alts?.map(a => ({ ...a, w: wOf(a.font ?? l.font, a.parts ?? l.parts), ...a.size && { h: Math.ceil(a.size * 1.3) } })) }));
  km.labels = [];
  ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'; ctx.lineWidth = 3.5; ctx.strokeStyle = kmRgba(PAL.surface2, 0.9);
  for (const l of placeLabels(reqs, { width: km.W, height: km.H, taken })) {
    ctx.font = l.font; ctx.globalAlpha = kmClamp(l.alpha, 0, 1);
    let x = l.x;
    const y = l.y + l.h / 2;
    for (const p of l.parts) { ctx.strokeText(p.t, x, y); ctx.fillStyle = p.c; ctx.fillText(p.t, x, y); x += kmTextW(l.font, p.t); }
    if (l.hit) km.hits.push({ ...l.hit, x: l.x, y, x2: l.x + l.w, r: l.h / 2 + 1 });
  }
  ctx.globalAlpha = 1;
}
// A project's lifted disc radius, from its on-screen radius r at `lift` 0 to 1: 1.6 times as big, but never past about a
// third of the panel, however far the map is zoomed. Past the cap, lifting brings the disc down to it.
const kmLiftR = (r, lift) => r + (Math.min(r * 1.6, 0.3 * Math.min(km.W, km.H)) - r) * lift;
const kmBeside = (x, y, off) => [{ x: x + off, y, align: 'left', base: 'middle' }, { x: x - off, y, align: 'right', base: 'middle' }];
// A ring's name: its font and the box's size.
function kmTagSize(text) {
  const font = `600 ${Math.max(10, PAL.min)}px ${PAL.font.display}`;
  return { font, w: kmTextW(font, text) + 14, h: 18 };
}
// A ring's name in a box centred on x, y (placeTags chose the spot).
function kmTagDraw(text, font, w, h, x, y, color, alpha = 1) {
  const ctx = km.ctx;
  ctx.globalAlpha = alpha; ctx.fillStyle = kmRgba(PAL.surface2, 0.92); ctx.strokeStyle = kmRgba(color, 0.35); ctx.lineWidth = 1;
  ctx.beginPath(); ctx.rect(x - w / 2, y - h / 2, w, h); ctx.fill(); ctx.stroke();
  ctx.font = font; ctx.fillStyle = color; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(text, x, y + 0.5);
  ctx.globalAlpha = 1;
}

// What the pointer is over sets the focus: a hub (or a document, for its hub) or a rim item. The rest dims.
const kmFocus = () => {
  const h = km.hover;
  return h?.type === 'hub' ? { hub: h.i } : h?.type === 'item' ? { hub: km.lay.items[h.i].hub } : h?.type === 'rim' ? { rim: h.i } : null;
};
function kmDraw() {
  const { ctx, lay } = km;
  if (!ctx || !lay || !km.W || !km.H) return;
  km.hits = [];
  ctx.setTransform(km.dpr, 0, 0, km.dpr, 0, 0);
  const f = kmFocus(), d = km.dim, sub = kmSubject();
  kmDrawBackground(sub);
  kmDrawRings();
  const tags = kmDrawTags(sub, [...kmFanBoxes(sub), ...kmChosenBox()]); // under the content, so they never hide a hub; labels keep clear of them, and they of the fan's names
  kmDrawSpokes(f, d, sub);
  kmDrawRimLines(f, d, sub);
  kmDrawLinkLines(f, sub);
  kmDrawItems(f, d, sub);
  kmDrawRim(f, d, sub);
  kmDrawMcp(sub);
  const names = kmDrawFan(sub); // the selected project's documents, under its hub; their names are kept clear of too
  km.fanBoxes = names; // and what's muted under them doesn't take the pointer (kmHitAt)
  const hubs = kmDrawHubs(f, d, sub); // labels keep off the sector hubs and the centre too
  kmDrawFlash(sub);
  kmDrawLabels([...tags, ...hubs, ...names]);
}

// The project forward: the selected one, and while it eases out the one that was. Null when none. `lift` is how far it
// has come (0-1); `mute` what everything else is multiplied by (about a sixth at the full lift); `rel` its linked
// hubs; `fan` its documents' layout.
const KM_MUTE = 5 / 6;
function kmSubject() {
  const hub = km.lift > 0 || kp.sel ? km.byId.get(kp.sel ?? km.pickId)?.hub : undefined;
  if (hub === undefined) return null;
  return { hub, lift: km.lift, mute: 1 - KM_MUTE * km.lift, rel: new Set(km.hubLinks[hub]?.map(([o]) => o)), sector: km.lay.hubs[hub].sector,
    label: kmClamp(1 - 1.5 * km.lift, 0, 1) }; // what a muted thing's label is multiplied by: gone before the lift is done
}
const kmItemFont = () => `400 ${Math.max(11, PAL.min)}px ${PAL.font.ui}`;
// A project's fan: its documents in the side panel's order (group by group, newest first), laid out by fanLayout away
// from the map's centre. Screen pixels from the project, so it is the same at any zoom, except that zoomed in far enough
// for the lifted hub to outgrow the fan's inner arc, the fan starts past it (at zoom `k`). Only the named few have their
// names measured and fitted (a name too long is cut short with an ellipsis). Kept until the layout, the project, the
// font or that start changes.
function kmFan(hi, k = km.cam.k) {
  const hub = km.lay.hubs[hi], font = kmItemFont(), key = `${hub.id}|${font}`;
  // The lifted hub and its two rings (kmDrawHubs: 1.6 times its size, then 3.5 and 5 px out), in 8 px steps.
  const inner = Math.max(FAN.INNER, Math.ceil((kmLiftR(Math.max(hub.r * k, 2.6), 1) + 16) / 8) * 8);
  if (km.fan?.key !== key || km.fan.lay !== km.lay) {
    const seq = fanSeq(hub.items, i => km.lay.items[i].group, Object.keys(KM_GROUP));
    km.fan = { key, lay: km.lay, hi, seq, font, parts: [], moreText: `+${Math.max(0, seq.length - FAN.LIMIT)} more`, inner: null, res: null };
  }
  const fan = km.fan;
  if (fan.inner !== inner) {
    const parts = j => (fan.parts[j] ??= fitName(kmItemParts(km.lay.items[fan.seq[j]].t), t => kmTextW(font, t)));
    const items = fan.seq.map((ii, j) => ({ id: km.lay.items[ii].t.id, mtime: km.lay.items[ii].t.mtime, w: () => parts(j).reduce((a, p) => a + kmTextW(font, p.t), 0) }));
    fan.res = fanLayout(items, { dir: hub.ang, inner, radius: FAN.RADIUS + inner - FAN.INNER, moreW: kmTextW(font, fan.moreText) });
    fan.inner = inner;
  }
  return fan;
}
// Where the fan's box needs the camera: panned so it fits the panel, the project keeping its place on the map. A fly
// already under way or just made (a click on Related, a search hit) is re-aimed; else this is a fly of its own, which
// Esc steps back.
function kmRoom() {
  const hi = kpHubIndex();
  if (hi === undefined || !km.lay || !km.W || !km.H) return;
  const to = km.anim?.to ?? km.cam, hub = km.lay.hubs[hi], { box } = kmFan(hi, to.k).res;
  if (!box) return;
  const px = (hub.x - to.x) * to.k + km.W / 2, py = (hub.y - to.y) * to.k + km.H / 2;
  const ring = kmLiftR(Math.max(hub.r * to.k, 2.6), 1) + 14; // the lifted hub and its rings
  const [dx, dy] = fanRoom({ x0: Math.min(box.x0, -ring), y0: Math.min(box.y0, -ring), x1: Math.max(box.x1, ring), y1: Math.max(box.y1, ring) }, px, py, km.W, km.H);
  if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return;
  kmFly({ x: to.x - dx / to.k, y: to.y - dy / to.k, k: to.k }, { push: !km.anim && !km.flew });
}
function kmDrawBackground(sub) {
  const { ctx, lay, W, H } = km, q = sub?.mute ?? 1; // the glows are muted while a project is forward
  // No fill: the panel's own surface is the background. The hex grid and the glows are drawn over it.
  ctx.clearRect(0, 0, W, H);
  if (km.hex) { ctx.fillStyle = km.hex; ctx.fillRect(0, 0, W, H); }
  // Each sector's glow, bigger the more it holds.
  const total = Math.max(1, lay.sectors.reduce((a, s) => a + s.items, 0)), mid = (lay.rings.hub + lay.rings.rim) / 2;
  ctx.globalCompositeOperation = 'lighter';
  for (const s of lay.sectors) {
    const [px, py] = kmToS(Math.cos(s.amid) * mid, Math.sin(s.amid) * mid), R = (0.4 + 0.8 * Math.sqrt(s.items / total)) * lay.rings.rim * km.cam.k;
    const g = ctx.createRadialGradient(px, py, 0, px, py, R);
    g.addColorStop(0, kmRgba(kmHue(s.index), 0.1 * q)); g.addColorStop(1, kmRgba(kmHue(s.index), 0));
    ctx.fillStyle = g; ctx.fillRect(px - R, py - R, 2 * R, 2 * R);
  }
  ctx.globalCompositeOperation = 'source-over';
}
function kmDrawRings() {
  const { ctx, lay } = km, [cx, cy] = kmToS(0, 0), k = km.cam.k, R = lay.rings;
  ctx.lineWidth = 1;
  ctx.strokeStyle = kmRgba(PAL.muted2, 0.13); ctx.beginPath(); ctx.arc(cx, cy, R.frame * k, 0, 2 * Math.PI); ctx.stroke();
  ctx.strokeStyle = kmRgba(KM_SRC.vault[0], 0.14); ctx.beginPath(); ctx.arc(cx, cy, (R.rim - 6) * k, 0, 2 * Math.PI); ctx.stroke();
  ctx.strokeStyle = kmRgba(PAL.accent, 0.16); ctx.setLineDash([2, 5]); ctx.beginPath(); ctx.arc(cx, cy, (R.hub - 12) * k, 0, 2 * Math.PI); ctx.stroke(); ctx.setLineDash([]);
  // Where one sector ends and the next begins: small hexagons on the frame.
  const r = kmClamp(5 * k, 4, 9);
  for (const s of lay.sectors) for (const a of [s.a0 - 0.03, s.a1 + 0.03]) {
    const x = cx + Math.cos(a) * R.frame * k, y = cy + Math.sin(a) * R.frame * k;
    ctx.fillStyle = PAL.surface2; ctx.strokeStyle = kmRgba(PAL.muted2, 0.45);
    ctx.beginPath();
    for (let i = 0; i <= 6; i++) { const t = i * Math.PI / 3 + Math.PI / 6; ctx[i ? 'lineTo' : 'moveTo'](x + r * Math.cos(t), y + r * Math.sin(t)); }
    ctx.fill(); ctx.stroke();
  }
}
// Lines from the centre to each sector, and from each sector to its hubs.
function kmDrawSpokes(f, d, sub) {
  const { ctx, lay } = km, [cx, cy] = kmToS(0, 0), fh = f?.hub !== undefined ? lay.hubs[f.hub] : sub ? lay.hubs[sub.hub] : null;
  ctx.lineWidth = 1;
  for (const s of lay.sectors) {
    const [sx, sy] = kmToS(s.x, s.y), lit = fh?.sector === s.index, c = kmHue(s.index), q = Math.min(1 - 0.6 * d, sub && s.index !== sub.sector ? sub.mute : 1);
    ctx.strokeStyle = kmRgba(c, lit ? 0.35 : 0.14 * q); ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(sx, sy); ctx.stroke();
    ctx.strokeStyle = kmRgba(c, 0.07 * q); ctx.beginPath();
    for (const i of s.hubs) { const [px, py] = kmToS(lay.hubs[i].x, lay.hubs[i].y); ctx.moveTo(sx, sy); ctx.lineTo(px, py); }
    ctx.stroke();
    if (lit) {
      const [px, py] = kmToS(fh.x, fh.y);
      ctx.strokeStyle = kmRgba(c, 0.55); ctx.lineWidth = 1.3; ctx.beginPath(); ctx.moveTo(sx, sy); ctx.lineTo(px, py); ctx.stroke(); ctx.lineWidth = 1;
    }
  }
}
// Faint lines from each rim item to the hubs it orbits; the focused hub's or rim item's in the colour of how each was
// matched (and, for a rim item, the word on each line).
function kmDrawRimLines(f, d, sub) {
  const { ctx, lay } = km;
  ctx.lineWidth = 0.6; ctx.strokeStyle = kmRgba(PAL.muted2, 0.035 * Math.min(1 - 0.75 * d, sub?.mute ?? 1));
  ctx.beginPath();
  for (const r of lay.rim) {
    const [bx, by] = kmToS(r.x, r.y);
    for (const h of r.hubs) { const [px, py] = kmToS(lay.hubs[h].x, lay.hubs[h].y); ctx.moveTo(bx, by); ctx.lineTo(px, py); }
  }
  ctx.stroke();
  const g = f ?? (sub ? { hub: sub.hub } : null), fade = f ? 1 : sub?.lift ?? 0; // the project forward's lines show as a hovered one's do
  if (!g || !fade) return;
  const rimF = g.rim !== undefined, lines = rimF ? lay.rim[g.rim].hubs.map(h => [g.rim, h]) : km.hubRim[g.hub].map(ri => [ri, g.hub]);
  for (const [ri, h] of lines) {
    const r = lay.rim[ri], hub = lay.hubs[h], how = km.how[ri].get(hub.key)?.how, c = KM_HOW[how] ?? PAL.muted2;
    const [bx, by] = kmToS(r.x, r.y), [px, py] = kmToS(hub.x, hub.y);
    ctx.strokeStyle = kmRgba(c, (rimF ? 0.85 : 0.5) * fade); ctx.lineWidth = rimF ? 1.4 : 1;
    ctx.beginPath(); ctx.moveTo(bx, by); ctx.lineTo(px, py); ctx.stroke();
    if (rimF && how) kmLabel(0.8, [{ t: how, c }], 9.5, 500, 1, [{ x: bx + (px - bx) * 0.28, y: by + (py - by) * 0.28, align: 'center', base: 'middle' }]);
  }
}
// Links between projects' documents: dashed curves between hubs, bowed toward the centre (rim lines are straight and
// solid), thicker the more documents are linked. Only the focused hub's and the selected project's; the focused one's
// say "link" on each line.
function kmDrawLinkLines(f, sub) {
  const { ctx, lay } = km, c = KM_HOW.link, sel = sub?.hub, from = [...new Set([sel, f?.hub].filter(h => h !== undefined))];
  if (!from.length) return;
  ctx.save(); ctx.setLineDash([5, 4]);
  for (const h of from) {
    const lit = f?.hub === h, a = lay.hubs[h], [ax, ay] = kmToS(a.x, a.y);
    for (const [o, n] of km.hubLinks[h] ?? []) {
      const b = lay.hubs[o], [bx, by] = kmToS(b.x, b.y), [qx, qy] = kmToS((a.x + b.x) * 0.3, (a.y + b.y) * 0.3);
      ctx.strokeStyle = kmRgba(c, lit ? 0.95 : 0.8); ctx.lineWidth = (lit ? 1.7 : 1.4) + Math.min(2, Math.log2(n) * 0.6);
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.quadraticCurveTo(qx, qy, bx, by); ctx.stroke();
      // The word sits a third of the way along from the focused hub, clear of the centre where the curves meet.
      if (lit) kmLabel(0.8, [{ t: 'link', c }], 9.5, 500, 1, [{ x: 0.49 * ax + 0.42 * qx + 0.09 * bx, y: 0.49 * ay + 0.42 * qy + 0.09 * by, align: 'center', base: 'middle' }]);
    }
  }
  ctx.restore();
}
const kmItemParts = t => [{ t: t.name, c: PAL.text }, ...(t.versions?.length > 1 ? [{ t: ` ×${t.versions.length}`, c: PAL.muted2 }] : []),
  ...(t.status ? [{ t: ` · ${t.status}`, c: kmStatusC(t.status) }] : []), ...(t.draft ? [{ t: ' · draft', c: PAL.working }] : [])];
// A document's mark: its shape in its project's colour, tinted by its status, with a second one behind it when it has
// more versions. `s` is the mark's size, `a` its strength.
function kmItemMark(it, hub, x, y, s, a) {
  const c = kmHue(hub.sector), col = it.t.status ? kmMix(c, kmStatusC(it.t.status), 0.45) : c;
  if ((it.t.versions?.length ?? 1) > 1) kmMark(it.shape, x + s * 0.9, y - s * 0.9, s, col, a * 0.45); // more versions behind it
  kmMark(it.shape, x, y, s, col, a);
}
function kmDrawItems(f, d, sub) {
  const { lay, W, H } = km, k = km.cam.k, base = Math.max(1.15 * k, 1.1), named = 5.2 * k >= 38;
  lay.hubs.forEach((h, hi) => {
    if (!h.items.length) return;
    // The project forward has its documents in the fan (kmDrawFan); those past the fan's dots fade out as it comes
    // forward ("+N more" counts them). What's muted is marked so, for kmHitAt.
    const own = sub?.hub === hi, lit = f?.hub === hi, m = own ? 1 - sub.lift : lit ? 1 : Math.min(1 - 0.8 * d, sub?.mute ?? 1);
    if (m <= 0) return;
    const fan = own ? kmFan(hi) : null, away = fan && new Set(fan.seq.filter((_, j) => !fan.res.nodes[j].hidden)), muted = !!sub && !own && !lit;
    for (const ii of h.items) {
      if (away?.has(ii)) continue;
      const it = lay.items[ii], [x, y] = kmToS(it.x, it.y);
      if (x < -8 || x > W + 8 || y < -8 || y > H + 8) continue;
      const v = it.t.versions?.length ?? 1, s = base * (v > 1 ? 1.25 : 1), a = (0.22 + 0.78 * kmRecency(it.t.mtime)) * m;
      kmItemMark(it, h, x, y, s, a);
      km.hits.push({ type: 'item', i: ii, x, y, r: Math.max(s * 1.6, 4), muted });
      if (named || (lit && 5.2 * k >= 18 && it.k < 12)) kmLabel(6 + it.k * 0.002 - (lit ? 2 : 0), kmItemParts(it.t), 10, 400, own || lit ? m : m * (sub?.label ?? 1), kmBeside(x, y, s + 4), { type: 'item', i: ii });
    }
  });
}
function kmDrawRim(f, d, sub) {
  const { lay, W, H } = km, k = km.cam.k, s = Math.max(1.35 * k, 1.6), named = 6.4 * k >= 38;
  lay.rim.forEach((r, ri) => {
    const [x, y] = kmToS(r.x, r.y);
    if (x < -8 || x > W + 8 || y < -8 || y > H + 8) return;
    const lit = f && (f.rim === ri || (f.hub !== undefined && r.hubs.includes(f.hub))), orbits = sub && r.hubs.includes(sub.hub);
    const m = lit ? 1 : orbits ? 1 - 0.75 * d * (1 - sub.lift) : Math.min(1 - 0.75 * d, sub?.mute ?? 1); // a rim item that orbits the project forward keeps its strength
    const c = r.uncharted ? PAL.muted2 : KM_SRC[r.t.src]?.[0] ?? PAL.muted2, a = (0.35 + 0.65 * kmRecency(r.t.mtime)) * m;
    if (lit) kmGlowAt(c, x, y, s * 4, 0.5);
    kmMark(r.t.src === 'vault' ? 'page' : 'note', x, y, s, c, a);
    km.hits.push({ type: 'rim', i: ri, x, y, r: Math.max(s * 1.8, 5), muted: !!sub && !lit && !orbits });
    if (named || f?.rim === ri) kmLabel(f?.rim === ri ? 0.6 : 7, [{ t: r.t.name, c: PAL.text }], 10, 400, lit || orbits ? m : m * (sub?.label ?? 1), kmBeside(x, y, s + 4), { type: 'rim', i: ri });
  });
}
// The sector hubs, the project hubs and the centre; returns the boxes of their marks, which labels keep clear of (a
// hub's label may touch its own).
function kmDrawHubs(f, d, sub) {
  const { ctx, lay, W, H } = km, k = km.cam.k, homeK = kmHomeCam().k, [cx, cy] = kmToS(0, 0);
  const rel = f?.rim !== undefined ? new Set(lay.rim[f.rim].hubs) : f?.hub !== undefined ? new Set(km.hubLinks[f.hub]?.map(([o]) => o)) : null, keep = [];
  const box = (x, y, r) => keep.push({ x0: x - r, y0: y - r, x1: x + r, y1: y + r });
  const lift = sub?.lift ?? 0;
  // Each sector's own hub, and its name with how many projects and items it holds.
  for (const s of lay.sectors) {
    const [x, y] = kmToS(s.x, s.y), r = kmClamp(8 * k, 7, 14), c = kmHue(s.index), lit = f?.hub !== undefined && lay.hubs[f.hub].sector === s.index;
    const sm = sub && s.index !== sub.sector ? sub.mute : 1; // the project forward's own sector keeps its strength
    kmGlowAt(c, x, y, r * 3.4, 0.7 * sm);
    ctx.fillStyle = kmRgba(c, 0.95 * sm); ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.fill();
    ctx.font = `700 ${Math.max(Math.round(r * 1.05), PAL.min)}px ${PAL.font.ui}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = PAL.onAccent;
    ctx.globalAlpha = sm; ctx.fillText(s.name.charAt(0).toUpperCase(), x, y + 0.5); ctx.globalAlpha = 1;
    km.hits.push({ type: 'sector', i: s.index, x, y, r: r + 4, muted: sm < 1 });
    box(x, y, r + 1);
    const ox = Math.cos(s.amid), oy = Math.sin(s.amid), off = r + 6;
    const anchors = Math.abs(ox) > 0.4 ? [{ x: x + Math.sign(ox) * off, y, align: ox > 0 ? 'left' : 'right', base: 'middle' }]
      : [{ x, y: y + Math.sign(oy) * off, align: 'center', base: oy > 0 ? 'top' : 'bottom' }];
    // The project hubs' marks are kept clear too, so when the whole name fits nowhere it tries again without the item
    // count, then without the project count, and above, below and at the corners of its hub as well.
    const name = { t: s.name.toUpperCase(), c: PAL.ink }, projects = { t: ` ${s.projects}`, c };
    kmLabel(0.4, [name, projects, { t: ` · ${kmItems(s.items)}`, c: kmRgba(c, 0.8) }], 11, 600, sub ? (lit || sm === 1 ? 1 : sm * sub.label) : lit || !f ? 1 : 0.6,
      [...anchors, ...kmBeside(x, y, off), ...aroundSpots(x, y, s.amid, off).slice(3)],
      { type: 'sector', i: s.index }, { alts: [{ parts: [name, projects] }, { parts: [name] }] });
  }
  // Project hubs: sized by how much they hold, brighter the newer their newest document; amber ring: uncommitted changes,
  // at most halfway to the nearest hub so neighbouring rings never touch; white ring: hovered, or selected in the side panel.
  // An MCP server chosen: the hubs that get it stay named, the others dim.
  const users = kp.server ? new Set(mcpUsers(km.mcp, kp.server).rows.map(r => km.byKey.get(r.key))) : null;
  const sel = kpHubIndex(), at = lay.hubs.map(h => { const [x, y] = kmToS(h.x, h.y); return { x, y, r: Math.max(h.r * k, 2.6) }; });
  const ringGap = i => {
    let g = Infinity;
    at.forEach((o, j) => { if (j !== i) g = Math.min(g, Math.hypot(o.x - at[i].x, o.y - at[i].y) - o.r - at[i].r); });
    return kmClamp(g / 2 - 0.9, 0, 3);
  };
  lay.hubs.forEach((h, i) => {
    const { x, y, r } = at[i];
    if (x < -30 || x > W + 30 || y < -30 || y > H + 30) return;
    // The project forward (isSub) and its linked hubs (isLinked) keep their strength while everything else is muted.
    const isF = f?.hub === i, isS = sel === i, isRel = rel?.has(i), isSub = sub?.hub === i, isLinked = !!sub?.rel.has(i);
    const isUser = !!users?.has(i), hover = 1 - 0.7 * d, m0 = isF || isRel ? 1 : isSub || isLinked ? hover + (1 - hover) * lift : Math.min(hover, sub?.mute ?? 1);
    const m = users && !isUser ? Math.min(m0, 0.3) : m0;
    const up = isSub && lift > 0, rr = up ? kmLiftR(r, lift) : r; // the lifted project is larger
    const state = pmapState(kmProject(h.t)), dirty = state === 'dirty', ring = up ? rr + 3.5 : dirty ? rr + ringGap(i) : rr;
    const act = kmRecency(h.newest), c = kmHue(h.sector), col = kmMix(c, PAL.ink, 0.25 * act);
    kmGlowAt(c, x, y, rr * 3.6, (0.25 + 0.6 * act) * m * (isF ? 1.4 : 1));
    if (up) { ctx.shadowColor = kmRgba(PAL.bg, 0.9 * lift); ctx.shadowBlur = 16 * lift; ctx.shadowOffsetY = 4 * lift; } // a shadow under it
    ctx.globalAlpha = (0.45 + 0.55 * act) * m; ctx.fillStyle = col; ctx.beginPath(); ctx.arc(x, y, rr, 0, 2 * Math.PI); ctx.fill();
    ctx.shadowBlur = 0; ctx.shadowOffsetY = 0; // no shadow on the rest
    ctx.globalAlpha = 0.9 * m; ctx.strokeStyle = kmRgba(PAL.ink, 0.35 + 0.4 * act); ctx.lineWidth = 1; ctx.stroke();
    if (up) {
      // Its status ring (git state: clean, uncommitted changes, or no repo), then an outer ring in its sector colour.
      ctx.globalAlpha = 0.95 * lift; ctx.strokeStyle = PMAP_STATE[state][0]; ctx.lineWidth = 1.6;
      ctx.beginPath(); ctx.arc(x, y, ring, 0, 2 * Math.PI); ctx.stroke();
      ctx.strokeStyle = c; ctx.lineWidth = 2.2;
      ctx.beginPath(); ctx.arc(x, y, ring + 5, 0, 2 * Math.PI); ctx.stroke();
    } else if (dirty) {
      ctx.globalAlpha = 0.9 * m; ctx.strokeStyle = PMAP_STATE.dirty[0]; ctx.lineWidth = 1.4;
      ctx.beginPath(); ctx.arc(x, y, ring, 0, 2 * Math.PI); ctx.stroke();
    }
    if (isF || (isS && !up)) { ctx.globalAlpha = 0.8; ctx.strokeStyle = PAL.ink; ctx.lineWidth = 1.3; ctx.beginPath(); ctx.arc(x, y, (up ? ring + 5 : rr) + 6, 0, 2 * Math.PI); ctx.stroke(); }
    ctx.globalAlpha = 1;
    // A muted hub doesn't keep labels off its mark: it has no name of its own then, and the names that matter (the
    // project forward's, its linked projects') would otherwise find no room near the crowded first ring.
    const muted = !!sub && !isSub && !isLinked && !isF && !isRel;
    km.hits.push({ type: 'hub', i, x, y, r: Math.max(rr + 3, 7), muted });
    const e = (up ? ring + 5 : ring) + 1; // the mark, its ring and their line
    if (!muted) keep.push({ x0: x - e, y0: y - e, x1: x + e, y1: y + e, own: `hub${i}` });
    // The top quarter of each sector by size are named at the default zoom; the rest on hover, or once zoomed in. A long
    // name that fits nowhere tries again cut short. While a project is forward, a muted hub has no name.
    if (isF || isS || isRel || isSub || isLinked || isUser || h.labelled || rr >= 9 || k >= homeK * 2.5) {
      const lc = Math.log(1 + h.count) / Math.log(401), name = h.t.name, count = { t: ` ${h.count}`, c };
      const cut = n => ({ t: `${[...name].slice(0, n).join('')}…`, c: PAL.ink }), len = [...name].length;
      const alts = up ? [] : [...len > 12 ? [{ parts: [cut(10), count] }] : [], ...len > 8 ? [{ parts: [cut(6)] }] : []];
      // The project forward's name is never cut: it tries smaller sizes (never under PAL.min), then further out.
      const off = (up ? ring + 5 : ring) + 4;
      const weight = 700;
      if (up) for (const size of new Set([13, 11].map(z => Math.max(z, PAL.min)))) alts.push({ size, font: `${weight} ${size}px ${PAL.font.ui}` });
      // The project forward's spots: round the disc, and centred above or below it, then from its x toward either panel
      // edge (clamped back against it, away from a fan that fills one side). A crowded panel may need the name past the fan.
      const slides = o => [{ x, y: y + o, align: 'center', base: 'top', slide: true }, { x, y: y - o, align: 'center', base: 'bottom', slide: true },
        ...['top', 'bottom'].flatMap(base => ['left', 'right'].map(align => ({ x, y: base === 'top' ? y + o : y - o, align, base, slide: true })))];
      const lifted = up ? [...[off, off * 1.6, off * 2.2].flatMap(o => [...aroundSpots(x, y, h.ang, o), ...slides(o)]), ...[off * 3, off * 4, off * 5].flatMap(slides)] : null;
      const strong = isF || isRel || isSub || isLinked; // the project forward has the largest name on the map
      kmLabel(isSub ? 0.05 : isF ? 0.2 : isS ? 0.3 : isRel || isLinked ? 0.7 : h.labelled ? 2 + h.rank * 0.01 : 5 + (1 - lc), [{ t: name, c: PAL.ink }, count],
        up ? 16 : 10.5, up ? 700 : 600, strong ? 1 : Math.max(m, isS ? 1 : 0) * (sub?.label ?? 1),
        up ? lifted : aroundSpots(x, y, h.ang, off), { type: 'hub', i }, { own: `hub${i}`, alts });
    }
  });
  // MC_ROOT's CLAUDE.md, at the centre.
  const R = kmClamp(20 * k, 14, 34), cm = sub?.mute ?? 1; // muted, with no name, while a project is forward
  kmGlowAt(PAL.accent, cx, cy, R * 3.2, 0.9 * cm);
  ctx.beginPath();
  for (let i = 0; i <= 6; i++) { const t = i * Math.PI / 3 - Math.PI / 2; ctx[i ? 'lineTo' : 'moveTo'](cx + R * Math.cos(t), cy + R * Math.sin(t)); }
  ctx.globalAlpha = cm; ctx.fillStyle = PAL.surface2; ctx.fill(); ctx.strokeStyle = PAL.accent; ctx.lineWidth = 2.2; ctx.stroke(); ctx.globalAlpha = 1;
  km.hits.push({ type: 'centre', x: cx, y: cy, r: R + 4, muted: !!sub });
  box(cx, cy, R + 1);
  kmLabel(0.1, [{ t: 'CLAUDE.md', c: PAL.ink }], 10.5, 600, cm * (sub?.label ?? 1), [{ x: cx, y: cy + R + 5, align: 'center', base: 'top' },
    { x: cx, y: cy - R - 5, align: 'center', base: 'bottom' }, ...kmBeside(cx, cy, R + 6)], { type: 'centre' });
  return keep; // the boxes labels keep clear of
}
// The project forward's documents, opening from it: each moves from where it sat in the ray to its place in the fan as
// the lift comes on (at once under Calm). The newest few have a name beside them and a thin line to the project; the
// rest are dots. Marks keep their shape, status tint and versions. Returns the boxes of the names, which labels keep
// clear of; the documents and their names are hit-tested where they are drawn.
// Where the project forward's document `ii` is drawn: on its way from its place in the ray to its place in the fan.
// Null for one that isn't in the fan (past its dots, or another project's).
function kmFanAt(sub, ii) {
  const fan = kmFan(sub.hub), nd = fan.res.nodes[fan.seq.indexOf(ii)];
  if (!nd || nd.hidden) return null;
  const hub = km.lay.hubs[sub.hub], it = km.lay.items[ii], [hx, hy] = kmToS(hub.x, hub.y), [rx, ry] = kmToS(it.x, it.y);
  return [rx + (hx + nd.x - rx) * sub.lift, ry + (hy + nd.y - ry) * sub.lift];
}
// The fan's name boxes (and "+N more") on screen at full lift, which is where they end up.
function kmFanBoxes(sub) {
  if (!sub) return [];
  const hub = km.lay.hubs[sub.hub], fan = kmFan(sub.hub), [hx, hy] = kmToS(hub.x, hub.y);
  const box = b => ({ x0: hx + b.x0 - LABEL_PAD, y0: hy + b.y0, x1: hx + b.x1 + LABEL_PAD, y1: hy + b.y1 });
  return [...fan.res.nodes.map(n => n.label), fan.res.moreBox].filter(Boolean).map(box);
}
function kmDrawFan(sub) {
  if (!sub) return [];
  const { ctx, lay } = km, hub = lay.hubs[sub.hub], fan = kmFan(sub.hub), L = sub.lift, [hx, hy] = kmToS(hub.x, hub.y);
  const c = kmHue(hub.sector), out = [], h = FAN.H;
  const at = (it, nd) => { const [rx, ry] = kmToS(it.x, it.y); return [rx + (hx + nd.x - rx) * L, ry + (hy + nd.y - ry) * L]; };
  // The thin lines first, under the marks.
  ctx.lineWidth = 0.8; ctx.strokeStyle = kmRgba(c, 0.4 * L); ctx.beginPath();
  fan.seq.forEach((ii, j) => {
    const nd = fan.res.nodes[j];
    if (!nd.named) return;
    const [x, y] = at(lay.items[ii], nd), lb = nd.label;
    ctx.moveTo(hx, hy); ctx.lineTo(x, y);
    if (L > 0.6 && lb) { ctx.lineTo(lb.align === 'left' ? hx + lb.x0 * L - 2 : hx + lb.x1 * L + 2, hy + (lb.y0 + lb.y1) / 2 * L); }
  });
  ctx.stroke();
  fan.seq.forEach((ii, j) => {
    const nd = fan.res.nodes[j];
    if (nd.hidden) return; // past the dots: left where it sat (kmDrawItems)
    const it = lay.items[ii], [x, y] = at(it, nd), v = it.t.versions?.length ?? 1, rec = kmRecency(it.t.mtime);
    const s = (nd.named ? 3.4 : 1.9) * (v > 1 ? 1.25 : 1);
    kmItemMark(it, hub, x, y, s, nd.named ? 0.5 + 0.5 * rec : 0.3 + 0.7 * rec);
    km.hits.push({ type: 'item', i: ii, x, y, r: Math.max(s * 1.6, 5), fan: true });
  });
  // Then the names, once the fan is mostly open: each in its own box, never touching another.
  if (L > 0.6) {
    const a = kmClamp((L - 0.6) / 0.4, 0, 1);
    ctx.font = fan.font; ctx.textAlign = 'left'; ctx.textBaseline = 'middle'; ctx.lineJoin = 'round'; ctx.lineWidth = 3.5; ctx.strokeStyle = kmRgba(PAL.surface2, 0.9);
    const box = b => ({ x0: hx + b.x0 * L - LABEL_PAD, y0: hy + b.y0 * L, x1: hx + b.x1 * L + LABEL_PAD, y1: hy + b.y1 * L });
    fan.seq.forEach((ii, j) => {
      const lb = fan.res.nodes[j].label;
      if (!lb) return;
      const x = hx + lb.x0 * L, y = hy + (lb.y0 + lb.y1) / 2 * L;
      ctx.globalAlpha = a;
      let tx = x;
      for (const p of fan.parts[j]) { ctx.strokeText(p.t, tx, y); ctx.fillStyle = p.c; ctx.fillText(p.t, tx, y); tx += kmTextW(fan.font, p.t); }
      km.hits.push({ type: 'item', i: ii, x, y, x2: tx, r: h / 2 + 1, fan: true });
      out.push(box(lb));
    });
    if (fan.res.moreBox) {
      const mb = fan.res.moreBox, x = hx + mb.x0 * L, y = hy + (mb.y0 + mb.y1) / 2 * L;
      ctx.globalAlpha = a; ctx.strokeText(fan.moreText, x, y); ctx.fillStyle = PAL.muted2; ctx.fillText(fan.moreText, x, y);
      out.push(box(mb));
    }
    ctx.globalAlpha = 1;
  }
  return out;
}
// The rings' names and the uncharted arc's; muted while a project is forward. A ring's name sits at the top of its ring,
// or at the bottom when the fan's names (`avoid`) or the uncharted arc's name (placed first: it has one spot) are there.
function kmDrawTags(sub, avoid) {
  const { lay } = km, k = km.cam.k, [cx, cy] = kmToS(0, 0), q = sub?.mute ?? 1;
  const tags = [];
  if (lay.uncharted) {
    const u = lay.uncharted, R = u.R + u.lanes * 6.4 + 10, [x, y] = kmToS(Math.cos(u.mid) * R, Math.sin(u.mid) * R);
    tags.push({ text: `UNCHARTED · ${u.n}`, color: PAL.muted2, alpha: 0.9, spots: [{ x, y }] });
  }
  const ring = (text, r, color) => tags.push({ text, color, alpha: 1, spots: [{ x: cx, y: cy - r }, { x: cx, y: cy + r }] });
  ring('PROJECTS', (lay.rings.hub - 12) * k, PAL.accent);
  ring('DOCUMENTS', lay.rings.doc * k, PAL.muted2);
  ring('VAULT & NOTES', (lay.rings.rim - 6) * k, KM_SRC.vault[0]);
  if (km.mcp?.servers?.length) ring('MCP ORBIT', kmOrbitR() * k, PAL.accent);
  const sized = tags.map(t => ({ ...t, ...kmTagSize(t.text) }));
  const out = [];
  for (const t of placeTags(sized, avoid, { width: km.W, height: km.H })) {
    if (!t) continue;
    kmTagDraw(t.text, t.font, t.w, t.h, t.x, t.y, t.color, t.alpha * q);
    out.push(t.box);
  }
  return out;
}
// The MCP orbit: every server any project sees as a small diamond round a ring past the frame (faint), and, for the
// project forward, a line from its hub to each of its servers there (solid green on, dashed red off, dashed amber not
// approved) and the same servers as diamonds round its hub. Nothing is drawn for a hub that isn't forward. A hover names a
// diamond; a click on one round the hub (`sat`) switches that server for the project, one on the orbit chooses that server (kp.server): lines to the hubs that list it.
const KM_MCP_SRC = { managed: 'cat4', global: 'accent', local: 'working', mcpjson: 'working', plugin: 'cat3', cloud: 'cat2' }, KM_MCP_STATE = { on: 'ok', off: 'danger', pending: 'working' };
function kmDiamond(x, y, s, color, alpha, hollow) {
  if (!hollow) { kmMark('diamond', x, y, s, color, alpha); return; }
  const ctx = km.ctx;
  ctx.globalAlpha = kmClamp(alpha, 0, 1); ctx.strokeStyle = color; ctx.lineWidth = 1.4;
  ctx.beginPath(); ctx.moveTo(x, y - s * 1.25); ctx.lineTo(x + s * 1.25, y); ctx.lineTo(x, y + s * 1.25); ctx.lineTo(x - s * 1.25, y); ctx.closePath(); ctx.stroke();
  ctx.globalAlpha = 1;
}
// The chosen orbit server's spot, as a box the rings' names keep off: MCP ORBIT moves to the bottom rather than cover its name.
function kmChosenBox() {
  const list = km.mcp?.servers, i = kp.server ? list?.findIndex(s => s.id === kp.server) ?? -1 : -1;
  if (i < 0) return [];
  const [cx, cy] = kmToS(0, 0), R = kmOrbitR() * km.cam.k, a = -Math.PI / 2 + 2 * Math.PI * i / list.length;
  const x = cx + Math.cos(a) * R, y = cy + Math.sin(a) * R;
  return [{ x0: x - 12, y0: y - 12, x1: x + 12, y1: y + 12 }];
}
function kmDrawMcp(sub) {
  const list = km.mcp?.servers, n = list?.length;
  if (!n) return;
  const { ctx, lay, W, H } = km, k = km.cam.k, [cx, cy] = kmToS(0, 0), R = kmOrbitR() * k, L = sub?.lift ?? 0;
  ctx.lineWidth = 1; ctx.strokeStyle = kmRgba(PAL.accent, 0.14); ctx.setLineDash([3, 6]);
  ctx.beginPath(); ctx.arc(cx, cy, R, 0, 2 * Math.PI); ctx.stroke(); ctx.setLineDash([]);
  const hub = sub ? lay.hubs[sub.hub] : null, mine = new Map((hub ? km.mcp.projects[hub.key]?.servers ?? [] : []).map(s => [s.id, s]));
  const [hx, hy] = hub ? kmToS(hub.x, hub.y) : [0, 0];
  const picked = kp.server, pickedUsers = picked ? mcpUsers(km.mcp, picked).rows : [];
  list.forEach((s, i) => {
    const a = -Math.PI / 2 + 2 * Math.PI * i / n, x = cx + Math.cos(a) * R, y = cy + Math.sin(a) * R, own = mine.get(s.id);
    const col = PAL[KM_MCP_SRC[s.source]] ?? PAL.muted2, chosen = s.id === picked;
    if (chosen) {
      // Chosen: a line to each project that lists it, solid when on, dashed when off or not approved (drawn even when the
      // diamond is off screen, zoomed in, as the hubs it reaches may not be).
      for (const u of pickedUsers) {
        const hi = km.byKey.get(u.key), uh = hi !== undefined && lay.hubs[hi];
        if (!uh) continue;
        const [ux, uy] = kmToS(uh.x, uh.y);
        ctx.save(); ctx.lineWidth = 1.2; ctx.globalAlpha = 0.6; ctx.strokeStyle = PAL[KM_MCP_STATE[u.state]] ?? PAL.muted2;
        if (u.state !== 'on') ctx.setLineDash([4, 4]);
        ctx.beginPath(); ctx.moveTo(x, y); ctx.lineTo(ux, uy); ctx.stroke(); ctx.restore();
      }
    }
    if (x < -30 || x > W + 30 || y < -30 || y > H + 30) return;
    if (own) {
      const sc = PAL[KM_MCP_STATE[own.state]] ?? PAL.muted2;
      ctx.save(); ctx.lineWidth = 1.2; ctx.strokeStyle = kmRgba(sc, 0.6 * L);
      if (own.state !== 'on') ctx.setLineDash([4, 4]);
      ctx.beginPath(); ctx.moveTo(hx, hy); ctx.lineTo(x, y); ctx.stroke(); ctx.restore();
    }
    kmDiamond(x, y, 3, col, own || chosen ? 1 : 0.35, own?.state === 'off');
    km.hits.push({ type: 'mcp', i: s.id, id: s.id, x, y, r: 6 });
    if (own || chosen) {
      const cos = Math.cos(a), sin = Math.sin(a), off = 10;
      kmLabel(0.35, [{ t: s.name, c: col }], 11, 500, chosen ? 1 : L * 0.9, [{ x: x + cos * off, y: y + sin * off, align: cos >= 0 ? 'left' : 'right', base: 'middle' }, ...kmBeside(x, y, off)], null);
    }
  });
  if (!hub || !mine.size) return;
  const mark = [...mine.values()], r = kmLiftR(Math.max(hub.r * k, 2.6), L) + 3.5 + 5 + 9;
  mark.forEach((s, i) => {
    const a = -Math.PI / 2 + 2 * Math.PI * i / mark.length, x = hx + Math.cos(a) * r, y = hy + Math.sin(a) * r, c = PAL[KM_MCP_STATE[s.state]] ?? PAL.muted2;
    kmDiamond(x, y, 3.2, c, L, s.state !== 'on');
    km.hits.push({ type: 'mcp', sat: true, i: `sat:${s.id}`, id: s.id, x, y, r: 6 });
  });
}
// A pulse where a search hit or a recent project landed: on a document's hit, where the document is in its project's
// fan once that project is forward.
function kmDrawFlash(sub) {
  const fl = km.flash;
  if (!fl) return;
  const t = (performance.now() - fl.t0) / 2600;
  if (t >= 1) { km.flash = null; return; }
  if (t < 0) return;
  const [x, y] = (sub && fl.item !== undefined && kmFanAt(sub, fl.item)) || kmToS(fl.x, fl.y);
  const ctx = km.ctx, r = 8 + (motionStill() ? 4 : 18 * ((t * 3) % 1));
  ctx.strokeStyle = kmRgba(PAL.flash, (1 - t) * 0.9); ctx.lineWidth = 2;
  ctx.beginPath(); ctx.arc(x, y, r, 0, 2 * Math.PI); ctx.stroke();
  ctx.beginPath(); ctx.arc(x, y, 6, 0, 2 * Math.PI); ctx.stroke();
}

// What's under a point, as last drawn: the nearest mark whose hit area holds it (hubs' areas overlap at the default
// zoom), else the topmost label there (labels count for what they name). Labels keep clear of each other and of the
// hubs' marks, but not of the documents' and the rim's, so a mark under a neighbour's label keeps its own hover and
// clicks. Over the project forward's fan (on one of its documents, or in the box of a name or of "+N more"), what's
// muted under it doesn't count: the fan is drawn over it.
function kmHitAt(px, py) {
  const over = km.fanBoxes.some(b => px >= b.x0 && px <= b.x1 && py >= b.y0 && py <= b.y1)
    || km.hits.some(h => h.fan && h.x2 === undefined && Math.hypot(px - h.x, py - h.y) <= h.r);
  let mark = null, best = Infinity, label = null;
  for (let i = km.hits.length - 1; i >= 0; i--) {
    const h = km.hits[i];
    if (over && h.muted) continue;
    if (h.x2 === undefined) {
      const dd = Math.hypot(px - h.x, py - h.y);
      if (dd <= h.r && dd < best) { mark = h; best = dd; }
    } else if (!label) {
      const t = kmClamp((px - h.x) / (h.x2 - h.x || 1), 0, 1);
      if (Math.hypot(px - (h.x + (h.x2 - h.x) * t), py - h.y) <= h.r) label = h;
    }
  }
  return mark ?? label;
}
const kmAge = ms => (ms ? ago(ms).replace(' ago', '') + ' old' : 'no files');
// A hub's linked projects in its tooltip, heaviest first: each one's name, "link", and the linking file.
function kmLinkRowsHtml(i, row) {
  const links = km.hubLinks[i];
  if (!links.length) return '';
  // The count is every linked project, not just the KM_LINKS drawn, so it agrees with the "N linked" above it.
  const key = km.lay.hubs[i].key, total = km.links.get(key)?.size ?? links.length;
  const why = linkReasons(km.tree, key), shown = links.slice(0, 5).map(([o]) => km.lay.hubs[o]);
  return shown.map(o => row(o.t.name, 'link', KM_HOW.link) + `<div class="km-why">${esc(linkWhy(why.get(o.key), o.t.name))}</div>`).join('')
    + (total > 5 ? `<div class="m">and ${total - 5} more linked</div>` : '');
}
// The tooltip: names are set as escaped text, never as HTML.
function kmTipHtml(h) {
  const { lay } = km, row = (a, b, c) => `<div class="km-orb"><span>${esc(a)}</span><span style="color:${c}">${esc(b)}</span></div>`;
  if (h.type === 'centre') return `<b>CLAUDE.md</b><div class="m">${esc(km.root)}</div><div>${km.tree?.file ? 'The workspace instructions above every project. Click to open.' : 'Not in the index: missing, a link, or MC_EXCLUDE matches it.'}</div>`;
  if (h.type === 'sector') { const s = lay.sectors[h.i]; return `<b>${esc(s.name)}</b><div class="m">${s.projects} projects · ${kmItems(s.items)}</div><div>Click to fly into it.</div>`; }
  if (h.type === 'hub') {
    const hub = lay.hubs[h.i], p = kmProject(hub.t), st = pmapState(p);
    const groups = (hub.t.children ?? []).map(g => `${g.group} ${g.more ? '400+' : g.count}`).join(' · ');
    return `<b>${esc(hub.t.name)}</b><div class="m">${esc(hub.t.category)} · ${kmItems(hub.count)} · newest ${esc(kmAge(hub.newest))}</div><div class="m">${esc(groups)}</div>`
      + `<div class="m"><span style="color:${PMAP_STATE[st][0]}">${PMAP_STATE[st][1]}${p.dirty ? ` (${p.dirty} files)` : ''}</span> · ${km.hubRim[h.i].length} on the rim`
      + `${km.hubLinks[h.i].length ? ` · ${km.links.get(hub.key).size} linked` : ''}</div>` + kmLinkRowsHtml(h.i, row);
  }
  if (h.type === 'item') {
    const it = lay.items[h.i], t = it.t, hub = lay.hubs[it.hub];
    return `<b>${esc(t.name)}</b><div class="m">${esc(hub.t.name)} · ${esc(KM_GROUP[it.group] ?? it.group)}</div>`
      + `<div class="m">${esc(kmAge(t.mtime))}${t.versions?.length > 1 ? ` · ${t.versions.length} versions` : ''}${t.status ? ` · ${esc(t.status)}` : ''}${t.draft ? ' · draft' : ''}</div>`;
  }
  if (h.type === 'mcp') {
    const s = km.mcp?.servers.find(x => x.id === h.id), sub = kmSubject(), mine = sub && km.mcp.projects[lay.hubs[sub.hub].key]?.servers.find(x => x.id === h.id);
    if (!s) return '';
    return `<b>${esc(s.name)}</b><div class="m">MCP server · ${esc(MCP_SOURCES.find(([id]) => id === s.source)?.[1] ?? s.source)}</div>`
      + (h.sat ? '' : `<div class="m">${esc(mcpCountsText(mcpUsers(km.mcp, h.id)))}</div>`)
      + (mine ? `<div class="m">${esc(lay.hubs[sub.hub].t.name)}: ${mine.state === 'pending' ? 'not approved' : esc(mine.state)}${h.sat ? (mine.state === 'pending' ? ' · approve it in the side panel' : ' · click to switch') : ''}</div>` : '');
  }
  const r = lay.rim[h.i], t = r.t, head = `<b>${esc(t.name)}</b><div class="m">${esc(KM_SRC[t.src]?.[1] ?? t.src)} · ${esc(t.topic)} · ${esc(kmAge(t.mtime))}</div>`;
  if (r.uncharted) return `${head}<div>Orbits no project: nothing names it or links to it.</div>`;
  const os = t.orbits ?? [], clip = s => (s && s.length > 90 ? `${s.slice(0, 89)}…` : s ?? '');
  return head + os.slice(0, 8).map(o => row(o.name, o.how, KM_HOW[o.how] ?? PAL.muted2) + (o.why ? `<div class="km-why">${esc(clip(o.why))}</div>` : '')).join('')
    + (os.length > 8 ? `<div class="m">and ${os.length - 8} more</div>` : '');
}
function kmSetHover(h) {
  const key = h ? `${h.type}:${h.i ?? ''}` : '', was = km.hover ? `${km.hover.type}:${km.hover.i ?? ''}` : '', tip = $('#km-tip');
  km.hover = h;
  km.canvas.style.cursor = h ? 'pointer' : km.ptr.drag ? 'grabbing' : 'grab';
  if (!h) { tip.hidden = true; if (was) kmRequest(); return; }
  if (key !== was) { tip.innerHTML = kmTipHtml(h); kmRequest(); }
  tip.hidden = false;
  const tw = tip.offsetWidth, th = tip.offsetHeight;
  let x = km.ptr.x + 16, y = km.ptr.y + 18;
  if (x + tw > km.W - 6) x = km.ptr.x - tw - 14;
  if (y + th > km.H - 6) y = km.ptr.y - th - 14;
  tip.style.transform = `translate(${Math.max(6, x)}px, ${Math.max(6, y)}px)`;
}

// A click: a sector flies into itself, and everything else shows in the side panel, the map staying where it is. A hub
// selects its project; a document selects its project and opens it there; a rim item opens in the Orbiting section of
// the selected project when it orbits that one, else of the first project it orbits. The centre (MC_ROOT's CLAUDE.md)
// and a rim item that orbits nothing show on their own.
function kmClick(h) {
  if (!h) return;
  if (h.type === 'mcp' && !h.sat) { if (kp.server === h.id) kpServerBack(); else kpServerSelect(h.id); return; } // an orbit server: choose it, again puts the map back
  const { lay } = km;
  if (h.type === 'mcp') kmSwitchSat(h);
  else if (h.type === 'centre') {
    if (!km.tree?.file) { toast(`No CLAUDE.md at ${km.root} in the index (missing, a link, or MC_EXCLUDE matches it)`, true); return; }
    kpShowFile(km.tree.file, 'CLAUDE.md', km.root);
  } else if (h.type === 'sector') {
    // Frame the whole sector, from its own hub to the rim.
    const b = sectorBounds(lay, h.i), k = Math.min(km.W / (b.x1 - b.x0), km.H / (b.y1 - b.y0)) / 1.1;
    kmFly({ x: (b.x0 + b.x1) / 2, y: (b.y0 + b.y1) / 2, k: kmClamp(k, kmHomeCam().k, kmLimits()[1]) });
  } else if (h.type === 'hub') { if (kp.sel === lay.hubs[h.i].id) kpClear(); else kpSelect(lay.hubs[h.i].id); } // again: back to normal
  else if (h.type === 'item') { const it = lay.items[h.i]; kpSelect(lay.hubs[it.hub].id, { group: it.group, item: it.id }); }
  else if (h.type === 'rim') {
    const r = lay.rim[h.i];
    if (r.uncharted) { kpShowFile(r.file, r.t.name, `uncharted · ${r.t.topic}`); return; }
    const cur = kpHubIndex(), hub = lay.hubs[r.hubs.includes(cur) ? cur : r.hubs[0]], node = hub.t.belt?.find(b => b.file === r.file);
    kpSelect(hub.id, { ...(node ? { group: 'belt', item: node.id } : {}), room: false }); // the map stays where it is
  }
}

function kmResize() {
  const el = $('#kmap'), W = el.clientWidth, H = el.clientHeight, dpr = Math.min(devicePixelRatio || 1, 2);
  if (!W || !H) return;
  Object.assign(km, { W, H, dpr });
  km.canvas.width = Math.round(W * dpr); km.canvas.height = Math.round(H * dpr);
  if (km.home) { km.cam = kmHomeCam(); km.anim = null; }
  km.tested = null; // the map moved on the screen
  kmRequest();
}
// The legend's marks and words, drawn again with the colours when the theme changes.
function kmLegend() {
  // Each mark and its word; in a narrow panel only the marks show (style.css), the word still in each one's tooltip and
  // still read out. A mark's own tooltip hides the legend's, so each one carries the legend's note too.
  const legendNote = 'A hub is brighter the newer its newest document, and a fainter mark is an older document. Hover a rim item for how it was matched to each project: mention, link or Haiku.';
  $('#km-legend').innerHTML = [['●', 'doc'], ['◆', 'decision'], ['■', 'comms'], ['▲', 'memory'], ['○', 'output'], ['▮', 'vault', KM_SRC.vault[0]],
    ['◎', 'note', KM_SRC.memory[0]], ['◯', 'uncommitted', PMAP_STATE.dirty[0]]]
    .map(([g, l, c]) => `<span title="${l}\n\n${legendNote}"${c ? ` style="color:${c}"` : ''}>${g}<em> ${l}</em></span>`).join('');
  $('#km-legend').title = legendNote;
}
function kmInit() {
  const el = $('#kmap'), canvas = document.createElement('canvas');
  canvas.className = 'km-canvas';
  el.prepend(canvas);
  km.canvas = canvas; km.ctx = canvas.getContext('2d');
  km.hex = kmHexPattern();
  new ResizeObserver(kmResize).observe(el);
  const local = e => { const b = canvas.getBoundingClientRect(); return [e.clientX - b.left, e.clientY - b.top]; };
  canvas.addEventListener('pointerdown', e => {
    if (e.button !== 0) return;
    const [x, y] = local(e);
    Object.assign(km.ptr, { down: true, drag: false, sx: x, sy: y, lx: x, ly: y, x, y });
    try { canvas.setPointerCapture(e.pointerId); } catch { /* not capturable */ }
  });
  canvas.addEventListener('pointermove', e => {
    const [x, y] = local(e), p = km.ptr;
    Object.assign(p, { x, y, in: true });
    if (!p.down) { kmSetHover(kmHitAt(x, y)); return; }
    if (!p.drag && Math.hypot(x - p.sx, y - p.sy) > 5) { p.drag = true; km.anim = null; kmSetHover(null); }
    if (p.drag) {
      km.cam = { ...km.cam, x: km.cam.x - (x - p.lx) / km.cam.k, y: km.cam.y - (y - p.ly) / km.cam.k };
      km.home = false;
      kmRequest();
    }
    p.lx = x; p.ly = y;
  });
  canvas.addEventListener('pointerup', () => { km.dragged = km.ptr.drag; km.ptr.down = false; km.ptr.drag = false; });
  canvas.addEventListener('pointercancel', () => { km.ptr.down = false; km.ptr.drag = false; });
  canvas.addEventListener('pointerleave', () => { km.ptr.in = false; if (!km.ptr.down) kmSetHover(null); });
  // On click, not pointerup: the board's click handler would otherwise close the drawer this click just filled.
  canvas.addEventListener('click', e => {
    // A drag ends in a click too: it's not one, so it doesn't reach the board's handler that closes the drawer.
    if (km.dragged) { km.dragged = false; e.stopPropagation(); return; }
    const [x, y] = local(e);
    kmClick(kmHitAt(x, y));
  });
  canvas.addEventListener('wheel', e => {
    e.preventDefault();
    const [x, y] = local(e), dy = e.deltaMode === 1 ? e.deltaY * 16 : e.deltaY, [kmin, kmax] = kmLimits();
    const k = kmClamp(km.cam.k * Math.exp(-dy * 0.0015), kmin, kmax), [wx, wy] = kmToW(x, y);
    km.anim = null;
    km.cam = { x: wx - (x - km.W / 2) / k, y: wy - (y - km.H / 2) / k, k };
    km.home = false;
    kmRequest();
  }, { passive: false });
  // Esc steps back when the Knowledge panel was the last thing clicked (or a search hit flew the map): the open preview,
  // then the selection, then one fly at a time to the whole map. With the drawer open, the drawer's own Esc goes first;
  // in the search box, its own Esc clears the box first. Focus moving out of the panel (a Tab to another panel's input,
  // a dialog) disarms it, as a click elsewhere does.
  addEventListener('pointerdown', e => { km.active = !!e.target.closest?.('[data-panel="knowledge"]'); }, true);
  addEventListener('focusin', e => { if (!e.target.closest?.('[data-panel="knowledge"]')) km.active = false; }, true);
  // Esc and Ctrl K inside an HTML preview's frame never reach this page: the frame says so with PREVIEW_ESC or
  // PREVIEW_CMDK (viewer.mjs). Only those exact messages from the open preview's own frame count. Ctrl K focuses the
  // command bar, as on the page, but only while focus is in that frame: the file's own scripts run there too, and could
  // otherwise post it on a timer and pull focus away from whatever is being typed. Esc closes the preview, with focus
  // back on its row so the next Esc goes on to the selection. An open drawer still goes first: that Esc closes it instead.
  addEventListener('message', e => {
    const frame = kp.pv && kpRow(kp.pv)?.querySelector('.kp-pv iframe');
    if (!frame || e.source !== frame.contentWindow) return;
    if (e.data === PREVIEW_CMDK) { if (document.activeElement === frame) cmdOpen(); return; } // Ctrl K inside the frame
    if (e.data !== PREVIEW_ESC) return;
    if ($('#drawer')?.classList.contains('open')) { closeDrawer(); return; }
    const btn = kpRow(kp.pv).querySelector('.kp-row');
    kpClosePreview();
    km.active = true;
    btn?.focus();
  });
  addEventListener('keydown', e => {
    if (e.key !== 'Escape' || !km.active || !isOpen('knowledge') || (document.activeElement === kmSearch && kmSearch.value) || mcpCardOpen()) return;
    if ($('#drawer')?.classList.contains('open')) return;
    if (!kpBack()) kmBack();
  }, true);
  $('#km-home').onclick = () => { if (kp.sel || kp.server) kpClear(); kmGoHome(); }; // the whole map, with nothing forward
  kmLegend();
  // Label widths measured before the web font arrived are the fallback font's: measure again once it has.
  const remeasure = () => { km.widths.clear(); km.fan = null; kmRequest(); };
  document.fonts?.ready.then(remeasure);
  document.fonts?.addEventListener?.('loadingdone', remeasure);
  kmResize();
}

async function kmLoad(refresh) {
  const [d, m] = await Promise.all([api(`/api/knowledge${refresh ? '?refresh=1' : ''}`), api('/api/mcp')]);
  if (!d?.tree) return; // server unreachable (stopping or restarting): keep what's shown
  km.root = d.root;
  $('#km-count').textContent = `${d.tree.count} project${d.tree.count === 1 ? '' : 's'} in ${d.root}`;
  if (!km.canvas) kmInit();
  // Recently opened keeps only projects still on the map: one removed, or that MC_EXCLUDE now matches, drops out.
  const live = liveRecents(pmapRecent, d.tree), pruned = live.length !== pmapRecent.length || live.some((r, i) => r !== pmapRecent[i]);
  if (pruned) pmapSaveRecent(live);
  const mcpText = m?.projects ? JSON.stringify(m) : '', mcpNew = mcpText && mcpText !== km.mcpJson; // kept as it was when the read failed
  if (mcpNew) { km.mcp = m; km.mcpJson = mcpText; }
  const shape = JSON.stringify(d.tree);
  if (shape !== km.shape) {
    // A rescan keeps the camera; only the whole map refits.
    // The hits name the old layout's entries until the next frame: none until then.
    Object.assign(km, { shape, tree: d.tree, lay: radialLayout(d.tree), hover: null, tested: null, hits: [] });
    kmIndex();
    $('#km-tip').hidden = true;
    if (km.home) km.cam = kmHomeCam();
    kmRequest();
    kpRelayout();
  } else if (pruned && !kp.sel && !kp.file && !kp.server) kpRender();
  if (mcpNew) { if (km.home && km.lay) km.cam = kmHomeCam(); kmRequest(); if (kp.server && !km.mcp?.servers?.some(x => x.id === kp.server)) kpServerBack(); else kpMcpRefresh(); }
}
// Switch one server or plugin of one project (a key of /api/mcp): the answer is that project's fresh inventory, drawn in place
// (the map and the panel's groups); a refusal says why. True when it switched.
let kmSwitching = false;
async function kmMcpSwitch(key, kind, id, on) {
  if (kmSwitching) return false;
  kmSwitching = true;
  try {
    const r = await mcpSwitch(key, kind, id, on);
    if (!r.ok) { toast(r.reason, true, 6000); return false; }
    if (km.mcp?.projects) { km.mcp.projects[key] = r.project; km.mcpJson = JSON.stringify(km.mcp); }
    kmRequest(); kpMcpRefresh();
    return true;
  } finally { kmSwitching = false; }
}
// A switch button in the panel; the new button gets the focus the old one had.
async function kpSwitch(b, key) {
  const s = mcpSwitchOf(b);
  if (!s) return;
  b.disabled = true;
  const done = await kmMcpSwitch(key, s.kind, s.id, s.on);
  if (!done) { if (b.isConnected) b.disabled = false; return; }
  const row = kp.server ? `[data-project="${CSS.escape(key)}"]` : '';
  kpBody.querySelector(`${row}[data-${s.kind}="${CSS.escape(s.id)}"] [data-sw]`)?.focus();
}
// A click on a diamond round the hub: the other state of that server for that project. A not-approved .mcp.json server is not
// approved from here: the toast says what approving does and points at the panel row's switch.
function kmSwitchSat(h) {
  const sub = kmSubject(), hub = sub && km.lay.hubs[sub.hub], inv = hub && km.mcp?.projects[hub.key], row = inv?.servers.find(x => x.id === h.id);
  if (!row) return;
  const why = mcpSatWhyNot(row, inv.recorded, inv.trusted !== false);
  if (why) { toast(why, true, 8000); return; }
  kmMcpSwitch(hub.key, 'server', row.id, row.state !== 'on');
}
// The MCP groups drawn again in place, so the panel's scroll and open sections stay.
function kpMcpRefresh() {
  if (kp.server) { const top = kpBody.scrollTop; kpRender(); kpBody.scrollTop = top; return; }
  const secs = kpBody.querySelector('.kp-secs');
  if (!secs || !km.lay?.hubs[kpHubIndex()]) return;
  for (const el of secs.querySelectorAll('[data-mcpg]')) el.remove();
  secs.insertAdjacentHTML('beforeend', kpMcpHtml(kpCtx()));
}
// The read in flight, shared: a project chosen in the command bar waits on the panel's own load, not a second one.
let kmLoading = null;
const kmLoadShared = () => (kmLoading ??= kmLoad().finally(() => { kmLoading = null; }));
const kmTick = single(kmLoadShared);
$('#km-refresh').onclick = () => kmLoad(true);
paced(() => (isOpen('knowledge') ? kmTick() : undefined), 60000, 0); // only drawn: stops while hidden

// Search, at the top of the side panel: names, and the text inside Markdown, HTML and VTT files (/api/knowledge/search,
// lib/search.mjs). The hits drop down over the panel, name matches and text matches in sections of their own; Enter
// goes to the first, a click to that one. The map flies there and the panel selects the project: a document also
// opens there (the version that matched), and a group opens its section. Esc clears. Names and snippets are set as
// text nodes, never as HTML.
const kmSearch = $('#km-search'), kmResults = $('#km-results');
let kmFound = null, kmFoundFor = null, kmAsked = 0, kmTyping = 0;
async function kmFind(q) {
  const n = ++kmAsked;
  const r = await api(`/api/knowledge/search?q=${encodeURIComponent(q)}`);
  if (n !== kmAsked || !r) return null; // a later search has answered, or the server didn't
  kmFound = r; kmFoundFor = q; kmFold = null;
  if (document.activeElement === kmSearch) kmShowResults(); // not over the map once the user has clicked away
  return r;
}
const kmMarked = ({ pre, hit, post }, cls) => {
  const s = document.createElement('span'), m = document.createElement('mark');
  if (cls) s.className = cls;
  m.textContent = hit;
  s.append(pre, m, post);
  return s;
};
// Groups that share a label come as one hit with a count (lib/search.mjs). Picking it lists its projects in place of the
// results (`kmFold`), each going to that project's group; "All results" goes back. Focus stays in the box, so Esc there
// clears the box as before.
let kmFold = null;
function kmShowResults() {
  const { hits, more, moreText } = kmFound, line = (cls, text) => { const el = document.createElement('div'); el.className = cls; el.textContent = text; return el; };
  const button = (h, go = () => kmGoHit(h)) => {
    const b = document.createElement('button'), name = document.createElement('b'), where = document.createElement('span');
    name.append(h.where === 'name' ? kmMarked(h.snippet) : h.name, ...(h.count ? [` · ${h.count} projects`] : []));
    where.className = 'km-where';
    where.textContent = h.count ? 'Pick to list them' : [h.kind === 'proj' ? h.category : h.project, h.group, h.version].filter(Boolean).join(' · ');
    b.append(name, where);
    if (h.where === 'body') b.append(kmMarked(h.snippet, 'km-snip'));
    b.onclick = h.count ? () => kmOpenFold(h) : go;
    return b;
  };
  if (kmFold) {
    const back = document.createElement('button');
    back.className = 'km-back';
    back.textContent = '‹ All results';
    back.onclick = () => kmOpenFold(null);
    kmResults.replaceChildren(line('km-sec', `${kmFold.name} · ${kmFold.count} projects`), back,
      ...kmFold.projects.map(p => button({ name: p.project, project: p.category }, () => kmGoHit(p))));
  } else {
    const section = (title, list, cut) => (list.length ? [line('km-sec', title), ...list.map(h => button(h)),
      ...(cut ? [line('km-foot', `First ${list.length} shown; type more to narrow`)] : [])] : []);
    kmResults.replaceChildren(...section('Names', hits.filter(h => h.where === 'name'), more),
      ...section('In the text', hits.filter(h => h.where === 'body'), moreText), ...(hits.length ? [] : [line('km-foot', 'No matches')]));
  }
  kmResults.scrollTop = 0;
  kmResults.hidden = false;
}
function kmOpenFold(h) { kmFold = h; kmShowResults(); kmSearch.focus(); }
function kmClearSearch() { clearTimeout(kmTyping); kmAsked++; kmFold = null; kmResults.hidden = true; }
// Fly the map to a hit and select its project in the side panel: a document (opened there, the version that matched),
// a group (its project's ray; its section opened), or a project.
async function kmGoHit(h) {
  if (!km.byId.has(h.id)) await kmLoad(); // the index was rebuilt since this page read it
  const at = km.byId.get(h.id);
  if (!at) { kmSearch.focus(); kmFind(kmSearch.value); return; } // gone since this list was made: list what's there now
  kmResults.hidden = true;
  const { hubs, items } = km.lay, homeK = kmHomeCam().k;
  if (at.item !== undefined) {
    const it = items[at.item], hub = hubs[it.hub];
    kmFlyTo(hub.x, hub.y, homeK * 3); // its project: the document itself opens out in the project's fan
    km.flash.item = at.item; // and the pulse marks it there (kmDrawFlash)
    kpSelect(hubs[it.hub].id, { group: it.group, item: it.id, file: h.file });
  } else if (at.group !== undefined) {
    const hub = hubs[at.hub];
    kmFlyTo(hub.x, hub.y, homeK * 3);
    kpSelect(hub.id, { group: at.group });
  } else {
    const hub = hubs[at.hub];
    kmFlyTo(hub.x, hub.y, homeK * 3);
    kpSelect(hub.id);
  }
}
kmSearch.oninput = () => {
  kmClearSearch();
  const q = kmSearch.value;
  if (q.trim().length >= 2) kmTyping = setTimeout(() => kmFind(q), 150);
};
kmSearch.onkeydown = async e => {
  // Esc clears the box; only an Esc in an empty box goes on to close the drawer (it may hold the hit just opened).
  // An Esc in an empty box also lets go of it, so the idle Map hides the box again (style.css keeps it while focused).
  if (e.key === 'Escape') { if (kmSearch.value) e.stopPropagation(); else kmSearch.blur(); kmSearch.value = ''; kmClearSearch(); return; }
  if (e.key !== 'Enter' || kmSearch.value.trim().length < 2) return;
  clearTimeout(kmTyping);
  if (kmFold && kmFoundFor === kmSearch.value) { kmGoHit(kmFold.projects[0]); return; } // the folded list: its first project
  const r = kmFoundFor === kmSearch.value ? kmFound : await kmFind(kmSearch.value);
  if (r?.hits[0]) (r.hits[0].count ? kmOpenFold : kmGoHit)(r.hits[0]);
};
kmSearch.onfocus = () => { if (kmFound && kmFoundFor === kmSearch.value) kmShowResults(); };
// A click anywhere else closes the list (the box keeps its text; focusing it shows the list again). It listens in the
// capture phase, so nothing under the click can stop it first.
addEventListener('mousedown', e => { if (!kmResults.hidden && !e.target.closest('#km-results, #km-search')) kmResults.hidden = true; }, true);

/* ---------- Knowledge: the side panel ---------- */
// Beside the map (a bottom sheet when the Knowledge panel is narrow; style.css), never over it. Empty, it says how to
// use the map and sums up the sectors and the projects recently opened from it. A selected project shows what it is,
// its git state and buttons that open it in herdr, Git Bash or VS Code, the projects it shares the most belt items with,
// and what it holds: its four groups and its belt (Orbiting), newest first, 25 at a time. A row opens its file inline
// (viewer.mjs). Every name, title, topic and why is set escaped: vault pages and memory notes are untrusted text.
const kpBody = $('#kp-body');
// What's selected: a project (`sel`, its tree id) or one file on its own (`file`: the centre, or a rim item that orbits
// nothing). Then the selected project's open sections, how many rows each shows, its lists, the open preview, and
// whether its related projects are all shown (`relAll`; else the top KP_RELATED).
// `server`: an MCP server chosen on the orbit (its id); `was` holds what was selected before, for Esc or a second click.
const kp = { sel: null, file: null, open: new Set(), shown: new Map(), lists: new Map(), pv: null, relAll: false, server: null, was: null };
const kpHubIndex = () => (kp.sel ? km.byId.get(kp.sel)?.hub : undefined);
// What the shared renderers (project-panel.mjs) draw from, built each time so the colours are the theme's now.
const kpCtx = () => ({ lay: km.lay, tree: km.tree, byKey: km.byKey, shares: km.shares, links: km.links, hubRim: km.hubRim, kp, project: kmProject,
  hue: kmHue, pal: PAL, mix: kmMix, statusC: kmStatusC, esc, ago, dl, items: kmItems, age: kmAge, again: true, full: kpFullUrl(), mcp: kpMcpOf(km.mcp, km.lay?.hubs[kpHubIndex()]?.key) });
// The selected project's own page: its key is how a belt item's orbits name it (category/name).
const kpFullUrl = () => { const h = km.lay?.hubs[kpHubIndex()]; return h ? `/project?key=${encodeURIComponent(h.key)}` : null; };

function kpRender() {
  kp.pv = null;
  const srv = kp.server && km.mcp?.servers?.find(x => x.id === kp.server);
  if (kp.server && !srv) { kpServerBack(); return; } // the server is gone: the map as it was
  $('#kp').toggleAttribute('data-sel', Boolean(kp.sel || kp.file || kp.server)); // Map backdrop: the drawer opens with a selection
  const hub = km.lay?.hubs[kpHubIndex()];
  if (srv) kpBody.innerHTML = kpServerHtml(kpCtx(), srv, mcpUsers(km.mcp, srv.id), new Map((km.lay?.hubs ?? []).map(h => [h.key, h.t.name])));
  else if (kp.file) {
    const { file, name, sub } = kp.file;
    kpBody.innerHTML = `<div class="kp-head"><div class="kp-eyebrow">${esc(sub)}</div><h3 class="kp-title">${esc(name)}</h3></div>`
      + '<div class="kp-pv kp-solo"><div class="tile-body"><p class="placeholder">loading…</p></div></div>';
    const el = kpBody.querySelector('.kp-pv');
    el.dataset.key = `file:${file}`;
    showFile(el, file);
  } else kpBody.innerHTML = hub ? kpProjectHtml(kpCtx(), hub) : km.lay ? kpEmptyHtml() : '';
  kpBody.scrollTop = 0;
}
function kpEmptyHtml() {
  const { sectors, rim, uncharted } = km.lay, most = Math.max(1, ...sectors.map(s => s.items));
  return '<p class="kp-hint">Click a project on the map to see everything about it here, or search above. Hover anything on the map to see what it is; Esc steps back.</p>'
    + `<h4 class="kp-h">Sectors <span>${sectors.length}</span></h4><div class="kp-sectors">${sectors.map(s => `<button data-sector="${s.index}" style="--c:${kmHue(s.index)}">`
      + `<b>${esc(s.name)}</b><span>${s.projects} project${s.projects === 1 ? '' : 's'} · ${kmItems(s.items)}</span><i style="width:${Math.max(2, Math.round(s.items / most * 100))}%"></i></button>`).join('')}</div>`
    + `<p class="kp-note">${rim.length - (uncharted?.n ?? 0)} vault pages and notes orbit projects on the rim${uncharted ? `, and ${uncharted.n} that orbit nothing sit in the uncharted arc` : ''}.</p>`
    + `<h4 class="kp-h">Recently opened <span>${pmapRecent.length || ''}</span></h4>`
    + (pmapRecent.length ? `<div class="kp-recent">${pmapRecent.map((r, i) => `<button data-recent="${i}" title="${esc(r.path)}"><b>${esc(r.name)}</b>`
      + `<span>${esc(PMAP_APPS[r.app] ?? r.app)} · ${esc(ago(r.at))}</span></button>`).join('')}</div>`
      : '<p class="kp-note">Projects you open in herdr, Git Bash or VS Code from here show up here.</p>');
}
function kpGit() {
  const el = $('#kp-git'), hub = km.lay?.hubs[kpHubIndex()];
  if (!el || !hub) return;
  // Unchanged (ignoring the copy note): leave it, so the poll keeps the path button's focus and its note.
  const next = document.createElement('template'), cur = el.cloneNode(true);
  next.innerHTML = kpGitHtml(kpCtx(), kmProject(hub.t));
  for (const n of cur.querySelectorAll('.kp-copied')) { n.textContent = ''; n.classList.remove('bad'); }
  if (next.innerHTML !== cur.innerHTML) el.innerHTML = next.innerHTML;
}
const kpRow = id => kpBody.querySelector(`.kp-it[data-id="${CSS.escape(id)}"]`);
// Scroll the panel (only the panel, not the board) so `el` is at its top.
function kpScrollTo(el) {
  const top = kpBody.scrollTop + el.getBoundingClientRect().top - kpBody.getBoundingClientRect().top - 6;
  kpBody.scrollTo({ top, behavior: motionStill() ? 'auto' : 'smooth' });
}
// An item's file inline, under its row: the newest version, or `file`. A belt item says why it orbits this project.
function kpPreview(id, file) {
  kpClosePreview();
  const row = kpRow(id), hub = km.lay.hubs[kpHubIndex()], g = row?.closest('.kp-list')?.dataset.g, t = g && kp.lists.get(g).find(x => x.id === id);
  if (!t) return;
  const el = document.createElement('div');
  el.className = 'kp-pv';
  el.dataset.key = `pv:${id}`;
  el.innerHTML = '<div class="tile-body"><p class="placeholder">loading…</p></div>';
  row.append(el);
  row.classList.add('open');
  row.querySelector('.kp-row').setAttribute('aria-expanded', 'true');
  kp.pv = id;
  showFile(el, file ?? t.file, { from: g === 'belt' ? hub.key : null, escFrame: true });
}
function kpClosePreview() {
  const row = kp.pv && kpRow(kp.pv);
  kp.pv = null;
  if (!row) return;
  row.querySelector('.kp-pv')?.remove();
  row.classList.remove('open');
  row.querySelector('.kp-row').setAttribute('aria-expanded', 'false');
}
// Select a project (its tree id), and with `group`, open that section; with `item`, show it (paging to it) and open
// it there, `file` being the version to show.
function kpSelect(id, { group, item, file, room = true } = {}) {
  if (!km.byId.has(id)) return;
  if (kp.sel !== id || kp.file) {
    Object.assign(kp, { sel: id, file: null, open: new Set(), shown: new Map(), relAll: false, server: null, was: null });
    kpRender();
    kmRequest(); // the project comes forward
    if (room) kmRoom(); // and the camera makes room for its fan (not for a rim click: the map stays where it is)
  } else if (room && km.flew) kmRoom(); // a fly to the project already forward (a search hit, the command bar): room again
  if (!group) return;
  kpClosePreview();
  const list = kp.lists.get(group);
  if (!list?.length) return;
  const at = item ? list.findIndex(t => t.id === item) : -1;
  kp.open.add(group);
  if (at >= (kp.shown.get(group) ?? KP_PAGE)) kp.shown.set(group, Math.ceil((at + 1) / KP_PAGE) * KP_PAGE);
  const sec = kpBody.querySelector(`details.kp-sec[data-g="${group}"]`);
  sec.open = true;
  sec.querySelector('.kp-list').innerHTML = kpRowsHtml(kpCtx(), km.lay.hubs[kpHubIndex()], group, 0, kp.shown.get(group) ?? KP_PAGE);
  if (at < 0) { kpScrollTo(sec); return; }
  kpPreview(item, file);
  const row = kpRow(item);
  row.classList.remove('flash'); void row.offsetWidth; row.classList.add('flash');
  kpScrollTo(row);
}
function kpShowFile(file, name, sub) {
  Object.assign(kp, { sel: null, file: { file, name, sub }, server: null, was: null });
  kpRender();
  kmRequest();
}
// Esc, one step: the open preview, else the selection. False when there was nothing to step back from.
function kpBack() {
  if (kpServerBack()) return true;
  if (kp.pv) { kpClosePreview(); return true; }
  return kpClear();
}
// An orbit server chosen: the project selection is set aside (once, so choosing another server keeps the first stash) and the
// map and panel show who gets that server.
function kpServerSelect(id) {
  if (!kp.server) kp.was = { sel: kp.sel, file: kp.file, open: kp.open, shown: kp.shown, relAll: kp.relAll };
  Object.assign(kp, { server: id, sel: null, file: null });
  kpRender();
  kmRequest();
}
// The server let go: what was selected before comes back. False when no server was chosen.
function kpServerBack() {
  if (!kp.server) return false;
  const was = kp.was ?? {};
  Object.assign(kp, { sel: null, file: null, open: new Set(), shown: new Map(), relAll: false }, was, { server: null, was: null });
  if (kp.sel && !km.byId.has(kp.sel)) kp.sel = null;
  kpRender();
  kmRequest();
  return true;
}
// Nothing selected: the map back to normal. False when nothing was.
function kpClear() {
  if (!kp.sel && !kp.file && !kp.server) return false;
  Object.assign(kp, { sel: null, file: null, server: null, was: null });
  kpRender();
  kmRequest();
  return true;
}
// After a rescan changed the layout: the selected project again (its open sections and paging kept, a preview closed),
// or the empty panel when it's gone. A file shown on its own stays.
function kpRelayout() {
  if (kp.file) return;
  if (kp.sel && !km.byId.has(kp.sel)) kp.sel = null;
  kpRender();
}
function kpFly(hub) { kmFlyTo(hub.x, hub.y, kmHomeCam().k * 3); kpSelect(hub.id); }
kpBody.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b || b.disabled || !kpBody.contains(b)) return;
  const d = b.dataset, hub = km.lay?.hubs[kpHubIndex()];
  if (d.again !== undefined) kpClear(); // the selected project, chosen again
  else if (d.srvback !== undefined) kpServerBack();
  else if (d.sector !== undefined) kmClick({ type: 'sector', i: Number(d.sector) });
  else if (d.recent !== undefined) {
    const r = pmapRecent[d.recent], h = r && km.lay.hubs[km.byId.get(`p:${r.path}`)?.hub];
    if (h) kpFly(h);
  } else if (d.rel) { const h = km.lay.hubs[km.byKey.get(d.rel)]; if (h) kpFly(h); }
  else if (d.relall !== undefined && hub) {
    // Only the related list redraws: an open preview, the open sections and the scroll stay.
    kp.relAll = !kp.relAll;
    const wrap = b.closest('.kp-relwrap');
    wrap.innerHTML = kpRelHtml(kpCtx(), hub, relatedProjects(hub.key, [km.shares, km.links], Infinity));
    wrap.querySelector('[data-relall]')?.focus();
  }
  else if (d.item) { if (kp.pv === d.item) kpClosePreview(); else kpPreview(d.item); }
  else if (d.more && hub) {
    const g = d.more, n = kp.shown.get(g) ?? KP_PAGE;
    kp.shown.set(g, n + KP_PAGE);
    b.insertAdjacentHTML('afterend', kpRowsHtml(kpCtx(), hub, g, n, n + KP_PAGE));
    b.remove();
  } else if (d.sw !== undefined && kp.server) { const key = b.closest('[data-project]')?.dataset.project; if (key) kpSwitch(b, key); }
  else if (d.sw !== undefined && hub) kpSwitch(b, hub.key);
  else if (d.copyPath !== undefined) kpCopyPath(b);
  else if (d.app && hub) pmapOpen(kmProject(hub.t), d.app, b, { toast, opened: pmapOpened });
});
// A server's name opens its tools card, on hover or focus (public/mcp-card.mjs).
attachMcpCard(kpBody, id => { const s = km.mcp?.servers?.find(x => x.id === id); return s ? { name: s.name, info: km.mcp.tools?.[id] ?? null } : null; });
// A section closed with the preview in it closes the preview.
kpBody.addEventListener('toggle', e => {
  const g = e.target.dataset?.g;
  if (!g) return;
  if (e.target.open) kp.open.add(g);
  else { kp.open.delete(g); if (kp.pv && e.target.contains(kpRow(kp.pv))) kpClosePreview(); }
}, true);

// The projects last opened from the panel, newest first (kept in this browser only). Each load drops those no longer
// on the map (kmLoad).
const PMAP_RECENT = 12;
let pmapRecent = (() => { try { const r = JSON.parse(localStorage.getItem('mc.pmapRecent')); return Array.isArray(r) ? r : []; } catch { return []; } })();
function pmapSaveRecent(list) {
  pmapRecent = list;
  try { localStorage.setItem('mc.pmapRecent', JSON.stringify(list)); } catch { /* not remembered */ }
}
function pmapOpened(p, app) {
  pmapSaveRecent([{ path: p.path, name: p.name, app, at: Date.now() }, ...pmapRecent.filter(r => r.path !== p.path)].slice(0, PMAP_RECENT));
  if (!kp.sel && !kp.file) kpRender();
}

/* ---------- Board: panels you can drag, resize, remove and add back ---------- */
// One entry per panel; its markup is the <section data-panel="id"> in index.html. A new panel type is
// a new entry plus its section. open/close hooks start and stop whatever work the panel drives.
const PANELS = [
  { id: 'sessions', title: 'Sessions', x: 0, y: 0, w: 3, h: 5 },
  { id: 'herdr', title: 'Herdr', x: 0, y: 5, w: 3, h: 3 },
  { id: 'knowledge', title: 'Knowledge', x: 3, y: 0, w: 6, h: 8,
    open: () => { kmTick(); kmRequest(); queueMicrotask(() => tick.slow()); }, close: () => { cancelAnimationFrame(km.raf); km.raf = 0; km.last = 0; } },
  { id: 'side', get title() { return `Linear · ${scmName()} · Repos`; }, x: 9, y: 0, w: 3, h: 8, open: () => queueMicrotask(() => tick.slow()) },
  { id: 'flows', title: 'Orchestration flows', x: 0, y: 8, w: 12, h: 4, open: () => { pollChecks(); pollStepModels(); } },
  // Not on the default board: add it from ＋ Panels. Sampling runs only while it's shown.
  { id: 'resources', title: 'Resources', x: 0, y: 12, w: 12, h: 6, hidden: true, open: () => pollResources() },
  { id: 'docker', title: 'Docker', x: 0, y: 18, w: 12, h: 6, hidden: true, open: () => pollDocker() },
  { id: 'process', title: 'Process', x: 0, y: 24, w: 12, h: 7, hidden: true, open: () => pollMetrics() },
  { id: 'usage', title: 'Usage', x: 0, y: 47, w: 12, h: 8, hidden: true, open: () => pollUsage() },
  { id: 'waiting', title: 'Waiting on', x: 0, y: 55, w: 4, h: 6, hidden: true, open: () => pollWaiting() },
  { id: 'inbox', title: 'Inbox', x: 4, y: 55, w: 4, h: 8, hidden: true, open: () => pollInbox() },
  { id: 'groom', title: 'Groom queue', x: 8, y: 55, w: 4, h: 8, hidden: true, open: () => pollGroom() },
  { id: 'today', title: 'Today', x: 0, y: 67, w: 5, h: 10, hidden: true, open: () => { pollToday(); renderToday(true); }, close: () => renderToday(true) },
  { id: 'exec', title: 'Exec summary', x: 0, y: 63, w: 12, h: 4, hidden: true, open: () => pollExec() },
  { id: 'activity', title: 'Activity', x: 0, y: 39, w: 12, h: 8, hidden: true,
    open: () => { pollActivity(); actStart(); }, close: () => { cancelAnimationFrame(act.raf); act.raf = 0; } },
];
const ROWS = 12; // the default layout fills the viewport in 12 rows
const openPanels = new Set();
const isOpen = id => openPanels.has(id);
let board;
const cellH = () => Math.max(40, Math.floor((innerHeight - 52 - 12) / ROWS));
// Views: three boards, each with its own saved layout. Dev is the board for work under way (PANELS' own
// positions); Groom is for setting work up and the chores around it; Exec is the high-level look. A panel can be
// in several views: only one board shows at a time, so its section moves to whichever view is showing.
const VIEWS = [
  { id: 'dev', title: 'Dev', tip: 'Work under way: sessions, herdr, orchestration' },
  { id: 'groom', title: 'Groom', tip: 'Setting work up: meetings to file, what you are waiting on, Linear and reviews' },
  { id: 'exec', title: 'Exec', tip: 'The high-level look: spend and where the time goes' },
];
const VIEW_DEFAULTS = {
  groom: [{ id: 'groom', x: 0, y: 0, w: 6, h: 12 }, { id: 'waiting', x: 6, y: 0, w: 3, h: 12 }, { id: 'side', x: 9, y: 0, w: 3, h: 12 }],
  exec: [{ id: 'exec', x: 0, y: 0, w: 12, h: 4 }, { id: 'usage', x: 0, y: 4, w: 12, h: 8 }, { id: 'process', x: 0, y: 12, w: 12, h: 8 }],
};
let boardView = (() => { try { const v = localStorage.getItem('mc.view'); return VIEWS.some(x => x.id === v) ? v : 'dev'; } catch { return 'dev'; } })();
let switchingView = false; // while one view's panels leave and the next's arrive, nothing is saved
const layoutKey = v => `mc.layout.${v}`;
// Layout per view: Tiles (the grid, the default) or Map backdrop (Knowledge fills the page, the other panels float over it
// as windows). The choice has its own key; the tile layout is never read-modified-written in backdrop.
const backdropKey = v => `mc.backdrop.${v}`;
const backdropOn = v => { try { return localStorage.getItem(backdropKey(v)) === '1'; } catch { return false; } };
// Below 800 px wide a backdrop view shows its tiles (one column) instead; the choice itself stays.
const wantsBackdrop = v => backdropOn(v) && !narrowScreen(innerWidth);
let backdrop = wantsBackdrop(boardView);
const wins = new Map(); // panel id -> its window element
let floatZ = 1;
const boardBox = () => ({ W: $('main').clientWidth, H: $('main').clientHeight });
const mapMounted = id => id === 'knowledge' && $('#map-layer').contains(document.querySelector('section[data-panel="knowledge"]'));
// Dev's layout was "mc.layout" before there were views: read there until Dev saves its own.
const readLayout = (v = boardView) => {
  let layout;
  try { layout = JSON.parse(localStorage.getItem(layoutKey(v)) ?? (v === 'dev' ? localStorage.getItem('mc.layout') : null)); } catch { return null; }
  return Array.isArray(layout) ? movedPanels(layout.filter(l => l && typeof l === 'object')) : null;
};
// The Project map became the Knowledge panel: a saved Project map takes the Knowledge panel's place when the layout
// has none, and goes otherwise.
const movedPanels = layout => layout.some(l => l.id === 'knowledge') ? layout.filter(l => l.id !== 'projmap')
  : layout.map(l => l.id === 'projmap' ? { ...l, id: 'knowledge' } : l);
// Each view's tab count. Dev: what's waiting on you; Groom: the Groom queue (until it first loads, Inbox flags plus
// Waiting on items overdue or maybe answered); Exec: none.
function renderViewTabs() {
  const counts = { dev: state.alertCount ?? 0, groom: state.groom ? state.groom.items.length
    : (state.inbox?.flags.length ?? 0) + (state.waiting?.items.filter(i => i.overdue || i.maybe).length ?? 0) };
  $('#board-views').innerHTML = VIEWS.map(v => `<button data-view="${v.id}" class="${v.id === boardView ? 'on' : ''}" title="${esc(v.tip)}">${esc(v.title)}${counts[v.id] ? ` <span class="count">${counts[v.id]}</span>` : ''}</button>`).join('');
  $('#board-views').querySelectorAll('button').forEach(b => b.onclick = () => setBoardView(b.dataset.view));
}
function setBoardView(v) {
  if (v === boardView || !VIEWS.some(x => x.id === v)) return;
  flushFloat(); // the view being left saves under its own key
  boardView = v;
  backdrop = wantsBackdrop(v);
  try { localStorage.setItem('mc.view', v); } catch { /* not remembered */ }
  $('#panels-list').hidden = true;
  layoutPanels(readLayout(v));
  renderViewTabs();
}

function mountPanel(p, pos) {
  if (backdrop) return mountWindow(p, pos);
  const item = document.createElement('div');
  item.className = 'grid-stack-item';
  const content = document.createElement('div');
  content.className = 'grid-stack-item-content';
  content.append(document.querySelector(`section[data-panel="${p.id}"]`));
  item.append(content);
  board.el.append(item);
  board.makeWidget(item, { id: p.id, minW: 2, minH: 2, ...pos });
  openPanels.add(p.id);
  p.open?.();
}
function unmountPanel(id) {
  if (wins.has(id) || mapMounted(id)) return unmountWindow(id);
  const item = board.el.querySelector(`.grid-stack-item[gs-id="${id}"]`);
  if (!item) return;
  $('#dock').append(item.querySelector('section'));
  board.removeWidget(item, true);
  openPanels.delete(id);
  PANELS.find(p => p.id === id)?.close?.();
}

/* ---------- Map backdrop: windows over the map ---------- */
// A window wraps a panel's own <section>, whatever the panel is: it drags by the section's .panel-handle, and its
// minimize and close buttons sit beside the handle's ✕ (initBoard). Mounting goes through the same open/close hooks as a
// tile, so a closed window stops polling.
const winRect = el => ({ x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight });
function placeWindow(el, r) {
  Object.assign(el.style, { left: `${r.x}px`, top: `${r.y}px`, width: `${r.w}px`, height: el.classList.contains('min') ? '' : `${r.h}px` });
  el._rect = r; // the size it comes back to after minimizing
}
function frontWindow(id) { const w = wins.get(id); if (w) { w.style.zIndex = ++floatZ; saveFloat(); } }
function mountWindow(p, pos = {}) {
  const section = document.querySelector(`section[data-panel="${p.id}"]`);
  if (p.id === 'knowledge') $('#map-layer').append(section);
  else {
    const el = document.createElement('div'), { W, H } = boardBox();
    el.className = 'fwin';
    el.dataset.win = p.id;
    const grip = document.createElement('div');
    grip.className = 'fwin-grip'; grip.title = 'Resize';
    el.append(section, grip);
    $('#float-layer').append(el);
    // From the layout: its place. Added from the menu: a cascade slot, a step on from the last.
    const n = wins.size;
    wins.set(p.id, el);
    placeWindow(el, pos.rect ?? clampRect({ x: 200 + 24 * (n % 6), y: 24 + 24 * (n % 6), w: Math.min(p.w * 60, 420), h: Math.min(p.h * 50, 320) }, W, H));
    frontWindow(p.id);
    el.addEventListener('pointerdown', () => frontWindow(p.id), true);
    // The handle belongs to the section, which outlives the window (back to #dock or a tile): its listener goes with the window.
    el._off = new AbortController();
    section.querySelector('.panel-handle')?.addEventListener('pointerdown', e => dragWindow(e, el, 'move'), { signal: el._off.signal });
    grip.addEventListener('pointerdown', e => dragWindow(e, el, 'size'));
  }
  openPanels.add(p.id);
  p.open?.();
}
function unmountWindow(id) {
  if (wins.get(id)?.classList.contains('min')) minimizeWindow(id); // the section keeps its minimize button: put its label back
  wins.get(id)?._off.abort();
  $('#dock').append(document.querySelector(`section[data-panel="${id}"]`));
  wins.get(id)?.remove();
  wins.delete(id);
  openPanels.delete(id);
  PANELS.find(p => p.id === id)?.close?.();
}
function dragWindow(e, el, mode) {
  if (e.button !== 0 || e.target.closest('button, input, label, a, select')) return;
  e.preventDefault();
  const o = { ...el._rect, x: el.offsetLeft, y: el.offsetTop }, sx = e.clientX, sy = e.clientY;
  el.classList.add('drag');
  document.body.classList.add('tile-dragging');
  const move = ev => {
    const { W, H } = boardBox(), dx = ev.clientX - sx, dy = ev.clientY - sy;
    placeWindow(el, mode === 'move' ? dragRect(o, dx, dy, W, H) : resizeRect(o, dx, dy, W, H));
  };
  const done = new AbortController(), up = () => {
    done.abort(); // move, up and cancel all go
    el.classList.remove('drag');
    document.body.classList.remove('tile-dragging');
    saveFloat();
  };
  addEventListener('pointermove', move, { signal: done.signal });
  addEventListener('pointerup', up, { signal: done.signal });
  addEventListener('pointercancel', up, { signal: done.signal });
}
function minimizeWindow(id) {
  const el = wins.get(id);
  if (!el) return;
  const on = el.classList.toggle('min');
  el.style.height = on ? '' : `${el._rect.h}px`;
  el.querySelector('.panel-min').textContent = on ? '▢' : '–';
  el.querySelector('.panel-min').title = on ? 'Restore' : 'Minimize to its title bar';
  if (id === 'today') renderToday(true); // minimizing doesn't close the panel: its clock and drawing stop here
  saveFloat();
}
// Each view remembers its windows (which are open, where, how big, minimized or not, and their stacking order) as
// mc.float.<view>. Saved a moment after the last change, never per pointer move, and only while a backdrop is showing.
const floatKey = v => `mc.float.${v}`;
let floatTimer = null;
const floatNow = () => [...wins].sort((a, b) => a[1].style.zIndex - b[1].style.zIndex)
  .map(([id, el]) => ({ id, ...el._rect, min: el.classList.contains('min') }));
function saveFloat() {
  if (switchingView || !backdrop) return;
  clearTimeout(floatTimer);
  floatTimer = setTimeout(flushFloat, 250);
}
function flushFloat() {
  if (floatTimer === null) return;
  clearTimeout(floatTimer); floatTimer = null;
  if (!backdrop) return;
  try { localStorage.setItem(floatKey(boardView), writeFloatState(floatNow())); } catch { /* not remembered */ }
}
function forgetFloat() { clearTimeout(floatTimer); floatTimer = null; try { localStorage.removeItem(floatKey(boardView)); } catch { /* nothing stored */ } }
addEventListener('pagehide', flushFloat);
const readFloat = (W, H) => { try { return readFloatState(localStorage.getItem(floatKey(boardView)), PANELS.map(p => p.id), W, H); } catch { return null; } };
// Peek: every window out of sight and reach, none moved; pressing again (or opening a panel) brings them back as they were.
let peeking = false;
function setPeek(on) {
  peeking = on && backdrop;
  $('#float-layer').classList.toggle('peek', peeking);
  $('#peek-btn').setAttribute('aria-pressed', String(peeking));
  $('#peek-btn').classList.toggle('on', backdrop);
}
$('#peek-btn').onclick = () => setPeek(!peeking);
// A browser window that shrinks must not leave a window out of reach.
let winResizeTimer;
addEventListener('resize', () => {
  if (!backdrop) return;
  clearTimeout(winResizeTimer);
  winResizeTimer = setTimeout(() => {
    const { W, H } = boardBox(), now = {};
    for (const [id, el] of wins) now[id] = { ...el._rect, x: el.offsetLeft, y: el.offsetTop };
    const fit = clampRects(now, W, H);
    for (const [id, el] of wins) placeWindow(el, fit[id]);
  }, 150);
});
function setBackdrop(on) {
  if (on === backdropOn(boardView)) return;
  flushFloat();
  backdrop = on && !narrowScreen(innerWidth);
  try { if (on) localStorage.setItem(backdropKey(boardView), '1'); else localStorage.removeItem(backdropKey(boardView)); } catch { /* not remembered */ }
  layoutPanels(readLayout()); // the same panels the tiles have, as windows (or back as tiles, exactly as saved)
}
function saveLayout() {
  if (switchingView || backdrop || board.getColumn() !== 12) return; // backdrop windows never touch the tile layout // the one-column phone layout must not overwrite the wide one
  const layout = board.save(false).map(({ id, x, y, w, h }) => ({ id, x, y, w, h }));
  try { localStorage.setItem(layoutKey(boardView), JSON.stringify(layout)); } catch { /* not remembered */ }
}
// `layout`: saved positions, or null for the current view's defaults. `fresh`: in a backdrop, ignore the saved windows.
function layoutPanels(layout, fresh = false) {
  const defaults = boardView === 'dev' ? PANELS.filter(p => !p.hidden) : VIEW_DEFAULTS[boardView];
  switchingView = true;
  try {
    board.batchUpdate();
    for (const id of [...openPanels]) unmountPanel(id);
    $('main').classList.toggle('backdrop', backdrop);
    if (backdrop) {
      // The Knowledge map is the backdrop (always there); the view's other panels float over it.
      const box = boardBox(), saved = fresh ? null : readFloat(box.W, box.H);
      mountWindow(PANELS.find(p => p.id === 'knowledge'));
      if (saved) { // the windows as they were left, back to front
        for (const w of saved) mountWindow(PANELS.find(p => p.id === w.id), { rect: { x: w.x, y: w.y, w: w.w, h: w.h } });
        for (const w of saved) if (w.min) minimizeWindow(w.id);
      } else {
        const ids = (layout ?? defaults).map(l => l.id).filter(id => id !== 'knowledge');
        const rects = defaultPlacement(boardView, ids, box.W, box.H);
        for (const p of PANELS) if (rects[p.id]) mountWindow(p, { rect: rects[p.id] });
      }
    } else for (const p of PANELS) {
      const pos = (layout ?? defaults).find(l => l.id === p.id);
      if (pos) mountPanel(p, { x: pos.x, y: pos.y, w: pos.w, h: pos.h });
    }
    board.batchUpdate(false);
  } finally { switchingView = false; }
  setPeek(false);
}
function initBoard() {
  document.querySelectorAll('section[data-panel] .panel-handle').forEach(h => {
    const x = document.createElement('button');
    x.className = 'panel-x'; x.title = 'Remove panel (add it back from ＋ Panels)'; x.textContent = '✕';
    x.onclick = e => { e.stopPropagation(); unmountPanel(h.closest('section').dataset.panel); saveLayout(); saveFloat(); };
    const m = document.createElement('button');
    m.className = 'panel-min'; m.title = 'Minimize to its title bar'; m.textContent = '–';
    m.onclick = e => { e.stopPropagation(); minimizeWindow(h.closest('section').dataset.panel); };
    h.append(m, x);
  });
  board = GridStack.init({
    column: 12, cellHeight: cellH(), margin: 6, handle: '.panel-handle', animate: true,
    columnOpts: { breakpoints: [{ w: 800, c: 1 }] },
  }, '#board');
  layoutPanels(readLayout());
  renderViewTabs();
  board.on('change', saveLayout);
  addEventListener('resize', () => board.cellHeight(cellH()));
  // Crossing 800 px: a backdrop view becomes its tiles and back. Nothing is written for the narrow stretch; the windows
  // come back from mc.float.<view> as saved.
  matchMedia('(max-width: 799px)').addEventListener('change', () => {
    flushFloat();
    const now = wantsBackdrop(boardView);
    if (now === backdrop) return;
    backdrop = now;
    layoutPanels(readLayout());
    board.onResize();
  });

  const list = $('#panels-list');
  const renderList = () => {
    const here = VIEWS.find(v => v.id === boardView).title;
    list.innerHTML = `<div class="menu-label">Panels in ${esc(here)}</div>`
      + PANELS.map(p => `<button data-id="${p.id}" class="${isOpen(p.id) ? 'on' : ''}" ${backdrop && p.id === 'knowledge' ? 'disabled title="The map is this layout\'s backdrop"' : ''}>${esc(p.title)}</button>`).join('')
      + `<hr><div class="menu-label">Layout in ${esc(here)}</div>${[[false, 'Tiles'], [true, 'Map backdrop']]
        .map(([on, label]) => `<button data-layout="${on ? 'backdrop' : 'tiles'}" class="layout ${backdropOn(boardView) === on ? 'on' : ''}">${label}</button>`).join('')}`
      + (backdropOn(boardView) && !backdrop ? '<div class="menu-label">Below 800 px wide this shows tiles</div>' : '')
      + `<button class="blur ${blurOff() ? '' : 'on'}" ${currentTheme() === 'horizon' ? 'disabled title="Horizon has no blur behind its windows"' : 'title="Blur behind the Map backdrop windows"'}>Blur behind windows</button>`
      + `<hr><button class="reset" title="Back to ${esc(here)}'s default panels; the other views keep theirs">Reset ${esc(here)} layout</button>`
      + `<hr><div class="menu-label">Info tiles open as</div>${[['popup', 'Pop-ups (stack)'], ['drawer', 'Side drawer (one at a time)']]
        .map(([m, label]) => `<button data-mode="${m}" class="mode ${tileMode === m ? 'on' : ''}">${label}</button>`).join('')}`
      + `<hr><div class="menu-label">Theme</div>${THEMES.map(([t, label]) => `<button data-theme="${t}" class="theme ${currentTheme() === t ? 'on' : ''}">${label}</button>`).join('')}`
      + `<hr><div class="menu-label">Motion</div>${MOTIONS.map(([m, label]) => `<button data-motion="${m}" class="motion ${currentMotion() === m ? 'on' : ''}">${label}</button>`).join('')}`
      + `<hr><div class="menu-label">Day timeline</div>${[['across', 'Across (ribbon)'], ['down', 'Down (Today panel)']].map(([a, label]) => `<button data-axis="${a}" class="axis ${todayAxis === a ? 'on' : ''}">${label}</button>`).join('')}`
      + `<hr><div class="menu-label">When something needs you</div><button class="notify ${notifyOn ? 'on' : ''}">Desktop notifications</button>`
      + `<hr><div class="menu-label">This screen</div><button class="wake ${wakeOn ? 'on' : ''}" ${'wakeLock' in navigator ? '' : 'disabled'}
        title="${'wakeLock' in navigator ? 'Stops Windows sleeping or dimming the screen while the Cleon window is visible (not minimized)' : 'This browser has no screen wake lock'}">Keep screen awake</button>`
      + `<hr><div class="menu-label">Server</div><button class="restart" title="Picks up code and .env changes; the page reloads when it's back">Restart server</button>`
      + `<button class="stop" title="Stops the server and closes its window and this one; the desktop icon starts it again">Stop server</button>`;
    list.querySelector('.notify').onclick = async () => { await setNotify(!notifyOn); renderList(); };
    list.querySelector('.restart').onclick = e => restartServer(e.currentTarget);
    list.querySelector('.stop').onclick = e => stopServer(e.currentTarget);
    list.querySelector('.blur').onclick = () => { setBlurOff(!blurOff()); renderList(); };
    list.querySelector('.wake').onclick = async () => { await setWake(!wakeOn); renderList(); };
    list.querySelectorAll('button.theme').forEach(b => b.onclick = () => { setTheme(b.dataset.theme); renderList(); });
    list.querySelectorAll('button.motion').forEach(b => b.onclick = () => { setMotion(b.dataset.motion); renderList(); });
    list.querySelectorAll('button.axis').forEach(b => b.onclick = () => { setTodayAxis(b.dataset.axis); renderList(); });
    list.querySelectorAll('[data-mode]').forEach(b => b.onclick = () => { setTileMode(b.dataset.mode); renderList(); });
    list.querySelectorAll('[data-id]').forEach(b => b.onclick = () => {
      const p = PANELS.find(p => p.id === b.dataset.id);
      if (isOpen(p.id)) unmountPanel(p.id); else { if (backdrop) setPeek(false); mountPanel(p, { w: p.w, h: p.h, autoPosition: true }); }
      saveLayout(); saveFloat(); renderList();
    });
    list.querySelectorAll('button.layout').forEach(b => b.onclick = () => { setBackdrop(b.dataset.layout === 'backdrop'); renderList(); });
    list.querySelector('.reset').onclick = () => {
      // In backdrop the windows start over; the saved tile layout is not touched.
      if (!backdrop) try { localStorage.removeItem(layoutKey(boardView)); if (boardView === 'dev') localStorage.removeItem('mc.layout'); } catch { /* nothing stored */ }
      if (backdrop) forgetFloat();
      layoutPanels(null, true); renderList();
    };
  };
  $('#panels-btn').onclick = e => { e.stopPropagation(); renderList(); list.hidden = !list.hidden; };
  // composedPath, not contains(): a menu click re-renders the list, detaching the clicked button.
  addEventListener('click', e => { if (!e.composedPath().includes(list)) list.hidden = true; });
}

/* ---------- Command bar: jump to anything the page already holds ---------- */
// Ctrl K (Cmd K) focuses the box in the header. What it finds comes from `state`, `VIEWS`, `PANELS` and the Knowledge
// map's hubs as they are. Projects come from the map's hubs or, before the map has loaded, from one /api/knowledge read
// when the bar takes focus (never while typing); typing starts no request. Choosing "Search Knowledge for …" hands the text to the Knowledge
// search box, which is the only request the bar can cause. Ranking is public/command-rank.mjs.
const cmd = { input: $('#cmd-input'), list: $('#cmd-list'), status: $('#cmd-status'), opts: [], at: -1, hubs: null, hubsAt: 0, hubsLoading: false };
const CMD_KIND = { view: 'View', panel: 'Panel', session: 'Session', ticket: 'Flow ticket', issue: 'Linear', pr: 'Pull request', project: 'Project' };
// The page's own things, each with the action that opens it. Built per keystroke from what the page holds now.
function commandItems() {
  const items = [], gates = new Set(alerts().map(a => a.key)), tickets = new Set();
  for (const v of VIEWS) if (v.id !== boardView) items.push({ kind: 'view', id: `view:${v.id}`, name: v.title, sub: v.tip, go: () => setBoardView(v.id) });
  for (const p of PANELS) items.push({ kind: 'panel', id: `panel:${p.id}`, name: p.title, sub: isOpen(p.id) ? 'on the board' : 'adds it to the board', go: () => commandPanel(p.id) });
  for (const s of state.sessions) if (s.alive) items.push({ kind: 'session', id: `session:${ref(s.machine, s.id)}`, name: s.name, ticket: s.ticket || undefined,
    sub: s.machine ?? s.ticket ?? '', you: Boolean(attentionFor(s.id)),
    go: () => jump('/api/session/focus', { id: s.id, ...onMachine(s.machine) }, document.createElement('span'), s.name) });
  for (const r of state.runs?.runs ?? []) for (const t of r.tickets) if (!t.stale) {
    const key = ref(r.machine, t.ticket);
    if (tickets.has(key)) continue; // a re-dispatched ticket is in several runs; its tile is one (findTicket's first)
    tickets.add(key);
    items.push({ kind: 'ticket', id: `ticket:${key}`, name: t.ticket, ticket: t.ticket, sub: `${r.epic} · ${t.step}`, you: gates.has(`gate:${key}:${t.step}`), go: () => ticketTile(r.epic, key, null) });
  }
  for (const i of state.linear?.issues ?? []) items.push({ kind: 'issue', id: `issue:${i.identifier}`, name: `${i.identifier} ${i.title}`, ticket: i.identifier, sub: i.state.name, go: () => openLinearTile(i) });
  const g = state.github;
  for (const [list, kind] of [[g?.reviewRequests, 'review'], [g?.myPrs, 'mine']]) for (const p of list ?? [])
    items.push({ kind: 'pr', id: `pr:${p.url}`, name: `${p.repository.name}#${p.number} ${p.title}`, sub: kind === 'review' ? 'review requested' : 'yours', you: kind === 'review', go: () => openGithubTile(p, kind) });
  for (const h of km.lay?.hubs ?? cmd.hubs ?? []) {
    items.push({ kind: 'project', id: `project:${h.id}`, name: h.t.name, sub: h.t.category ?? '', go: () => commandProject(h.id) });
    // Its own page, in a new tab.
    items.push({ kind: 'project', id: `project-full:${h.id}`, name: `${h.t.name} · full view`, sub: h.t.category ?? '', go: () => window.open(`/project?key=${encodeURIComponent(h.key)}`, '_blank', 'noopener') });
  }
  return items;
}
// A panel: on the board (added if it wasn't, as ＋ Panels does), scrolled into view and flashed once.
function commandPanel(id) {
  const p = PANELS.find(x => x.id === id);
  if (backdrop) setPeek(false); // asking for a window ends a peek
  if (!isOpen(id)) { mountPanel(p, { w: p.w, h: p.h, autoPosition: true }); saveLayout(); saveFloat(); }
  const el = document.querySelector(`section[data-panel="${id}"]`);
  if (backdrop) { // a window: restored if minimized, brought to the front, and flashed unless motion is off; the map stays put
    const w = wins.get(id);
    if (w?.classList.contains('min')) minimizeWindow(id);
    frontWindow(id);
    if (w && !motionStill()) el.animate([{ filter: 'brightness(1.8)' }, {}], 400);
    return;
  }
  el?.scrollIntoView({ block: 'nearest' });
  el?.animate([{ filter: 'brightness(1.8)' }, {}], 400);
}
async function commandProject(id) {
  if (!isOpen('knowledge')) commandPanel('knowledge');
  if (!km.lay) await kmLoadShared();
  const hub = km.lay?.hubs.find(h => h.id === id);
  if (hub) kpFly(hub);
}
function commandKnowledge(text) {
  if (!isOpen('knowledge')) commandPanel('knowledge');
  kmSearch.value = text;
  kmSearch.focus();
  kmClearSearch();
  // The Map's idle box is hidden (display: none) and can't take focus until results show it, so show them, then focus,
  // unless the user has clicked or moved focus elsewhere meanwhile (kmFind's own guard can't tell, the box never had focus)
  const n = ++kmHandoff;
  kmFind(text).then(r => { if (r && n === kmHandoff) { kmShowResults(); kmSearch.focus(); } });
}
let kmHandoff = 0;
addEventListener('mousedown', () => kmHandoff++, true);
addEventListener('focusin', e => { if (e.target !== kmSearch) kmHandoff++; });
function cmdClose() {
  cmd.list.hidden = true;
  cmd.input.setAttribute('aria-expanded', 'false');
  cmd.input.removeAttribute('aria-activedescendant');
  cmd.at = -1;
}
function cmdActive(n) {
  cmd.at = cmd.opts.length ? (n + cmd.opts.length) % cmd.opts.length : -1;
  cmd.opts.forEach((o, i) => { o.el.setAttribute('aria-selected', i === cmd.at ? 'true' : 'false'); o.el.classList.toggle('on', i === cmd.at); });
  if (cmd.at < 0) cmd.input.removeAttribute('aria-activedescendant');
  else { cmd.input.setAttribute('aria-activedescendant', cmd.opts[cmd.at].el.id); cmd.opts[cmd.at].el.scrollIntoView({ block: 'nearest' }); }
}
function cmdRun(o) {
  const text = cmd.input.value.trim();
  cmd.input.value = '';
  cmdClose();
  cmd.input.blur();
  cmd.status.textContent = '';
  openedFrom = null; // chosen with Enter, there was no click: the tile clicked last didn't open this one
  if (o.knowledge) commandKnowledge(text); else o.item.go();
}
function cmdRender() {
  const r = rankCommands(commandItems(), cmd.input.value);
  cmd.list.replaceChildren();
  cmd.opts = [];
  const option = (cls, parts, entry) => {
    const el = document.createElement('div');
    el.className = `cmd-opt ${cls}`;
    el.id = `cmd-opt-${cmd.opts.length}`;
    el.setAttribute('role', 'option');
    el.setAttribute('aria-selected', 'false');
    for (const [c, text] of parts) if (text) { const s = document.createElement('span'); s.className = c; s.textContent = text; el.append(s); }
    el.onmousedown = e => e.preventDefault(); // the box keeps focus until the row runs
    const o = { el, ...entry };
    el.onclick = () => cmdRun(o);
    el.onmousemove = () => { if (cmd.at !== cmd.opts.indexOf(o)) cmdActive(cmd.opts.indexOf(o)); };
    cmd.opts.push(o);
    return el;
  };
  const group = (kind, label, rows) => {
    const g = document.createElement('div'), h = document.createElement('div');
    g.setAttribute('role', 'group');
    h.className = 'cmd-kind';
    h.id = `cmd-kind-${kind}`;
    h.textContent = label;
    g.setAttribute('aria-labelledby', h.id);
    g.append(h, ...rows);
    cmd.list.append(g);
  };
  for (const { kind, rows } of r.groups) group(kind, CMD_KIND[kind] ?? kind,
    rows.map(item => option('', [['cmd-name', item.name], ['cmd-sub', item.sub], ['cmd-you', item.you ? 'waiting on you' : '']], { item })));
  if (r.knowledge) group('knowledge', 'Knowledge', [option('cmd-km', [['cmd-name', `Search Knowledge for “${r.knowledge.text}”`], ['cmd-sub', 'names and text in documents']], { knowledge: true })]);
  const shown = Boolean(cmd.opts.length);
  cmd.list.hidden = !shown;
  cmd.input.setAttribute('aria-expanded', String(shown));
  cmd.status.textContent = shown ? `${plural(r.rows.length, 'result')}${r.knowledge ? ', and a Knowledge search' : ''}` : '';
  cmdActive(shown ? 0 : -1);
}
cmd.input.oninput = cmdRender;
// Before the Knowledge map has loaded, its projects come from one read when the bar takes focus, at most once a minute
// (stamped only when it worked, so a failed read tries again on the next focus). Never from typing.
function cmdLoadProjects() {
  if (km.lay || cmd.hubsLoading || Date.now() - cmd.hubsAt < 60000) return;
  cmd.hubsLoading = true;
  api('/api/knowledge').then(d => {
    if (d?.tree) {
      cmd.hubs = radialLayout(d.tree).hubs;
      cmd.hubsAt = Date.now();
      if (document.activeElement === cmd.input && cmd.input.value.trim()) cmdRender();
    }
  }).finally(() => { cmd.hubsLoading = false; });
}
// Focus and select the box: Ctrl K on the page, or from inside a preview's frame.
function cmdOpen() { cmd.input.focus(); cmd.input.select(); }
cmd.input.onfocus = () => { cmdLoadProjects(); if (cmd.input.value.trim()) cmdRender(); };
cmd.input.onkeydown = e => {
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    if (cmd.list.hidden) cmdRender(); else cmdActive(cmd.at + (e.key === 'ArrowDown' ? 1 : -1));
  } else if (e.key === 'Enter') {
    e.preventDefault();
    if (cmd.opts[cmd.at]) cmdRun(cmd.opts[cmd.at]);
  } else if (e.key === 'Escape') {
    // Handled here and stopped here, so the drawer and the Knowledge map (which step back on Esc) are left as they are.
    e.stopPropagation();
    if (cmd.input.value) { cmd.input.value = ''; cmdClose(); cmd.status.textContent = ''; } else { cmdClose(); cmd.input.blur(); }
  }
};
// Ctrl K / Cmd K from anywhere, taken before a tile, the Knowledge search or the browser's own address-bar shortcut sees it.
addEventListener('keydown', e => {
  if (!(e.ctrlKey || e.metaKey) || e.shiftKey || e.altKey || e.key.toLowerCase() !== 'k') return;
  e.preventDefault();
  e.stopPropagation();
  cmdOpen();
}, true);
// A click or a Tab away closes the list; the box keeps its text.
addEventListener('mousedown', e => { if (!cmd.list.hidden && !e.target.closest('#cmdbar')) cmdClose(); }, true);
cmd.input.onblur = () => cmdClose();
$('#cmd-hint').textContent = /Mac|iPhone|iPad/.test(navigator.platform ?? '') ? '⌘ K' : 'Ctrl K';
// On a phone the header wraps to several rows; the drawer starts under it (--header-h), so it never covers the bar.
new ResizeObserver(() => document.documentElement.style.setProperty('--header-h', `${$('header').offsetHeight}px`)).observe($('header'));

// Restart the server (scripts/launch.sh starts it again), then reload once a new process answers. The
// boot id tells new from old: on Windows a connection to a closed local port retries for a second or
// two instead of failing, so "seen it go down" can be missed entirely.
async function restartServer(btn) {
  btn.disabled = true;
  btn.textContent = 'Restarting…';
  const r = await fetch('/api/restart', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    .then(r => r.json(), () => null);
  if (!r?.ok) { btn.textContent = r?.reason ?? "Couldn't reach the server"; return; }
  standDown = true;
  const until = Date.now() + 20_000;
  while (Date.now() < until) {
    await new Promise(ok => setTimeout(ok, 250));
    const now = await fetch('/api/boot', { cache: 'no-store' }).then(r => r.json(), () => null);
    if (now?.boot && now.boot !== r.boot) return location.reload();
  }
  btn.textContent = 'Not back after 20 s: check its window';
}
// Stop the server (its launcher window closes with it), then this window. Two clicks: the first arms it.
// A window the launcher opened can close itself; a browser that won't gets a "stopped" cover instead.
async function stopServer(btn) {
  if (!btn.classList.contains('armed')) {
    btn.classList.add('armed');
    btn.textContent = 'Click again to stop Cleon';
    setTimeout(() => { if (!btn.disabled) { btn.classList.remove('armed'); btn.textContent = 'Stop server'; } }, 4000);
    return;
  }
  btn.disabled = true;
  btn.textContent = 'Stopping…';
  const r = await fetch('/api/stop', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
    .then(r => r.json(), () => null);
  if (!r?.ok) { btn.textContent = "Couldn't reach the server"; return; }
  standDown = true;
  window.close();
  document.body.insertAdjacentHTML('beforeend', '<div class="stopped-cover"><div>Cleon is stopped.<br>Close this window; the desktop icon starts it again.</div></div>');
}

/* ---------- Resources: CPU, RAM, GPU/VRAM, disks, Ollama, and the processes using them ---------- */
const RES_HISTORY = 60; // samples ≈ 10 minutes at the 10s poll
let resSort = (() => { try { return localStorage.getItem('mc.resSort') || 'ram'; } catch { return 'ram'; } })();
const gb = b => b == null ? '—' : b >= 2 ** 40 ? `${(b / 2 ** 40).toFixed(1)} TB` : b >= 2 ** 30 ? `${(b / 2 ** 30).toFixed(1)} GB` : `${Math.round(b / 2 ** 20)} MB`;
const pctTxt = p => p == null ? '—' : `${p < 10 ? p.toFixed(1) : Math.round(p)}%`;
// Severity reads in words as well as color: never color alone.
const level = p => p >= 95 ? ['crit', 'critical'] : p >= 80 ? ['high', 'high'] : ['ok', ''];

// Sparkline: muted line, current value as an accent dot; each column carries a hover title.
function spark(hist, key, fmt) {
  const pts = hist.map(h => h[key]).filter(v => v != null);
  if (pts.length < 2) return '<svg class="res-spark"></svg>';
  const max = Math.max(100, ...pts), W = 120, H = 26, x = i => (i / (RES_HISTORY - 1)) * W;
  const y = v => H - 2 - (v / max) * (H - 4);
  const line = hist.map((h, i) => h[key] == null ? null : `${x(i)},${y(h[key])}`).filter(Boolean).join(' ');
  const last = hist.at(-1)[key];
  const cols = hist.map((h, i) => `<rect x="${x(i) - W / RES_HISTORY / 2}" y="0" width="${W / RES_HISTORY}" height="${H}"><title>${new Date(h.at).toLocaleTimeString([], { hour12: false })} · ${fmt(h[key])}</title></rect>`).join('');
  return `<svg class="res-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="${line}"/>${last != null ? `<circle cx="${x(hist.length - 1)}" cy="${y(last)}" r="2.2"/>` : ''}${cols}</svg>`;
}
function statTile(label, value, sub, pct, hist, key, fmt) {
  const [cls, word] = level(pct ?? 0);
  return `<div class="res-tile ${cls}"><div class="res-label">${esc(label)}${word ? ` <span class="res-word">${word}</span>` : ''}</div>
    <div class="res-value">${value}</div><div class="res-sub">${sub}</div>
    ${pct != null ? `<div class="res-meter"><i style="width:${Math.min(100, pct)}%"></i></div>` : ''}
    ${hist ? spark(hist, key, fmt) : ''}</div>`;
}
// A sample's tiles (`h`, its history, adds sparklines), for this machine and each peer.
function resTiles(r, h) {
  const g = r.gpu, memPct = 100 * r.mem.used / r.mem.total, vramPct = g ? 100 * g.memUsed / g.memTotal : null;
  return [
    statTile('CPU', pctTxt(r.cpu.pct), `${r.cpu.cores} threads`, r.cpu.pct, h, 'cpu', pctTxt),
    statTile('RAM', gb(r.mem.used), `of ${gb(r.mem.total)} · ${Math.round(memPct)}%`, memPct, h, 'mem', pctTxt),
    g ? statTile('GPU', pctTxt(g.util), esc(g.name.replace(/^NVIDIA (GeForce )?/, '')), g.util, h, 'gpu', pctTxt) : '',
    g ? statTile('VRAM', gb(g.memUsed), `of ${gb(g.memTotal)} · ${Math.round(vramPct)}%`, vramPct, h, 'vram', pctTxt) : '',
    g ? statTile('GPU temp · power', `${g.temp}°C`, `${Math.round(g.power)} W`, null, h, 'temp', v => `${v}°C`) : '',
    ...r.disks.map(d => statTile(`Disk ${d.drive}`, `${gb(d.free)} free`, `of ${gb(d.total)}`, 100 * (1 - d.free / d.total), null)),
  ].join('');
}
function ollamaLine(r) {
  const unload = m => { const ms = Date.parse(m.until) - Date.now(); return ms > 0 ? ` · unloads in ${mins(ms)}` : ''; };
  // Only called when Ollama answered (`ollama` is not null): null prints no line at all.
  return !r.ollama.length ? '<span class="res-dim">Ollama: no models loaded</span>'
    : 'Ollama: ' + r.ollama.map(m => `<b>${esc(m.name)}</b> · ${gb(m.vram)} VRAM${m.vram < m.size ? ` + ${gb(m.size - m.vram)} RAM` : ''}${unload(m)}`).join(' · ');
}
function procTable(r, limit) {
  // Process table, grouped by app; labelled processes (Claude sessions) keep their own rows.
  const group = $('#res-group').checked, rows = new Map();
  for (const p of r.procs) {
    const key = p.label ?? (group ? p.name : `${p.name}#${p.pid}`);
    const row = rows.get(key) ?? rows.set(key, { name: p.label ?? p.name, pid: p.pid, n: 0, ram: 0, vram: null, cpu: null, gpu: null }).get(key);
    row.n++; row.ram += p.ram ?? 0;
    for (const k of ['vram', 'cpu', 'gpu']) if (p[k] != null) row[k] = (row[k] ?? 0) + p[k];
  }
  const list = [...rows.values()].sort((a, b) => (b[resSort] ?? -1) - (a[resSort] ?? -1)).slice(0, limit);
  const top = Math.max(...list.map(x => x[resSort] ?? 0), 1e-9);
  const cell = (row, k, fmt) => `<td class="${k === resSort ? 'sorted' : ''}">${fmt(row[k])}${k === resSort && row[k] ? `<i class="res-bar" style="width:${100 * row[k] / top}%"></i>` : ''}</td>`;
  const attributed = r.procs.reduce((a, p) => a + (p.cpu ?? 0), 0);
  const hidden = r.cpu.pct != null && r.sources.cpu ? Math.max(0, r.cpu.pct - attributed) : null;
  return `<table><thead><tr><th>Process</th><th>CPU</th><th>RAM</th><th>VRAM</th><th>GPU</th></tr></thead><tbody>${list.map(x => `<tr>
    <td class="pname" title="${esc(x.name)}${x.n > 1 ? ` · ${x.n} processes` : ` · pid ${x.pid}`}">${esc(x.name)}${x.n > 1 ? ` <span class="res-dim">×${x.n}</span>` : ''}</td>
    ${cell(x, 'cpu', pctTxt)}${cell(x, 'ram', gb)}${cell(x, 'vram', gb)}${cell(x, 'gpu', pctTxt)}</tr>`).join('')}</tbody></table>`
    // CPU Windows won't attribute (protected processes like the WSL VM) is shown, not hidden.
    + (hidden >= 1 ? `<div class="res-note">${pctTxt(hidden)} CPU is in protected processes Windows won't attribute (WSL/Docker VM, Defender, system services).</div>` : '')
    + (!r.sources.cpu ? '<div class="res-note">Per-process CPU appears from the second sample on.</div>' : '');
}
// Each machine's process table folds away under its heading; which ones are folded is kept in this browser.
let resFolded = (() => { try { return new Set(JSON.parse(localStorage.getItem('mc.resFolded')) ?? []); } catch { return new Set(); } })();
const procBox = (key, r, limit, label) => `<details class="res-fold" data-fold="${esc(key)}"${resFolded.has(key) ? '' : ' open'}>
  <summary>${label} <span class="res-dim">· top ${Math.min(limit, r.procs.length)} of ${r.procs.length}</span></summary>${procTable(r, limit)}</details>`;
// One function builds every machine's block, this machine's and each peer's, in one order: heading with the sample
// time, tiles, the Ollama line (only when Ollama answers), then the process fold. `name` is already-safe heading HTML,
// `key` is '' for this machine and the peer's name otherwise. An unreachable peer keeps its place, dimmed, with its reason.
const RES_TOP = 10;
function machineBlock({ name, sample: s, reason, hist, key }) {
  if (!s) return `<section class="res-mach res-peer off"><h3>${name}</h3><div class="res-dim">${esc(reason)}</div></section>`;
  return `<section class="res-mach${key ? ' res-peer' : ''}"><h3>${name} <span class="res-dim">sampled ${ago(s.at)}</span></h3>
    <div class="res-tiles">${resTiles(s, hist)}</div>${s.ollama != null ? `<div class="res-ollama">${ollamaLine(s)}</div>` : ''}
    <div class="res-procs">${procBox(key, s, RES_TOP, 'Processes')}</div></section>`;
}
// A narrow panel stacks each table row as label/value pairs (CSS); the labels come from the header row, stamped on each cell.
function labelCells(root) {
  root.querySelectorAll('table').forEach(t => {
    const labels = [];
    t.querySelectorAll('thead tr:first-child th').forEach(th => { for (let i = 0; i < (th.colSpan || 1); i++) labels.push(th.textContent.trim()); });
    t.querySelectorAll('tbody tr').forEach(tr => { let i = 0; for (const td of tr.cells) { td.dataset.h = td.colSpan >= labels.length ? '' : labels[i] ?? ''; i += td.colSpan || 1; } });
  });
}
function renderResources() {
  const r = state.res;
  if (!r) return;
  // Each peer (MC_PEERS) is a block of its own beside this machine's (the CSS lays the row out by the panel's width),
  // its numbers never mixed into this machine's.
  const peers = r.peers ?? [];
  $('#res-machines').dataset.n = peers.length > 3 ? 'many' : String(1 + peers.length);
  $('#res-machines').innerHTML = machineBlock({ name: 'This machine', sample: r, hist: state.resHist, key: '' })
    + peers.map(({ machine, sample, reason }) => machineBlock({ name: machineChip(machine).trim(), sample, reason, key: machine })).join('');
  // 'toggle' doesn't bubble, and every render replaces the boxes: bind each one again.
  document.querySelectorAll('#res-machines details.res-fold').forEach(d => d.ontoggle = () => {
    if (d.open) resFolded.delete(d.dataset.fold); else resFolded.add(d.dataset.fold);
    try { localStorage.setItem('mc.resFolded', JSON.stringify([...resFolded])); } catch { /* not remembered */ }
  });
  document.querySelectorAll('#res-sort button').forEach(b => b.classList.toggle('on', b.dataset.k === resSort));
  labelCells($('#res-machines'));
}
async function pollResources() {
  if (!isOpen('resources')) return;
  const r = await api('/api/resources');
  if (!r) return;
  if (r.at !== state.res?.at)
    state.resHist = [...(state.resHist ?? []), { at: r.at, cpu: r.cpu.pct, mem: 100 * r.mem.used / r.mem.total,
      gpu: r.gpu?.util ?? null, vram: r.gpu ? 100 * r.gpu.memUsed / r.gpu.memTotal : null, temp: r.gpu?.temp ?? null }].slice(-RES_HISTORY);
  // Always the latest answer: a peer's sample (`peers`) can be newer even when this machine's is the same one.
  state.res = r;
  renderResources();
}
document.querySelectorAll('#res-sort button').forEach(b => b.onclick = () => {
  resSort = b.dataset.k;
  try { localStorage.setItem('mc.resSort', resSort); } catch { /* not remembered */ }
  renderResources();
});
$('#res-group').onchange = renderResources;

/* ---------- Docker: what's running, what its disk holds, and cleanup ---------- */
// Tile cleanup buttons arm on the first click and act on the second (within 4s). Images are
// marked instead (any number, no timeout) and deleted together from one confirm bar. All of it
// lives here so the 10s re-render doesn't reset it.
const dk = { armed: null, armedUntil: 0, busy: null, msg: null, marked: new Map(), batch: null };
const imgKey = i => `${i.id}|${i.ref}`;
const siBytes = s => { const m = String(s).match(/^([\d.]+)\s*([kKMGT]?)B/); return m ? Number(m[1]) * 1000 ** ({ '': 0, k: 1, K: 1, M: 2, G: 3, T: 4 }[m[2]]) : 0; };
// Space a set of marked rows frees: an image's layers go only when every tag of it is marked.
function markedFrees(images) {
  const ids = new Set([...dk.marked.values()].map(m => m.id));
  return [...ids].reduce((a, id) => {
    const tags = images.filter(i => i.id === id);
    return a + (tags.every(i => dk.marked.has(imgKey(i))) ? tags[0].unique ?? tags[0].size : 0);
  }, 0);
}
const when = ms => ms ? new Date(ms).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }) : null;
const PRUNES = { containers: 'clear stopped', build: 'clear cache', volumes: 'clear unnamed', dangling: 'clear untagged' };
function dkBtn(key, label, freed, payload, disabled = '') {
  const armed = dk.armed === key && Date.now() < dk.armedUntil, busy = dk.busy === key;
  return `<button class="dk-btn ${armed ? 'armed' : ''} ${busy ? 'busy' : ''}" data-key="${esc(key)}" data-payload="${esc(JSON.stringify(payload))}"
    ${disabled || dk.busy ? 'disabled' : ''} title="${esc(disabled || (armed ? 'Click again to confirm' : `Frees about ${gb(freed)}`))}">${busy ? 'working…' : armed ? `confirm · ${gb(freed)}` : esc(label)}</button>`;
}
function dkTile(label, t, prune, sub) {
  const pct = t.size ? 100 * t.reclaimable / t.size : 0;
  return `<div class="res-tile dk-tile"><div class="res-label">${esc(label)} <span class="res-dim">${t.count}</span></div>
    <div class="res-value">${gb(t.size)}</div><div class="res-sub">${sub ?? `${gb(t.reclaimable)} reclaimable`}</div>
    <div class="res-meter" title="${Math.round(pct)}% reclaimable"><i style="width:${pct}%"></i></div>
    ${prune && t.reclaimable > 0 ? dkBtn(`prune:${prune}`, PRUNES[prune], t.reclaimable, { what: prune }) : ''}</div>`;
}
function renderDocker() {
  const d = state.docker;
  if (!d) return;
  $('#dk-at').textContent = d.up ? `engine ${d.version} · sampled ${ago(d.at)}` : 'not running';
  $('#dk-msg').innerHTML = dk.msg ? `<span class="${dk.msg.ok ? '' : 'dk-err'}">${esc(dk.msg.text)}</span>` : '';
  // The disk file grows with use and never shrinks on its own; show it against what Docker holds.
  const held = d.up ? Object.values(d.totals).reduce((a, t) => a + t.size, 0) : null;
  const shrink = `${d.disk?.path}\n\nTo shrink it: quit Docker Desktop, run "wsl --shutdown", then compact the file from an admin shell (Optimize-VHD -Mode Full, or diskpart: compact vdisk).`;
  const diskTile = d.disk ? `<div class="res-tile dk-tile ${held != null && d.disk.size > 2 * held + 2 ** 30 ? 'high' : ''}"><div class="res-label">Disk file</div>
    <div class="res-value">${gb(d.disk.size)}</div><div class="res-sub">${held != null ? `Docker holds ${gb(held)}` : 'docker_data.vhdx'}</div>
    ${held != null ? `<div class="res-meter"><i style="width:${Math.min(100, 100 * held / d.disk.size)}%"></i></div>` : ''}
    <div class="res-note" title="${esc(shrink)}">doesn't shrink when Docker frees space ⓘ</div></div>` : '';
  if (!d.up) {
    $('#dk-tiles').innerHTML = `<div class="placeholder">Docker isn't running${d.error ? ` (${esc(d.error)})` : ''}.</div>${diskTile}`;
    $('#dk-containers').innerHTML = $('#dk-images').innerHTML = '';
    return;
  }
  const T = d.totals, untagged = d.images.filter(i => !i.ref);
  $('#dk-tiles').innerHTML = [
    dkTile('Images', T.images, untagged.length ? 'dangling' : null, `${gb(T.images.reclaimable)} unused · delete below`),
    dkTile('Containers', T.containers, 'containers', `${d.containers.filter(c => c.state === 'running').length} running`),
    dkTile('Volumes', T.volumes, 'volumes', `${gb(T.volumes.reclaimable)} in unnamed volumes`),
    dkTile('Build cache', T.build, 'build'),
    diskTile,
  ].join('');
  $('#dk-containers').innerHTML = d.containers.length ? `<table><thead><tr><th>Container</th><th>Image</th><th>Status</th><th>CPU</th><th>Memory</th></tr></thead><tbody>${
    d.containers.map(c => `<tr class="${c.state === 'running' ? '' : 'dk-stopped'}">
      <td class="pname">${c.state === 'running' ? '<i class="dk-dot"></i>' : ''}${esc(c.name)}</td><td class="pname">${esc(c.image)}</td>
      <td>${esc(c.status)}</td><td>${c.cpu != null ? pctTxt(c.cpu) : '—'}</td><td>${c.mem != null ? gb(c.mem) : '—'}</td></tr>`).join('')}</tbody></table>`
    : '<div class="res-dim">No containers.</div>';
  // Images: least recently used first (never seen, then oldest), the likeliest to delete.
  const imgs = [...d.images].sort((a, b) => (a.lastUsed ?? 0) - (b.lastUsed ?? 0) || b.size - a.size || imgKey(a).localeCompare(imgKey(b)));
  for (const k of dk.marked.keys()) if (!d.images.some(i => imgKey(i) === k)) dk.marked.delete(k);
  const n = dk.marked.size, b = dk.batch;
  const bar = b ? `<div class="dk-batch busy">Deleting ${b.done + 1} of ${b.total}…</div>`
    : n ? `<div class="dk-batch">Delete ${n} image${n > 1 ? 's' : ''} · frees ${gb(markedFrees(d.images))}
        <button class="dk-btn dk-go">confirm</button><button class="dk-btn dk-cancel">cancel</button></div>` : '';
  $('#dk-images').innerHTML = `<table><thead><tr><th>Image</th><th>Size</th><th>Pulled</th><th>Last used</th><th></th></tr></thead><tbody>${
    imgs.map(i => `<tr class="${dk.marked.has(imgKey(i)) ? 'dk-marked' : ''}"><td class="pname" title="${esc(i.id)}">${esc(i.ref ?? `<untagged> ${i.id.replace('sha256:', '').slice(0, 12)}`)}${i.containers ? ` <span class="chip c-busy">${i.containers} container${i.containers > 1 ? 's' : ''}</span>` : ''}</td>
      <td title="${esc(`${gb(i.unique)} unique to this image`)}">${gb(i.size)}</td>
      <td title="${esc(i.created ? `built ${when(i.created)}` : '')}">${esc(when(i.pulled) ?? '—')}</td>
      <td title="${esc(i.lastUsed ? ago(i.lastUsed) : '')}">${i.lastUsed ? esc(when(i.lastUsed)) : '<span class="res-dim">not seen yet</span>'}</td>
      <td>${(why => `<button class="dk-btn dk-mark" data-k="${esc(imgKey(i))}" ${why || b ? 'disabled' : ''} title="${esc(why || (dk.marked.has(imgKey(i)) ? 'Unmark' : 'Mark for deletion'))}">${dk.marked.has(imgKey(i)) ? '✕ unmark' : 'delete'}</button>`)(i.containers ? 'A container uses this image; remove it first' : '')}</td></tr>`).join('')}</tbody></table>
    ${bar}<div class="res-note">Last used = the last container start Cleon saw (it watches while running; Docker doesn't keep this), or a container that still exists.</div>`;
  labelCells($('#dk-body'));
}
async function pollDocker() {
  if (!isOpen('docker') || dk.batch) return; // rows hold still until a batch delete finishes
  state.docker = await api('/api/docker') ?? state.docker;
  renderDocker();
}
$('#dk-body').addEventListener('click', async e => {
  const b = e.target.closest('.dk-btn');
  if (!b || b.disabled) return;
  if (b.classList.contains('dk-mark')) {
    const k = b.dataset.k, i = state.docker.images.find(i => imgKey(i) === k);
    if (dk.marked.has(k)) dk.marked.delete(k); else if (i) dk.marked.set(k, { id: i.id, ref: i.ref });
    dk.msg = null;
    return renderDocker();
  }
  if (b.classList.contains('dk-cancel')) { dk.marked.clear(); return renderDocker(); }
  if (b.classList.contains('dk-go')) return deleteMarked();
  const key = b.dataset.key;
  if (dk.armed !== key || Date.now() > dk.armedUntil) {
    Object.assign(dk, { armed: key, armedUntil: Date.now() + 4000 });
    renderDocker();
    setTimeout(() => { if (dk.armed === key && Date.now() >= dk.armedUntil) { dk.armed = null; renderDocker(); } }, 4100);
    return;
  }
  Object.assign(dk, { armed: null, busy: key, msg: null });
  renderDocker();
  const url = key.startsWith('prune:') ? '/api/docker/prune' : '/api/docker/image-rm';
  const r = await fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: b.dataset.payload })
    .then(r => r.json()).catch(() => ({ ok: false, reason: 'no response' }));
  dk.busy = null;
  dk.msg = { ok: r.ok, text: r.ok ? `Done · freed ${r.freed}` : `Failed: ${r.reason}` };
  await pollDocker();
});

// One at a time, so each result is known; a failure doesn't stop the rest.
async function deleteMarked() {
  const todo = [...dk.marked.values()], failed = [];
  let freed = 0;
  dk.batch = { done: 0, total: todo.length };
  dk.msg = null;
  renderDocker();
  for (const m of todo) {
    const r = await fetch('/api/docker/image-rm', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(m) })
      .then(r => r.json()).catch(() => ({ ok: false, reason: 'no response' }));
    if (r.ok) freed += siBytes(r.freed); else failed.push(`${m.ref ?? m.id.slice(7, 19)}: ${r.reason}`);
    dk.batch.done++;
    renderDocker();
  }
  const ok = todo.length - failed.length;
  dk.marked.clear();
  dk.batch = null;
  dk.msg = { ok: !failed.length, text: `Deleted ${ok} of ${todo.length} · freed ${gb(freed)}${failed.length ? ` · failed: ${failed.join('; ')}` : ''}` };
  await pollDocker();
}

/* ---------- Activity: what Cleon is checking, drawn live ---------- */
// Cleon sits in the middle and each thing it checks is a node around it: Claude sessions, herdr
// sessions, web services and local tools, with this page on its own at the left. Every check is a dot
// that goes out to its node on one lane, waits there as long as the check really took, and comes back
// on the other: green answered, amber answered no (a non-zero exit, an HTTP 4xx), red failed or
// stopped, grey nothing new (an unchanged transcript). The page's requests come in from the left.
// Events replay ACT_LAG behind real time, so a check that started and finished between two polls still
// makes its whole trip. Drawing runs only while the panel is shown and the window is visible.
const ACT_LAG = 1500, ACT_TRIP = 520, ACT_MAX_DOTS = 900, ACT_KEEP = 60_000;
const ACT_GROUPS = ['claude', 'herdr', 'web', 'local'];
const ACT_GROUP_LABEL = { claude: 'Claude sessions', herdr: 'herdr', web: 'web services', local: 'local tools' };
const ACT_NAMES = { git: 'git · repos', github: 'GitHub', bitbucket: 'Bitbucket', linear: 'Linear', ollama: 'Ollama', docker: 'Docker',
  windows: 'Windows', vscode: 'VS Code', terminal: 'Git Bash', page: 'this page', herdr: 'herdr', 'claude:ended': 'ended sessions' };
// Neutral: out (a check on its way) and page; status: ok, no (answered no), fail; cached is quiet. Filled from PAL.
const ACT_COLOR = { out: '', page: '', ok: '', no: '', fail: '', cached: '' };
const actColors = () => Object.assign(ACT_COLOR, { out: PAL.accent, page: PAL.text, ok: PAL.ok, no: PAL.working, fail: PAL.danger, cached: PAL.muted });
actColors();
const ACT_WORD = { ok: 'answered', no: 'answered no', fail: 'failed', cached: 'nothing new' };
const act = { pid: null, rev: 0, at: 0, offset: 0, from: 0, events: new Map(), queue: [], nodes: {}, merged: {}, samples: [], io: [],
  dots: [], pos: new Map(), heat: new Map(), alarm: new Map(), pings: [], lastPing: 0, lastFrame: 0, focus: null, hover: null,
  paused: false, pausedAt: 0, raf: 0, busy: false, dropped: 0,
  // Drawing: the still layer and whether it needs redrawing, the layout, and who is waiting on an answer.
  layer: null, dirty: true, drawn: false, L: null, waiting: new Map(), turning: new Set(), waitSig: '' };

const actGroup = id => id.startsWith('claude:') ? 'claude' : id.startsWith('herdr') ? 'herdr'
  : ['linear', 'bitbucket', 'github', 'ollama'].includes(id) || id.startsWith('web:') ? 'web' : id === 'page' ? 'page' : 'local';
function actName(id) {
  if (ACT_NAMES[id]) return ACT_NAMES[id];
  if (id.startsWith('claude:')) return state.sessions.find(s => s.id === id.slice(7))?.name || `session ${id.slice(7, 15)}`;
  if (id.startsWith('herdr:')) return `herdr · ${id.slice(6)}`;
  return id.startsWith('web:') ? id.slice(4) : id;
}
// Claude sessions that have ended share one node, so the ring holds only the live ones. Until the
// session list has arrived (a busy server can take a while), none is taken for ended.
const actNode = id => id.startsWith('claude:') && id !== 'claude:ended' && state.sessions.length
  && !state.sessions.some(s => s.alive && s.id === id.slice(7)) ? 'claude:ended' : id;
const actNow = () => act.paused ? act.pausedAt : Date.now() + act.offset - ACT_LAG;
const actResult = e => e.cached ? 'cached' : e.result ?? 'ok';
const actMs = ms => ms == null ? '…' : ms < 1000 ? `${Math.round(ms)} ms` : `${(ms / 1000).toFixed(1)} s`;
const actWindowMin = () => Math.min(5, Math.max(0.5, (Date.now() + act.offset - act.from) / 60_000));

// Per-node totals from the server, with ended Claude sessions folded into one.
function actMerge(nodes) {
  const out = {};
  for (const [id, n] of Object.entries(nodes)) {
    const k = actNode(id), m = out[k] ??= { calls: 0, running: 0, ok: 0, no: 0, fail: 0, cached: 0, sumMs: 0, done: 0, maxMs: 0, routes: {} };
    for (const f of ['calls', 'running', 'ok', 'no', 'fail', 'cached']) m[f] += n[f] ?? 0;
    const done = (n.ok ?? 0) + (n.no ?? 0) + (n.fail ?? 0);
    m.sumMs += (n.avgMs ?? 0) * done; m.done += done; m.maxMs = Math.max(m.maxMs, n.maxMs ?? 0);
    for (const [r, c] of Object.entries(n.routes ?? {})) m.routes[r] = (m.routes[r] ?? 0) + c;
  }
  for (const m of Object.values(out)) m.avgMs = m.done ? m.sumMs / m.done : null;
  return out;
}

async function pollActivity() {
  if (!isOpen('activity') || document.hidden || act.busy) return;
  act.busy = true;
  try {
    const r = await api(`/api/activity?rev=${act.rev}&at=${act.at}`);
    if (!r) return;
    if (act.pid && r.pid !== act.pid) { // a restarted server starts its log over
      Object.assign(act, { pid: r.pid, rev: 0, at: 0, events: new Map(), queue: [], samples: [], dots: [] });
      return;
    }
    act.pid = r.pid;
    act.offset = r.now - Date.now();
    const vnow = actNow();
    for (const e of r.events) {
      const have = act.events.get(e.id);
      if (have) { Object.assign(have, e); continue; }
      act.events.set(e.id, e);
      if (e.at >= vnow - 300) act.queue.push(e); // older ones are history: listed, not animated
    }
    act.queue.sort((a, b) => a.at - b.at);
    for (const [id, e] of act.events) if (e.ms != null && e.at + e.ms < vnow - ACT_KEEP) act.events.delete(id);
    Object.assign(act, { rev: r.rev, nodes: r.nodes, merged: actMerge(r.nodes), from: r.from, io: r.io });
    act.samples = [...act.samples, ...r.samples].slice(-150);
    act.at = act.samples.at(-1)?.at ?? act.at;
    renderActivity();
  } finally {
    act.busy = false;
  }
}

function actSpark(values, fmt) {
  const pts = values.map((v, i) => [i, v]).filter(([, v]) => v != null);
  if (pts.length < 2) return '<svg class="res-spark"></svg>';
  const W = 120, H = 26, top = Math.max(...pts.map(([, v]) => v), 1e-9), x = i => (i / (values.length - 1)) * W, y = v => H - 2 - (v / top) * (H - 4);
  const [li, lv] = pts.at(-1);
  return `<svg class="res-spark" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none"><polyline points="${pts.map(([i, v]) => `${x(i)},${y(v)}`).join(' ')}"/>`
    + `<circle cx="${x(li)}" cy="${y(lv)}" r="2.2"><title>${esc(fmt(lv))}</title></circle></svg>`;
}
const actTile = (label, value, sub, values, fmt) => `<div class="res-tile"><div class="res-label">${esc(label)}</div>
  <div class="res-value">${value}</div><div class="res-sub">${sub}</div>${values ? actSpark(values, fmt) : ''}</div>`;

function renderActivity() {
  const s = act.samples, last = s.at(-1), minute = s.slice(-30);
  const perMin = k => Math.round(minute.reduce((a, x) => a + (x[k] ?? 0), 0) * 30 / Math.max(1, minute.length));
  const cores = navigator.hardwareConcurrency || 1;
  const [ia, ib] = act.io.slice(-2), ioMin = ia && ib && ib.at > ia.at ? k => (ib[k] - ia[k]) * 60_000 / (ib.at - ia.at) : null;
  const calls = Object.values(act.merged).reduce((a, n) => a + n.calls, 0);
  $('#act-at').textContent = calls ? `${calls.toLocaleString()} checks in ${Math.round(actWindowMin() * 10) / 10} min` : '';
  $('#act-tiles').innerHTML = !last ? '<div class="placeholder">Listening… (the first sample takes 2 s)</div>' : [
    actTile('Cleon CPU', pctTxt(last.cpu), `of one core · ${pctTxt(last.cpu / cores)} of all ${cores}`, s.map(x => x.cpu), pctTxt),
    actTile('Memory', gb(last.rss), `JS heap ${gb(last.heap)}`, s.map(x => x.rss), gb),
    actTile('Held up', actMs(last.lag), 'longest wait before Cleon could answer (last 2 s)', s.map(x => x.lag), actMs),
    actTile('Programs started', `${perMin('program')}/min`, 'git, herdr, gh, docker, Windows tools', s.map(x => x.program), v => `${v} in 2 s`),
    actTile('Web requests', `${perMin('web')}/min`, 'Linear, Bitbucket, GitHub, Ollama', s.map(x => x.web), v => `${v} in 2 s`),
    actTile('Session checks', `${perMin('session')}/min`, 'session files, pid checks, transcripts', s.map(x => x.session), v => `${v} in 2 s`),
    actTile('I/O', ioMin ? `${gb(ioMin('read'))}/min` : '—', ioMin ? `read · ${gb(ioMin('write'))}/min written (files and pipes)` : 'files and pipes; needs two readings 10 s apart', null),
  ].join('');
  const vnow = actNow();
  const rows = [...act.events.values()].filter(e => e.at <= vnow && (!act.focus || actNode(e.node) === act.focus))
    .sort((a, b) => b.at - a.at).slice(0, 80);
  $('#act-feed').innerHTML = (act.focus ? `<div class="act-focus">Only <b>${esc(actName(act.focus))}</b> · <button id="act-unfocus">show all</button></div>` : '')
    + (rows.length ? rows.map(e => {
      const res = e.ms == null ? 'run' : actResult(e);
      return `<div class="act-row r-${res}" title="${esc(`${e.what}${e.why ? ` · ${e.why}` : ''} · asked by ${e.route ?? 'background work'}`)}">
        <span class="act-t">${new Date(e.at).toLocaleTimeString([], { hour12: false })}</span>
        <span class="act-w"><b>${esc(actName(actNode(e.node)))}</b> ${esc(e.what)}${e.why ? ` <em>${esc(e.why)}</em>` : ''}</span>
        <span class="act-ms">${actMs(e.ms)}</span></div>`;
    }).join('') : '<div class="placeholder">Nothing yet.</div>');
  $('#act-unfocus')?.addEventListener('click', () => { act.focus = null; renderActivity(); });
  act.dirty = true; // node labels carry the new totals
}

// Where each node sits: an ellipse around the hub, starting at the upper left and running clockwise
// through the groups in order, with a gap between groups; the page alone at the left.
function actPlace(W, H) {
  const ids = new Set(Object.keys(act.merged));
  for (const s of state.sessions) if (s.alive) ids.add(`claude:${s.id}`);
  ids.delete('page');
  const order = [...ids].sort((a, b) => ACT_GROUPS.indexOf(actGroup(a)) - ACT_GROUPS.indexOf(actGroup(b)) || actName(a).localeCompare(actName(b)));
  const cx = W / 2, cy = H / 2, rx = Math.max(60, W / 2 - 80), ry = Math.max(40, H / 2 - 48); // room for two label lines
  const slots = [];
  order.forEach((id, i) => { if (i && actGroup(id) !== actGroup(order[i - 1])) slots.push(null); slots.push(id); });
  const gap = 0.42, span = 2 * Math.PI - 2 * gap, step = slots.length > 1 ? span / (slots.length - 1) : 0;
  const target = new Map([['page', { x: cx - rx, y: cy, a: Math.PI }]]);
  slots.forEach((id, i) => { if (id) { const a = Math.PI + gap + i * step; target.set(id, { x: cx + rx * Math.cos(a), y: cy + ry * Math.sin(a), a }); } });
  let moving = false; // nodes still gliding to new places
  for (const [id, t] of target) {
    const p = act.pos.get(id);
    if (!p) { act.pos.set(id, { ...t }); continue; }
    const dx = t.x - p.x, dy = t.y - p.y;
    if (Math.abs(dx) + Math.abs(dy) > 0.3) { p.x += dx * 0.12; p.y += dy * 0.12; moving = true; } else { p.x = t.x; p.y = t.y; }
    p.a = t.a;
  }
  for (const id of act.pos.keys()) if (!target.has(id)) act.pos.delete(id);
  return { cx, cy, rx, ry, moving };
}
const actRadius = id => { const n = act.merged[id]; return 5 + Math.min(9, 2 * Math.log2(1 + (n ? n.calls / actWindowMin() : 0))); };

// A point along a slightly bowed lane from a to b; side +1 for out, -1 for back, so they don't overlap.
function actLane(a, b, k, side) {
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1, bow = Math.min(16, len * 0.07) * side;
  const c = { x: (a.x + b.x) / 2 - (dy / len) * bow, y: (a.y + b.y) / 2 + (dx / len) * bow };
  const u = 1 - k;
  return { x: u * u * a.x + 2 * u * k * c.x + k * k * b.x, y: u * u * a.y + 2 * u * k * c.y + k * k * b.y };
}
const actEase = k => { k = Math.min(1, Math.max(0, k)); return k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2; };
const actDot = (ctx, p, color, alpha) => {
  ctx.globalAlpha = alpha * 0.25; ctx.fillStyle = color; ctx.beginPath(); ctx.arc(p.x, p.y, 5, 0, 7); ctx.fill();
  ctx.globalAlpha = alpha; ctx.beginPath(); ctx.arc(p.x, p.y, 2.4, 0, 7); ctx.fill();
};

// Each frame moves the dots on; the still parts (ring, labels, hub) are drawn into a layer only when
// they change (a poll, a hover, a resize), and nothing is drawn at all while nothing moves. 30 frames
// a second at most: smooth enough for a half-second trip, half the cost of 60.
function actFrame(ts) {
  act.raf = 0;
  if (!isOpen('activity') || document.hidden) return;
  if (ts - (act.lastFrame || 0) < 30) { act.raf = requestAnimationFrame(actFrame); return; }
  const stage = $('#act-stage'), cv = $('#act-canvas'), W = stage.clientWidth, H = stage.clientHeight, dpr = devicePixelRatio || 1;
  const dt = Math.min(100, ts - (act.lastFrame || ts)); act.lastFrame = ts;
  if (W && H) {
    if (cv.width !== Math.round(W * dpr) || cv.height !== Math.round(H * dpr)) { cv.width = Math.round(W * dpr); cv.height = Math.round(H * dpr); act.dirty = true; }
    if (act.dirty || act.L?.moving || !act.L) { act.L = actPlace(W, H); act.dirty = true; }
    const busy = actStep(dt);
    if (act.dirty) { actLayer(W, H, dpr); act.dirty = false; act.drawn = false; }
    if (busy || !act.drawn) { actDraw(cv.getContext('2d'), dpr); act.drawn = !busy; }
  }
  act.raf = requestAnimationFrame(actFrame);
}
function actStart() { if (!act.raf && isOpen('activity') && !document.hidden) act.raf = requestAnimationFrame(actFrame); }

// Moves every dot through its trip (out, waiting at the node, back) and says whether anything moves.
function actStep(dt) {
  const vnow = actNow();
  const decay = (m, ms) => { for (const [k, v] of m) { const n = v * Math.exp(-dt / ms); if (n < 0.02) m.delete(k); else m.set(k, n); } };
  decay(act.heat, 450); decay(act.alarm, 2500);
  // Launch what's due. With reduced motion, nodes still light up but no dots travel.
  while (!act.paused && act.queue.length && act.queue[0].at <= vnow) {
    const e = act.queue.shift(), node = actNode(e.node);
    act.heat.set(node, 1);
    if (motionStill()) continue;
    if (act.dots.length >= ACT_MAX_DOTS) { act.dropped++; continue; }
    act.dots.push({ e, node, phase: 'out', t0: e.at });
    if (vnow - act.lastPing > 140) { act.pings.push({ t0: vnow }); act.lastPing = vnow; }
  }
  const waiting = new Map(), turning = new Set();
  let moving = false;
  for (const d of act.dots) {
    if (!act.pos.has(d.node)) { d.done = true; continue; }
    if (d.phase === 'out' && vnow - d.t0 >= ACT_TRIP) { d.phase = 'wait'; d.t0 += ACT_TRIP; }
    if (d.phase === 'wait') {
      const end = d.e.ms != null ? d.e.at + d.e.ms : null;
      if (end == null || vnow < end) {
        waiting.set(d.node, (waiting.get(d.node) ?? 0) + 1);
        if (vnow - d.e.at <= 10_000) { turning.add(d.node); moving = true; } // a long one (a watcher) sits still
        continue;
      }
      d.phase = 'back'; d.t0 = Math.max(end, d.t0);
    }
    if (vnow - d.t0 >= ACT_TRIP) { d.done = true; if (actResult(d.e) === 'fail') act.alarm.set(d.node, 1); continue; }
    moving = true;
  }
  act.dots = act.dots.filter(d => !d.done);
  act.pings = act.pings.filter(pg => vnow - pg.t0 < 900);
  const sig = [...waiting].join(';');
  if (sig !== act.waitSig) { act.waitSig = sig; act.dirty = true; } // the "open" counts in the labels
  act.waiting = waiting; act.turning = turning;
  return !act.paused && (moving || act.pings.length > 0 || act.heat.size > 0 || act.alarm.size > 0);
}

// The still layer: group names, edges, node rings and labels, the hub.
function actLayer(W, H, dpr) {
  const c = act.layer ??= document.createElement('canvas');
  if (c.width !== Math.round(W * dpr) || c.height !== Math.round(H * dpr)) { c.width = Math.round(W * dpr); c.height = Math.round(H * dpr); }
  const ctx = c.getContext('2d'), { cx, cy, rx, ry } = act.L, faded = id => act.focus && id !== act.focus, win = actWindowMin();
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, W, H);
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.font = `500 ${Math.max(9, PAL.min)}px ${PAL.font.display}`;
  for (const g of ACT_GROUPS) {
    const as = [...act.pos].filter(([id]) => actGroup(id) === g).map(([, p]) => p.a);
    if (!as.length) continue;
    const a = as.reduce((x, y) => x + y, 0) / as.length;
    ctx.globalAlpha = 0.55; ctx.fillStyle = ACT_COLOR.cached;
    ctx.fillText(ACT_GROUP_LABEL[g].toUpperCase(), cx + rx * 0.62 * Math.cos(a), cy + ry * 0.62 * Math.sin(a));
  }
  ctx.strokeStyle = ACT_COLOR.out; ctx.lineWidth = 1;
  for (const [id, p] of act.pos) {
    ctx.globalAlpha = faded(id) ? 0.04 : 0.08;
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(p.x, p.y); ctx.stroke();
  }
  ctx.font = `600 ${Math.max(10, PAL.min)}px ${PAL.font.data}`;
  for (const [id, p] of act.pos) {
    const n = act.merged[id], r = actRadius(id), per = n ? n.calls / win : 0, w = act.waiting?.get(id), alpha = faded(id) ? 0.3 : 1;
    ctx.globalAlpha = alpha;
    ctx.fillStyle = kmRgba(PAL.surface2, 0.95); ctx.strokeStyle = id === 'page' ? ACT_COLOR.page : ACT_COLOR.out;
    ctx.lineWidth = id === act.focus || id === act.hover ? 2.5 : 1.5;
    ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fill(); ctx.stroke();
    const below = p.y >= cy || Math.abs(p.x - cx) > rx * 0.6, ty = below ? p.y + r + 10 : p.y - r - 18;
    const name = actName(id), label = name.length > 18 ? `${name.slice(0, 17)}…` : name;
    ctx.fillStyle = ACT_COLOR.page;
    ctx.fillText(label, p.x, ty);
    ctx.globalAlpha = alpha * 0.8; ctx.fillStyle = ACT_COLOR.cached;
    ctx.fillText(n ? `${per < 10 ? per.toFixed(1) : Math.round(per)}/min${n.avgMs != null ? ` · ${actMs(n.avgMs)}` : ''}${w ? ` · ${w} open` : ''}` : 'quiet', p.x, ty + 11);
  }
  const last = act.samples.at(-1);
  ctx.globalAlpha = 1; ctx.fillStyle = kmRgba(PAL.surface2, 0.95); ctx.strokeStyle = ACT_COLOR.out; ctx.lineWidth = 2;
  ctx.shadowColor = ACT_COLOR.out; ctx.shadowBlur = 12;
  ctx.beginPath(); ctx.arc(cx, cy, 24, 0, 7); ctx.fill(); ctx.stroke(); ctx.shadowBlur = 0;
  ctx.fillStyle = ACT_COLOR.out; ctx.font = `700 ${Math.max(9, PAL.min)}px ${PAL.font.display}`; ctx.fillText('CLEON', cx, cy);
  ctx.font = `${Math.max(10, PAL.min)}px ${PAL.font.data}`;
  if (last) { ctx.fillStyle = ACT_COLOR.cached; ctx.fillText(`${pctTxt(last.cpu)} cpu · ${gb(last.rss)}`, cx, cy + 36); }
  if (act.paused) { ctx.fillStyle = ACT_COLOR.no; ctx.fillText('paused (still recording)', cx, cy - 36); }
  if (act.dropped) { ctx.globalAlpha = 0.8; ctx.fillStyle = ACT_COLOR.cached; ctx.textAlign = 'right'; ctx.fillText(`${act.dropped} checks not drawn (too many at once)`, W - 6, H - 8); }
  ctx.globalAlpha = 1;
}

// One frame: the still layer, then what moves on top (lit edges, dots, hub pings, node glows).
function actDraw(ctx, dpr) {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, ctx.canvas.width, ctx.canvas.height);
  ctx.drawImage(act.layer, 0, 0);
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  const vnow = actNow(), { cx, cy } = act.L, faded = id => act.focus && id !== act.focus;
  ctx.strokeStyle = ACT_COLOR.out; ctx.lineWidth = 1;
  for (const [id, h] of act.heat) {
    const p = act.pos.get(id);
    if (!p) continue;
    ctx.globalAlpha = 0.3 * h * (faded(id) ? 0.15 : 1);
    ctx.beginPath(); ctx.moveTo(cx, cy); ctx.lineTo(p.x, p.y); ctx.stroke();
  }
  // Dots run from the hub's rim to the node's, so they never cover the hub or a node.
  for (const d of act.dots) {
    const p = act.pos.get(d.node);
    if (!p) continue;
    const len = Math.hypot(p.x - cx, p.y - cy) || 1, ux = (p.x - cx) / len, uy = (p.y - cy) / len, r = actRadius(d.node) + 2;
    const rim = { x: cx + ux * 26, y: cy + uy * 26 }, edge = { x: p.x - ux * r, y: p.y - uy * r };
    const page = d.e.kind === 'page', [a, b] = page ? [edge, rim] : [rim, edge], alpha = faded(d.node) ? 0.2 : 1;
    if (d.phase === 'out') actDot(ctx, actLane(a, b, actEase((vnow - d.t0) / ACT_TRIP), 1), page ? ACT_COLOR.page : ACT_COLOR.out, alpha);
    else if (d.phase === 'back') actDot(ctx, actLane(b, a, actEase((vnow - d.t0) / ACT_TRIP), 1), ACT_COLOR[actResult(d.e)], alpha);
    else if (vnow - d.e.at > 10_000) { // a long one (a watcher, a slow call): a dashed line while it's open
      ctx.globalAlpha = 0.35 * alpha; ctx.strokeStyle = ACT_COLOR.out; ctx.setLineDash([3, 5]);
      ctx.beginPath(); ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y); ctx.stroke(); ctx.setLineDash([]);
    }
  }
  for (const pg of act.pings) {
    const k = (vnow - pg.t0) / 900;
    ctx.globalAlpha = 0.5 * (1 - k); ctx.strokeStyle = ACT_COLOR.out; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.arc(cx, cy, 24 + 40 * k, 0, 7); ctx.stroke();
  }
  for (const [id, p] of act.pos) {
    const heat = act.heat.get(id) ?? 0, alarm = act.alarm.get(id) ?? 0, w = act.waiting?.get(id);
    if (heat < 0.02 && alarm < 0.05 && !w) continue;
    const r = actRadius(id), alpha = faded(id) ? 0.3 : 1, color = id === 'page' ? ACT_COLOR.page : ACT_COLOR.out;
    if (heat >= 0.02) { ctx.globalAlpha = alpha * heat * 0.6; ctx.fillStyle = color; ctx.beginPath(); ctx.arc(p.x, p.y, r - 2, 0, 7); ctx.fill(); }
    if (alarm >= 0.05) { ctx.globalAlpha = alpha * alarm; ctx.strokeStyle = ACT_COLOR.fail; ctx.lineWidth = 2; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.stroke(); }
    if (w) { // still waiting on an answer: an arc, turning while the wait is short
      const s0 = act.turning.has(id) ? vnow / 300 : -Math.PI / 2;
      ctx.globalAlpha = alpha; ctx.strokeStyle = ACT_COLOR.no; ctx.lineWidth = 1.5;
      ctx.beginPath(); ctx.arc(p.x, p.y, r + 4, s0, s0 + 1.6); ctx.stroke();
    }
  }
  ctx.globalAlpha = 1;
}

// Hover a node for its totals; click one to show only its checks in the feed (click it again, the hub
// or the background to show everything).
function actHit(ev) {
  const r = $('#act-canvas').getBoundingClientRect(), x = ev.clientX - r.left, y = ev.clientY - r.top;
  let best = null, bd = 18;
  for (const [id, p] of act.pos) { const d = Math.hypot(p.x - x, p.y - y); if (d < bd) { bd = d; best = id; } }
  return { id: best, x, y };
}
$('#act-canvas').addEventListener('mousemove', ev => {
  const { id, x, y } = actHit(ev), tip = $('#act-tip');
  if (act.hover !== id) { act.hover = id; act.dirty = true; }
  $('#act-canvas').style.cursor = id ? 'pointer' : 'default';
  if (!id) { tip.hidden = true; return; }
  const n = act.merged[id], win = actWindowMin();
  const routes = n ? Object.entries(n.routes).sort((a, b) => b[1] - a[1]).slice(0, 4) : [];
  tip.innerHTML = `<b>${esc(actName(id))}</b>${n ? `<div>${n.calls.toLocaleString()} checks in ${Math.round(win * 10) / 10} min · ${(n.calls / win).toFixed(1)}/min</div>
    <div>average ${actMs(n.avgMs)} · longest ${actMs(n.maxMs)}${n.running ? ` · ${n.running} open now` : ''}</div>
    <div>${['ok', 'no', 'fail', 'cached'].filter(k => n[k]).map(k => `<span class="r-${k}">${n[k]} ${ACT_WORD[k]}</span>`).join(' · ')}</div>
    <div class="act-tip-h">asked by</div>${routes.map(([rt, c]) => `<div>${esc(rt === 'background' ? 'background work (no page request)' : rt)} ×${c}</div>`).join('')}`
    : '<div>no checks in the last 5 min</div>'}`;
  tip.hidden = false;
  const st = $('#act-stage');
  tip.style.left = `${Math.min(x + 14, st.clientWidth - tip.offsetWidth - 4)}px`;
  tip.style.top = `${Math.min(y + 14, st.clientHeight - tip.offsetHeight - 4)}px`;
});
$('#act-canvas').addEventListener('mouseleave', () => { act.hover = null; act.dirty = true; $('#act-tip').hidden = true; });
$('#act-canvas').addEventListener('click', ev => { const { id } = actHit(ev); act.focus = id && id !== act.focus ? id : null; renderActivity(); });
$('#act-pause').addEventListener('click', e => {
  act.paused = !act.paused;
  if (act.paused) act.pausedAt = Date.now() + act.offset - ACT_LAG;
  else { const now = actNow(); act.queue = act.queue.filter(x => x.at >= now - 300); } // skip what happened while paused
  e.currentTarget.textContent = act.paused ? 'resume' : 'pause';
  e.currentTarget.classList.toggle('on', act.paused);
  act.dirty = true;
});
const actLegend = () => [['out', 'checking'], ['ok', 'answered'], ['no', 'answered no'], ['fail', 'failed'], ['cached', 'nothing new']]
  .map(([k, t]) => `<span><i style="background:${ACT_COLOR[k]}"></i>${t}</span>`).join('');
$('#act-legend').innerHTML = actLegend();
document.addEventListener('visibilitychange', () => { if (!document.hidden) { pollActivity(); actStart(); } });
setInterval(pollActivity, 1000);

/* ---------- Polling ---------- */
async function poll() {
  const [sessions, runs, herdr, orch, workers, attention, sessionAct, peers] = await Promise.all([api('/api/sessions'), api('/api/runs'),
    isOpen('herdr') || isOpen('flows') ? api('/api/herdr') : state.herdr,
    isOpen('flows') ? api('/api/orchestrators') : state.orch,
    isOpen('flows') ? api('/api/workers') : state.workers, api('/api/attention'),
    isOpen('sessions') ? api('/api/session-activity') : state.sessionAct, api('/api/peers')]);
  Object.assign(state, { sessions: sessions ?? [], runs, herdr, orch: orch ?? state.orch, workers: workers ?? state.workers,
    attention: attention ?? state.attention, sessionAct: sessionAct ?? state.sessionAct, peers: peers ?? state.peers });
  renderSessions(); renderHerdr(); renderFlows(); renderOrch(); renderWorkers(); renderStats(); refreshTiles();
  pollTaskTiles();
}
// Hidden, only GitHub is read (its review requests are a notice). The repo list (a git scan) is read only while a
// panel that shows it is on the board: Side, the Knowledge map's hubs, and Today's box detail while a box is selected.
async function pollSlow() {
  const hid = document.hidden, projs = !hid && (isOpen('side') || isOpen('knowledge') || (todayOn() && td.sel != null));
  const [projects, linear, github] = await Promise.all([projs ? api('/api/projects') : null, hid ? null : api('/api/linear'), api('/api/github')]);
  Object.assign(state, { github, ...(projs ? { projects: projects ?? [] } : {}), ...(hid ? {} : { linear }) });
  if (projs) { renderProjects(); if (td.sel) renderToday(); }
  if (!hid) renderLinear();
  renderGithub(); renderFlows(); renderStats();
  if (projs) { kmRequest(); kpGit(); } // the map's hubs and the side panel's project show git state
}

async function pollChecks() {
  if (!isOpen('flows') && !isOpen('side') && !isOpen('sessions')) return;
  const [checks, sessionPrs] = await Promise.all([api('/api/checks'), api('/api/session-prs')]);
  state.checks = checks ?? state.checks;
  state.sessionPrs = sessionPrs ?? state.sessionPrs;
  renderFlows(); renderSessions(); refreshTiles();
}

initBoard();
const tick = { poll: single(poll), slow: singleAgain(pollSlow), checks: single(pollChecks), metrics: single(pollMetrics),
  resources: single(pollResources), docker: single(pollDocker) };
tick.poll(); tick.slow(); tick.checks();
/* ---------- Process: where each merged ticket's time went, agent vs. you ---------- */
// Cyan = agent working, magenta = waiting on you (plan gate, then review→merge, which includes CI),
// grey = waiting while you were away (no prompt or answer from you for 3 h or more: nights, mostly).
// Stage times come from run-file mtimes, so they're approximate; "≈" marks a ticket with a missing or
// rewritten file.
const hrs = ms => ms == null ? '—' : ms < 3600e3 ? `${Math.round(ms / 60e3)}m` : `${(ms / 3600e3).toFixed(1)}h`;
const SEGS = [['planning', 'planning', 'agent'], ['gate', 'plan gate', 'you'], ['gateAway', 'plan gate while you were away', 'away'],
  ['implementing', 'implementing', 'agent'], ['selfReview', 'self-review', 'agent'], ['mergeWait', 'review → merge (you + CI)', 'you'],
  ['mergeAway', 'review → merge while you were away', 'away']];
const stoppedAtGate = t => (t.seg.gate ?? 0) + (t.seg.gateAway ?? 0) > 0;
function pmBar(parts, total) {
  return `<div class="pm-bar">${parts.filter(([, ms]) => ms > 0).map(([label, ms, who]) =>
    `<i class="pm-${who}" style="flex-grow:${ms / total}" title="${esc(`${label}: ${hrs(ms)}`)}"></i>`).join('')}</div>`;
}
const day = ms => new Date(ms).toLocaleDateString([], { month: 'short', day: 'numeric' });
let pmView = (() => { try { return localStorage.getItem('mc.pmView') || 'pipeline'; } catch { return 'pipeline'; } })();
let pmWeek = 'latest'; // 'latest', 'all', or a week's start (ms) as a string
const medianOf = xs => { const s = xs.filter(x => x != null).sort((a, b) => a - b); return s.length ? s[Math.floor((s.length - 1) / 2)] : null; };
// The lifecycle as you'd describe it: who holds the ticket at each stage, and what happens there.
const STAGES = [
  { k: 'planning', label: 'Planning', who: 'agent', says: ['agent reads the ticket', 'and drafts a plan'] },
  { k: 'gate', label: 'Plan gate', who: 'you', away: 'gateAway', says: ['you approve or', 'redirect the plan'] },
  { k: 'implementing', label: 'Implementing', who: 'agent', says: ['agent builds, tests', 'and opens the PR'] },
  { k: 'selfReview', label: 'Self-review', who: 'agent', says: ['a fresh agent checks', 'the PR and fixes it'] },
  { k: 'mergeWait', label: 'Review · merge', who: 'you', away: 'mergeAway', says: ['you review, CI runs,', 'then you merge'] },
];
// Plain-language readings of the selected tickets, most useful first.
function pmInsights(ts, stats, prevTs) {
  const out = [];
  const youTotal = stats.gate.total + stats.mergeWait.total;
  const all = STAGES.reduce((a, s) => a + stats[s.k].total, 0);
  if (youTotal) {
    const big = stats.mergeWait.total >= stats.gate.total ? 'mergeWait' : 'gate';
    const st = stats[big], n = ts.filter(t => (t.seg[big] ?? 0) > 0).length || 1;
    out.push(`Your biggest wait is <b>${big === 'gate' ? 'the plan gate' : 'review → merge'}</b>: ${Math.round(100 * st.total / youTotal)}% of the time tickets wait on you (${hrs(st.total)}).${st.median != null && st.median * n < st.total / 3 ? ` The median ticket waits only ${hrs(st.median)}, so a few long waits drive it.` : ''}`);
  }
  // A plan gate left open while you're away stalls a ticket before any work starts; a PR left to merge
  // overnight is already done. Only the first costs anything.
  const parked = ts.filter(t => (t.seg.gateAway ?? 0) > 0);
  if (parked.length) out.push(`${parked.length} of ${ts.length} tickets sat at a plan gate while you were away: <b>${hrs(parked.reduce((a, t) => a + t.seg.gateAway, 0))}</b> the agents could have spent implementing.${stats.planning.median != null ? ` Plans come back a median ${hrs(stats.planning.median)} after kickoff, so clearing the gates before you leave lets the night go to implementing.` : ''}`);
  const away = stats.gate.away + stats.mergeWait.away;
  if (away) out.push(`Tickets also waited ${hrs(away)} while you were away${stats.mergeWait.away ? `, ${hrs(stats.mergeWait.away)} of it for a merge (that costs nothing: the work was done)` : ''}. None of it counts as waiting on you.`);
  const gated = ts.filter(stoppedAtGate);
  if (gated.length) out.push(`Plan gates wait on you a median ${hrs(medianOf(gated.map(t => t.seg.gate)))} while you're around. ${gated.length} of ${ts.length} tickets stopped at one.`);
  const agentStages = STAGES.filter(s => s.who === 'agent').sort((a, b) => stats[b.k].total - stats[a.k].total);
  if (all) out.push(`Agents spend most of their time <b>${agentStages[0].label.toLowerCase()}</b> (${Math.round(100 * stats[agentStages[0].k].total / all)}% of all ticket time).`);
  const longest = [...ts].sort((a, b) => (b.seg.mergeWait ?? 0) - (a.seg.mergeWait ?? 0))[0];
  if (longest?.seg.mergeWait > 4 * 3600e3) out.push(`Longest wait for a merge while you were around: <b>${esc(longest.ticket)}</b>, ${hrs(longest.seg.mergeWait)} (that includes CI).`);
  const reworked = ts.filter(t => t.rework > 0);
  if (ts.length) {
    const most = [...ts].sort((a, b) => b.rework - a.rework)[0];
    out.push(`${reworked.length} of ${ts.length} PRs needed commits after opening${most.rework >= 4 ? `; <b>${esc(most.ticket)}</b> needed ${most.rework} (${most.size} lines changed — big PRs draw rework)` : ''}.`);
  }
  if (prevTs?.length) {
    const share = xs => { const y = xs.reduce((a, t) => a + t.seg.you, 0), g = xs.reduce((a, t) => a + t.seg.agent, 0); return y + g ? y / (y + g) : 0; };
    const [now, then] = [share(ts), share(prevTs)];
    out.push(`Your share of ticket time went from ${Math.round(100 * then)}% the prior week to ${Math.round(100 * now)}% — ${now < then ? 'less of the pipeline is waiting on you' : 'more of the pipeline is waiting on you'}.`);
  }
  return out;
}
function renderPipeline(m) {
  const weeks = m.weeks.map(w => w.week);
  const sel = pmWeek === 'all' ? null : pmWeek === 'latest' ? weeks[0] : Number(pmWeek);
  const ts = sel == null ? m.tickets : m.tickets.filter(t => weekStart(t.mergedAt) === sel);
  const prevWeek = sel != null ? weeks[weeks.indexOf(sel) + 1] : null;
  const prevTs = prevWeek != null ? m.tickets.filter(t => weekStart(t.mergedAt) === prevWeek) : null;
  const stats = Object.fromEntries(STAGES.map(s => {
    const vals = ts.filter(t => s.k !== 'gate' || stoppedAtGate(t)).map(t => t.seg[s.k]).filter(v => v != null);
    const away = s.away ? ts.reduce((a, t) => a + (t.seg[s.away] ?? 0), 0) : 0;
    return [s.k, { median: medianOf(vals), total: vals.reduce((a, v) => a + v, 0), away }];
  }));
  const all = STAGES.reduce((a, s) => a + stats[s.k].total, 0) || 1;
  const maxTotal = Math.max(...STAGES.map(s => stats[s.k].total)) || 1;
  // Node size = the stage's share of all ticket time (area-true: radius grows with the square root).
  const X = i => 80 + i * 168, Y = 74;
  const r = s => 10 + 26 * Math.sqrt(stats[s.k].total / maxTotal);
  const parts = [];
  STAGES.forEach((s, i) => parts.push(`<line class="pm-edge" x1="${X(i)}" y1="${Y}" x2="${X(i + 1)}" y2="${Y}"/>`));
  STAGES.forEach((s, i) => {
    const R = r(s), st = stats[s.k];
    const shape = s.who === 'you'
      ? `<polygon class="shape" points="${X(i)},${Y - R * 1.25} ${X(i) + R * 1.25},${Y} ${X(i)},${Y + R * 1.25} ${X(i) - R * 1.25},${Y}"/>`
      : `<circle class="shape" cx="${X(i)}" cy="${Y}" r="${R}"/>`;
    parts.push(`<g class="pm-node pm-${s.who}-node"><title>${esc(`${s.label} (${s.who === 'you' ? 'waiting on you' : 'agent'}): median ${hrs(st.median)} per ticket, ${hrs(st.total)} in total, ${Math.round(100 * st.total / all)}% of all ticket time${st.away ? `; another ${hrs(st.away)} while you were away, not counted` : ''}`)}</title>
      ${shape}
      <text class="pm-label" x="${X(i)}" y="18">${esc(s.label)}</text>
      <text class="pm-dur" x="${X(i)}" y="134">${Math.round(100 * st.total / all)}%</text>
      <text class="pm-share" x="${X(i)}" y="150">${hrs(st.total)} · median ${hrs(st.median)}</text>
      <text class="pm-says" x="${X(i)}" y="168">${esc(s.says[0])}</text>
      <text class="pm-says" x="${X(i)}" y="181">${esc(s.says[1])}</text>
      ${st.away ? `<text class="pm-away-note" x="${X(i)}" y="198">+${hrs(st.away)} while you were away</text>` : ''}</g>`);
  });
  const done = STAGES.length;
  parts.push(`<g class="pm-node pm-done-node"><circle class="shape" cx="${X(done)}" cy="${Y}" r="14"/><text class="pm-glyph" x="${X(done)}" y="${Y}">✓</text>
    <text class="pm-label" x="${X(done)}" y="18">Merged</text><text class="pm-dur" x="${X(done)}" y="134">${ts.length}</text>
    <text class="pm-share" x="${X(done)}" y="150">tickets</text><text class="pm-says" x="${X(done)}" y="168">lead time median</text>
    <text class="pm-says" x="${X(done)}" y="181">${hrs(medianOf(ts.map(t => t.seg.lead)))} kickoff → merge</text></g>`);
  const opts = [['latest', `Latest week (${day(weeks[0])})`], ...weeks.slice(1).map(w => [String(w), `Week of ${day(w)}`]), ['all', 'All weeks']];
  // The picker is fixed markup; its options are rebuilt only when the weeks change, so it never
  // closes or shifts under the cursor on a refresh.
  const key = opts.map(o => o.join('=')).join('|');
  if ($('#pm-week').dataset.key !== key) {
    $('#pm-week').innerHTML = opts.map(([v, l]) => `<option value="${v}">${esc(l)}</option>`).join('');
    $('#pm-week').dataset.key = key;
  }
  $('#pm-week').value = pmWeek;
  $('#pm-pipeline').innerHTML = `<div class="pm-explain">Each shape is a stage every ticket passes through, sized by its share of all ticket time. Below it: that share, the total hours, and the median per ticket. When the median is much smaller than the total suggests, a few long waits are driving it. Circles are agent work; diamonds are where tickets wait on you. Time a ticket waited while you were away (nights, mostly) is left out, and shown in grey under the diamond.</div>
    <svg class="pm-flow" viewBox="0 0 1000 206" preserveAspectRatio="xMidYMid meet">${parts.join('')}</svg>
    <div class="pm-insights">${pmInsights(ts, stats, prevTs).map(s => `<div>▸ ${s}</div>`).join('')}</div>
    <div class="res-note">Stage times come from when each run file was last written, plan-gate waits from worker transcripts, merges from ${esc(scmName())}. Approximate: a re-dispatched ticket's rewritten files drop out of the stage they cover. You're away during any gap of 3 h or more between your prompts or dialog answers in any Claude session.</div>`;
}
$('#pm-week').onchange = e => { pmWeek = e.target.value; renderMetrics(); };
// Monday 00:00 local, matching the server's weekOf.
const weekStart = ms => { const d = new Date(ms); d.setHours(0, 0, 0, 0); d.setDate(d.getDate() - ((d.getDay() + 6) % 7)); return d.getTime(); };
document.querySelectorAll('#pm-view button').forEach(b => b.onclick = () => {
  pmView = b.dataset.v;
  try { localStorage.setItem('mc.pmView', pmView); } catch { /* not remembered */ }
  renderMetrics();
});
function renderMetrics() {
  const m = state.metrics;
  document.querySelectorAll('#pm-view button').forEach(b => b.classList.toggle('on', b.dataset.v === pmView));
  for (const [id, v] of [['#pm-pipeline', 'pipeline'], ['#pm-pipe-head', 'pipeline'], ['#pm-tiles', 'table'], ['#pm-weeks', 'table'], ['#pm-tickets', 'table']])
    $(id).style.display = pmView === v ? '' : 'none';
  if (!m) { if (pmView === 'pipeline') $('#pm-pipeline').innerHTML = '<div class="placeholder">Reading runs, transcripts and GitHub… (the first read takes about 10 s)</div>'; return; }
  $('#pm-at').textContent = `${m.tickets.length} merged tickets · built ${ago(m.at)}`;
  if (!m.tickets.length) { $('#pm-tiles').innerHTML = $('#pm-pipeline').innerHTML = '<div class="placeholder">No merged orchestrated tickets yet.</div>'; return; }
  if (pmView === 'pipeline') return renderPipeline(m);
  const [cur, prev] = m.weeks;
  const share = w => (w.agent + w.you ? w.you / (w.agent + w.you) : 0);
  const pct = x => `${Math.round(100 * x)}%`;
  $('#pm-tiles').innerHTML = [
    ['Merged · latest week', String(cur.merged), `week of ${day(cur.week)}${prev ? ` · prior week ${prev.merged}` : ''}`],
    ['Median lead time', hrs(cur.medianLead), `kickoff → merged${prev ? ` · prior week ${hrs(prev.medianLead)}` : ''}`],
    ['Waiting on you', pct(share(cur)), `of ticket time, while you were around${prev ? ` · prior week ${pct(share(prev))}` : ''}`, share(cur)],
    ['Rework', (cur.rework / cur.merged).toFixed(1), `commits after PR opened, per PR · ${cur.reworked} of ${cur.merged} PRs`],
  ].map(([label, value, sub, meter]) => `<div class="res-tile ${meter != null ? 'pm-you-tile' : ''}"><div class="res-label">${esc(label)}</div>
    <div class="res-value">${esc(value)}</div><div class="res-sub" title="${esc(sub)}">${esc(sub)}</div>
    ${meter != null ? `<div class="res-meter"><i style="width:${100 * meter}%"></i></div>` : ''}</div>`).join('');
  const weekTotal = w => w.agent + w.you + (w.away ?? 0);
  const maxWeek = Math.max(...m.weeks.map(weekTotal)) || 1;
  $('#pm-weeks').innerHTML = `<div class="pm-explain">Each bar is one week's merged tickets: cyan is time agents spent working, magenta is time tickets sat waiting on you (plan gates, then review → merge), grey is time they waited while you were away. Longer bars mean more ticket-hours, not more effort from you.</div>
    <div class="pm-head">By week <span class="pm-legend"><i class="pm-agent"></i>agent <i class="pm-you"></i>waiting on you <i class="pm-away"></i>you away</span></div>
    ${m.weeks.map(w => `<div class="pm-week" title="${esc(`${w.merged} merged · agent ${hrs(w.agent)} · you ${hrs(w.you)} (plan gates ${hrs(w.gate)}) · while you were away ${hrs(w.away ?? 0)} · median lead ${hrs(w.medianLead)} · ${w.rework} rework commits`)}">
      <span class="pm-wk">${esc(day(w.week))}</span>
      <div class="pm-track"><div style="width:${100 * weekTotal(w) / maxWeek}%">${pmBar([['agent', w.agent, 'agent'], ['waiting on you', w.you, 'you'], ['while you were away', w.away ?? 0, 'away']], weekTotal(w))}</div></div>
      <span class="pm-num">${w.merged} merged · agent ${hrs(w.agent)} · you ${hrs(w.you)}${w.away ? ` · away ${hrs(w.away)}` : ''}</span></div>`).join('')}`;
  $('#pm-tickets').innerHTML = `<table><thead><tr><th>Ticket</th><th>Merged</th><th class="pm-tl" title="The ticket's stages in order, each as wide as its share of the ticket's time: planning, plan gate, implementing, self-review, review → merge, with waits while you were away in grey. Hover a segment for its time.">Where the time went</th><th title="Kickoff to merge, wall-clock">Lead</th><th title="Time agents spent planning, implementing and self-reviewing">Agent</th><th title="Time the ticket waited on you while you were around: plan gate plus review → merge (which includes CI)">You</th><th title="Time the ticket waited while you were away (no prompt or answer from you for 3 h or more). Not counted in You.">Away</th><th title="Commits pushed after the PR opened: review and CI fixes">Rework</th><th title="Lines added + deleted">Size</th></tr></thead><tbody>${
    m.tickets.map(t => `<tr><td class="pname" title="${esc(t.title)}">${t.seg.approx ? '<span class="res-dim" title="A stage file is missing or was rewritten; those stages are left out">≈ </span>' : ''}<a href="${esc(t.pr)}" target="_blank" rel="noopener">${esc(t.ticket)}</a> <span class="res-dim">${t.prCount > 1 ? `${t.prCount} PRs · ` : ''}${esc(t.title)}</span></td>
      <td>${esc(when(t.mergedAt))}</td>
      <td class="pm-tl">${pmBar(SEGS.map(([k, label, who]) => [label, t.seg[k], who]), SEGS.reduce((a, [k]) => a + (t.seg[k] ?? 0), 0) || 1)}</td>
      <td>${hrs(t.seg.lead)}</td><td>${hrs(t.seg.agent)}</td><td>${hrs(t.seg.you)}</td><td class="res-dim">${t.seg.away ? hrs(t.seg.away) : ''}</td>
      <td title="Commits pushed after the PR opened (review and CI fixes; a rebase over-counts)">${t.rework}</td><td title="Lines added + deleted">${t.size}</td></tr>`).join('')}</tbody></table>
    <div class="res-note">Stage times come from when each run file was last written, plan-gate waits from worker transcripts, merges from ${esc(scmName())}. "Review → merge" includes CI. Grey is time a ticket waited while you were away: a gap of 3 h or more with no prompt or answer from you in any Claude session. It isn't counted as waiting on you.</div>`;
  labelCells($('#pm-tickets'));
}
async function pollMetrics() {
  if (!isOpen('process')) return;
  state.metrics = await api('/api/metrics') ?? state.metrics;
  renderMetrics();
}

/* ---------- Usage: what Claude cost, at list API prices, by ticket, project, model and session ---------- */
// Roles and projects are told apart by color: a fixed order through the category tokens. "Other" is neutral grey.
const US_ROLES = [['implementer', 'implementer'], ['reviewer', 'reviewer'], ['orchestrator', 'orchestrator'], ['you', 'your own sessions']];
// Series colours are the map's category set (catColor), six deep; 'other' is the muted token.
const US_SERIES = 6;
const roleHue = r => { const i = US_ROLES.findIndex(([k]) => k === r); return i < 0 ? PAL.muted : catColor(i); };
const money = x => x == null ? '—' : x < 10 ? `$${x.toFixed(2)}` : `$${Math.round(x).toLocaleString()}`;
const cents = x => x == null ? '—' : `${(x * 100).toFixed(x < 0.1 ? 1 : 0)}¢`;
const share = x => x == null ? '—' : `${Math.round(100 * x)}%`;
const MODEL_NAMES = [[/opus/, 'Opus'], [/sonnet/, 'Sonnet'], [/fable/, 'Fable'], [/haiku/, 'Haiku']];
// "claude-opus-5-5" → "Opus 5.5", "claude-haiku-4-5-20251001" → "Haiku 4.5", "… (fast)" → "… fast".
const modelName = m => {
  const base = String(m).replace(' (fast)', '').replace(/-\d{8}$/, ''), fam = MODEL_NAMES.find(([re]) => re.test(base))?.[1];
  const ver = base.match(/-(\d+)(?:-(\d+))?$/)?.slice(1).filter(Boolean).join('.');
  return fam ? `${fam}${ver ? ` ${ver}` : ''}${String(m).endsWith('(fast)') ? ' fast' : ''}` : String(m);
};
// A bar of colored parts, as wide as its total against `max`; each part names itself on hover.
const usBar = (parts, max) => {
  const total = parts.reduce((a, [, v]) => a + v, 0);
  return `<div class="us-track"><div class="pm-bar" style="width:${max ? Math.max(1, 100 * total / max) : 0}%">${parts.filter(([, v]) => v > 0).map(([label, v, hue]) =>
    `<i style="flex-grow:${v / total};background:${hue}" title="${esc(`${label}: ${money(v)}`)}"></i>`).join('')}</div></div>`;
};
const usLegend = items => `<span class="pm-legend">${items.map(([label, hue]) => `<i style="background:${hue}"></i>${esc(label)}`).join(' ')}</span>`;
let usView = (() => { try { return localStorage.getItem('mc.usView') || 'tickets'; } catch { return 'tickets'; } })();
document.querySelectorAll('#us-view button').forEach(b => b.onclick = () => {
  usView = b.dataset.v;
  try { localStorage.setItem('mc.usView', usView); } catch { /* not remembered */ }
  renderUsage();
});
function usTickets(u) {
  const shown = u.epics.filter(e => e.epic).slice(0, 12), loose = u.epics.find(e => !e.epic);
  const max = Math.max(...shown.flatMap(e => e.tickets.map(k => k.total)), ...(loose?.tickets.slice(0, 10).map(k => k.total) ?? []), 0);
  const row = k => `<tr><td class="pname">${esc(k.ticket)} ${k.step ? `<span class="chip c-${esc(k.step)}">${esc(k.step)}</span>` : ''}</td>
    <td class="us-barcell">${usBar([['implementing', k.implement, roleHue('implementer')], ['reviewing', k.review, roleHue('reviewer')], ['orchestrator, shared', k.orchestrator, roleHue('orchestrator')]], max)}</td>
    <td>${money(k.implement)}</td><td>${money(k.review)}</td><td>${money(k.orchestrator)}</td><td><b>${money(k.total)}</b></td></tr>`;
  const head = '<tr><th>Ticket</th><th class="us-barcell"></th><th>Implementing</th><th>Reviewing</th><th title="The epic orchestrator’s cost, shared evenly among its tickets">Orchestrator</th><th>Total</th></tr>';
  const epic = e => `<tr class="us-epic"><td class="pname" colspan="2">${esc(e.epic)} <span class="res-dim">· ${e.tickets.length ? plural(e.tickets.length, 'ticket') : 'no ticket work yet'} · ${ago(e.last)}</span></td>
    <td colspan="2"></td><td>${money(e.orchestrator)}</td><td><b>${money(e.total)}</b></td></tr>${e.tickets.map(row).join('')}`;
  return `<div class="pm-head">Cost per ticket, by epic (latest first) ${usLegend([['implementing', roleHue('implementer')], ['reviewing', roleHue('reviewer')], ['orchestrator, shared among the epic’s tickets', roleHue('orchestrator')]])}</div>
    <div class="res-procs"><table><thead>${head}</thead><tbody>${shown.map(epic).join('')}
    ${loose ? `<tr class="us-epic"><td class="pname" colspan="2">No epic recorded <span class="res-dim">· ${plural(loose.tickets.length, 'ticket')}, the 10 costliest shown (worked outside an orchestration, or its run folder is gone)</span></td><td colspan="3"></td><td><b>${money(loose.total)}</b></td></tr>${loose.tickets.slice(0, 10).map(row).join('')}` : ''}
    </tbody></table></div>`;
}
function usProjects(u) {
  // A project is per machine: a peer's goes by `<machine>|<project>`.
  const recent = new Map(), named = k => { const [m, p] = unref(k); return m ? `${p} · ${m}` : p; };
  for (const w of u.weeks) for (const [p, v] of Object.entries(w.byProject)) recent.set(p, (recent.get(p) ?? 0) + v);
  const top = [...recent].sort((a, b) => b[1] - a[1]).slice(0, US_SERIES).map(([p]) => p);
  const hue = p => (top.includes(p) ? catColor(top.indexOf(p)) : PAL.muted);
  const weeks = [...u.weeks].reverse(), totalOf = w => Object.values(w.byProject).reduce((a, v) => a + v, 0);
  const max = Math.max(...weeks.map(totalOf), 0);
  const bars = weeks.map(w => {
    const parts = top.map(p => [p, w.byProject[p] ?? 0, hue(p)]);
    const other = totalOf(w) - parts.reduce((a, [, v]) => a + v, 0);
    return `<div class="pm-week"><span class="pm-wk">${esc(day(w.week))}</span>${usBar([...parts, ['other projects', other, PAL.muted]], max)}
      <span class="pm-num">${money(totalOf(w))}${Object.entries(w.byProject).sort((a, b) => b[1] - a[1]).slice(0, 2).map(([p, v]) => ` · ${esc(named(p))} ${money(v)}`).join('')}</span></div>`;
  }).join('');
  const all = u.projects.reduce((a, p) => a + p.all, 0) || 1;
  return `<div class="pm-head">By week ${usLegend([...top.map(p => [named(p), hue(p)]), ['other', PAL.muted]])}</div>${bars || '<div class="placeholder">No usage in the last 12 weeks.</div>'}
    <div class="res-procs"><table><thead><tr><th>Project</th><th>Last 7 days</th><th>Last 30 days</th><th title="Everything Cleon has counted, including transcripts Claude Code has since deleted">All counted</th><th>Share</th></tr></thead><tbody>
    ${u.projects.slice(0, 25).map(p => `<tr><td class="pname"><i class="us-dot" style="background:${hue(p.machine ? `${p.machine}|${p.project}` : p.project)}"></i>${esc(p.project)}${machineChip(p.machine)}</td>
      <td>${money(p.week)}</td><td>${money(p.month)}</td><td>${money(p.all)}</td><td>${share(p.all / all)}</td></tr>`).join('')}</tbody></table></div>`;
}
function usModels(u) {
  const byName = {};
  for (const r of u.models) for (const [m, v] of Object.entries(r.byModel)) byName[modelName(m)] = (byName[modelName(m)] ?? 0) + v;
  const cols = Object.entries(byName).filter(([, v]) => v >= 1).sort((a, b) => b[1] - a[1]).map(([n]) => n);
  const names = Object.keys(byName).length > cols.length ? [...cols, 'Other'] : cols;
  const inCol = (m, n) => n === 'Other' ? !cols.includes(modelName(m)) : modelName(m) === n;
  const cell = (r, n) => money(Object.entries(r.byModel).filter(([m]) => inCol(m, n)).reduce((a, [, v]) => a + v, 0) || null);
  const total = u.models.reduce((a, r) => a + r.usd, 0), saves = u.models.reduce((a, r) => a + r.usd - r.ifSonnet, 0);
  return `<div class="pm-head">Last 30 days, by role and model</div>
    <div class="res-procs"><table><thead><tr><th>Role</th>${names.map(n => `<th>${esc(n)}</th>`).join('')}<th>Total</th>
      <th title="The same tokens at Sonnet 5.5 list prices, for whatever ran on a pricier model">On Sonnet 5.5</th><th>Would save</th></tr></thead><tbody>
    ${u.models.map(r => `<tr><td class="pname"><i class="us-dot" style="background:${roleHue(r.role)}"></i>${esc(US_ROLES.find(([k]) => k === r.role)?.[1] ?? r.role)}</td>
      ${names.map(n => `<td>${cell(r, n)}</td>`).join('')}<td><b>${money(r.usd)}</b></td><td>${money(r.ifSonnet)}</td><td>${money(r.usd - r.ifSonnet)} <span class="res-dim">${share(r.usd ? (r.usd - r.ifSonnet) / r.usd : null)}</span></td></tr>`).join('')}
    <tr class="us-epic"><td class="pname">All</td>${names.map(() => '<td></td>').join('')}<td><b>${money(total)}</b></td><td>${money(total - saves)}</td><td>${money(saves)}</td></tr>
    </tbody></table></div>
    <div class="pm-explain">“On Sonnet 5.5” reprices the same tokens; it doesn't know whether Sonnet would need more turns, or do the job as well. Opus 5.5 and Sonnet 5.5 both read the cache at $0.20 per million tokens, so a switch saves on output and cache writes only. Each role's model is set per role in the workflow config.</div>`;
}
function usSessions(u) {
  const label = s => `<i class="us-dot" style="background:${roleHue(s.role)}"></i>${esc(US_ROLES.find(([k]) => k === s.role)?.[1] ?? s.role)} · ${esc(s.project)}${s.epic || s.ticket ? ` · ${esc(s.epic ?? s.ticket)}` : ''}${machineChip(s.machine)}`;
  return `<div class="pm-head">Costliest sessions active in the last 7 days</div>
    <div class="res-procs"><table><thead><tr><th>Session</th><th>Model</th><th title="Over its whole life, subagents included">Cost</th><th>Last 7 days</th><th>Replies</th>
      <th title="Average cost of a reply: its first ten, then its latest ten. It grows as the session's context grows, since every reply re-reads it.">Per reply, first → latest</th><th>Last active</th><th></th></tr></thead><tbody>
    ${u.sessions.map(s => `<tr><td class="pname" title="${esc(s.id)}">${label(s)}</td><td>${esc(s.model ? modelName(s.model) : '—')}</td><td><b>${money(s.usd)}</b></td><td>${money(s.week)}</td>
      <td>${s.requests.toLocaleString()}</td><td>${cents(s.firstPer)} → <span class="${s.latestPer > 2 * s.firstPer ? 'us-grew' : ''}">${cents(s.latestPer)}</span></td><td>${ago(s.last)}</td>
      <td>${s.alive ? `<button class="jump-btn" data-session="${esc(s.id)}"${s.machine ? ` data-machine="${esc(s.machine)}"` : ''} data-what="${esc(s.project)}" title="Focus this session">⏵</button>` : ''}</td></tr>`).join('') || '<tr><td colspan="8" class="placeholder">No sessions this week.</td></tr>'}
    </tbody></table></div>
    <div class="pm-explain">Every reply re-reads the whole conversation from the cache, so a long session's replies cost more as it grows: amber marks one whose latest replies cost more than twice its first. Starting fresh, or letting it compact, brings that down.</div>`;
}
function renderUsage() {
  const u = state.usage;
  document.querySelectorAll('#us-view button').forEach(b => b.classList.toggle('on', b.dataset.v === usView));
  if (!u) return;
  const t = u.tiles;
  $('#us-at').textContent = `built ${ago(u.at)}`;
  $('#us-tiles').innerHTML = [
    ['Last 7 days', money(t.week), `prior 7 days ${money(t.prior)}`],
    ['Last 30 days', money(t.month), `${share(t.opusShare)} on Opus · ${share(t.cacheShare)} reading and writing the cache`],
    ['Per merged ticket', t.perTicket ? money(t.perTicket.median) : '—', t.perTicket ? `median of ${t.perTicket.n} · 90% under ${money(t.perTicket.p90)} · with its orchestrator share` : 'no merged tickets counted yet'],
    ['All counted', money(t.all), u.since ? `since ${day(u.since)} · kept after Claude Code deletes transcripts` : ''],
  ].map(([label, value, sub]) => `<div class="res-tile"><div class="res-label">${esc(label)}</div><div class="res-value">${esc(value)}</div><div class="res-sub" title="${esc(sub)}">${esc(sub)}</div></div>`).join('');
  // Which machines these numbers cover (MC_PEERS), and any peer left out.
  const counted = (u.peers ?? []).filter(p => p.counted).map(p => p.machine);
  $('#us-peers').innerHTML = !u.peers?.length ? '' : (counted.length ? `Counts this machine and ${esc(counted.join(', '))}.` : 'Counts this machine only.')
    + u.peers.filter(p => !p.counted).map(p => ` <span class="us-missing">Not counted: ${esc(p.machine)}, ${esc(p.reason)}.</span>`).join('');
  $('#us-main').innerHTML = { tickets: usTickets, projects: usProjects, models: usModels, sessions: usSessions }[usView](u);
  bindJumps($('#us-main'));
  labelCells($('#us-main'));
  $('#us-codex').innerHTML = `<b>Codex</b> · ${u.codex.found ? `${plural(u.codex.sessions, 'session log')} found in ~/.codex/sessions; reading them isn't built yet.`
    : 'not used here yet (no session logs in ~/.codex/sessions). Once Codex reviews start, their cost shows here beside Claude’s, per ticket.'}`;
  $('#us-note').textContent = `Dollars are Anthropic's list API prices applied to the tokens Claude Code records for every reply. What you actually pay depends on your plan, so this is an estimate, not a bill.${u.unpriced.length ? ` Not priced: ${u.unpriced.map(x => `${x.model} (${x.tokens.toLocaleString()} tokens)`).join(', ')}.` : ''}`;
}
async function pollUsage() {
  if (!isOpen('usage')) return;
  state.usage = await api('/api/usage') ?? state.usage;
  renderUsage();
}

// visible rate, hidden rate (0 = stops while the tab is hidden); see paced()
paced(tick.checks, 30000, 60000); // hidden: a PR at review·merge waits on you only once its CI finishes (awaitingCi)
paced(tick.metrics, 60000, 0);
paced(tick.resources, 10000, 0);
paced(tick.docker, 10000, 0);
const stepModelsTick = single(pollStepModels); // also read when Flows opens (its open hook)
paced(stepModelsTick, 15000, 0); // only while Flows is open; stops while hidden
paced(tick.poll, 5000, 60000); // hidden: still the source of every "waiting on you" notice
paced(tick.slow, 60000, 60000); // hidden: GitHub only
const execTick = single(pollExec);
paced(execTick, 60000, 0);
const usageTick = single(pollUsage);
paced(usageTick, 60000, 0);
const herdrVerTick = single(pollHerdrVersion);
herdrVerTick();
paced(herdrVerTick, 10000, 0);
pollInbox(); // then every 30 s, or 5 s while a scan runs
const groomTick = single(pollGroom);
groomTick();
paced(groomTick, 30000, 60000); // even with the panel closed: Groom's tab count is the queue
todayTick();
paced(todayTick, 30000, 0); // the plan: stops while hidden; the minute clock and run polling follow the same rule (renderToday)
const waitingTick = single(pollWaiting);
waitingTick();
paced(waitingTick, 60000, 60000); // even with the panel closed, so an overdue item still notifies

/* ---------- A theme change: everything drawn from PAL draws again ---------- */
// Runs after PAL is rebuilt (palRebuild), once per `cleon:theme-changed`. Each canvas draws once more and then idles as before.
onPalette(() => {
  kmColors(); actColors();
  km.glows.clear(); km.widths.clear();                     // sprites and label widths hold the old colours and fonts
  if (km.ctx) { km.hex = kmHexPattern(); kmLegend(); }
  kmRequest();
  if (km.lay && !kp.file) {                                 // the side panel's glyphs and chips carry colours; its scroll and open preview stay
    const pv = kp.pv, pvEl = pv && kpRow(pv)?.querySelector('.kp-pv'), top = kpBody.scrollTop;
    kpRender();
    const row = pvEl && kpRow(pv);
    if (row) { row.append(pvEl); row.classList.add('open'); row.querySelector('.kp-row').setAttribute('aria-expanded', 'true'); kp.pv = pv; }
    kpBody.scrollTop = top;
  }
  $('#act-legend').innerHTML = actLegend();
  act.dirty = true; act.drawn = false; actStart();
  renderUsage();
});
