// Machine-specific settings, read from .env (gitignored; see .env.example). Loaded here rather than in
// server.mjs because ES imports run before the importing module's own code, so every lib module that
// reads a setting gets it from here. Defaults are generic; this machine's values live in .env.
import { join, sep } from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';

const ENV_FILE = fileURLToPath(new URL('../.env', import.meta.url));
try { process.loadEnvFile(ENV_FILE); } catch { /* no .env: defaults */ }
// Every name .env sets (tokens among them), which windows the project map opens mustn't inherit, even
// when the server's own environment already had it (say, started from a shell Cleon opened earlier).
export const ENV_FILE_KEYS = (() => { try { return Object.keys(parseEnv(readFileSync(ENV_FILE, 'utf8'))); } catch { return []; } })();

const env = k => process.env[k]?.trim() || null;
const list = v => v ? v.split(',').map(s => s.trim()).filter(Boolean) : null;

// Pure: a case-insensitive pattern from the setting; unset matches nothing.
export const excludePattern = src => src ? new RegExp(src, 'i') : /(?!)/;

// Repos live one level down, in category folders: <ROOT>/<category>/<repo>.
export const ROOT = env('MC_ROOT') ?? join(os.homedir(), 'dev');
// Unset: every folder under ROOT is a category.
export const CATEGORIES = list(env('MC_CATEGORIES'));
// Orchestration runs/plans when no plugin config names any (each repo's paths.runs_root is still read).
export const RUNS_DIR = env('MC_RUNS_DIR');
export const PLANS_DIR = env('MC_PLANS_DIR');
// What Cleon assumes about the orchestration tool's files (see docs/RUN-FORMAT.md); unset uses the
// orchestration plugin's, in lib/adapters/orchestration-plugin.mjs.
export const ORCH_ADAPTER = env('MC_ORCH_ADAPTER');
// Source control: "bitbucket" reads Bitbucket Server / Data Center's REST API (BITBUCKET_URL, plus a
// read-only BITBUCKET_TOKEN); unset uses GitHub through the gh CLI.
export const SCM = env('MC_SCM')?.toLowerCase() ?? 'github';
export const BITBUCKET_URL = env('BITBUCKET_URL');
export const BITBUCKET_TOKEN = env('BITBUCKET_TOKEN');
// Obsidian vault: its Markdown pages are belt items on the knowledge map, orbiting the projects they name or that link
// to them (lib/belts.mjs). Unset: no vault pages.
export const VAULT = env('MC_VAULT');
// The knowledge match (lib/belt-match.mjs): "1" sends belt items the free first pass leaves unmatched (vault pages and
// stray memory notes) to Haiku through a headless claude run with no tools. Off by default: it sends their text to
// Anthropic and spends money.
export const MATCH_ON = env('MC_KNOWLEDGE_MATCH') === '1';
// Knowledge map: the folders (any depth, any case) that hold each project's docs, comms and outputs, as
// `docs=docs,adrs,decisions;comms=communications,meetings,transcripts;outputs=output,outputs,reports` (the defaults).
// A group named here gets exactly that list; the others keep theirs. Parsed by lib/knowledge.mjs.
export const KNOWLEDGE_FOLDERS_SRC = env('MC_KNOWLEDGE_FOLDERS');
// Privacy: paths matching this never enter the knowledge map, file tiles, or session dialog reads.
export const EXCLUDE_SRC = env('MC_EXCLUDE');
export const EXCLUDE = excludePattern(EXCLUDE_SRC);
// Pure: whether a pattern keeps a file out: tested as written and with forward slashes, so a backslash path is
// matched by a pattern written with forward slashes.
export const excludesPath = (path, exclude = EXCLUDE) => exclude.test(path) || exclude.test(path.replace(/\\/g, '/'));
// Pure: whether a pattern keeps a folder out: as excludesPath, with and without a trailing separator, so one
// written for the paths inside it (`[\\/]name[\\/]`) keeps the folder itself out too.
export const excludesFolder = (dir, exclude = EXCLUDE) => excludesPath(dir, exclude) || excludesPath(`${dir}${sep}`, exclude);
// Knowledge panel's project buttons: the Git for Windows install, whose mintty opens "open in bash".
export const GIT_DIR = env('MC_GIT_DIR') ?? 'C:/Program Files/Git';
// Other machines' Cleons whose rows this one shows beside its own: `name=http://127.0.0.1:<port>`, comma-
// separated, each reached over loopback (an SSH local forward). Unset: this machine only. See lib/peers.mjs.
export const PEERS_SRC = env('MC_PEERS');
// "1" on a machine nobody sits at (a worker reached over RDP or a tunnel): never raise or attach windows,
// since they'd open on a desktop no one is looking at. herdr panes are still focused.
export const HEADLESS = env('MC_HEADLESS') === '1';
// The herdr session the project panel's ▸ herdr adds a project's workspace to (when no pane is in its folder).
export const HERDR_SESSION = env('MC_HERDR_SESSION') || 'default';
// The Inbox scan (lib/scan.mjs): "1" turns on a scheduled, read-only headless Claude run over this account's
// Microsoft 365 calendar, through the claude.ai Microsoft 365 connector. Off by default: it reads mail-side data
// and spends money. Hours are local, comma-separated; the budget caps each run (claude --max-budget-usd).
export const SCAN_ON = env('MC_SCAN') === '1';
export const SCAN_HOURS_SRC = env('MC_SCAN_HOURS');
export const SCAN_MODEL = env('MC_SCAN_MODEL') ?? 'haiku';
export const SCAN_BUDGET = Number(env('MC_SCAN_BUDGET') ?? 1);
// The question spool (lib/spool.mjs): "1" reads open question dialogs from files a Claude Code hook writes (hooks/cleon-spool.sh)
// instead of scraping the pane. Off by default: a spike prototype that needs the hook installed. MC_SPOOL_DIR: the folder.
export const SPOOL_ON = env('MC_SPOOL') === '1';
export const SPOOL_DIR = env('MC_SPOOL_DIR') ?? join(os.homedir(), '.cleon', 'spool');
// The Today view's planner (lib/today-plan.mjs): "1" turns on a once-a-day headless Claude run (and Replan) that reads
// today's calendar and returns time boxes. Off by default: it reads your calendar and sends work titles to Anthropic.
// MC_TODAY_HOUR: local hour of the morning run. MC_TODAY_DAY: working hours. MC_TODAY_READ: which project texts may be
// sent (claude-md, changelog); each is opt-in and unset sends none. MC_TODAY_BUDGET caps a run (--max-budget-usd).
export const TODAY_ON = env('MC_TODAY') === '1';
// Say (lib/say.mjs): "1" lets the session tile type one line into an idle Claude session in a herdr pane, or press Escape
// in a working one. Off by default: it puts your words in front of an agent that can act. Never for an MC_EXCLUDE session.
export const SAY_ON = env('MC_SAY') === '1';
export const TODAY_HOUR_SRC = env('MC_TODAY_HOUR');
export const TODAY_DAY_SRC = env('MC_TODAY_DAY');
export const TODAY_READ_SRC = env('MC_TODAY_READ');
export const TODAY_MODEL = env('MC_TODAY_MODEL') ?? 'sonnet';
export const TODAY_BUDGET_SRC = env('MC_TODAY_BUDGET');
// Claude Code's session files (one per running session). Unset: ~/.claude/sessions. Pointed at a throwaway folder
// by a test server, which then sees (and can close) only the stub sessions in it.
export const SESSIONS_DIR_SRC = env('MC_SESSIONS_DIR');
// A machine-local file (any text format) that lists the projects you keep elsewhere, such as a project registry: the project
// page's readiness strip says whether a project is named in it. Unset: the strip says nothing about it.
export const PROJECT_LIST = env('MC_PROJECT_LIST');
// Docker Desktop's disk file (WSL2 default location).
export const DOCKER_DISK = env('MC_DOCKER_DISK') ?? join(process.env.LOCALAPPDATA ?? '', 'Docker', 'wsl', 'disk', 'docker_data.vhdx');
