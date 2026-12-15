# How Cleon learns what a session is asking

Decision note. Status: decided 2026-12-15; the prototype is in the repo, off by default, installed nowhere.

## Question

How can Cleon learn what a Claude Code session is asking (the question and its options) without scraping the
terminal? Today `parseDialog` in `lib/attention.mjs` reads the pane's screen text through herdr.

## Finding that changes the picture

On the Claude Code version observed (2.1.348) the AskUserQuestion dialog's footer reads
"↑/↓ to navigate · enter to select · esc to cancel" (lowercase), its header line is "Ask · <header>", and a
"Type something else" option follows the real ones. `parseDialog` keys on a capitalised "Enter to select" and
returned null on the live screen. The scrape is already blind to dialog contents on this version.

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
- Exclusion: in run 3 a session in an `MC_EXCLUDE` folder wrote nothing while its neighbour did.

## The prototype

In the repo: `hooks/cleon-spool.sh` and `hooks/cleon-spool.cjs` (the hook), `lib/spool.mjs` (reads the folder),
and `listAttention`'s preference for a spool record over the pane scrape. `MC_SPOOL=1` turns the reading on and
`MC_SPOOL_DIR` moves the folder (default `~/.cleon/spool`). Off by default.

To try it, put this in a scratch settings file and pass it with `claude --settings`:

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

Known limits: only the first question is shown; a record lands shortly after the dialog does; PostToolUse and a
background PreToolUse write could race only if a dialog is answered within about 0.5 s.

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

**Adopt B** for dialog contents. Keep herdr and Claude's own status for "is it waiting", and keep the scrape as
the fallback where no hook is installed.

- It is the only candidate that exposes the question and options at all: herdr does not, and the scrape is
  already broken on the current version.
- It arrives before the dialog renders.
- It costs nothing when Cleon is down and fails safe when the spool is unwritable.
- It is metadata-only by construction.

Conditions before turning it on: the owner's answer to open question 2; then a follow-up for permission prompts,
which needs a real one observed (Notification alone cannot tell them from questions).

Rejected: keep scraping (already broken), and the SDK host (see C).
