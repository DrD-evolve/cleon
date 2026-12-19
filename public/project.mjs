// /project?key=<category>/<name>: one project full-page. The side panel's content (project-panel.mjs, the same renderers
// the Knowledge panel uses, laid out by the same radialLayout) beside a file tree and a preview. The tree loads one folder
// at a time from /api/project/tree and previews through /api/file (a file the knowledge index holds) or /api/project/file
// (plain text, in a sandbox; HTML and SVG are drawn from it, offline) or /api/project/raw (a PDF or image). Open in default app
// goes through /api/project/open-file, which refuses code; a file neither will show offers VS Code on the project's folder.
import { mdHtml, showFile } from '/viewer.mjs';
import { esc, fmtSize, offlineFrameDoc } from '/view-lib.mjs';
import { mix } from '/palette.mjs';
import { PAL, onPalette, catColor, kmStatusC, kmColors } from '/page-palette.mjs';
import { radialLayout } from '/radial-layout.mjs';
import { panelIndex, relatedProjects, kpMcpOf, mcpToolsHtml } from '/knowledge-panel.mjs';
import { attachMcpCard } from '/mcp-card.mjs';
import { KP_PAGE, kpProjectHtml, kpRelHtml, kpRowsHtml, kpCopyPath, pmapOpen, mcpSwitch, mcpSwitchOf } from '/project-panel.mjs';

const $ = s => document.querySelector(s);
const key = new URLSearchParams(location.search).get('key') ?? '';
const ago = ms => {
  if (!ms) return '—';
  const s = (Date.now() - ms) / 1000;
  return s < 60 ? `${s | 0}s ago` : s < 3600 ? `${(s / 60) | 0}m ago` : s < 86400 ? `${(s / 3600) | 0}h ago` : `${(s / 86400) | 0}d ago`;
};
const dl = obj => `<dl>${Object.entries(obj).map(([k, v]) => `<dt>${esc(k)}</dt><dd>${v}</dd>`).join('')}</dl>`;
const getJson = url => fetch(url).then(r => (r.ok ? r.json() : null)).catch(() => null);
function toast(text, bad, ms = 3500) {
  const t = document.createElement('div');
  t.className = `toast ${bad ? 'bad' : ''}`;
  t.textContent = text;
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

// The panel's state, as the board keeps it for the side panel.
const kp = { open: new Set(), shown: new Map(), lists: new Map(), relAll: false };
let tree, lay, idx, projects = [], hub = null, mcp = null; // mcp: /api/mcp's answer for every project
const project = t => projects.find(p => p.path === t.path) ?? { name: t.name, category: t.category, path: t.path };
const ctx = () => ({ lay, tree, byKey: idx.byKey, shares: idx.shares, links: idx.links, hubRim: idx.hubRim, kp, project,
  hue: catColor, pal: PAL, mix, statusC: kmStatusC, esc, ago, dl, items: n => `${n} item${n === 1 ? '' : 's'}`,
  age: ms => (ms ? `${ago(ms).replace(' ago', '')} old` : 'no files'), again: false, full: null, mcp: kpMcpOf(mcp, key) });

const renderPanel = () => { $('#pj-panel').innerHTML = kpProjectHtml(ctx(), hub); for (const id of openTools) showTools(id, true); };
// A server row's tool list inline under it (a click on the row, not on its switch); the ones open stay open when the panel draws again.
const openTools = new Set();
function showTools(id, on) {
  const row = $('#pj-panel').querySelector(`.kp-mcp[data-server="${CSS.escape(id)}"]`), at = row?.nextElementSibling;
  if (!row) return;
  const has = at?.classList.contains('mcp-inline');
  if (has && !on) at.remove();
  if (!has && on) row.insertAdjacentHTML('afterend', `<div class="mcp-inline">${mcpToolsHtml(esc, mcp?.tools?.[id] ?? null, row.querySelector('.mcp-nm')?.textContent ?? '')}</div>`);
  row.querySelector('.mcp-nm')?.setAttribute('aria-expanded', String(on));
  on ? openTools.add(id) : openTools.delete(id);
}
attachMcpCard($('#pj-panel'), id => { const s = mcp?.servers?.find(x => x.id === id); return s ? { name: s.name, info: mcp.tools?.[id] ?? null } : null; });
// A switch button: this project's fresh inventory from the answer, the panel drawn again (its scroll and open sections stay) and the
// new button given the focus the old one had; a refusal says why.
async function switchRow(b) {
  const s = mcpSwitchOf(b);
  if (!s) return;
  b.disabled = true;
  const r = await mcpSwitch(key, s.kind, s.id, s.on);
  if (!r.ok) { toast(r.reason, true, 6000); b.disabled = false; return; }
  mcp.projects[key] = r.project;
  const top = $('#pj-panel').scrollTop;
  renderPanel();
  $('#pj-panel').scrollTop = top;
  $('#pj-panel').querySelector(`[data-${s.kind}="${CSS.escape(s.id)}"] [data-sw]`)?.focus();
}
$('#pj-panel').addEventListener('click', e => {
  const row = e.target.closest('.kp-mcp[data-server]');
  if (row && !e.target.closest('[data-sw]')) { showTools(row.dataset.server, !openTools.has(row.dataset.server)); return; }
  const b = e.target.closest('button');
  if (!b || b.disabled) return;
  const d = b.dataset;
  if (d.sw !== undefined) switchRow(b);
  else if (d.rel) location.href = `/project?key=${encodeURIComponent(d.rel)}`;
  else if (d.relall !== undefined) {
    kp.relAll = !kp.relAll;
    const wrap = b.closest('.kp-relwrap');
    wrap.innerHTML = kpRelHtml(ctx(), hub, relatedProjects(hub.key, [idx.shares, idx.links], Infinity));
    wrap.querySelector('[data-relall]')?.focus();
  } else if (d.more) {
    const g = d.more, n = kp.shown.get(g) ?? KP_PAGE;
    kp.shown.set(g, n + KP_PAGE);
    b.insertAdjacentHTML('afterend', kpRowsHtml(ctx(), hub, g, n, n + KP_PAGE));
    b.remove();
  } else if (d.item) {
    const g = b.closest('.kp-list')?.dataset.g, t = g && kp.lists.get(g).find(x => x.id === d.item);
    if (t) showIndexed(t.file, t.name, g === 'belt' ? hub.key : null);
  } else if (d.copyPath !== undefined) kpCopyPath(b);
  else if (d.app) pmapOpen(project(hub.t), d.app, b, { toast });
});
// A section opened or closed stays that way when the panel draws again (a theme change).
$('#pj-panel').addEventListener('toggle', e => {
  const g = e.target.dataset?.g;
  if (g) e.target.open ? kp.open.add(g) : kp.open.delete(g);
}, true);

/* ---------- Preview ---------- */
const pv = $('#pj-pv'), pvBody = () => pv.querySelector('.tile-body'), pvBar = pv.querySelector('.pj-pv-bar');
const RAW_LIMIT = 20 * 1024 * 1024; // what /api/project/raw serves (RAW_MAX in lib/project-tree.mjs)
const VSCODE_BTN = '<button class="pj-code" title="Open the project folder in VS Code">▸ VS Code (project folder)</button>';
let pvRun = 0;
let cur = null; // the file picked from the tree: { path, text } (text: what Rendered | Code switches between)
// `file` ({ path, opens }): a file of this project, so the bar offers Open in default app, unless it runs code (opens === false):
// then VS Code on the project's folder, the only thing the server will open. `view`: a Rendered | Code switch.
function pvStart(name, detail, file, view) {
  pv.dataset.key = `pv:${++pvRun}`; // showFile's own stale check: a later pick makes an earlier load write nothing
  cur = file ? { path: file.path, text: null } : null;
  const tools = (view ? '<span class="pj-view" role="group" aria-label="View"><button data-view="render" aria-pressed="true">Rendered</button><button data-view="code" aria-pressed="false">Code</button></span>' : '')
    + (!file ? '' : file.opens === false ? VSCODE_BTN : '<button class="pj-open" title="Open this file in the app Windows has set for its type">Open in default app</button>');
  pvBar.innerHTML = `<b>${esc(name)}</b>${detail ? `<span>${esc(detail)}</span>` : ''}<span class="pj-pv-tools">${tools}<span class="pj-msg" role="status"></span></span>`;
  pvBody().innerHTML = '<p class="placeholder">loading…</p>';
  return pvRun;
}
function showIndexed(id, name, from, file) {
  pvStart(name, 'knowledge file', file);
  showFile(pv, id, { from, escFrame: true });
}
// A file the page can't show: why, and VS Code on the project's folder (the only thing the server will open).
function pvRefused(why) {
  pvBody().innerHTML = `<p class="placeholder">${esc(why)}</p><p>${VSCODE_BTN}</p>`;
}
// The answer to a click in the bar, beside it. A refusal (no app, a lookup that failed, a type that runs code) adds VS Code on
// the project's folder.
const pvMsg = (text, vscode) => { pvBar.querySelector('.pj-msg').innerHTML = esc(text) + (vscode ? ` ${VSCODE_BTN}` : ''); };
// Open in default app: the route holds the checks (confined to the project, never a code type, only a type with an app set).
async function openDefault(b) {
  const run = pvRun, path = cur?.path;
  if (path == null) return;
  b.disabled = true;
  pvMsg('Opening…');
  const r = await fetch('/api/project/open-file', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ key, path }) }).catch(() => null);
  const d = r ? await r.json().catch(() => ({})) : {};
  if (run !== pvRun) return;
  b.disabled = false;
  pvMsg(!r ? "Couldn't reach Cleon." : r.ok ? 'Opened' : d.reason ?? 'Not opened.', r && !r.ok);
}
pv.addEventListener('click', e => {
  const b = e.target.closest('button');
  if (!b) return;
  if (b.classList.contains('pj-code') && hub) pmapOpen(project(hub.t), 'vscode', b, { toast });
  else if (b.classList.contains('pj-open')) openDefault(b);
  else if (b.dataset.view && cur?.text != null) drawView(b.dataset.view);
});
const detailOf = (size, mtime) => [Number.isFinite(size) ? fmtSize(size) : '', mtime ? ago(mtime) : ''].filter(Boolean).join(' · ');
// Rendered | Code for an HTML or SVG file, from the text fetched once. HTML renders in a sandboxed frame (scripts allowed, no
// same-origin) behind a CSP that leaves it no network (offlineFrameDoc); SVG as an <img>, where no script runs and nothing
// outside loads. Code is the text, escaped.
function drawView(mode) {
  pvBar.querySelectorAll('[data-view]').forEach(x => x.setAttribute('aria-pressed', String(x.dataset.view === mode)));
  const { path, text } = cur;
  pvBody().innerHTML = mode === 'code' ? `<pre class="vw-text">${esc(text)}</pre>`
    : /\.svg$/i.test(path) ? `<img class="vw-img" src="${esc(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(text)}`)}" alt="${esc(path)}">`
      : `<iframe class="vw-frame" sandbox="allow-scripts" srcdoc="${esc(offlineFrameDoc(text))}" referrerpolicy="no-referrer" title="${esc(path)}"></iframe>`;
  pvBody().scrollTop = 0;
}
// A PDF or image, from /api/project/raw as its own type: a plain frame for the browser's PDF viewer (the server's CSP sandbox
// applies), an <img> for an image. Over 20 MB it isn't fetched at all.
function showRaw(path, size, mtime, kind, file) {
  const run = pvStart(path, detailOf(size, mtime), file);
  if (size > RAW_LIMIT) return pvRefused('Too large to preview (over 20 MB).');
  const src = esc(`/api/project/raw?${new URLSearchParams({ key, path })}`);
  pvBody().innerHTML = kind === 'pdf' ? `<iframe class="vw-frame" src="${src}" title="${esc(path)}"></iframe>` : `<img class="vw-img" src="${src}" alt="${esc(path)}">`;
  pvBody().querySelector('img')?.addEventListener('error', () => { if (run === pvRun) pvRefused("Couldn't show this image."); });
}
async function showText(path, size, mtime, file) {
  const view = /\.(html?|svg)$/i.test(path);
  const run = pvStart(path, detailOf(size, mtime), file, view);
  const r = await fetch(`/api/project/file?${new URLSearchParams({ key, path })}`).catch(() => null);
  if (run !== pvRun) return;
  if (!r) return pvRefused("Couldn't reach Cleon.");
  if (r.status === 403) return pvRefused(`Not shown here: ${(await r.json().catch(() => ({}))).reason ?? 'blocked'}.`);
  if (r.status === 413) return pvRefused('Too large to preview (over 512 KB).');
  if (r.status === 415) return pvRefused('No preview for this type of file.');
  if (!r.ok) return pvRefused('Not found.');
  const text = await r.text();
  if (run !== pvRun) return;
  if (view) { cur.text = text; return drawView('render'); }
  pvBody().innerHTML = /\.(md|markdown)$/i.test(path) ? `<div class="vw-main">${mdHtml(text)}</div>` : `<pre class="vw-text">${esc(text)}</pre>`;
  pvBody().scrollTop = 0;
}

/* ---------- File tree ---------- */
// A git mark is a letter and a word, never colour alone.
const MARKS = { modified: ['M', 'changed'], untracked: ['U', 'untracked'], ignored: ['I', 'ignored'] };
function rowHtml(e, path) {
  const m = e.git && MARKS[e.git], dir = e.type === 'dir', inert = e.type === 'link' || e.type === 'other', here = path ? `${path}/${e.name}` : e.name;
  const mark = m ? `<span class="pj-mark" data-m="${e.git}" title="${m[1]} in git">${m[0]}</span>` : '';
  const cls = ['pj-row', dir ? 'dir' : 'file', e.collapsed ? 'quiet' : '', inert ? 'inert' : ''].filter(Boolean).join(' ');
  const attrs = `data-path="${esc(here)}" data-type="${e.type}"${e.id ? ` data-id="${esc(e.id)}"` : ''} data-preview="${e.preview}"`
    + `${e.reason ? ` data-reason="${esc(e.reason)}"` : ''}${e.opens === false ? ' data-opens="no"' : ''}${e.size == null ? '' : ` data-size="${e.size}"`}${e.mtime ? ` data-mtime="${e.mtime}"` : ''}`;
  const glyph = dir ? '▸' : e.type === 'link' ? '↪' : inert ? '·' : '▫';
  return `<li role="treeitem"${dir ? ' aria-expanded="false"' : ''}><button class="${cls}" ${attrs}${inert ? ' disabled' : ''}>`
    + `<span class="pj-tw">${glyph}</span><span class="pj-name">${esc(e.name)}</span>`
    + `${dir || e.size == null ? '' : `<span class="pj-size">${esc(fmtSize(e.size))}</span>`}${mark}</button>${dir ? '<ul role="group" hidden></ul>' : ''}</li>`;
}
async function loadFolder(path, ul) {
  ul.innerHTML = '<li class="pj-note">loading…</li>';
  const d = await getJson(`/api/project/tree?${new URLSearchParams({ key, path })}`);
  if (!d) { ul.innerHTML = '<li class="pj-note">Not available.</li>'; return false; }
  ul.innerHTML = d.entries.map(e => rowHtml(e, path)).join('') + (d.more ? `<li class="pj-note">${d.more} more not shown</li>` : '')
    || '<li class="pj-note">Empty.</li>';
  return true;
}
$('#pj-tree').addEventListener('click', async e => {
  const b = e.target.closest('.pj-row');
  if (!b || b.disabled) return;
  const li = b.parentElement, d = b.dataset;
  document.querySelectorAll('#pj-tree .pj-row.on').forEach(x => x.classList.remove('on'));
  b.classList.add('on');
  if (d.type === 'dir') {
    const ul = li.querySelector('ul'), open = li.getAttribute('aria-expanded') === 'true';
    li.setAttribute('aria-expanded', String(!open));
    ul.hidden = open;
    b.querySelector('.pj-tw').textContent = open ? '▸' : '▾';
    if (!open && !ul.dataset.loaded) ul.dataset.loaded = (await loadFolder(d.path, ul)) ? '1' : '';
  } else {
    const file = { path: d.path, opens: d.opens !== 'no' }, size = Number(d.size), mtime = Number(d.mtime);
    if (d.preview === 'index') showIndexed(d.id, d.path, null, file);
    else if (d.preview === 'text') showText(d.path, size, mtime, file);
    else if (d.preview === 'pdf' || d.preview === 'image') showRaw(d.path, size, mtime, d.preview, file);
    else { pvStart(d.path, '', file); pvRefused(d.preview === 'blocked' ? `Not shown here: ${d.reason ?? 'blocked'}.` : 'No preview for this type of file.'); }
  }
});

/* ---------- Archive readiness ---------- */
// One chip per fact, each [state, words]: hold (look before archiving), ok (clear) or info. The words carry the meaning; the
// colour only tints.
const plural = (c, one) => `${c} ${one}${c === 1 ? '' : 's'}`;
// Linear issues or pull requests already loaded for this project: null = not loaded yet. An item links only for an https address.
const linked = (items, field) => items.map(i => (String(i.url ?? '').startsWith('https://') ? `<a href="${esc(i.url)}" target="_blank" rel="noopener">${esc(i[field])}</a>` : esc(i[field]))).join(', ');
function refChip(label, r, field) {
  if (!r) return ['info', `${label}s: not loaded yet`];
  if (!r.open) return ['ok', `No open ${label}s of yours`]; // the reads hold only yours (assigned, authored, review asked)
  return ['hold', `${plural(r.open, `open ${label}`)}: ${linked(r.items, field)}${r.open > r.items.length ? ', …' : ''}`, true];
}
function readyChips(d) {
  const g = d.git, m = d.mentions;
  const chips = [['info', d.activity.at ? `Last activity ${ago(d.activity.at)}${d.activity.partial ? ' (scan cut short: at least this recent)' : ''}` : 'No file activity found']];
  if (!g) chips.push(['info', 'Not in git']);
  else if (g.unreadable) chips.push(['hold', 'Git state unreadable']);
  else {
    chips.push(g.uncommitted ? ['hold', plural(g.uncommitted, 'uncommitted change')] : ['ok', 'Nothing uncommitted']);
    // With no remote every commit is "unpushed": one chip says both.
    if (!g.remote) chips.push(['hold', `No remote${g.unpushed ? ` (${plural(g.unpushed, 'local commit')})` : ''}`]);
    else {
      chips.push(g.unpushed ? ['hold', plural(g.unpushed, 'unpushed commit')] : ['ok', 'Nothing unpushed']);
      if (g.upstream === 'none') chips.push(['hold', 'Branch has no upstream']);
      else if (g.upstream === 'gone') chips.push(['hold', 'Upstream branch is gone']);
      else if (g.upstream === 'detached') chips.push(['info', 'Detached HEAD']);
    }
  }
  chips.push(d.env ? ['hold', '.env file present'] : ['ok', 'No .env file']);
  chips.push(d.memory ? ['hold', 'Memory folder present'] : ['ok', 'No memory folder']);
  chips.push(d.mcp === null ? ['info', 'MCP server: unknown'] : d.mcp ? ['hold', 'MCP server: yes'] : ['ok', 'MCP server: no']);
  chips.push(m.claudeMd ? ['hold', 'Named in CLAUDE.md'] : ['ok', 'Not in CLAUDE.md']);
  chips.push(m.workspace ? ['hold', 'Named in a workspace file'] : ['ok', 'Not in a workspace file']);
  if (m.projectList !== null) chips.push(m.projectList ? ['hold', 'In the project list'] : ['ok', 'Not in the project list']);
  chips.push(refChip('Linear issue', d.linear, 'id'), refChip('pull request', d.prs, 'ref'));
  return chips;
}
// A chip's words are escaped here, except where refChip drew links (it escaped their text itself).
const chipHtml = ([s, text, raw]) => `<span class="pj-flag" data-s="${s}">${raw ? text : esc(text)}</span>`;
async function loadReadiness() {
  const d = await getJson(`/api/project/readiness?${new URLSearchParams({ key })}`);
  let html = null;
  try { html = d && readyChips(d).map(chipHtml).join(''); } catch { /* an answer of an unexpected shape */ }
  $('#pj-ready').innerHTML = html || NO_READINESS;
}
const NO_READINESS = 'Archive readiness is not available.';

/* ---------- Load ---------- */
// The same two reads the board makes (/api/knowledge as cached, never ?refresh=1, and /api/projects); no rebuild, no model.
async function init() {
  const [k, p, m] = await Promise.all([getJson('/api/knowledge'), getJson('/api/projects'), getJson('/api/mcp')]);
  if (!k?.tree) { $('#pj-name').textContent = 'Cleon is not answering'; $('#pj-ready').textContent = NO_READINESS; return; }
  projects = Array.isArray(p) ? p : [];
  mcp = m?.projects ? m : { failed: true }; // read once: a failed read shows as not available, not as still loading
  tree = k.tree; lay = radialLayout(tree); idx = panelIndex(lay, tree);
  hub = lay.hubs.find(h => h.key === key) ?? null;
  if (!hub) {
    $('#pj-name').textContent = 'Not a known project';
    $('#pj-ready').textContent = NO_READINESS;
    $('#pj-panel').innerHTML = `<p class="kp-note">${esc(key || 'No project named')} is not on the knowledge map (it may be excluded, or gone).</p>`;
    return;
  }
  $('#pj-cat').textContent = hub.t.category;
  $('#pj-cat').style.setProperty('--c', catColor(hub.sector));
  $('#pj-name').textContent = hub.t.name;
  document.title = `${hub.t.name} · Cleon`;
  renderPanel();
  loadReadiness();
  const root = document.createElement('ul');
  root.setAttribute('role', 'group');
  $('#pj-tree').append(root);
  loadFolder('', root);
}
// A theme change: the panel's colours are inline, so it draws again (its open sections and scroll stay).
onPalette(() => {
  kmColors();
  if (!hub) return;
  const top = $('#pj-panel').scrollTop;
  renderPanel();
  $('#pj-panel').scrollTop = top;
});
init();
