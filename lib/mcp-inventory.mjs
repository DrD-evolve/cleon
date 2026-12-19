// Which MCP servers and plugins each project sees, and whether they are on. Read-only: nothing here writes Claude's config.
// Privacy: every JSON file is parsed with a reviver that drops each `env` and `headers` key, and only NAMES (object keys,
// string array items) and booleans are picked out of it, as the file is read; a command, args, url, header or env value
// never leaves the parse. A parse error is swallowed: V8's SyntaxError quotes the input.
// claude.ai connectors come from the `claudeAiMcpEverConnected` record in ~/.claude.json (names only).
import { readdir as fsReaddir, lstat as fsLstat, readFile as fsReadFile, stat as fsStat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { excludesPath } from './config.mjs';
import { scanTools, toolsFor } from './mcp-tools.mjs';

const MAX = 32 * 1024 * 1024; // like project-readiness's MCP_MAX
export const SOURCES = ['managed', 'global', 'local', 'mcpjson', 'plugin', 'cloud'];
const CLOUD = 'claude.ai ';
// A connector's name as Claude Code shows it (`claude.ai <Name>`): short, never a URL. Anything else in its place is not a name.
const connector = n => n.startsWith(CLOUD) && n.length <= 100 && !/:\/\/|[?#]/.test(n);
const strs = a => (Array.isArray(a) ? a.filter(x => typeof x === 'string') : []);
const keys = o => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o) : []);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// A path as compared: slashes unified, absolute, lowercase (~/.claude.json holds both `C:/a/b` and `C:\\a\\b`).
export const normPath = p => resolve(String(p).replace(/\\/g, '/')).replace(/\\/g, '/').toLowerCase();

// Pure: text → the parsed object with every env / headers dropped, or null. A leading BOM is skipped (lib/json-edit.mjs keeps one).
export function parseNoSecrets(text) {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text.charCodeAt(0) === 0xfeff ? text.slice(1) : text, (k, v) => (k === 'env' || k === 'headers' ? undefined : v)); } catch { return null; }
}
// The pickers keep names and booleans only.
const approvals = o => ({ enabled: strs(o?.enabledMcpjsonServers), disabled: strs(o?.disabledMcpjsonServers), all: typeof o?.enableAllProjectMcpServers === 'boolean' ? o.enableAllProjectMcpServers : undefined });
export const pickClaudeJson = o => (o && typeof o === 'object' ? {
  servers: keys(o.mcpServers),
  cloud: strs(o.claudeAiMcpEverConnected).filter(connector),
  projects: keys(o.projects).map(path => { const p = o.projects[path]; return { path, servers: keys(p?.mcpServers), off: strs(p?.disabledMcpServers), trusted: p?.hasTrustDialogAccepted === true, ...approvals(p) }; }),
} : null);
// An allow or deny list (allowedMcpServers / deniedMcpServers): its serverName names, and only whether any entry is by serverCommand or
// serverUrl (`cmd`, `url`: those are never kept, as they can hold a command line or a url). Undefined when the key is no array: not set.
const has = (a, k) => a.some(e => e && typeof e === 'object' && k in e);
const policyList = a => (Array.isArray(a) ? { names: a.map(e => e?.serverName).filter(n => typeof n === 'string'), cmd: has(a, 'serverCommand'), url: has(a, 'serverUrl') } : undefined);
const pluginFlags = o => Object.fromEntries(Object.entries(o?.enabledPlugins && typeof o.enabledPlugins === 'object' ? o.enabledPlugins : {}).filter(([, v]) => typeof v === 'boolean'));
export const pickSettings = o => (o && typeof o === 'object' ? {
  plugins: pluginFlags(o),
  ...approvals(o),
  allow: policyList(o.allowedMcpServers), deny: policyList(o.deniedMcpServers),
} : null);
// One managed settings file: pickSettings' keys, and allowManagedMcpServersOnly, allowAllClaudeAiMcps (booleans) and the names of managedMcpServers.
export const pickManaged = o => (o && typeof o === 'object' ? {
  ...pickSettings(o), servers: keys(o.managedMcpServers),
  allowOnly: typeof o.allowManagedMcpServersOnly === 'boolean' ? o.allowManagedMcpServersOnly : undefined, allowAllCloud: typeof o.allowAllClaudeAiMcps === 'boolean' ? o.allowAllClaudeAiMcps : undefined,
} : null);
// Pure: managed settings files, in the order Claude Code reads them, as one layer: a scalar set later wins, lists combine, a plugin flag set later wins.
const joinList = (a, b) => (a || b ? { names: [...(a?.names ?? []), ...(b?.names ?? [])], cmd: !!(a?.cmd || b?.cmd), url: !!(a?.url || b?.url) } : undefined);
export const mergeManaged = list => list.filter(Boolean).reduce((m, o) => ({
  allow: joinList(m.allow, o.allow), deny: joinList(m.deny, o.deny), enabled: [...m.enabled, ...o.enabled], disabled: [...m.disabled, ...o.disabled],
  all: o.all ?? m.all, allowOnly: o.allowOnly ?? m.allowOnly, allowAllCloud: o.allowAllCloud ?? m.allowAllCloud, plugins: { ...m.plugins, ...o.plugins }, servers: [...new Set([...m.servers, ...o.servers])], mcpFile: m.mcpFile,
}), { allow: undefined, deny: undefined, enabled: [], disabled: [], all: undefined, allowOnly: undefined, allowAllCloud: undefined, plugins: {}, servers: [], mcpFile: null });
// Where Claude Code keeps the managed files on each system.
export const managedDirFor = platform => (platform === 'win32' ? 'C:/Program Files/ClaudeCode' : platform === 'darwin' ? '/Library/Application Support/ClaudeCode' : '/etc/claude-code');
export const pickMcpJson = o => (o && typeof o === 'object' ? keys(o.mcpServers) : null);
export const pickInstalled = o => (o?.plugins && typeof o.plugins === 'object' ? Object.fromEntries(Object.entries(o.plugins).map(([id, list]) => [id,
  (Array.isArray(list) ? list : []).filter(e => e && typeof e === 'object').map(e => ({ scope: e.scope, projectPath: typeof e.projectPath === 'string' ? e.projectPath : null, installPath: typeof e.installPath === 'string' ? e.installPath : null }))])) : null);

// A reader of one JSON file: what `pick` makes of it (null: absent, too big, unparseable), kept `ttlMs` and re-read only
// when its size or time changes. Raw text and the parsed object are gone when it returns.
export function jsonReader(file, { readFile = fsReadFile, stat = fsStat } = {}, ttlMs = 30_000, now = Date.now, pick = x => x) {
  let key = '', at = 0, value = null;
  return async () => {
    const st = await stat(file).catch(() => null);
    if (!st?.isFile() || st.size > MAX) return null;
    const k = `${st.mtimeMs}:${st.size}`;
    if (k === key && now() - at < ttlMs) return value;
    value = pick(parseNoSecrets(await readFile(file, 'utf8').catch(() => null)));
    key = k; at = now();
    return value;
  };
}
// A marketplace.json: { <plugin name>: defaultEnabled } for the entries that carry a boolean. known_marketplaces.json:
// { <marketplace>: installLocation } for the absolute string ones. Names, booleans and those folder paths only.
export const pickMarket = o => (Array.isArray(o?.plugins) ? Object.fromEntries(o.plugins.filter(e => e && typeof e.name === 'string' && typeof e.defaultEnabled === 'boolean').map(e => [e.name, e.defaultEnabled])) : null);
export const pickKnown = o => (o && typeof o === 'object' && !Array.isArray(o) ? Object.fromEntries(Object.entries(o).filter(([, v]) => typeof v?.installLocation === 'string' && isAbsolute(v.installLocation)).map(([k, v]) => [k, v.installLocation])) : null);

// Pure: the ~/.claude.json entry a project's path names: two keys can name one folder (slash or case forms), so the one spelled as
// the path with forward slashes (how Claude Code writes it now), else the last written. Undefined: Claude has no record of it.
export function entryOf(claudeJson, path) {
  const me = normPath(path), fwd = String(path).replace(/\\/g, '/'), same = (claudeJson?.projects ?? []).filter(p => normPath(p.path) === me);
  return same.find(p => p.path === fwd) ?? same.at(-1);
}
// Pure: does Claude Code trust this folder? Its own ~/.claude.json entry has accepted the trust dialog. A trusted folder above
// it does not count: Claude Code then shows no trust dialog, but treats the folder as not explicitly trusted. In an untrusted
// folder only user (or managed) settings approve a .mcp.json server: the folder's ~/.claude.json entry, .claude/settings.json
// and .claude/settings.local.json approvals are ignored.
export const trustedFolder = (claudeJson, path) => entryOf(claudeJson, path)?.trusted === true;
// The managed layer from `dir`: managed-settings.json, then managed-settings.d/*.json in name order (hidden and non-.json files
// skipped), and the names in managed-mcp.json (`mcpFile`: null when there is none; present means it is exclusive). Unset `dir`:
// nothing is read, null. `read(file, pick)` is the caller's reader of one JSON file.
export async function readManaged(dir, fs = {}, read = (file, pick) => jsonReader(file, fs, 0, Date.now, pick)()) {
  if (!dir) return null;
  const files = (await (fs.readdir ?? fsReaddir)(join(dir, 'managed-settings.d'), { withFileTypes: true }).catch(() => [])).filter(d => d.isFile() && d.name.endsWith('.json') && !d.name.startsWith('.')).map(d => d.name).sort(cmp);
  const parts = await Promise.all([join(dir, 'managed-settings.json'), ...files.map(f => join(dir, 'managed-settings.d', f))].map(f => read(f, pickManaged)));
  return { ...mergeManaged(parts), mcpFile: await read(join(dir, 'managed-mcp.json'), pickMcpJson) };
}

// Pure: one project's servers and plugins. sources = { claudeJson, installed, userSettings, mcpJson, settings, settingsLocal,
// meta, managed } (each as its picker made it, or null; meta: Map<plugin id, { servers, defaultOn }> from pluginMeta; managed:
// readManaged's layer); project = { path }. `policy: false` is the answer as it was before applyPolicy (what the switch asks to
// tell a row the policy hides from one that never existed).
// A plugin no settings layer names takes `defaultEnabled` from its marketplace entry, else its plugin.json, else on, and an
// enabled plugin's own servers are this project's too, named as /mcp names them: `plugin:<plugin>:<server>`.
export function projectInventory(src, project, { policy = true } = {}) {
  const me = normPath(project.path), entry = entryOf(src.claudeJson, project.path);
  const trusted = trustedFolder(src.claudeJson, project.path);
  const layers = [...(trusted ? [entry, src.userSettings, src.settings, src.settingsLocal] : [src.userSettings]), src.managed].filter(Boolean); // the approval layers; managed is the top one, trusted folder or not
  const union = k => new Set(layers.flatMap(l => l[k] ?? []));
  const enabled = union('enabled'), rejected = union('disabled'), allOk = layers.reduce((v, l) => l.all ?? v, false), /* a later layer's true or false wins */ off = new Set(entry?.off ?? []);
  const byName = new Map();
  for (const n of src.claudeJson?.servers ?? []) byName.set(n, 'global');
  for (const n of src.mcpJson ?? []) byName.set(n, 'mcpjson');
  for (const n of entry?.servers ?? []) byName.set(n, 'local'); // local > mcpjson > global
  // One rule for every server Claude Code holds for approval (a repo's .mcp.json, a repository plugin's own servers).
  const approvalState = name => (off.has(name) || rejected.has(name) ? 'off' : enabled.has(name) || allOk ? 'on' : 'pending');
  const servers = [...byName].map(([name, source]) => (source === 'mcpjson' ? { id: `${source}:${name}`, name, source, approval: true, state: approvalState(name) }
    : { id: `${source}:${name}`, name, source, state: off.has(name) ? 'off' : 'on' }));
  // claude.ai connectors: the names Claude Code records once one has connected (`claudeAiMcpEverConnected`), plus any this project switched off.
  for (const name of new Set([...(src.claudeJson?.cloud ?? []), ...off].filter(connector))) if (!byName.has(name)) servers.push({ id: `cloud:${name}`, name, source: 'cloud', state: off.has(name) ? 'off' : 'on' });
((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) || cmp(a.name, b.name));

  const plugins = [];
  for (const [id, list] of Object.entries(src.installed ?? {})) {
    if (!list.some(e => e.scope === 'user' || ((e.scope === 'project' || e.scope === 'local') && e.projectPath && normPath(e.projectPath) === me))) continue;
    const meta = src.meta?.get(id);
    let on = meta?.defaultOn ?? true, setIn = null;
    for (const [layer, s] of [['user', src.userSettings], ['project', src.settings], ['local', src.settingsLocal], ['managed', src.managed]]) if (s && id in s.plugins) { on = s.plugins[id]; setIn = layer; }
    plugins.push({ id, on, setIn });
    if (on) for (const n of meta?.servers ?? []) { const name = `plugin:${id.split('@')[0]}:${n}`; servers.push({ id: `plugin:${name}`, name, source: 'plugin', state: off.has(name) ? 'off' : 'on' }); }
  }
  // A repository plugin (<project>/.claude/skills/<dir>): loaded only in a trusted folder, its servers wait for the same approval as .mcp.json, under the full name.
  // Claude Code does not load one named like a marketplace plugin installed for this folder (any scope, on or off).
  const market = new Set(plugins.map(p => p.id.split('@')[0]));
  if (trusted) for (const rp of src.repoPlugins ?? []) {
    if (market.has(rp.name)) continue;
    const id = `${rp.name}@skills-dir`;
    let on = rp.defaultOn ?? true, setIn = null;
    for (const [layer, s] of [['user', src.userSettings], ['project', src.settings], ['local', src.settingsLocal], ['managed', src.managed]]) if (s && id in s.plugins) { on = s.plugins[id]; setIn = layer; }
    plugins.push({ id, on, setIn });
    if (on) for (const n of rp.servers) { const name = `plugin:${rp.name}:${n}`; servers.push({ id: `plugin:${name}`, name, source: 'plugin', approval: true, state: approvalState(name) }); }
  }
  plugins.sort((a, b) => cmp(a.id, b.id));
  servers.sort((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) || cmp(a.name, b.name));
  const inv = { servers, plugins, recorded: !!entry, trusted }; // recorded: ~/.claude.json has an entry for this folder (a switch on a row kept there needs one)
  return policy ? applyPolicy(inv, src) : inv;
}

// Pure: the managed settings and the allow/deny lists applied to projectInventory's rows, as /mcp applies them (a row Claude Code
// blocks is not shown at all). Rows from managed-mcp.json (which, when present, is exclusive) and managedMcpServers are `policy:
// 'managed'`; a repo server (.mcp.json or a repository plugin's) in managed disabledMcpjsonServers is `'forced'` (off whatever the user does). The deny lists of managed,
// user, project and local settings hide by name, and their allowlists hide what none of them names (only the managed one with
// allowManagedMcpServersOnly), the managed rows skipping them; claude mcp list (2.1.353) applies a project's lists in a folder it does
// not trust too. An entry by command or url needs the server's transport, which is not known: such a row stays, marked `'unknown'` (a
// name on an allowlist that has such entries is no proof either), as is a plugin's server under any list. A claude.ai connector is
// remote, so only url entries leave it unknown. A managed enabledPlugins flag marks its plugin `policy: true`.
export const policyHides = new WeakMap(); // applyPolicy's answer → its rule for a row (for rows added after it, e.g. a remembered connector); never sent to the page
export function applyPolicy(inv, src) {
  const m = src.managed, forced = new Set(m?.disabled ?? []), mine = [src.userSettings, src.settings, src.settingsLocal];
  const deny = [m?.deny, ...mine.map(l => l?.deny)].reduce(joinList, undefined);
  const allow = m?.allowOnly === true ? m.allow : [m?.allow, ...mine.map(l => l?.allow)].reduce(joinList, undefined);
  const denied = new Set(deny?.names), allowed = new Set(allow?.names), listed = !!allow || !!deny?.names.length || !!deny?.cmd || !!deny?.url;
  const unsure = (l, s) => !!l && (s.source === 'cloud' ? l.url : l.cmd || l.url);
  const shows = s => (!Array.isArray(m?.mcpFile) || (s.source === 'cloud' && m.allowAllCloud === true))
    && !denied.has(s.name) && (!allow || allowed.has(s.name) || unsure(allow, s) || s.source === 'plugin');
  const kept = inv.servers.filter(shows)
    .map(s => (s.approval && forced.has(s.name) ? { ...s, policy: 'forced' }
      : (s.source === 'plugin' && listed) || unsure(deny, s) || unsure(allow, s) ? { ...s, policy: 'unknown' } : s));
  const own = [...new Set([...(m?.mcpFile ?? []), ...(m?.servers ?? [])])].filter(n => !denied.has(n)).map(name => ({ id: `managed:${name}`, name, source: 'managed', state: 'on', policy: 'managed' }));
  const out = { ...inv, servers: [...own, ...kept].sort((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) || cmp(a.name, b.name)),
    plugins: inv.plugins.map(p => (p.setIn === 'managed' ? { ...p, policy: true } : p)) };
  policyHides.set(out, s => !shows(s));
  return out;
}

// Pure: the /api/mcp answer. `projects` = [{ key, path, mcpJson, settings, settingsLocal }]; brings: Map<id, counts|null>;
// meta: Map<id, { servers, defaultOn }> (pluginMeta).
export function inventory({ claudeJson, installed, userSettings, managed, projects, brings = new Map(), meta = new Map() }) {
  const out = {}, orbit = new Map();
  for (const p of projects) {
    out[p.key] = projectInventory({ claudeJson, installed, userSettings, managed, mcpJson: p.mcpJson, settings: p.settings, settingsLocal: p.settingsLocal, meta, repoPlugins: p.repoPlugins }, p);
    for (const s of out[p.key].servers) orbit.set(s.id, { id: s.id, name: s.name, source: s.source });
  }
  const sorted = [...orbit.values()].sort((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) || cmp(a.name, b.name));
  const plugins = Object.keys(installed ?? {}).sort(cmp).map(id => ({ id, name: id.split('@')[0], brings: brings.get(id) ?? null }));
  return { servers: sorted, plugins, projects: out };
}

// What a plugin brings, counted by listing: skills/<dir>/SKILL.md, agents/*.md, commands/*.md, and whether it has hooks
// (hooks/hooks.json, or a `hooks` key in .claude-plugin/plugin.json: the one file read, for that key only).
export async function countBrings(dir, { readdir = fsReaddir, lstat = fsLstat, readFile = fsReadFile, stat = fsStat } = {}) {
  const list = async sub => (await readdir(join(dir, sub), { withFileTypes: true }).catch(() => []));
  const md = async sub => (await list(sub)).filter(d => d.isFile() && d.name.toLowerCase().endsWith('.md')).length;
  let skills = 0;
  for (const d of await list('skills')) if (d.isDirectory() && (await lstat(join(dir, 'skills', d.name, 'SKILL.md')).catch(() => null))?.isFile()) skills++;
  let hooks = !!(await lstat(join(dir, 'hooks', 'hooks.json')).catch(() => null))?.isFile();
  if (!hooks) {
    const f = join(dir, '.claude-plugin', 'plugin.json'), st = await stat(f).catch(() => null);
    if (st?.isFile() && st.size <= 1024 * 1024) { const o = parseNoSecrets(await readFile(f, 'utf8').catch(() => null)); hooks = !!o && typeof o === 'object' && 'hooks' in o; }
  }
  return { skills, agents: await md('agents'), commands: await md('commands'), hooks };
}

// A plugin's own MCP server names (its root .mcp.json, then `mcpServers` in .claude-plugin/plugin.json: a map, a path to such
// a file inside the plugin, or an array of either) and its `defaultEnabled`. Names and that boolean only, parsed as above.
const mapKeys = o => keys(o && typeof o === 'object' && o.mcpServers && typeof o.mcpServers === 'object' ? o.mcpServers : o);
// Is every step from `base` down to `file` a real file or folder, not a link (or junction)? `base` itself is the caller's to check.
async function linkFree(base, file, lstat) {
  let at = resolve(base);
  for (const part of relative(at, resolve(file)).split(/[\\/]+/).filter(Boolean)) {
    at = join(at, part);
    const st = await lstat(at).catch(() => null);
    if (!st || st.isSymbolicLink()) return false;
  }
  return true;
}
// noLinks / exclude: for a plugin inside a project (a repository plugin), whose files the repo supplies: no step of a path may be
// a link, and a file MC_EXCLUDE matches is not read.
export async function pluginMeta(dir, { readFile = fsReadFile, stat = fsStat, lstat = fsLstat, noLinks = false, exclude = null } = {}) {
  const read = async rel => {
    const f = resolve(dir, rel);
    if (!normPath(f).startsWith(`${normPath(dir)}/`)) return null; // a path out of the plugin is not followed
    if ((exclude && excludesPath(f, exclude)) || (noLinks && !(await linkFree(dir, f, lstat)))) return null;
    const st = await stat(f).catch(() => null);
    return st?.isFile() && st.size <= 1024 * 1024 ? parseNoSecrets(await readFile(f, 'utf8').catch(() => null)) : null;
  };
  const names = new Set(mapKeys(await read('.mcp.json')));
  const manifest = await read(join('.claude-plugin', 'plugin.json'));
  for (const e of [manifest?.mcpServers].flat()) for (const n of typeof e === 'string' ? mapKeys(await read(e)) : mapKeys(e)) names.add(n);
  const out = { servers: [...names].sort(cmp), defaultOn: typeof manifest?.defaultEnabled === 'boolean' ? manifest.defaultEnabled : undefined };
  return noLinks ? { ...out, name: typeof manifest?.name === 'string' ? manifest.name : undefined } : out; // a repository plugin is known by its manifest name
}

// A copy of `meta` whose defaultOn is the plugin's marketplace `defaultEnabled` (marketplace.json), else the manifest's. The marketplace
// folder is known_marketplaces.json's installLocation, else <home>/.claude/plugins/marketplaces/<name> for a plain folder name (no
// separator, not . or ..); only <folder>/.claude-plugin/marketplace.json is read, once per marketplace. `read(file, pick)` reads one JSON file.
export async function withMarketDefaults(meta, installed, { home, exclude, read }) {
  const ids = Object.keys(installed ?? {}).filter(id => id.lastIndexOf('@') > 0);
  if (!ids.length) return meta;
  const known = await read(join(home, '.claude', 'plugins', 'known_marketplaces.json'), pickKnown), seen = new Map();
  const market = mkt => {
    if (!seen.has(mkt)) {
      const plain = mkt && !/[\\/]/.test(mkt) && mkt !== '.' && mkt !== '..';
      const dir = Object.hasOwn(known ?? {}, mkt) ? known[mkt] : plain ? join(home, '.claude', 'plugins', 'marketplaces', mkt) : null;
      const file = dir && join(dir, '.claude-plugin', 'marketplace.json');
      seen.set(mkt, !file || excludesPath(dir, exclude) || excludesPath(`${dir}/`, exclude) ? null : read(file, pickMarket));
    }
    return seen.get(mkt);
  };
  const out = new Map(meta);
  await Promise.all(ids.map(async id => {
    const at = id.lastIndexOf('@'), m = await Promise.resolve(market(id.slice(at + 1))).catch(() => null), v = m?.[id.slice(0, at)];
    if (typeof v === 'boolean') out.set(id, { servers: [], ...meta.get(id), defaultOn: v });
  }));
  return out;
}

// The repository plugins of one project: each folder under <project>/.claude/skills with a .claude-plugin/plugin.json whose `name`
// is a string. Names and booleans only: [{ name, servers, defaultOn }]. A file or folder MC_EXCLUDE matches is not read; no step
// of a path may be a link. Two folders naming one plugin: Claude Code loads the first, in name order.
export async function readRepoPlugins({ project, exclude }, fs = {}) {
  const readdir = fs.readdir ?? fsReaddir, readFile = fs.readFile ?? fsReadFile, stat = fs.stat ?? fsStat, lstat = fs.lstat ?? fsLstat;
  const root = join(project.path, '.claude', 'skills');
  if (excludesPath(root, exclude) || excludesPath(`${root}/`, exclude) || !(await linkFree(project.path, root, lstat))) return [];
  const out = [], seen = new Set();
  for (const d of (await readdir(root, { withFileTypes: true }).catch(() => [])).sort((a, b) => cmp(a.name, b.name))) {
    const dir = join(root, d.name);
    if (!d.isDirectory() || d.isSymbolicLink?.() || excludesPath(dir, exclude) || excludesPath(`${dir}/`, exclude)) continue;
    const m = await pluginMeta(dir, { readFile, stat, lstat, noLinks: true, exclude }).catch(() => null);
    if (typeof m?.name !== 'string' || !/^[A-Za-z0-9._-]+$/.test(m.name) || seen.has(m.name)) continue;
    seen.add(m.name);
    out.push({ name: m.name, servers: m.servers, defaultOn: m.defaultOn });
  }
  return out;
}

// Fresh, uncached sources for one project, in the shape projectInventory takes (what a switch simulates against). A file or
// folder MC_EXCLUDE matches is not read. `project` = { path }. `managedDir`: the managed folder (readManaged); unset, none is read.
export async function readSources({ home, project, exclude, managedDir }, fs = {}) {
  const read = (file, pick) => (excludesPath(file, exclude) ? null : jsonReader(file, fs, 0, Date.now, pick)());
  const [claudeJson, installed, userSettings, mcpJson, settings, settingsLocal] = await Promise.all([
    read(join(home, '.claude.json'), pickClaudeJson), read(join(home, '.claude', 'plugins', 'installed_plugins.json'), pickInstalled), read(join(home, '.claude', 'settings.json'), pickSettings),
    read(join(project.path, '.mcp.json'), pickMcpJson), read(join(project.path, '.claude', 'settings.json'), pickSettings), read(join(project.path, '.claude', 'settings.local.json'), pickSettings)]);
  const own = new Map();
  await Promise.all(Object.entries(installed ?? {}).map(async ([id, list]) => {
    const dir = list.find(e => e.installPath)?.installPath;
    if (!dir || excludesPath(dir, exclude) || excludesPath(`${dir}/`, exclude)) return;
    const m = await pluginMeta(dir, fs).catch(() => null);
    if (m) own.set(id, m);
  }));
  const meta = await withMarketDefaults(own, installed, { home, exclude, read });
  const repoPlugins = excludesPath(project.path, exclude) ? [] : await readRepoPlugins({ project, exclude }, fs).catch(() => []);
  return { claudeJson, installed, userSettings, mcpJson, settings, settingsLocal, managed: await readManaged(managedDir, fs), meta, repoPlugins };
}

export const sharedState = () => ({ readers: new Map(), brings: new Map(), repo: new Map() });
const SHARED = sharedState();
// Everything /api/mcp answers from (`tools`: by server id, from the session transcripts). `projects` = [{ key, path }]; paths come only from `home` and that list. A file or
// folder MC_EXCLUDE matches is not read. `managedDir`: the managed folder (readManaged); unset, none is read.
export async function readInventory({ home, projects, exclude, managedDir }, fs = {}, state = SHARED, now = Date.now) {
  const read = async (kind, file, pick, always) => {
    if (!always && excludesPath(file, exclude)) return null; // (the managed folder is not a project's: MC_EXCLUDE does not reach it)
    const id = `${kind}|${file}`;
    if (!state.readers.has(id)) state.readers.set(id, jsonReader(file, fs, 30_000, now, pick));
    return state.readers.get(id)();
  };
  const [claudeJson, installed, userSettings] = await Promise.all([
    read('cj', join(home, '.claude.json'), o => pickClaudeJson(o)),
    read('inst', join(home, '.claude', 'plugins', 'installed_plugins.json'), pickInstalled),
    read('set', join(home, '.claude', 'settings.json'), pickSettings),
  ]);
  const managed = await readManaged(managedDir, fs, (file, pick) => read('mg', file, pick, true));
  const brings = new Map(), own = new Map();
  await Promise.all(Object.entries(installed ?? {}).map(async ([id, list]) => {
    const dir = list.find(e => e.installPath)?.installPath;
    if (!dir) return;
    let hit = state.brings.get(dir);
    if (!hit || now() - hit.at >= 60_000) {
      const out = excludesPath(dir, exclude) || excludesPath(`${dir}/`, exclude);
      hit = { at: now(), value: out ? null : await countBrings(dir, fs).catch(() => null), meta: out ? null : await pluginMeta(dir, fs).catch(() => null) };
      state.brings.set(dir, hit);
    }
    brings.set(id, hit.value);
    if (hit.meta) own.set(id, hit.meta);
  }));
  const meta = await withMarketDefaults(own, installed, { home, exclude, read: (file, pick) => read(pick === pickMarket ? 'mk' : 'kn', file, pick) });
  // A project's repository plugins, kept 30 s like the files above (a folder listing has no single mtime to check). A switch
  // reads them fresh (readSources).
  const repo = state.repo ??= new Map();
  const repoPlugins = async p => {
    const hit = repo.get(p.path);
    if (hit && now() - hit.at < 30_000) return hit.value;
    const value = await readRepoPlugins({ project: p, exclude }, fs).catch(() => []);
    repo.set(p.path, { at: now(), value });
    return value;
  };
  const rows = await Promise.all(projects.map(async p => {
    const skip = excludesPath(p.path, exclude) || excludesPath(`${p.path}/`, exclude);
    const at = (...a) => (skip ? null : read(a[0], join(p.path, ...a.slice(1)), a[0] === 'mj' ? pickMcpJson : pickSettings));
    return { key: p.key, path: p.path, mcpJson: await at('mj', '.mcp.json'), settings: await at('ps', '.claude', 'settings.json'), settingsLocal: await at('pl', '.claude', 'settings.local.json'),
      repoPlugins: skip ? [] : await repoPlugins(p) };
  }));
  const inv = inventory({ claudeJson, installed, userSettings, managed, projects: rows, brings, meta });
  // The tools each server offered the newest session that loaded it (lib/mcp-tools.mjs), by server id; null when none has.
  const seen = await scanTools({ dir: join(home, '.claude', 'projects'), exclude }).catch(() => null);
  return { ...inv, tools: Object.fromEntries(inv.servers.map(s => [s.id, toolsFor(s.name, seen)])) };
}
