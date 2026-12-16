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
# Spool folder: MC_SPOOL_DIR (absolute), else ~/.cleon/spool. A cwd matching MC_EXCLUDE is never recorded: the pattern is
# read from <spool>/.exclude, which Cleon writes when MC_SPOOL=1 (a session's environment does not carry Cleon's .env),
# and from MC_EXCLUDE in the hook's own environment. With neither, nothing is recorded.
# Always exits 0 and prints nothing (a hook must never disturb a session). It returns at once: stdin goes straight to
# a background node, which reads it and writes (about 0.5 s later on a slow machine), so a hung or slow node never
# delays the session, and the record may land shortly after the dialog shows. bash never reads stdin itself: its
# read builtin takes a pipe a byte at a time (about 8 ms per KB here, so a long prompt or final message held the
# turn). The cost: a payload larger than a pipe holds (64 KB) can be cut off once the hook exits, and node then records
# or deletes nothing for that call. Register it only for the events in docs/SESSION-INPUT.md: each call starts a node.
# "timeout 3" only reaps
# a hung node. No command substitution anywhere: each fork costs 0.3-0.8 s on Windows. The remaining cost is
# bash's own startup, paid by every command hook.
# The script's own folder, written with / or \ (a Windows path in the hook command). With neither, write nothing:
# falling back to "." would run a cleon-spool.cjs from the session's folder, which any repo it opens could hold.
case "${BASH_SOURCE[0]}" in
  */*|*\\*) DIR=${BASH_SOURCE[0]%[/\\]*} ;;
  *) exit 0 ;;
esac
if command -v node >/dev/null 2>&1; then
  if command -v timeout >/dev/null 2>&1; then
    timeout 3 node "$DIR/cleon-spool.cjs" <&0 >/dev/null 2>&1 &
  else
    node "$DIR/cleon-spool.cjs" <&0 >/dev/null 2>&1 &
  fi
fi
exit 0
