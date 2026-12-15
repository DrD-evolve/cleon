#!/usr/bin/env bash
# Cleon spool hook (SPIKE PROTOTYPE: not installed anywhere). A Claude Code hook command that records an
# open AskUserQuestion dialog as <spool>/<session_id>.json (PreToolUse) and removes it once the question is
# answered or the turn moves on (PostToolUse, UserPromptSubmit, Stop), so Cleon can show the question
# without scraping a terminal screen.
#
# METADATA ONLY. Tool inputs and results can hold sensitive data and this repo is public: the record is built
# field by field (session id, time, and each question's header, text, multiSelect and options' label and
# description). The payload and tool_input are never copied; cwd and transcript_path are never stored.
# The work is in the sibling cleon-spool.cjs.
#
# Spool folder: MC_SPOOL_DIR, else ~/.cleon/spool. A cwd matching MC_EXCLUDE is never recorded.
# Always exits 0 and prints nothing (a hook must never disturb a session). It returns as soon as bash has read
# stdin: the write happens in a background node (about 0.5 s later on a slow machine), so a hung or slow node
# never delays the session, and the record may land shortly after the dialog shows. "timeout 3" only reaps a
# hung node. No command substitution anywhere: each fork costs 0.3-0.8 s on Windows. The remaining cost is
# bash's own startup, paid by every command hook.
IFS= read -r -d '' INPUT
# Most hook calls are for other tools: skip starting node unless the payload names an event or tool we act on.
case "$INPUT" in
  *AskUserQuestion*|*UserPromptSubmit*|*Stop*) ;;
  *) exit 0 ;;
esac
DIR=.
case "${BASH_SOURCE[0]}" in */*) DIR=${BASH_SOURCE[0]%/*} ;; esac
if command -v node >/dev/null 2>&1; then
  if command -v timeout >/dev/null 2>&1; then
    timeout 3 node "$DIR/cleon-spool.cjs" <<<"$INPUT" >/dev/null 2>&1 &
  else
    node "$DIR/cleon-spool.cjs" <<<"$INPUT" >/dev/null 2>&1 &
  fi
fi
exit 0
