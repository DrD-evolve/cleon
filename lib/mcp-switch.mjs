// Switches one project's MCP servers and plugins on or off by editing Claude's own config, the one place Cleon writes it.
//   a server from ~/.claude.json, the project's own entry, claude.ai, or a plugin   → ~/.claude.json projects[<entry>].disabledMcpServers
//   a server from the repo's .mcp.json                                              → <project>/.claude/settings.local.json
//                                                                                     (disabledMcpjsonServers; enabledMcpjsonServers to approve)
//   a plugin                                                                        → <project>/.claude/settings.local.json enabledPlugins
// (Claude Code moves the .mcp.json approvals out of ~/.claude.json into settings, so a write there would not stick; the local
// settings layer is the last one read and the one that is Cleon's to own.) The file is changed with lib/json-edit.mjs, one
// member spliced and every other byte kept; the result is run through projectInventory first, and a switch that would not
// end in the state asked for (a committed settings file keeps a server off) is refused with nothing written. The file's size
// and time are checked again just before the rename: a writer that does not lock (an editor) in between means one retry, then
// a refusal. A ~/.claude.json switch also takes Claude Code's own lock, ~/.claude.json.lock (an empty folder Claude makes around
// each save and waits on), from before the read to after the rename, so a Claude save does not land in between. (A Claude save
// that has waited about 1.5 s on the lock goes ahead without it; Cleon holds it for milliseconds, and the re-check still covers
// that.) It waits up to 5 s for a lock Claude holds, then refuses with nothing written, and never breaks one (Claude clears
// stale ones itself).
// settings.local.json is not locked. Never creates a ~/.claude.json entry, and never writes through a link. Switches run one at a time.
import { readFile as fsReadFile, stat as fsStat, lstat as fsLstat, rename as fsRename, mkdir, rmdir, open } from 'node:fs/promises';
import { join } from 'node:path';
import { excludesPath } from './config.mjs';
import { writeFileAtomic } from './atomic.mjs';
import { addItem, removeItem, setValue, removeMember, valueAt, EditError } from './json-edit.mjs';
import { SOURCES, projectInventory, readSources, entryOf, parseNoSecrets, pickClaudeJson, pickSettings, policyHides } from './mcp-inventory.mjs';

const MAX = 32 * 1024 * 1024;
class Refusal extends Error { constructor(status, reason) { super(reason); this.status = status; } }
const refuse = (status, reason) => ({ ok: false, status, reason });
// Claude Code ignores a repo's own approvals of its .mcp.json servers in a folder it does not trust, so a switch there would stick to nothing.
const NOT_TRUSTED = "This folder is not trusted: Claude Code ignores this project's .mcp.json approvals here. Accept the trust dialog when Claude starts here, or, inside a trusted folder where none shows, approve the server in ~/.claude/settings.json.";
// A row the managed settings decide, or one an allow/deny list hides, is not Cleon's to switch: Claude Code would keep what policy says.
const SET_BY_POLICY = "Set by policy: your organization's managed settings decide this; nothing written.";
const BLOCKED = "Blocked by policy: your organization's managed settings or an allow/deny list hide this server; nothing written.";
const bySource = (a, b) => SOURCES.indexOf(a.source) - SOURCES.indexOf(b.source) || (a.name < b.name ? -1 : a.name > b.name ? 1 : 0);

// A claude.ai connector in claudeAiMcpEverConnected is always listed. One known only from disabledMcpServers shows only while
// it is there, so switching it on would take its row (and the way back) away. The names read per project since this process
// started are kept, and added as `on` rows when they are not listed; after a restart such a row is gone. One the policy that made `inv` hides is not added.
const CLOUD = new Map();
export function withRemembered(inv, home, key) {
  const id = `${home}|${key}`, seen = CLOUD.get(id) ?? CLOUD.set(id, new Set()).get(id), hides = policyHides.get(inv);
  for (const s of inv.servers) if (s.source === 'cloud') seen.add(s.name);
  const names = new Set(inv.servers.map(s => s.name)), add = [...seen].filter(n => !names.has(n)).map(name => ({ id: `cloud:${name}`, name, source: 'cloud', state: 'on' })).filter(s => !hides?.(s));
  return add.length ? { ...inv, servers: [...inv.servers, ...add].sort(bySource) } : inv;
}
// The /api/mcp answer with those rows put back, in each project and in the orbit list.
export function applyRemembered(all, home) {
  const projects = Object.fromEntries(Object.entries(all.projects).map(([key, inv]) => [key, withRemembered(inv, home, key)]));
  const orbit = new Map(all.servers.map(s => [s.id, s]));
  for (const inv of Object.values(projects)) for (const s of inv.servers) if (!orbit.has(s.id)) orbit.set(s.id, { id: s.id, name: s.name, source: s.source });
  return { ...all, projects, servers: orbit.size === all.servers.length ? all.servers : [...orbit.values()].sort(bySource) };
}

const sleep = ms => new Promise(r => setTimeout(r, ms));
const STALE = 10_000; // Claude Code judges a lock this old stale and takes it over
const lockId = async lock => { const s = await fsStat(lock, { bigint: true }).catch(() => null); return s && `${s.ino}:${s.birthtimeNs}`; };
// Claude Code's lock on a file: mkdir of <file>.lock, which fails while it exists. Waits up to `wait` ms. Removes it only if
// the folder there is still the one it made: one Claude took over as stale (held STALE ms) and made again is left alone.
async function withLock(file, wait, fn) {
  const lock = `${file}.lock`, end = Date.now() + wait;
  for (;;) {
    try { await mkdir(lock); break; } catch (e) {
      if (e?.code !== 'EEXIST') throw e;
      if (Date.now() >= end) {
        const age = Date.now() - ((await fsStat(lock).catch(() => null))?.mtimeMs ?? Date.now());
        throw new Refusal(409, age > STALE
          ? 'A Claude Code lock was left behind (~/.claude.json.lock); Claude clears it at its next save, or remove that empty folder. Nothing written.'
          : 'Claude Code is saving its settings; nothing written. Try again.');
      }
      await sleep(25);
    }
  }
  const mine = await lockId(lock);
  try { return await fn(); } finally { if (mine && await lockId(lock) === mine) await rmdir(lock).catch(() => {}); }
}

const conflict = () => Object.assign(new Error('changed while saving'), { code: 'ECONFLICT' });
// The temporary file gets the target's mode (~/.claude.json is private), and is flushed before the rename.
const writeMode = mode => async (path, data) => {
  const fh = await open(path, 'w', mode === undefined ? undefined : mode & 0o777);
  try { await fh.writeFile(data); await fh.sync(); } finally { await fh.close(); }
};

let tail = Promise.resolve();
// { home, exclude, managedDir, project: { key, path }, kind: 'server' | 'plugin', id, on } → { ok: true, project: <its fresh inventory> } or
// { ok: false, status, reason }. `fs` ({ readFile, stat, lstat, rename }, for the file being changed) is for tests.
export function switchMcp(args, fs = {}) {
  const run = tail.then(() => switchOne(args, fs));
  tail = run.catch(() => {});
  return run;
}

async function switchOne({ home, exclude, managedDir, project, kind, id, on }, fs) {
  if ((kind !== 'server' && kind !== 'plugin') || typeof id !== 'string' || !id || typeof on !== 'boolean' || typeof project?.path !== 'string' || typeof project?.key !== 'string') return refuse(400, 'bad request');
  if (excludesPath(project.path, exclude) || excludesPath(`${project.path}/`, exclude)) return refuse(403, 'excluded');
  for (let n = 0; ; n++) {
    try { return await once({ home, exclude, managedDir, project, kind, id, on }, fs); } catch (e) {
      if (e instanceof Refusal) return refuse(e.status, e.message);
      if (e instanceof EditError) return refuse(422, "that file can't be edited safely; nothing written");
      if (e?.code === 'ECONFLICT') { if (n) return refuse(409, 'The file changed while saving; nothing written. Try again.'); continue; }
      return refuse(500, `Could not write${e?.code ? ` (${e.code})` : ''}; nothing written`);
    }
  }
}

async function once({ home, exclude, managedDir, project, kind, id, on }, fs) {
  const stat = fs.stat ?? fsStat, read = fs.readFile ?? fsReadFile, server = kind === 'server', want = on ? 'on' : 'off';
  const src0 = await readSources({ home, project, exclude, managedDir });
  const shown = projectInventory(src0, project), inv0 = withRemembered(shown, home, project.key);
  if (server && !inv0.servers.some(s => s.id === id) && withRemembered(projectInventory(src0, project, { policy: false }), home, project.key).servers.some(s => s.id === id)) throw new Refusal(409, BLOCKED);
  const row = server ? inv0.servers.find(s => s.id === id) : inv0.plugins.find(p => p.id === id);
  if (!row) throw new Refusal(404, `Not one of this project's ${server ? 'MCP servers' : 'plugins'}`);
  if (row.policy === 'managed' || row.policy === 'forced' || (!server && row.setIn === 'managed')) throw new Refusal(409, SET_BY_POLICY);
  if (server && row.source === 'mcpjson' && inv0.trusted === false) throw new Refusal(409, NOT_TRUSTED);
  const local = !server || row.source === 'mcpjson', file = local ? join(project.path, '.claude', 'settings.local.json') : join(home, '.claude.json');
  const slot = local ? 'settingsLocal' : 'claudeJson', pick = local ? pickSettings : pickClaudeJson;
  if (excludesPath(file, exclude)) throw new Refusal(403, 'excluded');

  const go = async () => {
    // A link is refused: the rename would put a plain file in its place and leave what it points at behind.
    if ((await (fs.lstat ?? fsLstat)(file).catch(() => null))?.isSymbolicLink()) throw new Refusal(422, 'That file is a link; nothing written');
    // The file as it is now (stat first: a change after it shows up at the rename), and as the pickers see it.
    const st = await stat(file).catch(() => null);
    if (st && (!st.isFile() || st.size > MAX)) throw new Refusal(422, "That file can't be read; nothing written");
    const text = st ? await read(file, 'utf8') : '{}\n', parsed = parseNoSecrets(text);
    if (st && (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))) throw new Refusal(422, 'That file is not valid JSON; left untouched');
    const withText = t => ({ ...src0, [slot]: pick(parseNoSecrets(t)) });
    const stateOf = t => {
      const r = projectInventory(withText(t), project);
      return server ? r.servers.find(s => s.id === id)?.state ?? (row.source === 'cloud' ? 'on' : undefined) : r.plugins.find(p => p.id === id)?.on ? 'on' : 'off';
    };

    let out = text;
    if (!server) {
      // Back to the global value means no entry of this project's own: the value without it decides.
      const bare = withText(text), l = bare.settingsLocal;
      const base = projectInventory({ ...bare, settingsLocal: l && { ...l, plugins: Object.fromEntries(Object.entries(l.plugins).filter(([k]) => k !== id)) } }, project).plugins.find(p => p.id === id)?.on;
      if (on === base) {
        out = removeMember(text, ['enabledPlugins', id]);
        if (/^\{\s*\}$/.test(valueAt(out, ['enabledPlugins']) ?? '')) out = removeMember(out, ['enabledPlugins']);
      } else out = setValue(text, ['enabledPlugins', id], on);
    } else if (row.source === 'mcpjson') {
      if (!on) out = removeItem(addItem(text, ['disabledMcpjsonServers'], row.name), ['enabledMcpjsonServers'], row.name);
      else {
        out = removeItem(text, ['disabledMcpjsonServers'], row.name);
        if (stateOf(out) !== 'on') out = addItem(out, ['enabledMcpjsonServers'], row.name); // not approved yet, or approval was withdrawn here
      }
    } else {
      const entry = entryOf(pickClaudeJson(parseNoSecrets(text)), project.path);
      if (!entry) throw new Refusal(409, 'Claude has no record of this folder yet; start Claude there once');
      const path = ['projects', entry.path, 'disabledMcpServers'];
      out = on ? removeItem(text, path, row.name) : addItem(text, path, row.name);
    }

    const got = stateOf(out);
    if (got !== want) {
      const s = withText(out), n = row.name;
      const where = server && row.source === 'mcpjson' ? s.settings?.disabled.includes(n) ? '.claude/settings.json (shared with the repo)' : s.userSettings?.disabled.includes(n) ? '~/.claude/settings.json'
        : entryOf(s.claudeJson, project.path)?.disabled.includes(n) ? '~/.claude.json' : null : null;
      throw new Refusal(409, `Would still be ${got ?? 'unchanged'}: ${where ? `${where} decides it` : 'another setting decides it'}. Nothing written.`);
    }
    if (out !== text) {
      await writeFileAtomic(file, out, {
        writeFile: writeMode(st?.mode),
        rename: async (tmp, to) => {
          const now = await stat(to).catch(() => null);
          if (!now !== !st || (st && (now.size !== st.size || now.mtimeMs !== st.mtimeMs))) throw conflict();
          return (fs.rename ?? fsRename)(tmp, to);
        },
      });
    }
  };
  if (local) await go(); else await withLock(file, fs.lockWait ?? 5000, go);
  return { ok: true, project: withRemembered(projectInventory(await readSources({ home, project, exclude, managedDir }), project), home, project.key) };
}
