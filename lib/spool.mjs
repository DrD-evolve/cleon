// The question spool: a Claude Code hook (hooks/cleon-spool.sh) writes <SPOOL_DIR>/<sessionId>.json while an
// AskUserQuestion dialog is open and deletes it once answered. Metadata only: header, question, options. Cleon reads
// the folder only when MC_SPOOL=1 (see lib/config.mjs), so a session's open question needs no terminal scrape.
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SPOOL_DIR, EXCLUDE_SRC } from './config.mjs';
import { writeFileAtomic } from './atomic.mjs';

const clip = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

// Pure: a spool record → { title, question, options, notes, multi } (the parseDialog shape, without a cursor) from its first
// question, or null when it holds no question text or no options.
export function fromRecord(rec) {
  const qs = rec?.questions;
  const q = Array.isArray(qs) ? qs[0] : null;
  if (!q || typeof q.question !== 'string' || !q.question.trim() || !Array.isArray(q.options)) return null;
  const opts = q.options.filter(o => o && typeof o.label === 'string' && o.label.trim());
  if (!opts.length) return null;
  return {
    title: typeof q.header === 'string' && q.header.trim() ? q.header : null,
    question: clip(q.question.replace(/\s+/g, ' ').trim(), 3000),
    options: opts.map(o => o.label),
    notes: opts.map(o => typeof o.description === 'string' ? o.description : ''),
    multi: qs.length > 1,
  };
}

// Every open dialog in the folder, by session id. Unreadable, malformed or unusable files are skipped; no folder is none.
export async function readSpool(dir = SPOOL_DIR) {
  const out = new Map();
  let names;
  try { names = await readdir(dir); } catch { return out; }
  for (const name of names) {
    if (!name.endsWith('.json') || name.startsWith('.')) continue;
    try {
      const d = fromRecord(JSON.parse(await readFile(join(dir, name), 'utf8')));
      if (d) out.set(name.slice(0, -5), d);
    } catch { /* skip */ }
  }
  return out;
}

// The hook runs in each session's environment, which does not carry Cleon's .env, so Cleon hands it MC_EXCLUDE as
// <SPOOL_DIR>/.exclude (empty when unset). The hook records nothing while neither this file nor its own MC_EXCLUDE exists.
export const writeExclude = (dir = SPOOL_DIR, src = EXCLUDE_SRC) => writeFileAtomic(join(dir, '.exclude'), src ?? '');
