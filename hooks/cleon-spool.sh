#!/usr/bin/env bash
# Cleon spool hook (SPIKE PROTOTYPE: not installed anywhere). A Claude Code hook command that records an
# open AskUserQuestion dialog as <spool>/<session_id>.json (PreToolUse) and removes it once the question is
# answered or the turn moves on (PostToolUse, UserPromptSubmit, Stop), so Cleon can show the question
# without scraping a terminal screen.
#
# METADATA ONLY. Tool inputs and results can hold sensitive data and this repo is public: the record is built
# field by field (session id, time, and each question's header, text, multiSelect and options' label and
# description). The payload and tool_input are never copied; cwd and transcript_path are never stored.
#
# Spool folder: MC_SPOOL_DIR, else ~/.cleon/spool. A cwd matching MC_EXCLUDE is never recorded.
# Always exits 0, prints nothing, and takes under 1 second (node is cut off after 0.6 s) (a hook must never disturb a session).
PROG=$(cat <<'JS'
const fs = require('fs'), os = require('os'), path = require('path');
try {
  const p = JSON.parse(fs.readFileSync(0, 'utf8'));
  const id = String(p.session_id ?? '');
  if (!/^[A-Za-z0-9-]{1,100}$/.test(id)) process.exit(0);
  const dir = process.env.MC_SPOOL_DIR || path.join(os.homedir(), '.cleon', 'spool');
  const file = path.join(dir, id + '.json');
  const ev = p.hook_event_name, ask = p.tool_name === 'AskUserQuestion';
  if ((ev === 'PostToolUse' && ask) || ev === 'UserPromptSubmit' || ev === 'Stop') {
    try { fs.unlinkSync(file); } catch {}
    process.exit(0);
  }
  if (ev !== 'PreToolUse' || !ask) process.exit(0);
  const src = process.env.MC_EXCLUDE && process.env.MC_EXCLUDE.trim();
  if (src) {
    const re = new RegExp(src, 'i'), cwd = String(p.cwd ?? '');
    const hit = s => re.test(s) || re.test(s.replace(/\\/g, '/'));
    if (hit(cwd) || hit(cwd + path.sep)) process.exit(0);
  }
  const qs = Array.isArray(p.tool_input && p.tool_input.questions) ? p.tool_input.questions : [];
  const questions = qs.map(q => ({
    header: String(q.header ?? ''),
    question: String(q.question ?? ''),
    multiSelect: Boolean(q.multiSelect),
    options: (Array.isArray(q.options) ? q.options : []).map(o => ({ label: String(o.label ?? ''), description: String(o.description ?? '') })),
  }));
  const rec = { event: 'PreToolUse', sessionId: id, tool: 'AskUserQuestion', at: Date.now(), questions };
  fs.mkdirSync(dir, { recursive: true });
  const tmp = path.join(dir, '.' + id + '.' + process.pid + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(rec));
  fs.renameSync(tmp, file);
} catch {}
JS
)
# Most hook calls are for other tools: skip starting node unless the payload names an event or tool we act on.
INPUT=$(cat 2>/dev/null)
case "$INPUT" in
  *AskUserQuestion*|*UserPromptSubmit*|*Stop*) ;;
  *) exit 0 ;;
esac
if command -v node >/dev/null 2>&1; then
  if command -v timeout >/dev/null 2>&1; then
    printf '%s' "$INPUT" | timeout 0.6 node -e "$PROG" >/dev/null 2>&1
  else
    printf '%s' "$INPUT" | node -e "$PROG" >/dev/null 2>&1
  fi
fi
exit 0
