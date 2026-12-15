// Say: type one line into a running Claude session in a herdr pane, or press Escape in a working one (Interrupt).
// Every refusal happens before herdr is called, and a refusal logs nothing; a send or interrupt that goes logs one line.
import { basename } from 'node:path';

// The orchestration plugin's merge authorization (its merge-auth.sh `capture`) accepts a typed prompt matching
//   MERGE_AUTH = /^\s*merge\s+#?(\d{1,9})\s*$/i
// and counts it when the transcript records it as typed by a human. A prompt sent through herdr is recorded that way, so
// Say would be a way to authorize a merge. Text that looks like it is refused. The check is a superset of the plugin's
// matcher, never narrower: any number of digits, and it also runs on the text with Unicode format characters (zero-width
// spaces and the like) removed, in case the terminal drops them. test/say.test.mjs fails if an installed plugin's matcher
// is no longer PLUGIN_MERGE_AUTH.
export const PLUGIN_MERGE_AUTH = String.raw`/^\s*merge\s+#?(\d{1,9})\s*$/i`;
const LOOSE = /^\s*merge\s+#?\d+\s*$/i;
export const looksLikeMergeAuth = text => LOOSE.test(text) || LOOSE.test(text.replace(/\p{Cf}/gu, ''));

export const MAX_TEXT = 2000;
// Pure: why this text can't be sent, or null. Control characters (newline, tab, ESC) are refused, so one line goes in.
export function checkText(text) {
  if (typeof text !== 'string' || !text.trim()) return 'nothing to send';
  if (text.length > MAX_TEXT) return `too long (${MAX_TEXT} characters at most)`;
  if (/\p{Cc}/u.test(text)) return 'one line only: no newlines, tabs or control characters';
  // Claude Code reads a backslash before Enter as a line break, so the line would stay in the box unsent and the next Say
  // would be appended to it: "merge\" then "12" arrives as the typed prompt "merge\n12", which the merge matcher accepts.
  if (/\\\s*$/.test(text.replace(/\p{Cf}/gu, ''))) return "a line can't end with a backslash: Claude Code would keep it in the box unsent";
  return null;
}

const no = reason => ({ ok: false, reason });
let busy = false;

// deps: sessions() → all sessions; snapshot() → herdr snapshot; agentFor(s, snap, live) → the herdr agent or null;
// excluded(cwd) → bool; prompt(agent, text) / key(agent, k) → { ok, out, reason }; log(entry).
async function act(kind, { id, text }, deps) {
  const say = kind === 'say';
  if (say) {
    const bad = checkText(text);
    if (bad) return no(bad);
    if (looksLikeMergeAuth(text)) return no('this looks like a typed merge authorization (`merge <N>`); type it in the pane yourself');
  }
  if (typeof id !== 'string' || !id) return no('no session named');
  const sessions = await deps.sessions(), live = sessions.filter(x => x.alive);
  const s = live.find(x => x.id === id);
  if (!s) return no("that session isn't running");
  if (deps.excluded(s.cwd ?? '')) return no('excluded session');
  const snap = await deps.snapshot();
  const agent = await deps.agentFor(s, snap, live);
  if (!agent) return no("the session isn't in a herdr pane; use it there");
  const status = agent.agent_status;
  if (say) {
    if (status === 'working') return no('the session is mid-turn; Interrupt it or wait');
    if (status === 'blocked') return no('the session is waiting on a question; answer it in the pane');
    if (status !== 'idle' && status !== 'done') return no("the session's status is unknown; try again");
  } else if (status !== 'working') return no(status === 'blocked' ? 'the session is waiting on a question; answer it in the pane' : "the session isn't mid-turn; nothing to interrupt");
  if (busy) return no('another send is in progress');
  busy = true;
  try {
    const r = say ? await deps.prompt(agent, text) : await deps.key(agent, 'esc');
    if (!r.ok) {
      const code = (() => { try { return JSON.parse(r.out).error?.code; } catch { return null; } })();
      return no(code === 'agent_blocked' ? 'the session is waiting on a question; answer it in the pane' : `herdr refused: ${code ?? r.reason}`);
    }
    // herdr has sent by now: a failed audit write is reported, never turned into "not sent".
    try {
      await deps.log({ at: new Date().toISOString(), kind, session: id, project: basename(s.cwd ?? ''), ...(say ? { length: text.length, text } : {}) });
    } catch (e) { return { ok: true, warning: `the audit log could not be written (${e.code ?? e.message})` }; }
    return { ok: true };
  } finally { busy = false; }
}

export const say = (req, deps) => act('say', req ?? {}, deps);
export const interrupt = (req, deps) => act('interrupt', req ?? {}, deps);
