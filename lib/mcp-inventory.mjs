// Which MCP servers and plugins each project sees, and whether they are on. Read-only: nothing here writes Claude's config.
// Privacy: every JSON file is parsed with a reviver that drops each `env` and `headers` key, and only NAMES (object keys,
// string array items) and booleans are picked out of it, as the file is read; a command, args, url, header or env value
// never leaves the parse. A parse error is swallowed: V8's SyntaxError quotes the input.
import { readdir as fsReaddir, lstat as fsLstat, readFile as fsReadFile, stat as fsStat } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { excludesPath } from './config.mjs';

const MAX = 32 * 1024 * 1024; // like project-readiness's MCP_MAX
export const SOURCES = ['global', 'local', 'mcpjson', 'cloud'];
const CLOUD = 'claude.ai ';
const strs = a => (Array.isArray(a) ? a.filter(x => typeof x === 'string') : []);
const keys = o => (o && typeof o === 'object' && !Array.isArray(o) ? Object.keys(o) : []);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
// A path as compared: slashes unified, absolute, lowercase (~/.claude.json holds both `C:/a/b` and `C:\\a\\b`).
export const normPath = p => resolve(String(p).replace(/\\/g, '/')).replace(/\\/g, '/').toLowerCase();

// Pure: text → the parsed object with every env / headers dropped, or null.
export function parseNoSecrets(text) {
  if (typeof text !== 'string') return null;
  try { return JSON.parse(text, (k, v) => (k === 'env' || k === 'headers' ? undefined : v)); } catch { return null; }
}
// The pickers keep names and booleans only.
const approvals = o => ({ enabled: strs(o?.enabledMcpjsonServers), disabled: strs(o?.disabledMcpjsonServers), all: o?.enableAllProjectMcpServers === true });
export const pickClaudeJson = o => (o && typeof o === 'object' ? {
  servers: keys(o.mcpServers),
  projects: keys(o.projects).map(path => { const p = o.projects[path]; return { path, servers: keys(p?.mcpServers), off: strs(p?.disabledMcpServers), ...approvals(p) }; }),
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

// Pure: one project's servers and plugins. sources = { claudeJson, installed, userSettings, mcpJson, settings, settingsLocal,
// brings } (each as its picker made it, or null); project = { path }.
export function projectInventory(src, project) {
  const me = normPath(project.path), entry = src.claudeJson?.projects?.find(p => normPath(p.path) === me);
  const layers = [entry, src.userSettings, src.settings, src.settingsLocal].filter(Boolean);
  const union = k => new Set(layers.flatMap(l => l[k] ?? []));
  const enabled = union('enabled'), rejected = union('disabled'), allOk = layers.some(l => l.all), off = new Set(entry?.off ?? []);
  const byName = new Map();
  for (const n of src.claudeJson?.servers ?? []) byName.set(n, 'global');
  for (const n of src.mcpJson ?? []) byName.set(n, 'mcpjson');
  for (const n of entry?.servers ?? []) byName.set(n, 'local'); // local > mcpjson > global
  const servers = [...byName].map(([name, source]) => ({ id: `${source}:${name}`, name, source,
    state: off.has(name) || (source === 'mcpjson' && rejected.has(name)) ? 'off' : source !== 'mcpjson' || enabled.has(name) || allOk ? 'on' : 'pending' }));
  for (const name of off) if (name.startsWith(CLOUD) && !byName.has(name)) servers.push({ id: `cloud:${name}`, name, source: 'cloud', state: 'off' });
  servers.sort((a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) || cmp(a.name, b.name));

  const plugins = [];
  for (const [id, list] of Object.entries(src.installed ?? {})) {
    if (!list.some(e => e.scope === 'user' || ((e.scope === 'project' || e.scope === 'local') && e.projectPath && normPath(e.projectPath) === me))) continue;
    let on = false, setIn = null;
    for (const [layer, s] of [['user', src.userSettings], ['project', src.settings], ['local', src.settingsLocal]]) if (s && id in s.plugins) { on = s.plugins[id]; setIn = layer; }
    plugins.push({ id, on, setIn });
  }
  plugins.sort((a, b) => cmp(a.id, b.id));
  return { servers, plugins };
}

// Pure: the /api/mcp answer. `projects` = [{ key, path, mcpJson, settings, settingsLocal }]; brings: Map<id, counts|null>.
export function inventory({ claudeJson, installed, userSettings, projects, brings = new Map() }) {
  const out = {}, orbit = new Map();
  for (const p of projects) {
    out[p.key] = projectInventory({ claudeJson, installed, userSettings, mcpJson: p.mcpJson, settings: p.settings, settingsLocal: p.settingsLocal }, p);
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
  const brings = new Map();
  await Promise.all(Object.entries(installed ?? {}).map(async ([id, list]) => {
    const dir = list.find(e => e.installPath)?.installPath;
    if (!dir) return;
    const hit = state.brings.get(dir);
    if (hit && now() - hit.at < 60_000) return brings.set(id, hit.value);
    const value = excludesPath(dir, exclude) || excludesPath(`${dir}/`, exclude) ? null : await countBrings(dir, fs).catch(() => null);
    state.brings.set(dir, { at: now(), value });
    brings.set(id, value);
  }));
  const rows = await Promise.all(projects.map(async p => {
    const skip = excludesPath(p.path, exclude) || excludesPath(`${p.path}/`, exclude);
    const at = (...a) => (skip ? null : read(a[0], join(p.path, ...a.slice(1)), a[0] === 'mj' ? pickMcpJson : pickSettings));
    return { key: p.key, path: p.path, mcpJson: await at('mj', '.mcp.json'), settings: await at('ps', '.claude', 'settings.json'), settingsLocal: await at('pl', '.claude', 'settings.local.json') };
  }));
  return inventory({ claudeJson, installed, userSettings, projects: rows, brings });
}
