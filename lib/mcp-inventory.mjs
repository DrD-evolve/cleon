// Which MCP servers and plugins each project sees, and whether they are on. Read-only: nothing here writes Claude's config.
// Privacy: every JSON file is parsed with a reviver that drops each `env` and `headers` key, and only NAMES (object keys,
// string array items) and booleans are picked out of it, as the file is read; a command, args, url, header or env value
// never leaves the parse. A parse error is swallowed: V8's SyntaxError quotes the input.
// claude.ai connectors come from the `claudeAiMcpEverConnected` record in ~/.claude.json (names only).
import { readdir as fsReaddir, lstat as fsLstat, readFile as fsReadFile, stat as fsStat } from 'node:fs/promises';
import { isAbsolute, join, resolve } from 'node:path';
import { excludesPath } from './config.mjs';

const MAX = 32 * 1024 * 1024; // like project-readiness's MCP_MAX
export const SOURCES = ['global', 'local', 'mcpjson', 'plugin', 'cloud'];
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
export const pickSettings = o => (o && typeof o === 'object' ? {
  plugins: Object.fromEntries(Object.entries(o.enabledPlugins && typeof o.enabledPlugins === 'object' ? o.enabledPlugins : {}).filter(([, v]) => typeof v === 'boolean')),
  ...approvals(o),
} : null);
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
// Pure: does Claude Code trust this folder? Its own ~/.claude.json entry, or an entry for a folder above it, has accepted the
// trust dialog. In an untrusted folder only user (or managed) settings approve a .mcp.json server: the folder's ~/.claude.json
// entry, .claude/settings.json and .claude/settings.local.json approvals are ignored.
export function trustedFolder(claudeJson, path) {
  const me = normPath(path);
  return (claudeJson?.projects ?? []).some(p => p.trusted === true && (normPath(p.path) === me || me.startsWith(`${normPath(p.path).replace(/\/$/, '')}/`)));
}
// Pure: one project's servers and plugins. sources = { claudeJson, installed, userSettings, mcpJson, settings, settingsLocal,
// meta } (each as its picker made it, or null; meta: Map<plugin id, { servers, defaultOn }> from pluginMeta); project = { path }.
// A plugin no settings layer names takes `defaultEnabled` from its marketplace entry, else its plugin.json, else on, and an
// enabled plugin's own servers are this project's too, named as /mcp names them: `plugin:<plugin>:<server>`.
export function projectInventory(src, project) {
  const me = normPath(project.path), entry = entryOf(src.claudeJson, project.path);
  const trusted = trustedFolder(src.claudeJson, project.path);
  const layers = (trusted ? [entry, src.userSettings, src.settings, src.settingsLocal] : [src.userSettings]).filter(Boolean); // the approval layers
  const union = k => new Set(layers.flatMap(l => l[k] ?? []));
  const enabled = union('enabled'), rejected = union('disabled'), allOk = layers.reduce((v, l) => l.all ?? v, false), /* a later layer's true or false wins */ off = new Set(entry?.off ?? []);
  const byName = new Map();
  for (const n of src.claudeJson?.servers ?? []) byName.set(n, 'global');
  for (const n of src.mcpJson ?? []) byName.set(n, 'mcpjson');
  for (const n of entry?.servers ?? []) byName.set(n, 'local'); // local > mcpjson > global
  const servers = [...byName].map(([name, source]) => ({ id: `${source}:${name}`, name, source,
    state: off.has(name) || (source === 'mcpjson' && rejected.has(name)) ? 'off' : source !== 'mcpjson' || enabled.has(name) || allOk ? 'on' : 'pending' }));
  // claude.ai connectors: the names Claude Code records once one has connected (`claudeAiMcpEverConnected`), plus any this project switched off.
  for (const name of new Set([...(src.claudeJson?.cloud ?? []), ...off].filter(connector))) if (!byName.has(name)) servers.push({ id: `cloud:${name}`, name, source: 'cloud', state: off.has(name) ? 'off' : 'on' });
((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) || cmp(a.name, b.name));

  const plugins = [];
  for (const [id, list] of Object.entries(src.installed ?? {})) {
    if (!list.some(e => e.scope === 'user' || ((e.scope === 'project' || e.scope === 'local') && e.projectPath && normPath(e.projectPath) === me))) continue;
    const meta = src.meta?.get(id);
    let on = meta?.defaultOn ?? true, setIn = null;
    for (const [layer, s] of [['user', src.userSettings], ['project', src.settings], ['local', src.settingsLocal]]) if (s && id in s.plugins) { on = s.plugins[id]; setIn = layer; }
    plugins.push({ id, on, setIn });
    if (on) for (const n of meta?.servers ?? []) { const name = `plugin:${id.split('@')[0]}:${n}`; servers.push({ id: `plugin:${name}`, name, source: 'plugin', state: off.has(name) ? 'off' : 'on' }); }
  }
  plugins.sort((a, b) => cmp(a.id, b.id));
  servers.sort((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) || cmp(a.name, b.name));
  return { servers, plugins, recorded: !!entry, trusted }; // recorded: ~/.claude.json has an entry for this folder (a switch on a row kept there needs one)
}

// Pure: the /api/mcp answer. `projects` = [{ key, path, mcpJson, settings, settingsLocal }]; brings: Map<id, counts|null>;
// meta: Map<id, { servers, defaultOn }> (pluginMeta).
export function inventory({ claudeJson, installed, userSettings, projects, brings = new Map(), meta = new Map() }) {
  const out = {}, orbit = new Map();
  for (const p of projects) {
    out[p.key] = projectInventory({ claudeJson, installed, userSettings, mcpJson: p.mcpJson, settings: p.settings, settingsLocal: p.settingsLocal, meta }, p);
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
export async function pluginMeta(dir, { readFile = fsReadFile, stat = fsStat } = {}) {
  const read = async rel => {
    const f = resolve(dir, rel);
    if (!normPath(f).startsWith(`${normPath(dir)}/`)) return null; // a path out of the plugin is not followed
    const st = await stat(f).catch(() => null);
    return st?.isFile() && st.size <= 1024 * 1024 ? parseNoSecrets(await readFile(f, 'utf8').catch(() => null)) : null;
  };
  const names = new Set(mapKeys(await read('.mcp.json')));
  const manifest = await read(join('.claude-plugin', 'plugin.json'));
  for (const e of [manifest?.mcpServers].flat()) for (const n of typeof e === 'string' ? mapKeys(await read(e)) : mapKeys(e)) names.add(n);
  return { servers: [...names].sort(cmp), defaultOn: typeof manifest?.defaultEnabled === 'boolean' ? manifest.defaultEnabled : undefined };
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

// Fresh, uncached sources for one project, in the shape projectInventory takes (what a switch simulates against). A file or
// folder MC_EXCLUDE matches is not read. `project` = { path }.
export async function readSources({ home, project, exclude }, fs = {}) {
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
  return { claudeJson, installed, userSettings, mcpJson, settings, settingsLocal, meta };
}

export const sharedState = () => ({ readers: new Map(), brings: new Map() });
const SHARED = sharedState();
// Everything /api/mcp answers from. `projects` = [{ key, path }]; paths come only from `home` and that list. A file or
// folder MC_EXCLUDE matches is not read.
export async function readInventory({ home, projects, exclude }, fs = {}, state = SHARED, now = Date.now) {
  const read = async (kind, file, pick) => {
    if (excludesPath(file, exclude)) return null;
    const id = `${kind}|${file}`;
    if (!state.readers.has(id)) state.readers.set(id, jsonReader(file, fs, 30_000, now, pick));
    return state.readers.get(id)();
  };
  const [claudeJson, installed, userSettings] = await Promise.all([
    read('cj', join(home, '.claude.json'), o => pickClaudeJson(o)),
    read('inst', join(home, '.claude', 'plugins', 'installed_plugins.json'), pickInstalled),
    read('set', join(home, '.claude', 'settings.json'), pickSettings),
  ]);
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
  const rows = await Promise.all(projects.map(async p => {
    const skip = excludesPath(p.path, exclude) || excludesPath(`${p.path}/`, exclude);
    const at = (...a) => (skip ? null : read(a[0], join(p.path, ...a.slice(1)), a[0] === 'mj' ? pickMcpJson : pickSettings));
    return { key: p.key, path: p.path, mcpJson: await at('mj', '.mcp.json'), settings: await at('ps', '.claude', 'settings.json'), settingsLocal: await at('pl', '.claude', 'settings.local.json') };
  }));
  return inventory({ claudeJson, installed, userSettings, projects: rows, brings, meta });
}
