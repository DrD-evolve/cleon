// One project's panel content, drawn by the Knowledge side panel (app.js) and by the full-page /project view
// (project.mjs): what it is, its git state, buttons that open it, the projects it shares the most with, and what it holds
// (its four groups and its belt, Orbiting), newest first, 25 at a time. Each draw takes a context object instead of
// reading the page's globals:
//   lay, tree, byKey, shares, links, hubRim   the layout and what panelIndex (knowledge-panel.mjs) made of it
//   kp           the panel's state: open (Set), shown (Map), lists (Map), relAll
//   project(t)   a tree project's record from the Projects poll
//   hue(i)       a sector's colour;  pal, mix, statusC  the palette's colours and helpers (page-palette.mjs)
//   esc, ago, dl, items(n), age(ms)   the page's text helpers
//   again        whether the title is a "choose again" button (the side panel's)
//   mcp          this project's MCP servers and plugins, and the tools by server id (kpMcpOf in knowledge-panel.mjs); undefined until they are read
//   full         the project page's address, for the side panel's "Full view" link; null on the page itself
// Every name, title, topic and why is set escaped: vault pages and memory notes are untrusted text.
import { KM_SRC, KM_HOW, PMAP_STATE, pmapState } from '/page-palette.mjs';
import { bashPath, bashArg, linkReasons, linkWhy, relatedProjects, relatedPage, orbitingOrder, bringsText, whereText, mcpWhyNot, mcpPluginWhyNot, MCP_POLICY, MCP_POLICY_UNKNOWN, mcpApproveText, mcpCountsText, toolCounts, MCP_NOT_SEEN } from '/knowledge-panel.mjs';

export const KM_GROUP = { docs: 'Docs & decisions', comms: 'Comms & meetings', outputs: 'Outputs', memory: 'Claude memory' };
export const KP_PAGE = 25, KP_RELATED = 5;
export const KP_SECTIONS = [...Object.entries(KM_GROUP), ['belt', 'Orbiting']];
export const KP_GLYPH = { docs: '●', comms: '■', outputs: '○', memory: '▲' };
export const PMAP_APPS = { herdr: 'herdr', bash: 'Git Bash', vscode: 'VS Code' };
export const kpAge = (ctx, ms) => (ms ? ctx.ago(ms).replace(' ago', '') : '—');
export const kpClip = s => (s && s.length > 140 ? `${s.slice(0, 139)}…` : s ?? '');

// A project's description and git state (refreshed by the 60 s Projects poll).
export function kpGitHtml(ctx, p) {
  const { esc, dl, ago } = ctx, st = pmapState(p), b = bashPath(p.path);
  return `<p class="pmap-desc">${p.description ? esc(p.description) : '<span class="placeholder">No description (no README, CLAUDE.md or package.json description, or the folder is excluded).</span>'}</p>`
    + dl({ path: b ? `<button class="kp-path" data-copy-path="${esc(bashArg(b))}" title="Copy for Git Bash: paste after cd">${esc(b)}</button><span class="kp-copied" aria-live="polite"></span>` : '—', state: `<span style="color:${PMAP_STATE[st][0]}">${PMAP_STATE[st][1]}${p.dirty ? ` (${esc(p.dirty)} files)` : ''}</span>`,
      branch: esc(p.branch ?? '—'), 'last commit': p.repo ? `${esc(p.lastSubject ?? '—')} (${esc(ago(p.lastCommitAt))})` : '—' });
}
// A section's items: a group's newest first (the order of the hub's ray), the belt by topic, newest first in each.
export function kpList(ctx, hub, g) {
  return g === 'belt' ? orbitingOrder(hub.t.belt) : hub.items.map(i => ctx.lay.items[i]).filter(it => it.group === g).map(it => it.t);
}
export function kpProjectHtml(ctx, hub) {
  const { esc, kp } = ctx, t = hub.t, i = ctx.lay.hubs.indexOf(hub), c = ctx.hue(hub.sector);
  for (const [g] of KP_SECTIONS) kp.lists.set(g, kpList(ctx, hub, g));
  const related = relatedProjects(hub.key, [ctx.shares, ctx.links], Infinity);
  return `<div class="kp-head" style="--c:${c}"><div class="kp-eyebrow">${esc(t.category)}</div><h3 class="kp-title">${ctx.again ? `<button class="kp-again" data-again title="Choose again to put the map back">${esc(t.name)}</button>` : esc(t.name)}</h3>`
    + `<div class="kp-chips"><span>${ctx.items(hub.count)}</span><span>${hub.newest ? `newest ${esc(ctx.age(hub.newest))}` : 'no files'}</span>`
    + `<span>${ctx.hubRim[i].length} on the rim</span></div>`
    + `<div class="kp-git" id="kp-git">${kpGitHtml(ctx, ctx.project(t))}</div>`
    + `<div class="pmap-open"><button data-app="herdr" title="Focus the herdr pane in this folder, or add it as a workspace with Claude to your herdr window (the default session), opening one if none is open">▸ herdr</button>`
    + '<button data-app="bash" title="Open Git Bash in this folder, running Claude Code">▸ bash</button>'
    + '<button data-app="vscode" title="Open this folder in VS Code">▸ VS Code</button>'
    + (ctx.full ? `<a class="kp-full" href="${esc(ctx.full)}" target="_blank" rel="noopener" title="Open this project in its own page, with its file tree">⤢ Full view</a>` : '') + '</div></div>'
    + `<h4 class="kp-h">Related projects <span>${related.length}</span></h4>`
    + (related.length ? `<div class="kp-relwrap">${kpRelHtml(ctx, hub, related)}</div>` : '<p class="kp-note">No vault page or memory note orbits it and another project, and none of its documents links to one or is linked from one.</p>')
    + `<h4 class="kp-h">What it holds</h4><div class="kp-secs">${KP_SECTIONS.map(([g, label]) => kpSectionHtml(ctx, hub, g, label)).join('')}${kpMcpHtml(ctx)}</div>`;
}
// The MCP servers and plugins groups, after the document groups (same markup, but their rows are not documents: no kp.lists
// entry, no "show more"). Each carries data-mcpg so a redraw can swap both without redrawing the panel.
export const MCP_SOURCES = [['managed', 'Set by policy'], ['global', 'All projects'], ['local', 'This project only'], ['mcpjson', "Repo's .mcp.json"], ['plugin', 'From a plugin'], ['cloud', 'claude.ai']];
const MCP_STATE = { on: ['on', 'ok'], off: ['off', 'muted2'], pending: ['not approved', 'working'] };
export const MCP_NOTE = 'A switch changes this project only. Claude sessions started here from now on use it; running sessions keep what they loaded.';
export const MCP_UNTRUSTED_NOTE = "Not trusted: Claude Code hasn't been trusted in this folder, so this repo's own approvals of its .mcp.json servers don't count here.";
export { mcpWhyNot }; // (knowledge-panel.mjs, where the tests can load it)
// A server's count beside its name: tools, then (in amber) how many of them change things; a dash until a session has loaded it.
export const mcpCountHtml = (esc, info, name) => {
  const c = toolCounts(info, name);
  return c ? `<span class="mcp-n" title="${c.n} tool${c.n === 1 ? '' : 's'}, ${c.changes} change things">${c.n} \u00b7 <b>${c.changes}</b></span>` : `<span class="mcp-n none" title="${esc(MCP_NOT_SEEN)}">\u2013</span>`;
};
// A switch's button: it says on or off itself (aria-checked) and asks for the other; `why` disables it.
const mcpSwitchHtml = (esc, name, state, why, who = 'this project') => `<button type="button" class="mcp-sw" data-sw role="switch" aria-checked="${state === 'on'}" aria-label="${esc(name)}, ${esc(who)}"`
  + ` title="${esc(why || (state === 'on' ? `Turn ${name} off for ${who}` : state === 'pending' ? `Not approved: turning ${name} on approves it for ${who}` : `Turn ${name} on for ${who}`))}"${why ? ' disabled' : ''}></button>`;
// The server or plugin a switch button belongs to, and what a click on it asks for (the other state): null if it is not one.
export function mcpSwitchOf(b) {
  const row = b.closest('[data-server], [data-plugin]');
  if (!row) return null;
  return { kind: row.dataset.server !== undefined ? 'server' : 'plugin', id: row.dataset.server ?? row.dataset.plugin, on: b.getAttribute('aria-checked') !== 'true' };
}
// POST /api/mcp/switch for one project (a key of /api/mcp, never a path): { ok: true, project } or { ok: false, reason }.
export async function mcpSwitch(project, kind, id, on) {
  const r = await fetch('/api/mcp/switch', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ project, kind, id, on }) }).catch(() => null);
  const d = r ? await r.json().catch(() => null) : null;
  return d?.ok ? d : { ok: false, reason: d?.reason ?? "Couldn't reach Cleon." };
}
// The server panel (an orbit diamond chosen on the map): every project and its own switch for this one server, the same switch
// markup and the same click path as the project panel's group. users is mcpUsers' answer; names maps a project key to its name.
export function kpServerHtml(ctx, server, users, names) {
  const { esc, pal } = ctx, label = MCP_SOURCES.find(([k]) => k === server.source)?.[1] ?? server.source;
  const rows = users.rows.map(r => {
    const [word, tone] = MCP_STATE[r.state] ?? MCP_STATE.off, name = names.get(r.key) ?? r.key, why = mcpWhyNot(r.source, r.recorded, r.trusted, r.policy, r.approval);
    return `<div class="kp-mcp" data-server="${esc(server.id)}" data-project="${esc(r.key)}" data-state="${esc(r.state)}"><span class="kp-g">◆</span><span class="kp-name">${esc(name)}</span><span class="kp-chip" style="color:${pal[tone]}">${word}</span>${mcpSwitchHtml(esc, server.name, r.state, why, name)}`
      + `${r.state === 'pending' && !why ? `<span class="kp-why">${mcpApproveText(esc(server.name), server.source)}</span>` : ''}${why ? `<span class="kp-why">${esc(why)}</span>` : ''}${r.policy === 'unknown' ? `<span class="kp-why">${esc(MCP_POLICY_UNKNOWN)}</span>` : ''}</div>`;
  });
  return `<div class="kp-head"><div class="kp-eyebrow">MCP server · ${esc(label)}</div><h3 class="kp-title"><button class="kp-again" data-srvback title="Choose again to put the map back">${esc(server.name)}</button></h3>`
    + `<div class="kp-chips"><span>${esc(mcpCountsText(users))}</span></div></div>`
    + (rows.length ? `<div class="kp-list kp-srv">${rows.join('')}</div>` : '<p class="kp-note">No project gets it now.</p>')
    + `<p class="kp-note">${MCP_NOTE}</p>`;
}
export function kpMcpHtml(ctx) {
  const { esc, kp, pal, mcp } = ctx, group = (g, glyph, label, rows, on, total) => {
    const head = `<span class="kp-g">${glyph}</span><span>${label}</span>`;
    if (mcp === null) return `<div class="kp-sec kp-none" data-mcpg="${g}" title="Not available: the read failed">${head}<b>—</b></div>`;
    if (!mcp) return `<div class="kp-sec kp-none" data-mcpg="${g}">${head}<b>…</b></div>`;
    if (!total) return `<div class="kp-sec kp-none" data-mcpg="${g}">${head}<b>0</b></div>`;
    return `<details class="kp-sec" data-g="${g}" data-mcpg="${g}"${kp.open.has(g) ? ' open' : ''}><summary>${head}<b>${on}/${total}</b></summary><div class="kp-list" data-g="${g}">${rows.join('')}</div></details>`;
  };
  const servers = [], list = mcp?.servers ?? [];
  for (const [src, label] of MCP_SOURCES) {
    const mine = list.filter(s => s.source === src);
    if (!mine.length) continue;
    servers.push(`<div class="kp-topic"><span>${label}</span><span>${mine.length}</span></div>`);
    for (const s of mine) {
      const [word, tone] = MCP_STATE[s.state] ?? MCP_STATE.off, why = mcpWhyNot(s.source, mcp.recorded, mcp.trusted, s.policy, s.approval);
      servers.push(`<div class="kp-mcp" data-server="${esc(s.id)}" data-state="${esc(s.state)}"><span class="kp-g">◆</span><span class="kp-name"><button type="button" class="mcp-nm" data-tools="${esc(s.id)}">${esc(s.name)}</button>${mcpCountHtml(esc, mcp.tools?.[s.id], s.name)}</span><span class="kp-chip" style="color:${pal[tone]}">${word}</span>${mcpSwitchHtml(esc, s.name, s.state, why)}`
        // Approving runs what the repo supplies, so it is said in words, not only in a tooltip (the name only: no command, url or env is held).
        + `${s.state === 'pending' && !why ? `<span class="kp-why">${mcpApproveText(esc(s.name), s.source)}</span>` : ''}${(s.state === 'pending' || why === MCP_POLICY) && why ? `<span class="kp-why">${esc(why)}</span>` : ''}${s.policy === 'unknown' ? `<span class="kp-why">${esc(MCP_POLICY_UNKNOWN)}</span>` : ''}</div>`);
    }
  }
  const plugins = (mcp?.plugins ?? []).map(p => {
    const name = p.id.split('@')[0];
    return `<div class="kp-mcp" data-plugin="${esc(p.id)}" data-state="${p.on ? 'on' : 'off'}"><span class="kp-g">⬢</span><span class="kp-name">${esc(name)}</span>`
      + `<span class="kp-chip" style="color:${p.on ? pal.ok : pal.muted2}">${p.on ? 'on' : 'off'}</span>${mcpSwitchHtml(esc, name, p.on ? 'on' : 'off', mcpPluginWhyNot(p.setIn))}`
      + `<span class="kp-why">${esc(bringsText(mcp.brings[p.id]))} · ${esc(whereText(p.setIn))}</span></div>`;
  });
  return group('mcp', '◆', 'MCP servers', servers, list.filter(s => s.state === 'on').length, list.length)
    + group('plugins', '⬢', 'Plugins', plugins, (mcp?.plugins ?? []).filter(p => p.on).length, (mcp?.plugins ?? []).length)
    + (mcp && mcp.trusted === false && list.some(s => s.source === 'mcpjson') ? `<p class="kp-note" data-mcpg="trust">${MCP_UNTRUSTED_NOTE}</p>` : '')
    + (list.length || plugins.length ? `<p class="kp-note" data-mcpg="note">${MCP_NOTE}</p>` : '');
}
// The related projects, the top KP_RELATED or all of them, then the button that shows all or fewer, so every project
// the header counts is reachable.
export function kpRelHtml(ctx, hub, related) {
  const { esc, kp } = ctx, why = linkReasons(ctx.tree, hub.key), { rows, hidden } = relatedPage(related, kp.relAll, KP_RELATED);
  return `<div class="kp-rel">${rows.map(r => {
    const h = ctx.lay.hubs[ctx.byKey.get(r.key)];
    // Why: how many belt items both share, and how many documents link the two, naming the first linking file.
    const [shared, linked] = r.by, reason = [shared ? `${shared} shared` : '', linked ? `<em style="color:${KM_HOW.link}">${linked} link${linked === 1 ? '' : 's'}</em>` : ''];
    return `<button data-rel="${esc(r.key)}" style="--c:${ctx.hue(h.sector)}" title="${esc(r.key)}"><i></i><b>${esc(r.name)}</b>`
      + `<span>${reason.filter(Boolean).join(' · ')}</span>${linked ? `<span class="kp-why">${esc(linkWhy(why.get(r.key), r.name))}</span>` : ''}</button>`;
  }).join('')}</div>`
    + (related.length > KP_RELATED ? `<button class="kp-more" data-relall aria-expanded="${kp.relAll}">${hidden ? `Show all ${related.length} · ${hidden} more` : 'Show fewer'}</button>` : '');
}
export function kpSectionHtml(ctx, hub, g, label) {
  const { esc, kp } = ctx, list = kp.lists.get(g), cap = g !== 'belt' && hub.t.children?.find(x => x.group === g)?.more;
  const glyph = g === 'belt' ? `<span class="kp-g" style="color:${KM_SRC.vault[0]}">▮</span>` : `<span class="kp-g" style="color:${ctx.hue(hub.sector)}">${KP_GLYPH[g]}</span>`;
  if (!list.length) return `<div class="kp-sec kp-none">${glyph}<span>${esc(label)}</span><b>0</b></div>`;
  return `<details class="kp-sec" data-g="${g}"${kp.open.has(g) ? ' open' : ''}><summary>${glyph}<span>${esc(label)}</span><b>${list.length}${cap ? '+' : ''}</b></summary>`
    + `<div class="kp-list" data-g="${g}">${kpRowsHtml(ctx, hub, g, 0, kp.shown.get(g) ?? KP_PAGE)}</div></details>`;
}
// Rows [from, to) of a section, then "show more" when there are more. The belt's rows sit under their topic.
export function kpRowsHtml(ctx, hub, g, from, to) {
  const { esc, kp } = ctx, list = kp.lists.get(g), c = ctx.hue(hub.sector), end = Math.min(to, list.length);
  const topics = g === 'belt' ? list.reduce((m, b) => m.set(b.topic, (m.get(b.topic) ?? 0) + 1), new Map()) : null;
  let html = '';
  for (let i = from; i < end; i++) {
    const t = list[i];
    if (topics && (i === 0 || list[i - 1].topic !== t.topic)) html += `<div class="kp-topic"><span>${esc(t.topic)}</span><span>${topics.get(t.topic)}</span></div>`;
    html += kpRowHtml(ctx, hub, g, t, c);
  }
  const left = list.length - end;
  return html + (left > 0 ? `<button class="kp-more" data-more="${g}">Show ${Math.min(KP_PAGE, left)} more · ${left} left</button>` : '');
}
export function kpRowHtml(ctx, hub, g, t, c) {
  const { esc, pal } = ctx, belt = g === 'belt', chips = [];
  if (t.versions?.length > 1) chips.push(`<span class="kp-chip">×${t.versions.length}</span>`);
  if (t.status) chips.push(`<span class="kp-chip" style="color:${ctx.statusC(t.status)}">${esc(t.status)}</span>`);
  if (t.draft) chips.push(`<span class="kp-chip" style="color:${pal.working}">draft</span>`);
  if (belt) {
    const how = t.orbits?.find(o => o.project === hub.key)?.how;
    if (how) chips.push(`<span class="kp-chip" style="color:${KM_HOW[how] ?? pal.muted2}">${esc(how)}</span>`);
    if (t.orbits?.length > 1) chips.push(`<span class="kp-chip">orbits ${t.orbits.length}</span>`);
  }
  const glyph = belt ? (t.src === 'vault' ? '▮' : '◎') : t.status ? '◆' : KP_GLYPH[g];
  const col = belt ? KM_SRC[t.src]?.[0] ?? pal.muted2 : t.status ? ctx.mix(c, ctx.statusC(t.status), 0.45) : c;
  return `<div class="kp-it" data-id="${esc(t.id)}"><button class="kp-row" data-item="${esc(t.id)}" aria-expanded="false">`
    + `<span class="kp-g" style="color:${col}">${glyph}</span><span class="kp-name">${esc(t.name)}</span>`
    + `<span class="kp-age" title="${t.mtime ? esc(new Date(t.mtime).toLocaleString()) : ''}">${esc(kpAge(ctx, t.mtime))}</span>`
    + `${chips.length ? `<span class="kp-chips">${chips.join('')}</span>` : ''}${belt && t.why ? `<span class="kp-why">${esc(kpClip(t.why))}</span>` : ''}</button></div>`;
}

// Copy a project's Git Bash path (the button's data-copy-path) and say so in the span after it. "Copied" clears itself;
// a failure stays and shows the text to copy by hand, since the button's own text can't be selected.
export async function kpCopyPath(btn) {
  const text = btn.dataset.copyPath, ok = await navigator.clipboard.writeText(text).then(() => true, () => false), note = btn.nextElementSibling;
  clearTimeout(note._t);
  note.classList.toggle('bad', !ok);
  if (!ok) {
    note.textContent = 'Couldn\u2019t copy; select this: ';
    note.append(Object.assign(document.createElement('code'), { textContent: text }));
    return;
  }
  note.textContent = 'Copied';
  note._t = setTimeout(() => { note.textContent = ''; }, 2500);
}

// Open a project in herdr, Git Bash or VS Code. `toast` shows the answer; `opened(p, app)` runs after a success (the board
// remembers it under Recently opened).
export async function pmapOpen(p, app, b, { toast, opened = () => {} }) {
  b.disabled = true;
  const r = await fetch('/api/project/open', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: p.path, app }) })
    .then(x => x.json()).catch(() => ({ ok: false, reason: 'no response' }));
  b.disabled = false;
  if (r.ok) opened(p, app);
  const behind = r.raised ? '' : ' — check the taskbar';
  toast(!r.ok ? `Couldn't open ${p.name} in ${PMAP_APPS[app]}: ${r.reason}`
    : app === 'herdr' ? (r.created ? `Added ${p.name} to herdr (${r.session})${r.claude ? ' with Claude' : ''} — ${r.attached ? 'no window showed it, so one was opened' : r.raised ? `raised ${r.raised}` : 'check the taskbar'}`
      : r.attached ? `Attached herdr session ${r.session} in a Git Bash window${behind}`
      : `Focused ${p.name}'s pane in herdr (${r.session})${r.raised ? ` — raised ${r.raised}` : ' — switch to its window'}`)
    : app === 'vscode' ? `Opened ${p.name} in VS Code${behind}`
    : `Opened Git Bash with Claude in ${p.name}${behind}`, !r.ok);
}
