// The Knowledge panel's side panel, apart from drawing so it can be tested: related projects, the recents that are
// still on the map, and the order of a project's belt. Pure: no DOM, no clock, and the tree isn't changed. The page
// (app.js) imports it, and so do the tests.
import { projectKey } from './radial-layout.mjs';

// Code-unit order, so ties fall the same way in every runtime (localeCompare depends on the ICU build).
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const projectsOf = tree => (tree?.children ?? []).flatMap(c => c.children ?? []);

// Pure: how many belt items each pair of projects in the tree shares, both ways: Map<key, Map<other key, n>>, keys as
// projectKey gives them (`category/name`, how a belt item's orbits name a project). An item counts once per pair,
// however many belts list it (the index repeats it in the belt of each project it orbits). Orbits of projects not in
// the tree don't count.
export function beltShares(tree) {
  const projects = projectsOf(tree), keys = new Set(projects.map(projectKey)), seen = new Set(), out = new Map();
  for (const p of projects) for (const b of p.belt ?? []) {
    if (seen.has(b.file)) continue;
    seen.add(b.file);
    const on = [...new Set((b.orbits ?? []).map(o => o.project).filter(k => keys.has(k)))];
    for (const a of on) for (const c of on) {
      if (a === c) continue;
      if (!out.has(a)) out.set(a, new Map());
      out.get(a).set(c, (out.get(a).get(c) ?? 0) + 1);
    }
  }
  return out;
}

// The links between projects' documents in the tree (the root's `links`, lib/belts.mjs linkEdges), leaving out any
// to or from a project the tree doesn't hold.
function liveLinks(tree) {
  const keys = new Set(projectsOf(tree).map(projectKey));
  return (Array.isArray(tree?.links) ? tree.links : []).filter(e => keys.has(e?.from) && keys.has(e?.to) && e.from !== e.to && e.n > 0);
}
// Pure: how many documents each pair of projects links, either way, in beltShares' shape: Map<key, Map<other key, n>>.
export function linkShares(tree) {
  const out = new Map(), add = (a, b, n) => { if (!out.has(a)) out.set(a, new Map()); out.get(a).set(b, (out.get(a).get(b) ?? 0) + n); };
  for (const e of liveLinks(tree)) { add(e.from, e.to, e.n); add(e.to, e.from, e.n); }
  return out;
}
// Pure: why a project and each other one are linked: Map<other key, [{ out, file, target, n }]>, the project's own
// links to the other first (`out`: `file` is the project's, `target` the other's), then the other's to it.
export function linkReasons(tree, key) {
  const out = new Map();
  for (const e of liveLinks(tree)) {
    const mine = e.from === key, other = mine ? e.to : e.to === key ? e.from : null;
    if (!other) continue;
    if (!out.has(other)) out.set(other, []);
    out.get(other)[mine ? 'unshift' : 'push']({ out: mine, file: e.file, target: e.target, n: e.n });
  }
  return out;
}
// Pure: one line saying why, plain text: the first link, the other project's name before whichever path is in it
// ("README.md → acme-billing/docs/plan.md", or "acme-billing/README.md → docs/guide.md"), and how many more.
export function linkWhy(reasons, otherName) {
  const r = reasons?.[0];
  if (!r) return '';
  const more = reasons.reduce((a, x) => a + x.n, 0) - 1;
  return `${r.out ? `${r.file} → ${otherName}/${r.target}` : `${otherName}/${r.file} → ${r.target}`}${more > 0 ? ` · +${more} more` : ''}`;
}

// Pure: a project's related projects. `sources` are maps of weights like beltShares' (shared belt items, and links
// between projects' documents from linkShares), summed per project. Heaviest first, ties by name A–Z, then by key, at
// most `limit`. Each: { key, name, n, by } (`by`: each source's own weight, in the order of `sources`).
export function relatedProjects(key, sources, limit = 5) {
  const by = new Map();
  sources.forEach((s, i) => {
    for (const [other, n] of s.get(key) ?? []) {
      if (!by.has(other)) by.set(other, sources.map(() => 0));
      by.get(other)[i] += n;
    }
  });
  const nameOf = k => k.slice(k.indexOf('/') + 1);
  return [...by].map(([k, ws]) => ({ key: k, name: nameOf(k), n: ws.reduce((a, b) => a + b, 0), by: ws }))
    .sort((a, b) => b.n - a.n || cmp(a.name, b.name) || cmp(a.key, b.key)).slice(0, limit);
}
// Pure: the related projects the panel lists: all of them, or the first `limit`. `hidden`: how many are left out, so
// every one the header counts stays one click away.
export function relatedPage(related, all, limit = 5) {
  const rows = all ? related : related.slice(0, limit);
  return { rows, hidden: related.length - rows.length };
}

// Pure: the recently opened projects ({ path, … }) that are still on the map, in their order. One removed since, or
// that MC_EXCLUDE now matches, isn't in the tree. A path matches whatever its slashes or case (Windows ignores both, so
// MC_ROOT spelled another way keeps them), and one kept takes the tree's spelling; the rest are returned as they came.
// A tree with no projects says nothing about what was removed (MC_ROOT unreadable for a moment), so nothing drops out
// of it, except what isn't an entry at all.
export function liveRecents(recent, tree) {
  const key = p => p.replace(/\\/g, '/').toLowerCase();
  const paths = new Map(projectsOf(tree).map(p => [key(p.path), p.path]));
  const ok = recent.filter(r => typeof r?.path === 'string');
  if (!paths.size) return ok;
  return ok.flatMap(r => {
    const at = paths.get(key(r.path));
    return at === undefined ? [] : [at === r.path ? r : { ...r, path: at }];
  });
}

// Pure: a path as Git Bash takes it: forward slashes, no trailing slash, a drive as /c (C:\dev\x -> /c/dev/x).
export function bashPath(p) {
  if (!p) return '';
  const s = String(p).replace(/\\/g, '/').replace(/(?<=.)\/+$/, '');
  return s.replace(/^([A-Za-z]):(?=\/|$)/, (_, d) => `/${d.toLowerCase()}`);
}
// Pure: a word for a Git Bash command line: bare when it is all safe characters, else single-quoted (' becomes '\'').
export const bashArg = s => (/^[A-Za-z0-9_\/.,:@%+=-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`);

// Pure: a project's belt as the panel lists it: by topic A–Z, newest first within a topic, then by name and id.
export const orbitingOrder = belt => [...(belt ?? [])].sort((a, b) => cmp(a.topic ?? '', b.topic ?? '') || (b.mtime ?? 0) - (a.mtime ?? 0)
  || cmp(a.name, b.name) || cmp(a.id, b.id));

// Pure: what a layout's entries are for (the map and the project page both need it): tree ids to hubs and items (a
// group's id to its project's hub), project keys to hubs, each hub's rim items, each rim item's orbits by project, the belt
// items each pair of projects shares, the documents each pair links, and each hub's linked hubs ([hub, n], heaviest first,
// at most KM_LINKS). `lay` is radialLayout's answer for `tree`.
export const KM_LINKS = 40;
export function panelIndex(lay, tree) {
  const { hubs, items, rim } = lay, byId = new Map();
  hubs.forEach((h, i) => { byId.set(h.id, { hub: i }); for (const g of h.t.children ?? []) byId.set(g.id, { hub: i, group: g.group }); });
  items.forEach((it, i) => byId.set(it.id, { item: i }));
  const byKey = new Map(hubs.map((h, i) => [h.key, i])), hubRim = hubs.map(() => []);
  rim.forEach((r, i) => r.hubs.forEach(h => hubRim[h].push(i)));
  const how = rim.map(r => new Map((r.t.orbits ?? []).map(o => [o.project, o])));
  const shares = beltShares(tree), links = linkShares(tree);
  const hubLinks = hubs.map(h => [...(links.get(h.key) ?? [])].filter(([k]) => byKey.has(k)).map(([k, n]) => [byKey.get(k), n])
    .sort((a, b) => b[1] - a[1] || a[0] - b[0]).slice(0, KM_LINKS));
  return { byId, byKey, hubRim, how, shares, links, hubLinks };
}

// Pure: one project's MCP servers and plugins from the /api/mcp answer, in the shape the side panel draws from:
// { servers, plugins, brings, recorded, trusted, tools } with brings by plugin id and tools by server id ({ at, tools: [{ name, desc? }] }, or null: no session has loaded it) (recorded: ~/.claude.json has an entry for the project; trusted: Claude Code trusts the folder, true when the answer doesn't say). Undefined while that answer isn't in (null); null when the read
// failed for good ({ failed: true }).
export function kpMcpOf(all, key) {
  if (!all) return undefined;
  if (all.failed) return null;
  const mine = all.projects?.[key];
  return { servers: mine?.servers ?? [], plugins: mine?.plugins ?? [], recorded: mine?.recorded === true, trusted: mine?.trusted !== false, brings: Object.fromEntries((all.plugins ?? []).map(p => [p.id, p.brings])), tools: all.tools ?? {} };
}
// Pure: who gets one MCP server (id '<source>:<name>') in the /api/mcp answer: a row per project that lists it, by key, with
// how many and how many have it on. Nothing for a missing or failed answer.
export function mcpUsers(all, id) {
  const rows = Object.entries(all?.projects ?? {}).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).flatMap(([key, p]) => {
    const s = (p.servers ?? []).find(x => x.id === id);
    return s ? [{ key, name: s.name, source: s.source, state: s.state, policy: s.policy, approval: s.approval, recorded: p.recorded === true, trusted: p.trusted !== false }] : [];
  });
  return { rows, n: rows.length, on: rows.filter(r => r.state === 'on').length };
}
// Pure: a tool's name read as words, and judged from them (an MCP server gives no read-only flag we hold, so this is a guess from the
// name: "Judged from the tool's name"). A first word `execute` goes by the second: executeRead reads, any other execute changes. Otherwise
// a change word anywhere in the name makes it a change (get_or_create_issue, search_and_replace), else a read word first makes it a read.
const CHANGES = new Set(['create', 'add', 'update', 'edit', 'merge', 'delete', 'grant', 'move', 'transition', 'execute', 'write', 'ingest', 'save', 'reload',
  'remove', 'send', 'post', 'publish', 'upload', 'set', 'replace']);
const READS = new Set(['get', 'list', 'search', 'find', 'describe', 'read', 'fetch', 'can', 'show', 'lookup', 'export', 'discover']);
const wordsOf = s => String(s).replace(/([a-z0-9])([A-Z])/g, '$1 $2').split(/[^a-zA-Z0-9]+/).filter(Boolean).map(w => w.toLowerCase());
const subseq = (a, b) => { let i = 0; for (const c of b) if (c === a[i]) i++; return i === a.length; };
// "addOrEditJiraIssueComment" -> "add or edit jira issue comment". A first word that is the server's own name (or a short form of one of its
// words: jira_, sf_, teams_) is dropped, when more words follow and it is no verb.
export function tidyTool(tool, server) {
  const w = wordsOf(tool), sw = wordsOf(server);
  if (w.length > 1 && !CHANGES.has(w[0]) && !READS.has(w[0]) && sw.some(x => x === w[0] || (w[0].length <= 5 && x[0] === w[0][0] && subseq(w[0], x)))) w.shift();
  return w.join(' ');
}
export function toolKind(tidy) {
  const w = tidy.split(' ');
  if (w[0] === 'execute') return READS.has(w[1]) ? 'read' : 'change';
  return w.some(x => CHANGES.has(x)) ? 'change' : READS.has(w[0]) ? 'read' : 'other';
}
// Pure: { changes, reads, other } of one /api/mcp `tools` entry, each [{ name, tidy, desc? }] sorted by the tidy name.
export function toolGroups(info, server) {
  const out = { changes: [], reads: [], other: [] }, by = { change: 'changes', read: 'reads', other: 'other' };
  for (const t of info?.tools ?? []) { const tidy = tidyTool(t.name, server); out[by[toolKind(tidy)]].push({ ...t, tidy }); }
  for (const l of Object.values(out)) l.sort((a, b) => (a.tidy < b.tidy ? -1 : a.tidy > b.tidy ? 1 : 0));
  return out;
}
// { n, changes } for the row's count, or null when no session has loaded the server.
export const toolCounts = (info, server) => (info ? { n: info.tools.length, changes: toolGroups(info, server).changes.length } : null);
export const MCP_NOT_SEEN = 'Tools not seen yet: no session has loaded this server.';
export const MCP_JUDGED = "Judged from the tool's name";
const plural = (n, w) => `${n} ${w}${n === 1 ? '' : 's'}`;
// Pure: a server's tools as the card and the project page's inline list show them: Changes things (marked, judged from the name), Reads,
// Other, each name tidied with its description (set escaped; the transcript's text is untrusted), then when a session last saw them.
export function mcpToolsHtml(esc, info, server) {
  if (!info) return `<p class="mcp-seen">${MCP_NOT_SEEN}</p>`;
  const g = toolGroups(info, server), sec = (cls, label, list, title = '') => (list.length
    ? `<section class="mcp-g ${cls}"><h5${title ? ` title="${esc(title)}"` : ''}>${cls === 'chg' ? '<i aria-hidden="true">\u25cf</i> ' : ''}${label} <span>${list.length}</span></h5><ul>${list.map(t => `<li title="${esc(t.name)}"><b>${esc(t.tidy)}</b>${t.desc ? `<span>${esc(t.desc)}</span>` : ''}</li>`).join('')}</ul></section>` : '');
  const seen = info.at ? ` on ${new Date(info.at).toISOString().slice(0, 10)}` : '';
  return sec('chg', 'Changes things', g.changes, MCP_JUDGED) + sec('rd', 'Reads', g.reads) + sec('oth', 'Other', g.other) + `<p class="mcp-seen">Seen in a session${seen}</p>`;
}
// The hover card's inner html: the server's name and counts, then the list.
export function mcpCardHtml(esc, name, info, server = name) {
  const c = toolCounts(info, server);
  return `<div class="mcp-card-h"><b>${esc(name)}</b>${c ? `<span>${plural(c.n, 'tool')} \u00b7 ${c.changes} change things</span>` : ''}</div><div class="mcp-card-b">${mcpToolsHtml(esc, info, server)}</div>`;
}
// Pure: where the card goes: under the anchor's rect, or left of it when its right edge would pass the window's; above it when it
// doesn't fit under (never over the name: hiding a card that covers it hovers the name again); else kept inside the window.
export function cardPlace(a, card, win, gap = 4) {
  const flip = a.left + card.w > win.w, left = flip ? Math.max(gap, a.left - card.w - gap) : a.left;
  const below = a.bottom + gap, above = a.top - gap - card.h;
  const top = below + card.h <= win.h ? below : above >= gap ? above : Math.max(gap, win.h - card.h - gap);
  return { left, top, flip };
}
export const mcpCountsText = ({ n, on }) => `used by ${n} project${n === 1 ? '' : 's'} · on in ${on}`;
// Why a server's switch can't be used, or '': a row kept in ~/.claude.json is switched in this project's entry there, which Claude makes
// the first time it runs in the folder (lib/mcp-switch.mjs never creates one).
// A repo's .mcp.json server in a folder Claude Code doesn't trust can't be approved from the project's own settings (it ignores them there).
export const MCP_NOT_TRUSTED = "This folder is not trusted: Claude Code ignores this project's .mcp.json approvals here. Accept the trust dialog when Claude starts here, or, inside a trusted folder where none shows, approve the server in ~/.claude/settings.json.";
// A row the managed settings decide (managed, or forced off) or a plugin they set can't be switched (lib/mcp-switch.mjs refuses it too).
export const MCP_POLICY = "Set by policy: your organization's managed settings decide this.";
// A row an allow or deny list may block by its command or url, which Cleon does not hold: it checks names only.
export const MCP_POLICY_UNKNOWN = 'Policy may block this by its command or URL; Cleon checks names only.';
export const mcpWhyNot = (source, recorded, trusted = true, policy = '', approval = source === 'mcpjson') => (policy === 'managed' || policy === 'forced' ? MCP_POLICY : approval ? (trusted === false ? MCP_NOT_TRUSTED : '')
  : !recorded ? 'Claude has no record of this folder yet; start Claude there once' : '');
// What approving a repo's .mcp.json server does, said before it is done: its name only (never its command, url or env).
export const mcpApproveText = (name, source = 'mcpjson') => `Approving lets Claude start ${name} from this repo's ${source === 'plugin' ? `${String(name).split(':')[1] ?? ''} plugin` : '.mcp.json'} when a session starts here.`;
// Why a diamond round the hub won't switch its server, or '': it never approves a not-approved one (the map has no room for the
// sentence above, so that is left to the panel row, which shows it).
export const mcpPluginWhyNot = setIn => (setIn === 'managed' ? MCP_POLICY : '');
export const mcpSatWhyNot = (row, recorded, trusted = true) => (mcpWhyNot(row.source, recorded, trusted, row.policy, row.approval) || ((row.approval ?? row.source === 'mcpjson') && row.state === 'pending'
  ? `${mcpApproveText(row.name, row.source)} Approve it with its switch in the side panel.` : ''));
// Pure: what a plugin brings in words ('3 skills · 5 agents · hooks', zeros left out), 'nothing found' for none or unknown.
export function bringsText(b) {
  const parts = b ? [['skill', b.skills], ['agent', b.agents], ['command', b.commands]].filter(([, n]) => n > 0).map(([w, n]) => `${n} ${w}${n === 1 ? '' : 's'}`) : [];
  if (b?.hooks) parts.push('hooks');
  return parts.length ? parts.join(' · ') : 'nothing found';
}
// Pure: where a plugin's on/off is set (null: no settings file names it, so its own default holds, on unless it says otherwise).
export const whereText = setIn => (setIn === 'user' ? 'from your settings, all projects' : setIn === 'project' || setIn === 'local' ? 'set for this project' : setIn === 'managed' ? 'set by policy' : 'not set anywhere: its default');
