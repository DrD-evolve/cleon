# How Cleon learns what a session is asking

Decision note. Status: decided 2026-12-15; superseded 2026-12-16 (see the last section): the prototype and gate Answer are removed.

## Question

How can Cleon learn what a Claude Code session is asking (the question and its options) without scraping the
terminal? Today `parseDialog` in `lib/attention.mjs` reads the pane's screen text through herdr.

## Finding that changes the picture

On the Claude Code version observed (2.1.348) the AskUserQuestion dialog's footer reads
"↑/↓ to navigate · enter to select · esc to cancel" (lowercase), its header line is "Ask · <header>", and a
"Type something else" option follows the real ones. The question has no `│` border unless it wraps, and the
header is not a `☐` line. `parseDialog` first keyed on a capitalised "Enter to select" and returned null on this
screen, so the board showed no plan-gate options and Answer could not work. It now reads this screen (lowercase
footer, "Ask · <header>" title, plain or `│` question) as well as the older one, and `lib/gate.mjs` follows
because it reads the pane through `parseDialog`.

## Method

Three throwaway sessions (Haiku), each in a scratch folder in its own temporary herdr session. Hooks lived only in
a scratch file passed with `claude --settings`; the real settings, hooks folder and the orchestration plugin were
untouched. A scratch observer hook logged event names, tool names, notification type and message, and payload key
names only. A poller logged the spool folder, herdr's `agent_status` and the Claude session file's status every
100 ms. Versions: Claude Code 2.1.348, herdr 0.9.5. The sessions were stopped and deleted afterwards.

## A. herdr (observed)

- `snapshot` and `agent get` carry: `agent`, `agent_session.value` (the Claude session id), `agent_status`
  (idle, working, blocked, done, unknown), `cwd`, `pane_id`, `terminal_title`. No question or options field.
- `agent explain --json` gives `matched_rule` (`live_blocked_form`), `visible_blocker` and truncated screen-region
  previews. That is herdr's own scrape, and it also carried a Bash command's output.
- `terminal_title` is Claude's generated title and carried a command's marker string too. Cleon already shows
  titles; the point is that a title is not private.
- `agent wait` waits only for those statuses.
- During the folder-trust dialog herdr reported no agent at all.
- Latency: `blocked` arrived 0.3 to 1.4 s after Claude's own "waiting".
- Cleon down: unaffected, herdr is its own server. Herdr down: Cleon already treats the snapshot as offline.
- Verdict: status yes, contents no.

## B. Hooks into a spool (observed)

Events seen, times relative to the PreToolUse(AskUserQuestion) event:

| Event | What it carried / when |
| --- | --- |
| PreToolUse, AskUserQuestion | `tool_input.questions` (header, question, multiSelect, options with label and description), before the dialog renders. The dialog is held until the hook returns: a synchronous hook put "waiting" at +1.9 s, a background-write hook at +0.33 s |
| spool record (run 3) | written 0.15 s after the event |
| PostToolUse, AskUserQuestion | `tool_input` gains `answers` and `annotations`; the record is deleted about 0.9 s after answering |
| Stop | `last_assistant_message` (never stored) |
| Notification | 6.5 to 9.1 s after a question opens: `notification_type` `permission_prompt`, message "Claude needs your permission". It fires for a question too, so it does not tell a question from a permission request |
| Notification | `idle_prompt`, "Claude is waiting for your input", about 61 s after Stop |

A genuine permission dialog was not observed: a Bash `echo` was auto-allowed even in default permission mode.
Anything about permission prompts is unverified.

Payload top-level keys: `session_id`, `transcript_path`, `cwd`, `scratchpad_dir`, `prompt_id`, `permission_mode`,
`effort`, `model`, `context_window`, `hook_event_name`, `tool_name`, `tool_input`, `tool_use_id` (PostToolUse adds
`tool_response`). A tool's input and result can hold anything the session touched, and a path says where, so the
spool is metadata-only: a record is built field by field and the payload is never copied.

- Latency to Cleon: the record, then the page's 5 s poll (sessions are cached 1 s).
- Cleon down: records are still written; nothing depends on Cleon.
- Hook error or hang: in run 2, with an unwritable spool folder and no Cleon server, no record was written, the
  dialog opened and the session finished normally. Tests (`test/spool-hook.test.mjs`) cover malformed and empty
  stdin, an unwritable folder and a hung node: the hook returns in about 0.1 to 0.4 s, node writes in the
  background and `timeout 3` reaps a hang.
- Bash startup on Windows costs 0.3 to 0.8 s per process and each `$(...)` fork as much again. That is why the
  hook has no command substitution and writes in the background.
- Exclusion: in run 3 a session in an `MC_EXCLUDE` folder wrote nothing while its neighbour did. That session had
  `MC_EXCLUDE` in its own environment. In a real install it would not: the pattern lives in Cleon's `.env`, which no
  Claude session loads, and a review run with the variable only there wrote the question of a session in an excluded
  folder. So Cleon now writes the pattern to `<spool>/.exclude` at start when `MC_SPOOL=1` (empty when unset). The
  hook tests both that file and its own `MC_EXCLUDE`, and records nothing while neither exists.
- Payload size: bash's `read` takes a pipe a byte at a time (about 8 ms per KB, so a 100 KB prompt or final message
  held the hook about 1 s), so the hook hands stdin straight to the background node. A payload over 64 KB (a pipe's
  buffer) can then be cut off once the hook exits: node records or deletes nothing for that call. Strings and lists in
  a record are capped (4 questions, 10 options, 4000 characters a question).

## The prototype

Removed 2026-12-16 (see the last section): none of these files, variables or buttons exist now. Kept as the record
of what was built.

In the repo: `hooks/cleon-spool.sh` and `hooks/cleon-spool.cjs` (the hook), `lib/spool.mjs` (reads the folder),
and `listAttention`'s preference for a spool record over the pane scrape. `MC_SPOOL=1` turns the reading on and
`MC_SPOOL_DIR` moves the folder (default `~/.cleon/spool`). Off by default.

To try it, run Cleon once with `MC_SPOOL=1` (it writes `<spool>/.exclude`; until then the hook records nothing), then
put this in a scratch settings file and pass it with `claude --settings`. `<repo>` is an absolute path, with `/` or `\`:

```json
{
  "hooks": {
    "PreToolUse": [{ "matcher": "AskUserQuestion", "hooks": [{ "type": "command", "command": "bash \"<repo>/hooks/cleon-spool.sh\"" }] }],
    "PostToolUse": [{ "matcher": "AskUserQuestion", "hooks": [{ "type": "command", "command": "bash \"<repo>/hooks/cleon-spool.sh\"" }] }],
    "UserPromptSubmit": [{ "hooks": [{ "type": "command", "command": "bash \"<repo>/hooks/cleon-spool.sh\"" }] }],
    "Stop": [{ "hooks": [{ "type": "command", "command": "bash \"<repo>/hooks/cleon-spool.sh\"" }] }]
  }
}
```

It is not installed anywhere, and installing it is the owner's decision.

Known limits: only the first question is shown; a record lands shortly after the dialog does. PostToolUse and the
background PreToolUse write can land in either order when a dialog is answered within about 0.5 s; PostToolUse leaves
a `.<tool_use_id>.done` tombstone that the late write removes along with its record. A dialog cancelled with Esc may
fire no PostToolUse (not observed): its record then stays until the next prompt or Stop. Records of a session that
died with a dialog open stay in the folder (Cleon shows live sessions only). A plan gate read from the spool shows
its options, but Answer still checks the pane through `parseDialog`, so it fails safely until that is fixed.

## C. Agent SDK host

Hosting sessions through the Agent SDK would hand Cleon the questions, permission requests and answers as
structured callbacks (`canUseTool` and AskUserQuestion handling) and let it answer them directly. It also means
Cleon owns the session process and its terminal UI: sessions would no longer be the interactive `claude` the user
runs in herdr panes, usage would run through the SDK's billing and auth path, and every feature built on panes
(jump, send-keys, gates) would need a second implementation. A big change, not justified for showing a question.

## Open questions (recorded, not decided)

1. Whether a hook can answer or alter an AskUserQuestion. Not tested. PreToolUse can allow, deny or modify input
   per the docs, but supplying an answer was not tried, and nothing here builds it.
2. Whether installing a hook in the user settings of a work machine is a personal call or needs review. A
   user-level hook runs on every tool call of every session.

## Decision

Superseded 2026-12-16 by the last section.

**Adopt B** for dialog contents. Keep herdr and Claude's own status for "is it waiting", and keep the scrape as
the fallback where no hook is installed.

- It is the only candidate that exposes the question and options at all: herdr does not, and the scrape is
  already broken on the current version.
- It arrives before the dialog renders.
- It costs nothing when Cleon is down and fails safe when the spool is unwritable.
- It is metadata-only by construction.

Conditions before turning it on: the owner's answer to open question 2; Cleon running with `MC_SPOOL=1` on the same
machine and spool folder, so the exclusion file exists (without it the hook records nothing, by design); then a
follow-up for permission prompts, which needs a real one observed (Notification alone cannot tell them from questions).

Rejected: keep scraping (already broken), and the SDK host (see C).

## Decision (2026-12-16): observe, don't act

This supersedes "Adopt B". Cleon observes: it shows what is waiting on you and where each ticket is. Answering a
question, typing into a session and directing one happen in the Claude session itself. Merge approval and jumping
to a pane are navigation and hand-off, and stay.

Removed: the spool prototype (the hook, the spool reader and `MC_SPOOL`, `MC_SPOOL_DIR`), Say (`MC_SAY`) and the
plan-gate Answer buttons (`POST /api/gate/answer`). The plan gate in Flows still shows its question, options and
notes, with a jump to the pane.

Why: a hook on every session, a spool folder to keep in step, questions forwarded between machines, and another
screen-format dependency, all to save one switch to the pane.

Kept: `parseDialog` in `lib/attention.mjs`, which reads the pane's screen for the read-only "awaiting you" line and
the gate's question and options. The findings above stay as the record of what was observed.
