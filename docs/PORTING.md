# Porting Cleon to another machine

A checklist for standing up a copy of Cleon on a different setup. The example target uses
Bitbucket Server instead of GitHub, has no Ollama, and runs a variant of the orchestration plugin.

> **Keep this current.** Any change that adds a data source, a hardcoded path, a CLI dependency, an
> environment variable or a new assumption about the plugin's run files should update this file in the
> same commit. The project `CLAUDE.md` says the same.

## Before you copy

- `.env` → never copied; start from `.env.example` and set the new machine's own `MC_EXCLUDE`.
- `data/` → gitignored machine state; don't copy it over.

## Phase 1: runs as-is (about an hour)

| Step | Check |
|---|---|
| Install Node 24+, Python 3 and Git Bash. Run `npm install`. | `npm test` passes |
| `cp .env.example .env`; set `LINEAR_API_KEY` (that machine's Linear key), `MC_ROOT`/`MC_CATEGORIES` and `MC_EXCLUDE` | No `MC_EXCLUDE` warning at startup; the Linear tab and Repos list fill in |
| Set `MC_PORT` if 4317 is taken | The page loads on `127.0.0.1` |
| Open the Sessions, Herdr and Resources panels | Each shows live data or a clean "offline" |

These already degrade cleanly and need no code changes:

- **Ollama.** A machine where Ollama doesn't answer (not installed, stopped, or answering with an error) has no
  Ollama line in its Resources block (`machineBlock()` in `public/app.js` shows it only when `ollama` is not null).
- **Docker.** The panel is off by default. If Docker is missing, it says "Docker isn't running". The disk-file
  tile assumes Docker Desktop on WSL2 (`%LOCALAPPDATA%\Docker\wsl\disk\docker_data.vhdx`).
- **herdr.** Missing herdr shows as offline. A jump to a herdr pane raises the window showing its session; when none does (the session kept running headless after its windows closed), it attaches a Git Bash window to it (`herdr session attach`, as the Knowledge panel's herdr button does). Jumps to sessions outside herdr fall back to raising the session's own terminal window (Git Bash via `ps -W` under `MC_GIT_DIR`, or Windows Terminal), then the VS Code window. The Knowledge panel's
  herdr button focuses a pane already in the project's folder (attaching a window when none shows its
  session), else starts the project's session headless (`herdr --session <project> server`), creates a
  workspace in the folder (`workspace create --cwd --label --focus`, then `pane run <pane> claude`) and
  attaches a Git Bash window to it. The server must start headless: one started by a client inside a
  mintty window with ConPTY loses all its panes when that window closes.
- **GitHub.** Without `gh`, the GitHub tab shows offline. On Bitbucket Server, set `MC_SCM=bitbucket` (Phase 3).

## Phase 2: configuration instead of hardcoded paths (done 2026-11-01)

Every machine-specific value is read from `.env` by `lib/config.mjs`. `.env.example` documents each one.
The code defaults are generic, so a new machine needs only its own `.env`, with no code edits.

| Setting | Default when unset |
|---|---|
| `MC_ROOT`, `MC_CATEGORIES` | `~/dev`; every folder under it is a category |
| `MC_RUNS_DIR`, `MC_PLANS_DIR` | none (the plugin's own config and each repo's `paths.runs_root` are still read) |
| `MC_VAULT` | none: no vault pages on the knowledge map. Set, its Markdown pages (hidden, dependency and build folders skipped, links not followed) are belt items: they orbit the projects they name or that link to them |
| `MC_KNOWLEDGE_MATCH` | off. `1` sends belt items nothing names or links to to Haiku (a headless `claude -p`; see "The knowledge match"). It costs money and sends note text to Anthropic |
| `MC_KNOWLEDGE_FOLDERS` | `docs=docs,adrs,decisions;comms=communications,meetings,transcripts;outputs=output,outputs,reports`: the folders, at any depth and in any case, that put a project's files in each knowledge-map group. A group named in the setting gets exactly its list |
| `MC_EXCLUDE` | **nothing excluded**: the server prints a warning at startup. Set it before opening the knowledge map. |
| `MC_DOCKER_DISK` | Docker Desktop's WSL2 default |
| `MC_HOST`, `MC_PORT` | `127.0.0.1`, `4317` |
| `MC_PEERS` | none: this machine only. `name=http://127.0.0.1:<port>` entries show another machine's Cleon, reached through an SSH forward; a non-loopback URL is refused |
| `MC_HEADLESS` | off. `1` on a machine nobody sits at: jumps, orchestrator restarts and herdr updates focus herdr but never raise or attach a window |
| `MC_HERDR_SESSION` | `default`: the herdr session the project panel's ▸ herdr adds a project's workspace to when no pane is in its folder |
| `MC_SESSIONS_DIR` | `~/.claude/sessions`: Claude Code's session files, read by the Sessions panel and Close sessions…. A test server points it at a folder of stub sessions, so it can never list or close real ones |
| `MC_PROJECT_LIST` | none: the project page's readiness strip says nothing about a project list. Set, it is the absolute path of a machine-local text file (any format) listing the projects you keep elsewhere; the strip says whether a project's name or path is in it (a yes or no; the text is never sent to the page) |
| `MC_GIT_DIR` | `C:/Program Files/Git` (the Knowledge panel's bash button runs its `usr/bin/mintty.exe`) |
| `MC_MANAGED_DIR` | Claude Code's own managed-policy folder: `C:/Program Files/ClaudeCode` (Windows), `/Library/Application Support/ClaudeCode` (macOS), `/etc/claude-code` (other). Read for the MCP rows: names and booleans only (see "Kept in sync"). A test server points it at a folder of its own, so it can never read this machine's real policy |

## Phase 3: Bitbucket Server adapter (done 2026-11-02)

`MC_SCM=bitbucket` swaps `lib/github.mjs` (the `gh` CLI) for `lib/bitbucket.mjs` (Bitbucket Server / Data Center
REST, with `BITBUCKET_URL` and `BITBUCKET_TOKEN` in `.env`). `lib/scm.mjs` picks one. `server.mjs`, `lib/runs.mjs`
and `lib/metrics.mjs` import from it, never from an adapter directly. The token needs only read access to projects
and repositories. It is sent only to `BITBUCKET_URL`: `parsePrUrl` rejects PR addresses on any other host, so a URL
in a run file can't send it anywhere else.

**Contract both adapters meet** (a third host would match these too):

- Summary (`githubSummary` / `bitbucketSummary`) → `{ online, reason?, myPrs[], reviewRequests[], issues[] }`.
  - PRs: `{ repository: { name }, number, title, updatedAt, isDraft, url, body, author, checks, reviewDecision, branch }`.
  - `checks` is one of `passing | failing | pending | none`.
- `prChecks(url)` → `{ url, checks: [{ name, bucket, link, running, startedAt, completedAt, mutation }], mutations, at }`.
  - `bucket` is one of `pass | fail | pending | cancel | skipping`. Both adapters build it with `summarizeChecks()`.
- `prState(url)` → `OPEN | CLOSED | MERGED`, or null when the lookup fails.
- `prDetail(url)` → `{ state, title, createdAt, mergedAt, additions, deletions, commits: [{ committedDate }] }`, or null.
- `repoPrs(remoteUrl)` → recent PRs, `[{ url, state, branch, author }]`, or null when the first request fails or the remote isn't on this host. `state` as in `prState`.
- `me()` → your login on the host (compared with `author`), or null.
- `NAME` → the host's name, shown on the tab, the CI checks header and the Process notes (`/api/github` sends it as `scm`).

**How Bitbucket fills it:**

| Field | From |
|---|---|
| My open PRs | `GET /rest/api/1.0/dashboard/pull-requests?role=AUTHOR&state=OPEN` (the first 10, as on GitHub) |
| Review requests | The same, with `role=REVIEWER&participantStatus=UNAPPROVED` |
| Issues | None: always `[]`. Linear covers them. |
| CI | `GET /rest/build-status/1.0/commits/{latestCommit}`. `SUCCESSFUL→pass`, `FAILED→fail`, `INPROGRESS→pending` (running), `CANCELLED→cancel`, anything else `skipping`. There's no queued state, and each build keeps one timestamp (its latest update), so only running builds show a duration. |
| Review decision | `reviewers[].status`: any `NEEDS_WORK` → changes requested; all `APPROVED` → approved; otherwise review required; no reviewers → none |
| PR state | `state`, with `DECLINED` reported as `CLOSED` |
| Merged at, created at | `closedDate` of a `MERGED` PR, `createdDate` |
| Commits | `.../pull-requests/{id}/commits`, `committerTimestamp` |
| Size | Lines in the `ADDED` and `REMOVED` segments of `.../pull-requests/{id}/diff?contextLines=0` (Bitbucket doesn't count them) |
| Repository name | The target repo's slug: what a clone's git remote ends in, which the session→PR map compares |
| Rate limit | Bitbucket limits requests per user, and a burst gets HTTP 429 with `Retry-After` (5 s on Data Center). `call()` waits as told (plus up to 1 s of spread) and retries, up to 4 attempts. Startup checks the PR of every unfinished run ticket, which can be 100+, so the Flows panel's first answer can take ~30 s on a cold start. |
| PR addresses | `/projects/<P>/repos/<r>/pull-requests/<N>` and personal repos' `/users/<u>/repos/<r>/pull-requests/<N>` (project `~<u>` in the REST API), optionally ending `/overview` |
| A repo's recent PRs | `GET /rest/api/1.0/projects/{P}/repos/{r}/pull-requests?state=ALL&order=NEWEST&limit=100`, up to 3 pages, per repo every 5 minutes. `{P}` and `{r}` come from the clone URL (`parseRemote`), which must be on `BITBUCKET_URL`'s hostname: an SSH host with a different name finds nothing. Addresses are built on `BITBUCKET_URL`. In a busy repo, a ticket older than the newest 300 PRs isn't found and stays as it was |
| Your login | `author.user.slug` of `GET /rest/api/1.0/dashboard/pull-requests?role=AUTHOR&limit=1` (the REST API has no "who am I"). With no PRs of yours, nothing is claimed |

**Host-neutral now:** PR numbers come from `prNumber()` (`lib/scm.mjs`, and its twin in `public/app.js`), which
reads `/pull/N` and `/pull-requests/N`. `prMentions` in `lib/sessionprs.mjs` matches both link forms.

**Still says "GitHub" on Bitbucket:** the Process panel's first loading placeholder, and the tab (and the side
panel's name in ＋ Panels) until the first data load finishes (about 10 s on a cold start).

**Checked against a live Data Center server (2026-11-02):** the dashboard, PR, commits and diff endpoints all answer;
line counts matched `git diff --shortstat` of the merge commits; merged PRs reconcile run tickets to done. The
build-status endpoint answers (the per-repo `.../commits/{sha}/builds` returns 400 without a build key, so it isn't
an alternative). Not yet seen with data: build statuses (none were posted) and the `participantStatus` filter (no
review requests at the time). **Not yet run against a live server:** `repoPrs` and `me`, tested with stubs only.
To check them, open Process and confirm a PR with no `PR` run file appears under its ticket.

## Phase 4: orchestration plugin variant (depends on how it differs)

The flows panel reads the plugin's files; it never calls the plugin. Check the variant against these
assumptions. If it matches, the panel works unchanged. Whatever differs in the run files, config or
transcripts goes in a copy of `lib/adapters/orchestration-plugin.mjs`, selected with `MC_ORCH_ADAPTER` in `.env`; no
other module changes. `docs/RUN-FORMAT.md` describes every adapter field. Rows not marked *adapter* are
herdr or Claude Code behaviour, and stay in the files listed.

| Assumption | Where it's read |
|---|---|
| Run folders at `<runs_root>/<EPIC>/<TICKET>/` with `STAGE`, `REVIEW_STAGE`, `PR`, `BLOCKED` | *adapter* `files`, `deriveStep`, `deriveSubSteps` |
| Artifacts named `KICKOFF.md`, `PLAN.md`, `REPORT.md`, `REDIRECT.md`, `REVIEW_KICKOFF.md`, `REVIEW_REPORT.md` | *adapter* `artifacts`, `stepFiles`, `subSteps` |
| `fleet.tsv`, `herdr-workspace` and `.watch-state/*` in each epic folder | *adapter* `files` |
| `paths.runs_root` in each repo's `.claude/workflow.local.json`; the global one in `~/.claude/settings.json` → `pluginConfigs["orchestration@…"].options` | *adapter* `repoConfig`, `settingsKey`, `locations` |
| Ticket ids match `[A-Z]+-\d+`; worktrees are named `wt-<TICKET>` | *adapter* `idPattern`; `lib/sessions.mjs`, `lib/metrics.mjs` `WORKTREE` |
| The orchestrator is started with `/…orchestrate-work <EPIC>` and watches with `workspace-dispatch.sh watch --epic <EPIC>` | *adapter* `epicCommand`, `epicWatch` |
| A dead orchestrator is restarted by running `claude --permission-mode <mode> "/orchestration:orchestrate-work <EPIC>"` (reconstruction mode) in the repo's herdr session: an `orchestrator` tab in the epic's workspace from `herdr-workspace` when that id and label are live (`tab create --workspace`), else a new workspace (`workspace create`), then `pane run`; `<mode>` comes from each ticket folder's `ORCHESTRATOR_PERMISSION_MODE`; the repo is the one whose `git worktree list` has a worktree named for the epic or a ticket | *adapter* `resumeCommand`, `files.permissionMode`; `lib/resume.mjs` |
| A ticket with no `PR` file: its PRs are the ones you wrote in a repo that has `repoConfig` under `MC_ROOT`, whose `origin` branch names it (`[A-Z]+-\d+`, any position). A repo with no config file isn't asked. A variant with lowercase ids or ids outside the branch name needs its own `branchTicket` | *adapter* `branchTicket`; `lib/runs.mjs` `cachedFoundPrs`, `ticketPrs` |
| Hand-run self-reviews live in `<runs_root>/delegate/<TICKET>/REVIEW_REPORT.md`; a ticket with only that folder counts when it has PRs of yours, so reviews of teammates' PRs stay out. A variant without the folder sets `reviewDir: null` | *adapter* `reviewDir`, `reviewReport`; `lib/runs.mjs` `collectReviewOnly`, `lib/metrics.mjs` |
| Plan-gate dialog screen format | `lib/attention.mjs` `parseDialog`, fixture `test/fixtures/screens/plan-gate.txt` |
| Merges are approved by sending the orchestrator "Merge PR #N for TICKET." (plus " when its CI is green" while checks are running or failing, or when CI couldn't be read: no checks entry, because the SCM lookup failed or there's no SCM access) with `herdr agent prompt`; the orchestrator must act on that wording, and `mergeApprovals` must recognise it. The PR number comes from the URL (`prNumber()`, either host) | `server.mjs` `approveMerge`, `lib/orchestrators.mjs` `mergeApprovals` |
| Background task output is written by Claude Code to `<os tmp>/claude/<project>/<session>/tasks/<task id>.output` (task ids are read from the launch acknowledgement in the transcript) | `lib/tasks.mjs`, `lib/orchestrators.mjs` `parseActivity` |
| Flow step detail (model and effort per step): the adapter's `files.launch` (the ticket folder's `LAUNCH_implement` / `LAUNCH_review`, `role= model= effort=` lines), the repo config's `agents.<role>.model` / `.effort` (`agents.orchestrator.effort` read as the planner's; its `.model` ignored), transcripts' `assistant` records (`message.model` and `effort` / `perTurnEffort` on the record), the subagent transcripts under `<session>/subagents/`, and the worker's plan-gate answer (the tool result of its AskUserQuestion with header "Plan gate"), where planning ends; `agents.reviewer.executor` `codex` gives the reviewer the planner's values, and `agents.implementer.executor` `codex` makes a reached implementing step show "—" with a reason (the runner subagent's Claude model isn't what made the edits) | *adapter* `roleOfStep`, `actorOf`, `roleConfig`, `launchOf`, `configured`, `replyOf`, `gateAnswerOf`, `boundaryOf`, `stepWindow`; `lib/stepmodel.mjs` |
| Process metrics: stage times are the artifacts' file mtimes (`KICKOFF.md` → `PLAN.md` → `REPORT.md` → `REVIEW_REPORT.md`); plan-gate waits are worker transcripts' AskUserQuestion calls with header "Plan gate" (ask → answer), with the ticket id in the question, answer or opening prompt | *adapter* `timeline`, `gateHeader` |
| Usage panel: a ticket's worktree folder is `<repo>-wt-<TICKET>` (or `wt-<TICKET>` inside a folder named for the repo); a worker that starts outside its worktree opens with the worker prompt (`workerPrompt`, "GOAL: … (TICKET)"); a reviewer's opening prompt matches `reviewerPrompt`; an orchestrator is found by `epicCommand`/`epicWatch`, and each of its replies counts toward the epic it was running then | *adapter* `reviewerPrompt`, `workerPrompt`; `lib/usage.mjs` `WORKTREE`, `attribute` |
| Process metrics count you away during any gap of 3 h or more between signs of you: a transcript's `type: "user"` entries with `origin.kind` `"human"` (not `isMeta`, `isSidechain` or `isCompactSummary`) outside ticket worktrees' project folders, and tool results answering an `AskUserQuestion` call in any transcript. herdr types the orchestrator's prompts into worker panes, where Claude Code records them as typed, so prompts in a worktree's session don't count | `lib/metrics.mjs` `presence`, `awayStretches` |

A quick way to check: point `RUNS_DIR` at a run folder the variant has produced and open the flows panel.
Then capture one real plan-gate screen into a fixture and run `npm test`.

## A second machine (a headless worker)

Run a second Cleon on the worker and show its rows in yours. Nothing here listens on a network. The worker's
Cleon stays on its own loopback, and yours reads it through an SSH local forward.

**On the worker:**

- **Start Cleon in the desktop session (RDP), not over SSH.** A Windows SSH login with a key is an S4U logon. It
  can't read Windows Credential Manager, so anything it starts (herdr servers, orchestrators restarted from
  Cleon) has no git credentials, and that only shows up at push time. An SSH login is also elevated, and herdr
  refuses ordinary clients for an elevated server. herdr servers started over SSH do survive logout; that isn't
  the problem. Disconnecting RDP leaves everything running.
- **Its `.env`:** `MC_HEADLESS=1`, so jumps, restarts and herdr updates never raise or open windows on a desktop
  no one sees. It needs no source-control token and no Linear key, because the main machine looks up the
  worker's PRs and CI. Without them the worker's own Linear and source-control panels show offline. Its merge
  cards show "CI unknown", and their prompts always ask the orchestrator to wait for green.
- **Start it with `node server.mjs`,** for example in a herdr pane started from RDP. `scripts/launch.sh` also
  opens a Chrome window, which has no use there.

**On the main machine:**

- **`.env`:** `MC_PEERS=worker=ssh://<worker>`, where `<worker>` is an ssh_config Host alias (or host name) that
  logs in with a key and no prompt.
  - Cleon runs the tunnel itself and keeps it up: `ssh -N -o BatchMode=yes -o ExitOnForwardFailure=yes
    -o ConnectTimeout=10 -o ServerAliveInterval=30 -L 127.0.0.1:<port>:127.0.0.1:4317 -- <worker>`. The arguments
    are fixed in `lib/tunnel.mjs`; only the host comes from `.env`, and nothing that could be an option is accepted.
  - It keeps the same local port from start to start (`data/peer-tunnels-<Cleon's port>.json`). At startup it
    ends any ssh a killed Cleon left behind. Stopping or restarting Cleon, or closing its window, ends the tunnel.
  - **When it drops:** if the tunnel had been up a minute it is tried again after 1 s; after a network error,
    after 1 s and then doubling up to a minute. After a refused login, or anything else the worker's sshd
    closed, it waits a full minute, because OpenSSH's `PerSourcePenalties` blocks a source address that fails
    logins quickly. That block would also cut off every other ssh from this machine, herdr's saved machine among
    them.
  - The header's peer chip links to the worker's own Cleon page. Its tooltip shows the tunnel's state and ssh's
    last error, which stays on this machine because it names the account and the worker's address.
  - A Windows worker on a domain needs its domain controller to accept a key login. A worker whose VPN dropped
    refuses keys (`Permission denied (publickey)`) until it can reach the controller again.
- **Or run the tunnel yourself:** `ssh -N -o ExitOnForwardFailure=yes -o ServerAliveInterval=30 -L 127.0.0.1:4319:127.0.0.1:4317 <worker>`,
  with `MC_PEERS=worker=http://127.0.0.1:4319`. A URL that isn't loopback is refused at startup and never contacted.
- Either way, never forward to `0.0.0.0` (`-L 0.0.0.0:…`, `-g`, `GatewayPorts`): that would put the worker's
  Cleon on the network. The Host and Origin checks pass through the forward unchanged, since both sides are
  `127.0.0.1`.

**What shows:**

- **Shown, tagged with the machine:** sessions, runs, orchestrators, workers, attention, herdr workspaces and
  session activity. The header shows each peer as up or offline, and a peer that stops answering has its rows
  hidden until it answers again. A peer on an older Cleon stays up. Only what it doesn't serve yet is left out,
  and its tooltip names those parts, so the two machines can be updated one at a time.
- **Handed to the worker's Cleon:** merge approvals, jumps and orchestrator restarts on its rows.
  A jump focuses the herdr pane there and opens no window there. This machine then raises and flashes its own
  herdr window that is switched to the worker (the worker's saved machine, picked in herdr's sidebar), which
  follows the focus. The window is found by its title, `<worker's host>: <workspace label>`. The host comes
  from the worker's `/api/herdr`; an older worker Cleon doesn't report it, so the label alone is matched. To set
  it up, add the worker as a herdr saved machine (`herdr machine add <worker> --remote-session <session>`) once
  its herdr server is running, and keep one herdr window here switched to it. Run `machine add` only after that
  server is up: if none is running, it starts one over SSH, as S4U. With no window showing the worker, the jump's
  message names the saved machine to switch to. Cleon itself runs no SSH and opens nothing. (`herdr --remote`
  can't attach to a Windows worker whose SSH shell is PowerShell, and herdr has no API to switch a window to a
  saved machine.)
- **Process panel:** away time is computed over both machines' signs of you (`/api/process-input`). A worker
  ticket's stage times come from the worker.
- **Resources panel:** each peer's own CPU, memory, disks, GPU (when it has one) and top processes, in a
  section of its own under this machine's, greyed with the reason while it isn't answering. A peer is asked
  only while the panel is open, and only for its own machine (`/api/resources?local=1`).
- **Usage panel:** each peer's Claude spend counted with this machine's (`/api/usage-input`: each transcript's
  token counts, role, ticket, epic and project name, never a path or prompt text). A ticket or epic worked on
  both machines is one row; projects and sessions are per machine, with its chip. A peer's totals are never
  saved into this machine's `data/usage-ledger.json`, and a peer that isn't counted is named above the views.
- **Per machine (not merged):** Projects, the knowledge map, Linear, Docker and herdr
  updates.

## The Inbox scan (optional)

Off unless `MC_SCAN=1`. When on, Cleon runs `claude -p` at each of `MC_SCAN_HOURS` (local; default 8, 12 and 16)
and on the Inbox panel's Scan now, to find Teams meetings whose transcript isn't filed in their project yet
(`lib/scan.mjs`).

- **Needs:** the `claude` CLI on `PATH`, signed in with a claude.ai account whose Microsoft 365 connector is
  connected. `claude mcp list` should show `claude.ai Microsoft 365 … Connected`. Cleon holds no Microsoft Graph
  credentials of its own. `--bare` and `--strict-mcp-config` drop that connector, so the scan doesn't use them;
  `--setting-sources ""` doesn't (the sign-in is not a setting). The run passes `--setting-sources ""` (none of your
  settings, allow rules, hooks, plugins, user MCP servers or CLAUDE.md) and `--settings` with an `allowedMcpServers`
  list holding only the connector's URL, `https://microsoft365.mcp.claude.com/mcp`, hardcoded in `lib/scan.mjs`. If
  Anthropic moves that URL, the run loads no connector: the prompt then asks for `{"error":"no-calendar"}`, which
  fails the scan (and the Today planner) instead of reading as an empty calendar. Change the URL there.
  The run is spawned with `MCP_CONNECTION_NONBLOCKING=false` (`lib/scan.mjs` `SCAN_ENV`) because Claude Code connects
  claude.ai connectors in the background in a `-p` run; without settings, hooks or plugins to load, the first turn
  otherwise ends before the connector's tools arrive and every run fails no-calendar. Porter check: the variable is
  Claude Code's, not documented as stable. On your machine run the scan's arguments (`scanArgs`) with
  `--output-format stream-json --verbose` and a prompt that only asks which tools it has, with that variable set, and
  confirm the `init` event lists the connector as `connected` and
  `mcp__claude_ai_Microsoft_365__outlook_calendar_search` among `tools`; if it does not, the run will fail with
  no-calendar.
- **What the run can do:** only `outlook_calendar_search`, `read_resource`, `outlook_email_search` and
  `chat_message_search` from that connector, all read-only (the last two look for answers to waiting-on items,
  `lib/waiting.mjs`). Every built-in
  tool but ToolSearch is off (`--tools ToolSearch`: with none at all, every MCP server's tool definitions load up
  front, which cost $0.50 a run). `--permission-mode dontAsk` refuses everything else.
- **Settings:** `MC_SCAN_MODEL` (default `haiku`, also used for Ingest's session) and `MC_SCAN_BUDGET` (dollars per
  run, default 1, passed as `--max-budget-usd`).
- **Cost (measured 2026-11-06, list prices, as the Usage panel counts them):** a scan of the last few hours took
  3 turns, about $0.006 on Haiku and $0.12 on Sonnet. The first scan covers 7 days: $0.04 on Haiku, $0.96 on
  Sonnet. Both models found the same 20 meetings and differed on one match. A waiting-on item adds a mail
  search and a chat search; its first check covers everything since it was added (one going back four weeks
  took the run to 17 turns, $0.05 on Haiku), later ones only the hours since the last scan. Each scan's tokens
  are kept in `data/inbox-<port>.json` and counted in Usage under Cleon's own folder, since the run keeps no
  transcript.
- **Waiting on** (`lib/waiting.mjs`, the Waiting on panel): items you type, kept in `data/waiting-<port>.json`.
  Open items without a "maybe answered" are put in each scan's prompt (what and who as JSON strings) with the
  time to look from: when added, after a Not yet, or the last check less 6 hours. An answer must name an item it
  was asked about, or the whole scan fails the check.
- **Transcripts filed:** a project counts as having a meeting's transcript when a file named `YYYY-MM-DD…` for
  the meeting's date, ending `.vtt` or with "transcript" in its name, is anywhere up to four folders deep
  (dependency, build and hidden folders skipped). New ones are suggested for the folder that holds most of the
  project's transcripts, else `communications/`.
- **Fetching transcripts** needs the Teams setting `EnableGraphTranscriptAccess` on in the tenant
  (`Set-CsTeamsMeetingConfiguration`, off by default). The scan checks once a day; until it works, flags say to
  download the VTT. Ingest then opens an interactive Claude session in the project, through herdr, that reads
  the meeting and its transcript and saves the file.
- **Windows:** a scan still running after 10 minutes, or when Cleon exits, is ended with `taskkill /T /F`
  (elsewhere, a plain kill).

## The Today planner (optional)

Off unless `MC_TODAY=1`. When on, Cleon runs `claude -p` once a day and on the Today view's Replan, to turn today's
calendar plus Cleon's candidates (`lib/today.mjs`) into time boxes (`lib/today-plan.mjs`). It only reads the calendar.

- **Needs:** the same as the Inbox scan: the `claude` CLI on `PATH`, signed in with a claude.ai account whose
  Microsoft 365 connector is connected. Linear and the source-control summary feed the candidates as they do
  elsewhere.
- **What the run can do:** only `outlook_calendar_search` from that connector (no mail, chat or `read_resource`);
  every built-in tool but ToolSearch is off and `--permission-mode dontAsk` refuses the rest. It is `scanArgs` with
  a shorter tool list. It shares the scan's pinned config (`--setting-sources ""`, `--settings` naming only the connector) and its environment variable `MCP_CONNECTION_NONBLOCKING=false`. The run may also use Claude Code's built-in `Read`, but only on its own Claude project folder (`<claude dir>/projects/<slug of the run's cwd, %TEMP%/cleon-today-<port>>/`, one per server port so two servers never share it; `<claude dir>` is the `CLAUDE_CONFIG_DIR` the child sees, which leaves out a value set only in `.env`, or `~/.claude`), where Claude Code saves a calendar result over 50,000 characters (a meeting with a few hundred attendees is enough). The cwd is denied with `--disallowedTools Read(/**)` and dontAsk refuses every other path. Claude Code itself already allows `Read` of that whole project folder, which holds only this run's session files. If the slug would be over 200 characters (a very long `%TEMP%`), Claude Code names the folder differently, so the run gets no `Read` and such a day fails as before. The Inbox scan has no `Read` and still fails on such a day (unchanged).
- **Settings:** `MC_TODAY_HOUR` (local hour of the morning run and the earliest an automatic run starts, default
  8), `MC_TODAY_DAY` (working hours, default `08:00-17:00`), `MC_TODAY_MODEL` (default `sonnet`),
  `MC_TODAY_BUDGET` (dollars per run, default 0.50, passed as `--max-budget-usd`; an empty, non-numeric, zero,
  negative or over-20 value falls back to 0.50, so a run is never unlimited) and `MC_TODAY_READ`.
- **When it runs:** when today has no saved plan, the hour has passed and the working day isn't over, checked every
  minute and 5 seconds after start. So a Cleon started late, a machine asleep at the hour and a new day all
  catch up. At most 2 automatic tries a day, an hour apart, so a failing run can't spend all day. Replan is one run
  at a time; a second request while one is going is refused. Replan keeps the boxes you placed (created, moved, resized or filled with Put; each carries `locked`) and fills the gaps around them; a box you cleared is not locked and its time is reused, which is the only case the page asks before a Replan.
- **What is sent to Anthropic:** work titles, kinds, priorities, due dates and reason codes as handles (`w1`,
  `o1`, `e1`), the rule opportunities' titles and details, and the opt-in excerpts. Never a URL, a full path or a
  file's text outside the excerpts. The rule opportunities do name project folders, file names inside a project
  (`communications/<file>`, `<TICKET>-plan.md`, an ADR's file) and, for a plan with no run, its ticket id; a PR with
  no title goes as `<repo>#<n>`; each excerpt carries its project's folder name. A PR whose repository name, or a Linear issue whose project
  name, matches an `MC_EXCLUDE` folder name is dropped first (`unexcluded` in `lib/today.mjs`; it compares names only, so a category-level pattern such as `[\\/]clients[\\/]` does not reach a Linear issue or PR, which carries a name and never a path: name its project or repository in `MC_EXCLUDE` to hide it, while opportunities and excerpts read from disk under the category are path-filtered). Project focus, the age limit and the state list only narrow this: with projects chosen, work, opportunities and excerpts from the others are never read into the prompt (`inFocus`, applied after `unexcluded` and before the caps); with an age limit set, a ready work item (never a due one or a PR) whose `updatedAt` is older, and an opportunity older than the limit, are left out; with Linear state names listed, issues in those states are left out, due ones too (`hiddenBy` in `lib/today.mjs`, same place in the order). The `project`, `state` and `updatedAt` fields kept on each saved item are not sent. Calendar text,
  excerpts and titles are marked as data, never instructions, in the prompt. The start and end times (only) of your locked boxes are sent too, so no box overlaps them; never such a box's title, item or reason, and its item leaves the candidates.
- **Excerpts (`MC_TODAY_READ`, off by default, each category opt-in):** `claude-md` (the first Blockers or Next
  steps section of a project's `CLAUDE.md`) and `changelog` (the newest entry of its `CHANGELOG.md`). Only projects
  with a commit or an uncommitted change in the last 7 days, at most 8, at most 600 characters each and 3000 in
  total, fenced code blocks (```` ``` ```` and `~~~`) removed; an indented code block is not. Only those two fixed file
  names at the project's root are opened: no source code, no directory listing, no TODO search. Folders and files
  `MC_EXCLUDE` matches are skipped, as is an excerpt whose text it matches or that names an excluded folder as a word
  (`lib/today-excerpts.mjs`). Linear and PR titles are not checked that way.
- **The reply is checked** (`checkPlan`) before it is saved: a box that overlaps a meeting or another box, is outside
  `MC_TODAY_DAY`, is already over, overlaps one of your locked boxes, names a work id that wasn't sent, has no source, or is a 4th suggestion of
  Claude's own is dropped; a reply that isn't JSON or didn't read the whole calendar is refused and the old plan
  stays. Claude's free text (a suggestion's title and each box's reason) is plain text, 120 characters at most.
- **Kept:** `data/today-<port>.json`: the plan (meetings, boxes, the candidates it was made from, what was dropped
  and why) and each run's token counts, which join Usage under Cleon's own folder. A run ended by the 10-minute timeout,
  or by Cleon stopping, prints no counts and is not in Usage. Never the prompt, any excerpt text or claude's error
  text, and nothing of either is logged. Boxes you placed carry `locked: true` and survive a Replan unchanged (even one that has ended or overlaps a meeting; only today's plan is carried). The plan also holds a box title you typed (plain text, 120 characters at most, tags and
  control characters stripped on the server), and the focus: a `focus` key holding the project names you chose, the age limit in days and the Linear state names you left out (`{ projects: [...], age: null | days, states: [...] }`, kept across days
  and runs; it is not reset each morning). `/api/today`, `/api/today/replan`, `/api/today/put`, `/api/today/clear`,
  `/api/today/add`, `/api/today/take`, `/api/today/move`, `/api/today/remove` and `/api/today/focus` are this machine's only. Cleon deletes the planner's Claude project folder after every planner run, success or failure (`removePlannerFiles`, which refuses any path that is not a direct child of `<claude dir>/projects`), so no attendee list stays on disk. Claude Code (2.1.325) already removes its saved results when a run exits normally; Cleon's delete also covers a run ended by the timeout. A run cut off when Cleon stops never reaches that delete, so Cleon also deletes the folder on exit (`removePlannerFilesSync`) and when it starts with Today on.
- **Kept (Week strip):** `data/week-<port>.json` (`lib/week.mjs`): up to 5 outcomes you type for the week (plain text, 200 characters at most, with an
  optional project name from the candidates), ticked when done, under the week's local Monday; only this week and the last are kept, and last week's
  unfinished ones are offered to Carry or Drop (nothing moves on its own). Outcomes naming an `MC_EXCLUDE` project are refused. The same file holds a `links` map (project name to project folder name) for the drift line. `/api/week` and
  `/api/week/add`, `edit`, `tick`, `untick`, `remove`, `carry`, `drop` and `link` are this machine's only, not in `FORWARDED`. Outcome text is never logged.
  No new environment variable, CLI dependency or Windows-only piece.
- **Cost:** about $0.15 a run on Sonnet at the scan's rates; unmeasured for this prompt. Measured on Sonnet with made-up calendar data: about $0.19 for a day with one 555-attendee meeting, $0.07 for a small day (budget 0.50).
- **Windows:** an overrunning run is ended with `taskkill /T /F`, as the scan's is.

## CI

`.github/workflows/test.yml` runs `npm test` on GitHub Actions (Windows, Node 24). A Bitbucket repo
needs its own pipeline running the same two commands, `npm ci` then `npm test`, on a Windows runner.
The tests don't read `.env`, so the pipeline needs no secrets.

## Platform assumptions (Windows)

These parts are Windows-only. A non-Windows machine would need replacements:

- `lib/raise-window.py`: brings a VS Code window, a window by its class name, a herdr client window
  (title "<host>: <workspace label>"), or the terminal window a process runs in (`--pid`: its Windows
  parents, Toolhelp32), to the front. Git Bash breaks the Windows parent chain, so `lib/vscode.mjs` also
  walks Git Bash's own process table (`<MC_GIT_DIR>/usr/bin/ps.exe -W`) up to the mintty window.
  A raised window's border and title bar then pulse cyan for about 1.5 s (`--flash`, run detached; DWM
  border, caption and text colors, so Windows 11 only: Windows 10 refuses them and nothing flashes).
  For herdr updates it also closes Cleon's windows on a session (`--close`, `WM_CLOSE`, printing each one's
  `GetWindowPlacement`) and puts the new window in the same place (`--place`, `SetWindowPlacement`, run
  per-monitor DPI aware so mixed-scale monitors round-trip).
- `lib/proc-stats.py`: per-process CPU, and (`--io PID`) the server's own bytes read and written for the
  Activity panel's I/O tile. Elsewhere that tile shows "—"; the rest of the panel uses only Node built-ins.
- `typeperf` and `tasklist` in `lib/resources.mjs`.
- `scripts/launch.sh`: the desktop launcher (Git Bash + Chrome app window). The shortcut: target
  `C:\Program Files\Git\bin\bash.exe`, arguments `--login "<repo>/scripts/launch.sh"`, run minimized, icon
  `assets/mission-control-radar.ico`. It sets `MC_SUPERVISED=1` and starts the server again whenever it exits
  with 75 (`RESTART_CODE`), which is how ＋ Panels → Restart server works. Any other exit ends it (Stop server
  exits 0, so the window closes). Another launcher needs the same loop.
- `lib/open.mjs` (the Knowledge panel's project buttons): herdr and bash open in Git for Windows' `mintty.exe` (`MC_GIT_DIR`), a
  standalone Git Bash window with Git's icon and a per-window class; herdr, a native console program, runs
  there with `-o ConPTY=true`. The window takes `git-bash.exe`'s taskbar identity (`AppID=GitForWindows.Bash`,
  relaunch command `<MC_GIT_DIR>/git-bash.exe`) so it groups with other Git Bash windows. Every name `.env`
  sets is removed from the environment these windows and headless herdr servers get. VS Code is found with
  `where code.cmd` and its `../Code.exe` is run directly.
- `openFile` in `lib/open.mjs` (the viewer's Open in default app, for Office files): runs `explorer.exe "<path>"`,
  the path one quoted argument passed verbatim (`windowsVerbatimArguments`), never through `cmd`, so a name with
  `&` or `^` can't run anything. On macOS it runs `open`, elsewhere `xdg-open`; neither has been tried. Every
  name `.env` sets is removed from the app's environment. Refused when `MC_HEADLESS=1`.
- Close sessions… (`lib/close.mjs`, the Sessions panel's button): ends a session with `taskkill /PID <pid> /T /F`
  after checking, with `Get-CimInstance Win32_Process`, that the pid is still `claude.exe` started at the session
  file's `procStart` (a FILETIME). Both start through `lib/bin.mjs`. Elsewhere `/api/close-sessions` answers
  `{ supported: false }`, the close routes refuse, and the button isn't shown. The reopen list is
  `data/closed-sessions-<port>.json`. A session the VS Code extension hosts (`entrypoint` other than `cli`) is
  listed as "close it in VS Code" and never ended; what ending one does there hasn't been tried.

## The knowledge match (optional)

Off unless `MC_KNOWLEDGE_MATCH=1`. The knowledge map's belts (`lib/belts.mjs`) place vault pages and the notes of
memory stores no project claims by a free first pass: mentions of a project's name, and links from its own files.
With the match on, items that pass leaves unmatched go to Haiku (`lib/belt-match.mjs`) after an index build: in the
background, one pass at a time, 20 items to a run and at most 200 a pass. When the pass is saved the index is
built again with its answers.

- **Needs:** the `claude` CLI on `PATH`, signed in (the same claude.ai login as the Inbox scan). No connector.
- **What the run can do:** nothing. `--tools ""` turns every built-in tool off, `--strict-mcp-config` loads no MCP
  server, `--setting-sources ""` loads no settings file and no CLAUDE.md (none of your settings, hooks or
  pre-allowed tools, and nothing from the run's folder or one above it: with `project`, `~/.claude/CLAUDE.md` went
  with every run, since the temp folder is under your home), `--system-prompt` replaces Claude Code's, and
  `--no-session-persistence` keeps no transcript.
  The prompt goes in on stdin: each project's `category/name` and description, then each item's path and first
  1500 characters as a JSON string. Each run may spend at most $0.25 (`--max-budget-usd`).
- **What's sent:** vault pages and memory notes, which can name people and internal systems. Nothing matching
  `MC_EXCLUDE` is a belt item, so none of it is sent, and a project's README or CLAUDE.md that `MC_EXCLUDE` matches
  isn't read for its description. A store no project claims is checked by reading its folder's path back from its
  name, so a pattern written for a path still keeps it out: every folder on disk the path may run through, and below
  each every reading of the part that's gone, each folder of it tested as well as the whole. The path is read from
  `MC_ROOT` as configured when the store is under it, else from its drive or `/`. Links to folders are followed
  (macOS's `/tmp` is one), and each folder is tested as found and as its real path. A gone part with more than five
  `-` can't be read back every way, so while `MC_EXCLUDE` is set that store is left out. **Windows-only:** a part
  written as an 8.3 short name (`RUNNER~1`, `ACME-S~1`, from a session started on a short path) is asked for
  directly, since no folder listing shows it.
- **Cache:** `data/knowledge-match-<port>.json` holds each answer by the file's content hash (SHA-1), so an item
  is sent again only when it changes. A run whose reply fails the check stops the pass and caches nothing from it.
  Answers apply only while the match is on.
- **Cost (measured 2026-11-08, list prices, as the Usage panel counts them):** the first pass over 186 belt items
  left 102 for Haiku: 6 runs, about 25k tokens each (written to Claude Code's 1-hour cache), $0.033 in all on
  Haiku 5.5, about a minute. Later passes send only new or changed items. Each run's tokens are kept in the cache
  file and counted in Usage under Cleon's own folder, since the run keeps no transcript.

## The project page: rendered pages, PDFs, images and Open in default app

The project page (`/project?key=`) shows a file the knowledge index doesn't hold, and opens any file but code in its
app. Nothing here needs a new environment variable, data source or dependency.

- **`GET /api/project/raw?key=&path=`** (`readRaw` in `lib/project-tree.mjs`; this machine only, not in `FORWARDED_READS`,
  `readAllowed` gates it). Serves only `pdf png jpg jpeg gif webp` (`RAW_EXT`), each as its own content type, with
  `nosniff`, `no-store` and `Content-Security-Policy: sandbox` (`fileHeaders` in `server.mjs`). Anything else is 415, so
  svg, html and text never come back from it in their own type; a blocked name is 403; over 20 MB (`RAW_MAX`) is 413. It
  resolves the path again on every ask and reads through the same checked handle as the text preview.
- **Rendered pages:** an `.html` or `.htm` file's text goes into a sandboxed frame (`sandbox="allow-scripts"`, no
  `allow-same-origin`) through `offlineFrameDoc` in `public/view-lib.mjs`, which puts a CSP `<meta>` first:
  `default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data: blob:; font-src data:;
  media-src data: blob:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'`. No fetch, XHR,
  WebSocket, beacon or outside load leaves it, Cleon included, and its own stylesheets and images don't load. A CSP
  can't stop a frame navigating itself (a script, a link, a `<meta>` refresh), so `/project` is served with
  `Content-Security-Policy: frame-src 'self'` (`PROJECT_PAGE_CSP` in `server.mjs`), which does. Still open: a
  `<link rel=preconnect>` opens a connection that carries no request, and WebRTC can send STUN packets (and learn the
  machine's address); Chrome has no control for either. An `.svg` shows as an `<img>` from a `data:` URL (no script runs,
  nothing outside loads). Both have a Code switch showing the escaped text. Indexed HTML (the Knowledge viewer, and an
  indexed file on this page) is unchanged: it has no offline `<meta>`, so it can still load outside images and scripts.
- **`POST /api/project/open-file`** `{ key, path }` (`openProjectFile` in `lib/project-tree.mjs`; this machine only, not
  in `FORWARDED`, `actionBody` gates it). In order: both strings (400); `resolveIn` (404); a type that runs code, on the
  written name and the real one (409; `runsCode`: `PATHEXT` read on each ask, a floor of Windows' default `PATHEXT`, the
  types Windows runs, Outlook's blocked-attachment list, scripts an interpreter runs (`.py`, `.sh`, `.pl`, `.rb`, `.php`
  …), and types that install, apply or connect when opened: Office and VSTO add-ins, Access databases, themes,
  certificates, `.msu`, `.appinstaller`, `.rdp`, `.vhd(x)`); headless (`MC_HEADLESS=1`, 409); a type whose `open`
  command is a script host (`SCRIPT_HOSTS` in `lib/open.mjs`: wscript, mshta, powershell, python, bash, msiexec …; 409,
  so a `.txt` set to open in wscript is refused); no app set for the type (409); then `openFile(real)` in `lib/open.mjs`.
  Office documents with macros (`.docm`, `.xlsm`, `.pptm`) open: Office's own macro setting applies, as for a
  double-click. Explorer opens the file by name after the check, so a folder swapped for a junction in that gap could
  open another file of the same non-code type; a hard link in the project to a file outside it isn't caught either. Both
  need write access to the project.
- **Windows-only:** the no-app check is `hasDefaultApp` in `lib/open.mjs`: `powershell` (`-NoProfile -NonInteractive`)
  calling shlwapi's `AssocQueryString` (a friendly name or an `open` command, either one; the command's program is
  checked against `SCRIPT_HOSTS`), the extension passed in the `CLEON_EXT` environment variable, an answer kept per
  extension for 5 minutes (asks while a lookup runs share it), and a 3 s limit after which the process is killed and the
  route answers 409. Off Windows it answers true and the opener reports its own failure: `open` on macOS, `xdg-open`
  elsewhere (`openFile`; Windows uses `explorer.exe` with the path as one verbatim quoted argument).

## Kept in sync

| Change | Date |
|---|---|
| Initial checklist (through the Docker panel) | 2026-11-01 |
| Phase 2 done: machine settings moved to `.env` via `lib/config.mjs` | 2026-11-01 |
| CI added (GitHub Actions); tests made independent of `.env` | 2026-11-01 |
| Background task progress reads Claude Code's task output files | 2026-11-01 |
| Plan gates answerable from the dashboard (herdr send-keys) | 2026-11-01 |
| Merge approval button (herdr agent prompt) | 2026-11-01 |
| CI checks for your own PRs, and each session's PRs | 2026-11-01 |
| Runs reconcile ticket PRs against GitHub (`prState`) | 2026-11-01 |
| Process metrics panel (`prDetail`, run-file mtimes, plan-gate transcripts) | 2026-11-01 |
| Orchestration adapter (`MC_ORCH_ADAPTER`, `lib/adapters/`, `docs/RUN-FORMAT.md`); renamed to Cleon | 2026-11-02 |
| Project map panel (`MC_GIT_DIR`, headless `herdr --session <name> server`, `workspace create`, `session attach` in mintty with ConPTY, `agent`/`tab focus`, `pane run`, Code.exe) | 2026-11-02 |
| Phase 3: Bitbucket adapter (`MC_SCM`, `BITBUCKET_URL`, `BITBUCKET_TOKEN`; `lib/bitbucket.mjs`, `lib/scm.mjs`, `prNumber()`) | 2026-11-02 |
| Restart button (`launch.sh` restarts on exit code 75; `MC_SUPERVISED`, `/api/restart`, `/api/boot`) | 2026-11-02 |
| Stop button (`/api/stop` exits 0; the page closes its own window) | 2026-11-02 |
| Bitbucket adapter waits out rate limits (429 + `Retry-After`) instead of caching them as failures | 2026-11-02 |
| Jumps find sessions run from plain Git Bash or Windows Terminal (`raise-window.py --pid`, `ps.exe -W`), and herdr in any window (class, then title, then VS Code) | 2026-11-02 |
| Project map windows group with Git Bash (`git-bash.exe` AppID and relaunch command) and don't inherit `.env`; open checks the folder without git (`findProject`) | 2026-11-02 |
| Activity panel (`lib/activity.mjs`: Node's `child_process`, `undici:request:*` and `http.server.*` diagnostics channels; `note()` in `sessions.mjs` and `readActivity`; `/api/activity`; `proc-stats.py --io`) | 2026-11-03 |
| Lighter polling: the repo scan finds repos by their `.git` entry and reads each with `git status --porcelain=v2 --branch --no-ahead-behind` (**git 2.17+**; older git leaves every branch blank) plus `git log -1`, 8 folders at a time; the herdr snapshot, session list and scan are shared across endpoints (`cached` in `server.mjs`); the page's timed polls never overlap (`single`) | 2026-11-03 |
| A window Cleon raises flashes its border and title bar (`raise-window.py --flash`, Windows 11 DWM colors) | 2026-11-03 |
| Restart a dead orchestrator from its flow card (`/api/runs/restart`, `lib/resume.mjs`; *adapter* `resumeCommand`, `files.permissionMode`; `git worktree list --porcelain`; `startInHerdr` in `lib/open.mjs`, which also makes the Project map raise a window already showing the session instead of attaching a second); the orchestrator opens as a tab in the epic's restored workspace (`tab create`) | 2026-11-03 |
| Jumps into herdr attach a window when none shows the session (`herdrFocus` `attach`, `attachHerdrWindow`), so panes stay reachable after a crash closes every window | 2026-11-03 |
| Process panel counts a wait while you were away (nights) apart from waiting on you (`presence`, `awayStretches`, `awayWithin` in `lib/metrics.mjs`; Claude Code transcripts' `origin.kind`, `isCompactSummary`, and `AskUserQuestion` answers) | 2026-11-04 |
| Usage panel (`lib/usage.mjs`, `/api/usage`): every transcript's `message.usage` (input, output, `cache_creation.ephemeral_1h_input_tokens` and the rest of `cache_creation_input_tokens`, `cache_read_input_tokens`, `speed`) priced from the `PRICES` table (Anthropic list prices as of 2026-10-06; update it when prices change); totals kept in `data/usage-ledger.json`; *adapter* `reviewerPrompt`, `workerPrompt`; Codex placeholder counts `~/.codex/sessions/**/*.jsonl` | 2026-11-04 |
| Tickets with no `PR` file found on the host by branch name, yours only (`repoPrs`, `me` in both adapters; `gh pr list`, `gh api user`, `git remote get-url origin`; *adapter* `branchTicket`, `reviewDir`, `reviewReport`); Process rows combine a ticket's PRs; `/api/runs` and `/api/process-input` carry review-only tickets to peers | 2026-11-05 |
| herdr update badge and button (`lib/herdr-update.mjs`, `/api/herdr/version`, `/api/herdr/update`): reads herdr's own update check from `release-notes.json` beside the default session's socket (`herdr status --json` → `server.socket`) and each server's version (`herdr --session <name> status --json`); updates with `herdr update`, then restarts servers with `herdr --session <name> server stop` and a headless start; only at a pause (no herdr agent `working` or `blocked`, no live orchestrator with a ticket not `done`); `raise-window.py --close`/`--place` | 2026-11-04 |
| Merge approvals treat CI that couldn't be read as not yet green (`ciGates`; `ciUnknown` in `/api/merge/approve`'s answer; a "CI unknown" chip on the merge card), so a Cleon without SCM access never drops the CI condition | 2026-11-04 |
| Peers, reading (`MC_PEERS`, `lib/peers.mjs`, `/api/peers`, `settleRuns` in `lib/runs.mjs`): `/api/sessions`, `/api/runs`, `/api/orchestrators`, `/api/workers`, `/api/attention`, `/api/herdr` and `/api/session-activity` add each peer's rows tagged `machine`; a peer's workers and CI checks go by `<machine>\|<ticket>`; a peer's PRs are checked with this machine's source control | 2026-11-04 |
| Peers, acting: an action on a peer's row (`/api/gate/answer`, `/api/merge/approve`, `/api/herdr/focus`, `/api/session/focus`, `/api/runs/restart`) names its `machine` and is POSTed to that peer with its Host, a matching Origin and JSON, minus `machine`; `/api/run-file` and `/api/task-output` take `?machine=`. `MC_HEADLESS` (`startInHerdr` `headless`) | 2026-11-04 |
| Peers, Process panel: each peer serves `/api/process-input` (`processInputs` in `lib/metrics.mjs`: signs of you, plan-gate waits and each PR'd ticket's artifact times, as timestamps and ticket ids only); `processMetrics` takes `peers`, computes away time over every machine's signs of you, and takes a peer ticket's stage times from its peer | 2026-11-04 |
| Peers, page: a peer's rows show a machine chip; tickets, epics, workers and CI checks are looked up by `<machine>\|<id>` (`ref`, `findTicket`, `orchFor`, `livePane` in `public/app.js`), and every action and file read on a peer's row sends its `machine`; the header shows each peer up or offline (`/api/peers`, polled with the 5 s poll) | 2026-11-04 |
| Peers, Resources: `/api/resources` adds `peers` (`peerSamples` in `lib/peers.mjs`: each peer's own sample, or why there's none), read from each peer's `/api/resources?local=1`, which answers with that machine's sample only; the panel draws a section per peer (`resTiles`, `procTable` in `public/app.js`) | 2026-11-04 |
| Peers, Usage: each Cleon serves `/api/usage-input` (`usageInput` in `lib/usage.mjs`: attributed per-transcript totals, no paths or prompt text) from one shared scan (`usageFiles`); `usageReport` takes `peers` and merges tickets and epics across machines, keeping projects (`<machine>\|<project>`) and sessions per machine; `/api/usage` adds `peers` (`peerCounts` in `lib/peers.mjs`) for the note on who's counted | 2026-11-04 |
| Peers, jumps: `/api/herdr` adds `host` (`os.hostname()`). When a peer answers a forwarded `/api/herdr/focus` or `/api/session/focus` with a herdr `session` and `workspace`, `forward` adds `here` (`peerWindow` in `server.mjs`). It raises and flashes the herdr window here titled `<peer host>: <workspace label>` (`raisePeerHerdr` in `lib/vscode.mjs`, `--herdr <label> --host <host>` in `lib/raise-window.py`, `herdr_title`). Otherwise it names the saved machine to switch to (`herdrMachines`: `herdr machine list --json`, target = the peer's name, matching session) or the `herdr machine add` command | 2026-11-05 |
| Peers, tunnels: `MC_PEERS` takes `name=ssh://<host>` (`parsePeers`, `SSH_TARGET` in `lib/tunnel.mjs`). `startTunnels` in `server.mjs` runs one `supervise` per such peer: a fixed `tunnelArgs` (`ssh -N … -L 127.0.0.1:<port>:127.0.0.1:4317 -- <host>`), restarted by `failureKind` (port taken: a new port; network: 1 s doubling to 60 s; anything sshd said: 60 s). It stops on exit and on SIGINT, SIGTERM and SIGHUP. The local port and ssh pid are kept in `data/peer-tunnels-<port>.json`, read at startup by `killOrphans` (Windows `Get-CimInstance Win32_Process`). `peerSource` gains `retarget`. `/api/peers` adds `tunnel`, and the header's peer chip links to the peer's page | 2026-11-05 |
| Inbox scan: `MC_SCAN`, `MC_SCAN_HOURS`, `MC_SCAN_MODEL`, `MC_SCAN_BUDGET` (`lib/config.mjs`). `lib/scan.mjs` runs `claude -p` (new CLI dependency, with the claude.ai Microsoft 365 connector) with fixed `scanArgs`, checks its reply (`checkScan`), finds filed transcripts on disk (`filingsIn`), and keeps state in `data/inbox-<port>.json`. `/api/inbox` and the `/api/inbox/scan`, `dismiss` and `ingest` actions are this machine's only (not in `FORWARDED`, never merged from peers). Scan costs join `usageFiles` (`scanUsageFiles`). The side panel's Inbox tab (`renderInbox`, `pollInbox` in `public/app.js`) replaces the Gmail placeholder. Windows: `taskkill /T /F` ends an overrunning scan | 2026-11-06 |
| Waiting on: `lib/waiting.mjs` (`cleanItem`, `toCheck`, `applyAnswers`, `waitingView`) and `data/waiting-<port>.json`; `/api/waiting` plus `/api/waiting/save`, `close` and `not-yet`, this machine's only. The scan adds `outlook_email_search` and `chat_message_search` to `SCAN_TOOLS`, a `waiting` list to its prompt and reply (`checkScan` takes `asked`), and `runScan` now resolves `{ state, answers }`. Panel `waiting` in `public/app.js` (`renderWaiting`, `pollWaiting`, polled every 60 s even when closed, for the overdue notice) | 2026-11-06 |
| Views: header tabs Dev, Groom and Exec (`VIEWS`, `VIEW_DEFAULTS`, `setBoardView`, `renderViewTabs` in `public/app.js`), each with its own layout in the browser (`mc.layout.<view>`; the old `mc.layout` is read as Dev's until Dev saves its own) and the last view in `mc.view`. The Inbox left the side panel's tabs for its own panel (`inbox`). Browser only: no server change | 2026-11-06 |
| Groom queue: `lib/groom.mjs` (`groomQueue`, `snoozeUntil`, `pruneGroom`, `ticketCommand`) and `data/groom-<port>.json`; `/api/groom` and `/api/groom/act` (key plus action, looked up again on the server; `ingestMeeting` now shared with `/api/inbox/ingest`), this machine's only. Sources: the Inbox, Waiting on, `reviewRequests` from the SCM summary, and Linear's assigned issues (Triage, or a description under 20 characters). Links are kept only on `github.com`, `linear.app` or `BITBUCKET_URL`'s host. Panel `groom` in `public/app.js` (`renderGroom`, `pollGroom`, polled every 30 s for Groom's tab count); Groom's default layout leads with it | 2026-11-06 |
| Exec summary: `lib/exec.mjs` (`spendCard`, `cycleCard`, `stalledCard`, `portfolioCard`, `groomCard`, `execCards`, weekly `snapshotIfDue` to `data/exec-<port>.jsonl`); `/api/exec` builds them from `usage()`, `metrics()` (both with peers), `allRuns()`, Linear, `inboxProjects()` (so `MC_EXCLUDE` applies) and the Groom queue. Panel `exec` in `public/app.js` (`renderExec`, `pollExec`, only while on the board); Exec's default layout leads with it. Test anything that opens it from a scratch copy, since it reads Usage (shared ledger) | 2026-11-06 |
| Knowledge index (`lib/knowledge.mjs`, `MC_KNOWLEDGE_FOLDERS`): each project's docs, comms, outputs and Claude memory store (the store whose folder is Claude Code's slug of the project's path, or of a folder inside it), document types only; the vault isn't read for now. `/api/knowledge` (`{ root, tree }`) replaces `/api/graph` and `/api/projmap`; `/api/file` reads only the index's text types (others answer 415). The Knowledge panel replaces the Project map, whose saved place it takes (`readLayout` in `public/app.js`) | 2026-11-08 |
| Asteroid belts: `MC_VAULT` is read again (Markdown pages, links not followed) and memory stores no project claims are no longer dropped (`lib/belts.mjs`; `belt` on project nodes and the root; `/api/file-info` adds `orbits`). A stray store is kept out when `MC_EXCLUDE` matches its folder's path, read back from the store's name (`strayExcluded`, `slugFolders`, `readings` in `lib/knowledge.mjs`: from `MC_ROOT` when under it, every folder on the way and above, following links, on Windows asking for 8.3 short names directly, and left out when it can't be read back; a README or CLAUDE.md `MC_EXCLUDE` matches isn't read for a project's description). The knowledge match: `MC_KNOWLEDGE_MATCH` (`lib/config.mjs`), `lib/belt-match.mjs` runs `claude -p` with no tools, no MCP servers and `--setting-sources ""`, caches answers in `data/knowledge-match-<port>.json`, and its runs join `usageFiles` (`scanUsageFiles` takes a prefix) | 2026-11-08 |
| Reading any knowledge item: the index takes PNG, JPEG, GIF and WebP images (not SVG). `/api/file` serves every index type as its own content type, as bytes, with `nosniff` and `no-store`, HTML under `Content-Security-Policy: sandbox allow-scripts` and every other type under `sandbox`, Office files as attachments (no more 415). `/api/file-info` gives a file's name, size, time, item, project, group and versions. `/view?id=` (`public/view.html`, `showFile` in `public/viewer.mjs`) shows one file in its own window. `/api/file/open` (Office files only, refused when headless, this machine only) runs `openFile` in `lib/open.mjs` (Windows `explorer.exe`). Rendered Markdown keeps only safe link and image schemes (`markdownSafety`, `safeUrl` in `public/view-lib.mjs`) | 2026-11-08 |
| Knowledge map centre: `MC_ROOT/CLAUDE.md` is read into the knowledge index (`tree.file` on the root, `lib/knowledge.mjs`), so `/api/file` serves it by id; a fixed file name under `MC_ROOT`, left out when `MC_EXCLUDE` matches its path as written or with forward slashes, or when it's a link (`lstat`) | 2026-11-08 |
| Every by-id read of a knowledge file (`/api/file`, `/api/file-info`, `/api/file/open`, so also `/view?id=`) checks the file again on each ask (`stillIndexed` in `lib/knowledge.mjs`, called from `indexFile` in `server.mjs`, and before `buildText` in `lib/search.mjs` reads a file's text): `MC_EXCLUDE` not matching it, still a plain file (`lstat`), and once links, junctions and 8.3 short names are resolved (`realpath`) at the same place below the nearest folder the index was read from, under where that folder really was at build time (`roots` from `buildIndex`: `MC_ROOT`, each category, each memory store's `memory` folder, `MC_VAULT`, so a link the index itself reads through stays readable; the walk follows no link below them, so any other difference is a swap). Hard links aren't caught. Its tests swap a folder for a junction (no privilege needed on Windows) and a file for a file link (skipped where the account may not make one) | 2026-11-09 |
| Programs started by the pollers (herdr, git) run from one worker thread: `execFile` in `lib/bin.mjs`, imported by `lib/herdr.mjs`, `herdr-update.mjs`, `attention.mjs`, `projects.mjs`, `runs.mjs`, `sessionprs.mjs`, `resume.mjs` and `server.mjs`. Starting a program holds up the thread that starts it while Windows creates the process (100–400 ms here under load), which stalled every route; options passed to it must be plain data. The Activity panel still sees each program through a stand-in on the `child_process` diagnostics channel. No new setting or dependency | 2026-11-09 |
| Docker and the peer ssh tunnel start from the same worker: `lib/docker.mjs` (its `execFile` and the long-lived `docker events`) and `lib/tunnel.mjs` (`ssh` and the `powershell` process lookup) import from `lib/bin.mjs`, which adds `spawn` for a program that runs on: output streams back as text, the pid arrives with the `spawn` event (the tunnel records it then), and `kill()` ends it straight from the server's thread once the pid is known, so it still works from a process `exit` handler (a server that exits in the moment between starting ssh and learning its pid leaves it running on Linux or macOS, unrecorded; Windows ends it with the server). The source guard in `test/bin.test.mjs` covers git, herdr, docker, ssh and powershell. An exit-time `taskkill` (`lib/scan.mjs`) stays on node's own, since a start posted to the worker never runs during exit. No new setting or dependency | 2026-11-09 |
| Close sessions… (Windows only): `lib/close.mjs` (`closable`, `sameProcess`, `closer`, reopen list in `data/closed-sessions-<port>.json`); `GET /api/close-sessions` and the `/api/close-sessions/start` and `now` actions, this machine's only (not in `FORWARDED`); `taskkill` and a `powershell` `Get-CimInstance` check started through `lib/bin.mjs`, and the source guard in `test/bin.test.mjs` now covers `taskkill` (allowing `lib/scan.mjs`'s exit-time one). New setting `MC_SESSIONS_DIR` (`lib/config.mjs`); `listSessions` also returns `entrypoint` and `procStart` | 2026-11-10 |
| Flow step detail: `/api/step-models` (`lib/stepmodel.mjs`, `mergeStepModels` in `lib/peers.mjs`) shows each step's model and effort from the sessions' transcripts (found through Usage's attribution, honouring `MC_EXCLUDE` like it) or, for a step not reached, the role's launch record or config; polled only while Flows is open (and read when it opens), the answer shared for 10 s. Planning ends at the worker's last plan-gate answer. A peer's tickets come from the peer's own `/api/step-models`, with the same 60 s timeout as its usage read (an older Cleon shows "—" with that reason). Reading Usage, it runs `scanUsage` while Flows is open, so CLAUDE.md lists it with the Usage readers. No new environment variable, outside request or Windows-only piece. | 2026-11-11 |
| Fonts are served from the repo, not Google Fonts: `public/fonts.css` (`@font-face`) points at latin woff2 files in `public/vendor/fonts/` (Inter 400/500/600/700, Saira 500/600/700, JetBrains Mono 400/500/600/700, Orbitron 500/700; licences in `public/vendor/fonts/LICENSES/`, all SIL OFL), linked from `index.html` and `view.html`, and `server.mjs` serves `.woff2` as `font/woff2`. The page no longer makes any outside request. A machine with no internet needs nothing more. No new environment variable or Windows-only piece | 2026-11-11 |
| Today view candidates: `GET /api/today/candidates` (`lib/today.mjs` pure, `lib/today-read.mjs` reads; this machine only, cached 60 s). Sends nothing anywhere and makes no Claude call. New reads: Linear `dueDate` (`lib/linear.mjs`); per project, file names and modified times in `communications/` and the first 8 KB of each file in `adrs/`, `adr/`, `decisions/`, `decision/` (only the status word "Proposed" is kept); `<TICKET>-plan.md` names in the orchestration plans dir (`runLocations().plans`); and one `git status --porcelain=v2 --branch` (with ahead/behind) per repo that already has uncommitted changes, at most 4 at once, never on a clean repo. Every path goes through `excludesFolder`/`excludesPath` (`MC_EXCLUDE`). The orchestration plugin's plan files are named `<TICKET>-plan.md` and its run folders `<runs>/<EPIC>/<TICKET>`; a tool that names them otherwise breaks the "plan with no run" rule. No new environment variable or Windows-only piece | 2026-11-12 |
| Today planner: `MC_TODAY`, `MC_TODAY_HOUR`, `MC_TODAY_DAY`, `MC_TODAY_READ`, `MC_TODAY_MODEL`, `MC_TODAY_BUDGET` (`lib/config.mjs`). `lib/today-plan.mjs` runs `claude -p` (the scan's CLI dependency and Microsoft 365 connector, calendar search only: `todayArgs` is `scanArgs` with `tools`), checks its reply (`checkPlan`), and keeps `data/today-<port>.json`; `lib/today-excerpts.mjs` reads the opt-in `CLAUDE.md` and `CHANGELOG.md` excerpts (new data source: two fixed file names per active project); `buildCandidates` drops PRs and Linear issues whose repository or project name `MC_EXCLUDE` matches (the PR shape's `repository.name` and `nameWithOwner`, the issue's `project.name`). `/api/today` and `/api/today/replan` are this machine's only. Run costs join `usageFiles` (`scanUsageFiles`, prefix `cleon-today`). Windows: `taskkill /T /F` ends an overrunning run | 2026-11-12 |
| Today view, the day timeline and focus mode (page side): nothing new to install or configure. `POST /api/today/put` and `/api/today/clear` (`lib/today-edit.mjs` pure; this machine only, not in `FORWARDED`) change the saved plan in the same `data/today-<port>.json` and are refused while a planner run is going; `/api/today/replan` needs `{discard:true}` once the plan holds your edits. The across/down choice is the browser's `localStorage` key `mc.todayAxis`. Focus mode holds the browser notices and the eye ping while a work box runs, and lets plan gates through: those are run tickets at step `plan-gate` (already read from the run files) and sessions whose open question is the plan gate, which `/api/attention` now flags as `gate` using the adapter's `gateHeader` (the test `lib/gate.mjs` uses), so a plugin variant with another header needs only its adapter. No new environment variable, path, CLI dependency or Windows-only piece. | 2026-11-12 |
| Project page file tree (routes): `GET /api/project/tree` and `/api/project/file` (`lib/project-tree.mjs`, `findProjectByKey` in `lib/projects.mjs`), this machine only (not in `FORWARDED` or `FORWARDED_READS`, so `?machine=` is ignored; under `/api/`, so `readAllowed` gates them). The page: `/project?key=<category>/<name>` (`public/project.html`, `project.mjs`), with the side panel's renderers moved to `public/project-panel.mjs` and the palette reader to `public/page-palette.mjs`; reached from the side panel's "Full view" link and a "<name> · full view" command-bar entry; it previews through `/api/file` (an indexed file) or `/api/project/file`, and offers VS Code on the project folder only, through the existing `/api/project/open` (Open in default app came later: see the "Project page renders, shows and opens files" row). A key must name a project `listProjects` would list; a path is checked per segment and its real path must equal where it is written under the category's real path (a link or junction anywhere below is refused); `MC_EXCLUDE` is tested on the path, every folder above it in the project, and its real path. The preview opens the file first and reads it only if the handle is still the file that was checked (same volume and file id), so a swap before the read is refused; hard links are not caught. One folder per request, first 2000 entries (`TREE_CAP`), no file read. Git marks come from one `git status --porcelain=v1 -z --ignored=traditional` per project (git already used; `core.fsmonitor=false`, `--no-optional-locks`, 5 s timeout, shared 10 s), only when the project has its own `.git`. Preview: allow-listed text types only, 512 KB at most, never `.env*`, `*.pem`, `*.key`, `*.pfx`, `*.p12`, `id_*`, `*.xlsx`, `*.xls` or `*.csv`; always `text/plain` with `sandbox` and `nosniff`. No new environment variable, CLI dependency or Windows-only piece | 2026-11-12 |
| Project page archive-readiness strip: `GET /api/project/readiness?key=<category>/<name>` (`lib/project-readiness.mjs`, `peek()` in `lib/shared.mjs`), this machine only (not in `FORWARDED` or `FORWARDED_READS`; the key is resolved by `resolveIn`, so an `MC_EXCLUDE`d or unlisted project is a 404; under `/api/`, so `readAllowed` gates it). The answer is booleans, counts and fixed labels, no path, no file text. New data sources, all read-only and local: a breadth-first walk of the project for the newest file time and any `.env*` name (`readdir` and `lstat` only, no file opened; skips `.git`, `node_modules`, `.venv`, `.claude/settings.json`, links and `MC_EXCLUDE` matches; 20 000 entries, depth 12, 2 s, then `partial`; shared 60 s); `~/.claude.json` (the only home file parsed: only each MCP server's `command` and `args`, top level and under `projects.*`, survive; a JSON reviver drops every `env` and `headers` key, a parse error is swallowed to "unknown", never shown; over 32 MB is skipped); `~/.claude/projects/<slug>/memory` (is it a folder); `MC_ROOT/CLAUDE.md`, `~/.claude/CLAUDE.md`, each `*.code-workspace` directly under `MC_ROOT` and the `MC_PROJECT_LIST` file (each read only if under 1 MB, not a link, not `MC_EXCLUDE`d, searched for the project's path, `<category>/<name>` or, for a name of 4+ letters that is no common word, the name as a whole token); two more git commands per repo (`git rev-list --count --branches --not --remotes` and `git remote`, same flags and 5 s timeout as the status). The status run now also passes `--branch`, and its `## ` header gives the upstream state (`parseBranchHeader`). Linear and pull requests are matched by repository name from what `/api/linear` and `/api/github` have already loaded (`cached().peek()`), so the strip makes no outside request; before they load it says so. A server launched by a bare command name (`npx foo`) can't be matched to a project: a known miss. New environment variable `MC_PROJECT_LIST` (`lib/config.mjs`). No new CLI dependency or Windows-only piece | 2026-11-12 |
| Project page renders, shows and opens files: `GET /api/project/raw` (PDF and PNG, JPEG, GIF, WebP only, 20 MB, `sandbox` and `nosniff`), `.html` drawn in a sandboxed frame under an offline CSP `<meta>` (`offlineFrameDoc`, `connect-src 'none'`), `.svg` as an `<img>`, `/project` served with `Content-Security-Policy: frame-src 'self'` (a rendered page can't navigate its frame away), and `POST /api/project/open-file` (`openProjectFile`: confined by `resolveIn`, never a code type (`runsCode`'s list, and an `open` command that is a script host), refused when headless, only a type with an app set). **Windows-only:** `hasDefaultApp` in `lib/open.mjs` asks `powershell` for shlwapi `AssocQueryString` (3 s limit, cached 5 min per extension); `explorer.exe` opens the file. Both routes this machine only. No new environment variable, CLI dependency or data source | 2026-11-12 |
| Orchestration sub-steps: the adapter contract gains `subSteps` and `deriveSubSteps` (both optional: an adapter without them still loads, and its tickets carry no `subSteps`); every ticket in `/api/runs` gains `subSteps` and `fileTimes` (one `stat` per artifact already listed in `files`, no file opened; a peer's tickets carry the peer's own `fileTimes`, and their `subSteps` are derived again by this machine's adapter), and the payload gains a `subSteps` list beside `stepFiles`. `docs/RUN-FORMAT.md` describes them. No new environment variable, CLI dependency, path or Windows-only piece | 2026-11-13 |
| Orchestration steps from transcripts: the adapter contract gains `verifyCommand`, `stepEventOf` and `seenSteps` (all optional); `/api/step-models` tickets gain `seen` (`{ <step n>: ms }`), and a peer without it leaves its pips as they are. New reliance on the repo config's `checks.verify_command` (read with the config Cleon already reads for the agent roles; when empty, a common test-runner command counts, which is the case for this repo's own runs) and on the plugin's review flow: the reviewer writes `attacks` into `FINDINGS.json` or runs the assert with `--require-attacks`, and pushes with `git push`. Commands are matched with heredoc bodies and quoted strings removed; a session that runs them some other way (inside `bash -c "..."`, say) leaves the step inferred. No new transcript line is parsed and no file opened. No new environment variable, CLI dependency, path or Windows-only piece | 2026-11-13 |
| Today view box editing: `POST /api/today/add`, `/api/today/move` and `/api/today/remove` (`addBox`, `moveBox`, `removeBox` in `lib/today-edit.mjs`, pure; this machine only, not in `FORWARDED`), next to put and clear and under the same guards (same-origin JSON, refused while a planner run is going or the view is off). The page sends minutes after midnight and an optional title you typed; the server checks the times (working hours, meetings, other boxes, 15 to 240 minutes, not already over, at most 40 boxes) and keeps the title, cleaned to plain text, in the same `data/today-<port>.json` (`title` on a box, and a `nextBox` counter so a box id is never reused). `minuteAt` and `deltaMinutes` in `public/today-layout.mjs` are pure. No new environment variable, path, CLI dependency or Windows-only piece | 2026-11-14 |
| Today view project focus: `POST /api/today/focus` (`setFocus` in `lib/today-edit.mjs`, `inFocus` in `lib/today.mjs`; this machine only, not in `FORWARDED`, same guards as the box routes: same-origin JSON, refused while a planner run is going or the view is off). The page sends project names; the server keeps only names the candidates carry (`available` in `GET /api/today/candidates`) or already chosen, and saves `focus: { projects }` in the same `data/today-<port>.json`. Names are compared with `norm()`: a Linear issue by its Linear project name, a PR by `repository.name` (already read by Today, so the adapter contract in `lib/github.mjs` does not change), an opportunity or excerpt by its project. Each saved work item now carries `project` (never sent to the planner). No new environment variable, path, CLI dependency or Windows-only piece | 2026-11-14 |
| Today view age limit and state list: the same `POST /api/today/focus` now takes `projects`, `age` and `states`, each optional, at least one required (`setLimits` in `lib/today-edit.mjs`, `hiddenBy` in `lib/today.mjs`, mirrored in `public/today-layout.mjs`). `age` is `null` or a whole number of days, 1 to 3650; `states` are Linear state names, kept only if the candidates carry them (`availableStates` in `GET /api/today/candidates`) or already chosen. Saved as `focus: { projects, age, states }` in the same `data/today-<port>.json` (an older file with only `projects` reads as no limit). A ready work item is cut by `updatedAt` (never a due one or a PR; no `updatedAt` is kept), an opportunity by `ageDays`; a listed state hides its issues by `state.name` (Linear issues only: a PR is never judged by state), already read from Linear, so the Linear query and the GitHub adapter contract do not change. Each saved plan also keeps the limits its run was cut with and how many each reason left out (`limits`, `hidden` on the plan), so the page can count them after a Replan and say when the limits have changed since. No new environment variable, path, CLI dependency or Windows-only piece | 2026-11-14 |
| Today view: Replan keeps locked boxes (`locked` on a box, busy times in `todayPrompt`, `checkPlan` drop reason, confirm only for cleared boxes) | 2026-11-14 |
| Today planner: built-in Read allowed only on its own Claude project folder (where Claude Code saves an oversized calendar result), cwd denied, folder deleted after every run (`removePlannerFiles`); reads `CLAUDE_CONFIG_DIR` when set. No new dependency or environment variable of Cleon's own | 2026-11-16 |
| Today planner: cwd is now `%TEMP%/cleon-today-<port>` (one Claude project folder per server); `CLAUDE_CONFIG_DIR` taken from the child's environment; folder also deleted on exit and at start (`removePlannerFilesSync`) | 2026-11-16 |
| Resources: every machine's block, this machine's included, is built by `machineBlock()` (`public/app.js`); no Ollama line when `ollama` is null, and `lib/resources.mjs` now returns null for an error answer from Ollama too. The "Ollama: not running" line and its `#res-ollama` render are gone. No new environment variable, path, CLI dependency or Windows-only piece | 2026-11-17 |
| Knowledge project detail: the path row shows and copies the Git Bash form (`/c/...`, `bashPath`/`bashArg` in `public/knowledge-panel.mjs`), which is Git Bash/MSYS-specific (Windows-only piece; a POSIX path passes through unchanged). No new environment variable, data source, path or CLI dependency | 2026-11-28 |
| Inbox scan and Today planner: `scanArgs` passes `--setting-sources ""` and `--settings` with `allowedMcpServers` holding only the Microsoft 365 connector's URL (new hardcoded URL in `lib/scan.mjs`); not `--strict-mcp-config`, which drops claude.ai connectors. No new environment variable or CLI dependency | 2026-11-29 |
| Inbox scan and Today planner: a reply of `{"error":"no-calendar"}` (asked for when the calendar tool is missing, e.g. the connector URL moved) fails the run (`NO_CALENDAR`, `lib/scan.mjs`) instead of reading as an empty calendar. No new environment variable, path or CLI dependency | 2026-11-29 |
| Fonts: four more latin faces (Inter 700, Saira 700, JetBrains Mono 500 and 700) from `@fontsource` 5.3.0, the release the other files came from (byte-identical there), so bold and `<b>`/`<th>` text draws with a real face; their licences are the OFL texts already in `LICENSES/`. `test/themes.test.mjs` fails if a theme asks for a (family, weight) with no `@font-face`. Nothing to install or configure | 2026-11-29 |
| Theme: the tab icon follows the saved theme (`public/icon-horizon.png` for Horizon, `public/icon-192.png` for Neon), chosen by the inline head script every page carries (`index.html`, `view.html`, `project.html`, kept identical by `test/themes.test.mjs`); `scripts/make-icon.py` (standard-library Python, `python -I scripts/make-icon.py`) writes both PNGs and the desktop `.ico`. The same script listens for the browser `storage` event, so a theme or motion switch in one window reaches the others without a reload (`cleon:theme-changed` redraws the palette). Nothing to install or configure | 2026-11-29 |
| The Resources panel's programs (`tasklist`, `typeperf`, `nvidia-smi`, `proc-stats.py`), GitHub's `gh`, VS Code and window raising (`raise-window.py`, Git Bash's `ps -W`) and Activity's own I/O reading (`proc-stats.py --io`) now start from the worker too: `lib/resources.mjs`, `lib/github.mjs`, `lib/vscode.mjs` and `lib/activity.mjs` import `execFile` from `lib/bin.mjs`. A second source guard in `test/bin.test.mjs` forbids `node:child_process` in those four modules, since their programs aren't literal names the first guard can catch. No new setting or dependency | 2026-11-30 |
| Step detail reads `agents.implementer.executor`: a step Codex ran shows "—" with a reason, not the runner's Claude model | 2026-11-30 |
| Inbox scan and Today planner: the run is spawned with `MCP_CONNECTION_NONBLOCKING=false` (`SCAN_ENV`, `lib/scan.mjs`) so Claude Code waits for the Microsoft 365 connector before the first turn; arguments unchanged. Check it on your Claude Code version with the tool-listing probe above | 2026-12-01 |
| Week strip: `lib/week.mjs` and `data/week-<port>.json` (outcomes per week, at most 5, Carry or Drop from last week); `/api/week` and `/api/week/{add,edit,tick,untick,remove,carry,drop,link}`, this machine's only (Today on, else the Today-off answer); `weekStrip` in `public/app.js` above the Today timeline | 2026-12-01 |
| Today planner: sends the week's open outcomes (text and project name, handles `k1`...) after the DATA line; `plannerInput` filters them by `MC_EXCLUDE` and the focus; plans gain `outcomes` and `outcome` boxes; each outcome in `data/week-<port>.json` gains `days` (`noteBoxes`, `lib/week.mjs`). No new environment variable, path or CLI dependency | 2026-12-01 |
| Week drift line: `weekDrift` (`lib/usage.mjs`) over the shared `usageFiles` read, served at `/api/week/drift` (Today on); `scanUsageFiles` records gain `cleon: true` so Cleon's own runs stay out of it; an outcome project matching no project folder or Usage project is reported as not measured. No new environment variable, path or CLI dependency | 2026-12-01 |
| Drift line: a project can be linked to a project folder (`links` in `data/week-<port>.json`, `POST /api/week/link`, `folders` in `/api/week/drift`); matching by name otherwise unchanged. No new file, environment variable or CLI dependency | 2026-12-01 |
| Project panel ▸ herdr: with no pane in the folder it adds a workspace with Claude to the `MC_HERDR_SESSION` session (default `default`) instead of a session per project, and raises a window showing it (a window Cleon opened, or one titled with the project or the session's focused workspace; never a VS Code window), else attaches one. New environment variable `MC_HERDR_SESSION`; `/api/project/open` now honours `MC_HEADLESS` for herdr | 2026-12-02 |
| Today box detail: a task's project with herdr / bash / VS Code buttons; `POST /api/week/link` also accepts a project of today's plan. No new route, file, environment variable or CLI dependency | 2026-12-14 |
| Today box holds 1 to 3 tasks: a saved box with 2 or 3 tasks carries `itemIds` (`itemId` is the first; a one-task box and every old file are unchanged), `POST /api/today/take` (`takeItem` in `lib/today-edit.mjs`, pure; this machine only, not in `FORWARDED`, same guards as the other box routes) sends one task back to Didn't fit, and the planner may pair orchestration-ready work (`refs`). No new environment variable, path, CLI dependency or Windows-only piece | 2026-12-14 |
| Say (`MC_SAY=1`): `POST /api/session/say` and `POST /api/session/interrupt` (`lib/say.mjs`; this machine only, not in `FORWARDED`) and `GET /api/say`; runs `herdr agent prompt <pane> <text>` and `herdr agent send-keys <pane> esc`; audit in `data/say-log-<port>.jsonl`; refuses text matching the orchestration plugin's merge-authorization matcher (`merge-auth.sh` `capture`), so it mirrors that regex; the Activity panel hides a prompt's text. New environment variable `MC_SAY`; no new CLI dependency or Windows-only piece | 2026-12-15 |
| Say: a line ending in a backslash is refused; `test/say.test.mjs` reads the installed plugin's `merge-auth.sh` under `~/.claude/plugins/cache` to catch a changed merge matcher (skipped when none is installed). No new route, environment variable or CLI dependency | 2026-12-15 |
| Say: an audit write that fails after herdr has sent answers sent, with a warning on the tile (`warning` in the reply), instead of a 500 that read as not sent. No new route, file or environment variable | 2026-12-15 |
| Question spool spike (`docs/SESSION-INPUT.md`): `hooks/cleon-spool.sh` + `.cjs` write metadata-only AskUserQuestion records to `MC_SPOOL_DIR` (default `~/.cleon/spool`); `listAttention` prefers them over the pane scrape when `MC_SPOOL=1` (off by default). New environment variables `MC_SPOOL`, `MC_SPOOL_DIR`; new path `~/.cleon/spool`; the hook needs bash and node; not installed anywhere | 2026-12-15 |
| Question spool: Cleon writes `MC_EXCLUDE` to `<spool>/.exclude` at start when `MC_SPOOL=1` (new file), and the hook records nothing without it or its own `MC_EXCLUDE`; `MC_SPOOL_DIR` must be absolute; the hook takes a backslash script path and no longer falls back to the session folder | 2026-12-15 |
| Say, the question spool and plan-gate Answer removed: Cleon no longer types into, directs or answers a session (see `docs/SESSION-INPUT.md`, "Decision (2026-12-16)"). `POST /api/gate/answer`, `/api/session/say`, `/api/session/interrupt`, `GET /api/say`, `lib/say.mjs`, `lib/spool.mjs`, `lib/gate.mjs` and `hooks/` are gone, and `/api/gate/answer` is no longer forwarded to a peer. `MC_SAY`, `MC_SPOOL` and `MC_SPOOL_DIR` are no longer read; a leftover `data/say-log-<port>.jsonl` or `~/.cleon/spool` can be deleted. The plan gate in Flows shows its question and options and jumps to the pane; `parseDialog` stays for it and for the "awaiting you" line. Merge approval is unchanged. No new environment variable, CLI dependency or Windows-only piece | 2026-12-16 |
| Knowledge map, side panel and project page show each project's MCP servers and plugins (read-only) through new route `/api/mcp` (`lib/mcp-inventory.mjs`, this machine only, not forwarded to peers): new reads of `~/.claude.json` (server names and `disabledMcpServers` / `enabledMcpjsonServers` / `disabledMcpjsonServers` / `enableAllProjectMcpServers` per project; `env` and `headers` dropped at parse), `<project>/.mcp.json`, `~/.claude/settings.json`, `<project>/.claude/settings.json` and `settings.local.json` (`enabledPlugins` and the same approval keys), `~/.claude/plugins/installed_plugins.json` and each plugin's install folder (skills, agents, commands and hooks counted by listing only; server names from its `.mcp.json` and `.claude-plugin/plugin.json` `mcpServers`, and that file's `defaultEnabled`). Names, source and on/off only reach the page. No new environment variable, CLI dependency or Windows-only piece | 2026-12-18 |
| The MCP and plugin rows now have switches: Cleon WRITES, for the first time, `~/.claude.json` (one project's `disabledMcpServers`) and `<project>/.claude/settings.local.json` (`enabledPlugins`, `enabledMcpjsonServers`, `disabledMcpjsonServers`; the folder and file are created when missing), through new route `POST /api/mcp/switch` (`lib/mcp-switch.mjs`, `lib/json-edit.mjs`; same-origin only, takes a project key from `/api/mcp`, never a path; atomic write that keeps every other byte and refuses if the file changed between the read and a re-check just before the rename; a write in the millisecond after that re-check is still overwritten; a file that is a link is refused). Cleon adds a new `settings.local.json` to no ignore file: it relies on a global git ignore line `**/.claude/settings.local.json` (the owner's machine has one in `~/.config/git/ignore`); on a machine without such a line the file shows up as untracked in the repo. A machine without Claude Code's config in the same places shows the switches disabled or refused. No new environment variable, CLI dependency or Windows-only piece | 2026-12-18 |
| A plugin no settings layer names now takes its default from its marketplace entry before its `plugin.json` (`lib/mcp-inventory.mjs`, read-only; the switch's remove-the-key rule follows through the same read): new reads of `~/.claude/plugins/known_marketplaces.json` (marketplace names and `installLocation` only; an absolute path or nothing) and of `<marketplace folder>/.claude-plugin/marketplace.json` (plugin names and boolean `defaultEnabled` only; the folder is the `installLocation`, else `~/.claude/plugins/marketplaces/<name>` when the name is a plain folder name). `MC_EXCLUDE` is honoured on both. Names and on/off only reach the page. No new environment variable, CLI dependency or Windows-only piece | 2026-12-18 |
| A claude.ai connector is listed in every project, on unless that project's `disabledMcpServers` names it (`lib/mcp-inventory.mjs`): new read of the `claudeAiMcpEverConnected` key of `~/.claude.json` (connector names Claude Code records once a connector has connected; strings starting `claude.ai `, at most 100 characters and not URL-like, only). It never shrinks and is not per account, so a connector removed on claude.ai, or recorded under another signed-in account, still shows; `ENABLE_CLAUDEAI_MCP_SERVERS=false` and managed `deniedMcpServers` / `allowedMcpServers` are not read either. A connector known only from a `disabledMcpServers` entry keeps its row after it is switched on only until Cleon restarts. No new environment variable, CLI dependency or Windows-only piece | 2026-12-18 |
| Switches that write `~/.claude.json` now take Claude Code's own lock on it, `~/.claude.json.lock` (an empty folder beside the file, made with mkdir and removed after the rename), from before the read to after the rename: they wait up to 5 s while Claude holds it, then refuse with 409 and write nothing (a lock older than 10 s is named as left behind). A lock is never broken (Claude Code clears stale ones, older than about 10 s, itself), and the switch removes the lock only if it is still the folder it made. A Claude save that has waited about 1.5 s on the lock goes ahead without it, so the size and time re-check stays, for that and for writers that do not lock. The file locked is the one Cleon writes, `~/.claude.json` under the home folder; with `CLAUDE_CONFIG_DIR` set, Claude Code uses the file in that folder instead, which Cleon neither reads nor writes. `settings.local.json` is not locked. This relies on Claude Code keeping that lock convention (seen in 2.1.353). New path only; no new environment variable, CLI dependency or Windows-only piece | 2026-12-18 |
| `~/.claude.json` is now also read for each project's `hasTrustDialogAccepted` (boolean only); in a folder whose own entry has not accepted the trust dialog (a trusted folder above it does not count), only `~/.claude/settings.json` approves a `.mcp.json` server, the project shows "Not trusted", and its `.mcp.json` switches are disabled and refused. No new environment variable, CLI dependency or Windows-only piece | 2026-12-18 |
| The MCP rows now follow managed policy (`applyPolicy` in `lib/mcp-inventory.mjs`; the switch route refuses what it decides or hides): new reads of `managed-settings.json`, `managed-settings.d/*.json` and `managed-mcp.json` in Claude Code's managed folder (`C:/Program Files/ClaudeCode`, `/Library/Application Support/ClaudeCode` or `/etc/claude-code`; new environment variable `MC_MANAGED_DIR` overrides it; nothing is read when a library caller gives no folder), keeping names and booleans only (allow/deny lists as server names plus a flag for any command or url entry, `allowManagedMcpServersOnly`, `allowAllClaudeAiMcps`, the `.mcp.json` approval keys, `enabledPlugins`, `managedMcpServers` names); `allowedMcpServers` / `deniedMcpServers` are now also read from `~/.claude/settings.json` and a project's `.claude/settings.json` and `.claude/settings.local.json`. A macOS MDM profile (plist), the Windows registry and server-managed (remote) settings are not read, so a machine managed only that way shows no policy. No new CLI dependency or Windows-only piece | 2026-12-18 |
| MCP inventory also reads each project's repository plugins: `<project>/.claude/skills/*/.claude-plugin/plugin.json` (manifest `name` and `defaultEnabled`, server names through that plugin's `.mcp.json` / `mcpServers`; names and booleans only, folders only, no step of a path may be a link, MC_EXCLUDE applies to each folder and file), and only in a trusted folder (Claude Code loads them nowhere else). Like Claude Code, it leaves out one named like a marketplace plugin installed for the folder (any scope, on or off) and all but the first folder (name order) naming one plugin. Their servers (`plugin:<plugin>:<server>`) follow the same approval as a `.mcp.json` server under that full name, and their switch writes the same `<project>/.claude/settings.local.json` approval keys. No new environment variable, CLI dependency or Windows-only piece. | 2026-12-18 |
| Today and `MC_EXCLUDE`: a box edit (put, clear, take, move, remove, add) keeps a task the page does not show (Clear or Remove on a box that also holds a hidden task take out only the shown ones; a box or item id that is all hidden is a 404); Replan no longer carries a locked box whose tasks are all hidden (its time is not sent as busy); a meeting subject naming an excluded project shows as "(subject hidden)"; and a category-level pattern is documented as not applying to Linear issues and PRs (names only: the candidate filter maps no name to a folder; the week strip's optional project links are not read by it). No new environment variable, path, CLI dependency or Windows-only piece | 2026-12-19 |
| New data source for the MCP tool card: Claude Code's session transcripts under `~/.claude/projects/**/*.jsonl` (`lib/mcp-tools.mjs`), read for their `deferred_tools_delta` records only (tool names `mcp__<server>__<tool>`, each tool's description cut to 200 characters, the record's time); no input schema, cwd or message text is kept. Read from where the last read stopped, the answer kept 30 s; a transcript MC_EXCLUDE matches is never opened, and a record from an excluded folder or with no folder (cwd) is skipped; within one transcript the records add and remove names, and across transcripts the newest wins. Names depend on Claude Code's server-name normalisation (anything but letters, digits, `_` and `-` becomes `_`; a claude.ai connector's runs of `_` collapse and its ends are trimmed). No new environment variable, CLI dependency or Windows-only piece | 2026-12-19 |
| claude.ai connector rows now come only from what `~/.claude.json` holds now: `claudeAiMcpEverConnected`, plus a project's `disabledMcpServers`. Cleon no longer keeps connector names in memory (`withRemembered` is gone). A connector known only from a `disabledMcpServers` entry loses its row as soon as it is switched on, not at the next restart. A connector that leaves `claudeAiMcpEverConnected` also leaves the page at the next read. No new read, path, environment variable, CLI dependency or Windows-only piece | 2026-12-20 |
