// The tools each MCP server offered, as Claude Code's session transcripts (~/.claude/projects/<folder>/<session>.jsonl) record them:
// a `deferred_tools_delta` record lists the tool names a session was handed (`mcp__<server>__<tool>`), and its surfaced definitions
// carry a description. Read-only and without starting a server: what the newest session that loaded a server saw.
// Kept from a record: the tool names, each description trimmed to 200 characters, and the record's time. Nothing else (no input
// schema, no cwd, no text). A transcript under MC_EXCLUDE is never opened; a record from an excluded folder is skipped.
import { readdir, stat, open } from 'node:fs/promises';
import { join } from 'node:path';
import { EXCLUDE, excludesFolder, excludesPath } from './config.mjs';

const parse = s => { try { return JSON.parse(s); } catch { return null; } };
const MARK = '"deferred_tools_delta"', DESC = 200, TTL = 30_000;
// Pure: a server's name as Claude Code puts it in a tool name: anything but letters, digits, _ and - becomes _; a claude.ai
// connector's runs of _ also collapse to one and its ends are trimmed.
export const mcpKey = name => {
  const k = String(name).replace(/[^a-zA-Z0-9_-]/g, '_');
  return String(name).startsWith('claude.ai ') ? k.replace(/_+/g, '_').replace(/^_|_$/g, '') : k;
};
// One transcript's kept state: `servers` { key: { at, tools: [short names] } } and `descs` { full name: { at, desc } }.
export const blank = () => ({ offset: 0, size: 0, servers: Object.create(null), descs: Object.create(null) });

// Pure: fold one transcript's complete lines into `st`: a server's tools are what its records added less what they removed, at the newest
// record's time; per description the newest time wins, a tie keeps the later line.
export function scanToolLines(lines, st, exclude = EXCLUDE) {
  for (const line of lines) {
    if (!line.includes(MARK)) continue;
    const j = parse(line), a = j?.attachment;
    if (a?.type !== 'deferred_tools_delta' || (typeof j.cwd === 'string' && excludesFolder(j.cwd, exclude))) continue;
    // A record is a change to what the session holds: a later one may add a single tool to a server, or remove some.
    const at = Date.parse(j.timestamp) || 0, by = new Map();
    for (const [list, add] of [[a.addedNames, true], [a.removedNames, false]]) for (const n of Array.isArray(list) ? list : []) {
      const m = typeof n === 'string' && /^mcp__(.+?)__(.+)$/.exec(n);
      if (!m) continue;
      if (!by.has(m[1])) by.set(m[1], new Set(st.servers[m[1]]?.tools));
      by.get(m[1])[add ? 'add' : 'delete'](m[2]);
    }
    for (const [key, tools] of by) st.servers[key] = { at: Math.max(at, st.servers[key]?.at ?? 0), tools: [...tools] };
    for (const d of Array.isArray(a.surfacedDefinitions) ? a.surfacedDefinitions : []) {
      const name = d?.name, desc = d?.definition?.description;
      if (typeof name !== 'string' || !name.startsWith('mcp__') || typeof desc !== 'string' || !desc.trim()) continue;
      if (!st.descs[name] || at >= st.descs[name].at) st.descs[name] = { at, desc: desc.trim().slice(0, DESC) };
    }
  }
  return st;
}
// Pure: transcripts' states in one answer, { servers, descs } shaped as in a state, newest first as above (a tie keeps the later state).
export function mergeTools(states) {
  const out = { servers: Object.create(null), descs: Object.create(null) };
  for (const st of states) for (const k of ['servers', 'descs']) for (const [key, v] of Object.entries(st[k])) if (!out[k][key] || v.at >= out[k][key].at) out[k][key] = v;
  return out;
}
// Pure: the tools of the server called `serverName` in /mcp (as the config names it), or null when no session has loaded it.
export function toolsFor(serverName, merged) {
  const s = merged?.servers[mcpKey(serverName)];
  if (!s) return null;
  return { at: s.at, tools: s.tools.map(name => { const d = merged.descs[`mcp__${mcpKey(serverName)}__${name}`]?.desc; return d ? { name, desc: d } : { name }; }) };
}

// Read what a transcript has gained since the last read, in chunks, up to its last complete line (as usage.mjs does).
async function readNew(path, st, size, openFile, exclude) {
  const fh = await openFile(path, 'r');
  try {
    let carry = '';
    while (st.offset < size) {
      const buf = Buffer.alloc(Math.min(16 << 20, size - st.offset));
      const { bytesRead } = await fh.read(buf, 0, buf.length, st.offset);
      if (!bytesRead) break;
      const text = carry + buf.toString('utf8', 0, bytesRead);
      const cut = text.lastIndexOf('\n') + 1;
      scanToolLines(text.slice(0, cut).split('\n'), st, exclude);
      st.offset += bytesRead;
      carry = text.slice(cut);
    }
    st.offset -= Buffer.byteLength(carry); // an unfinished last line is read again next time
    st.size = size;
  } finally { await fh.close(); }
}
async function transcripts(dir) {
  const out = [];
  const walk = async d => {
    for (const e of await readdir(d, { withFileTypes: true }).catch(() => [])) {
      if (e.isDirectory()) await walk(join(d, e.name));
      else if (e.name.endsWith('.jsonl')) out.push(join(d, e.name));
    }
  };
  await walk(dir);
  return out;
}

const SHARED = new Map(); // by dir: { at, files: Map<path, state>, merged }
// Every transcript under `dir`, brought up to date (only a transcript whose size changed is read, from where it stopped), merged;
// the merged answer is kept 30 s. A path `exclude` matches is not opened. `state`, `now`, `open`: for tests.
export async function scanTools({ dir, exclude = EXCLUDE, now = Date.now, state = SHARED, open: openFile = open }) {
  let hit = state.get(dir);
  if (hit && now() - hit.at < TTL) return hit.merged;
  hit ??= { at: 0, files: new Map(), merged: null };
  const seen = new Set();
  for (const path of await transcripts(dir)) {
    if (excludesPath(path, exclude)) continue;
    seen.add(path);
    const size = await stat(path).then(s => s.size, () => null);
    if (size == null) continue;
    let st = hit.files.get(path);
    if (st && size === st.size) continue;
    if (!st || size < st.offset) hit.files.set(path, st = blank());
    await readNew(path, st, size, openFile, exclude).catch(() => {});
  }
  for (const p of [...hit.files.keys()]) if (!seen.has(p)) hit.files.delete(p);
  hit.merged = mergeTools([...hit.files.values()]);
  hit.at = now();
  state.set(dir, hit);
  return hit.merged;
}
