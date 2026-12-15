import { test } from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { findPane, sessionName, openInHerdr, startInHerdr, openInVscode, openInBash, cleanEnv, openFile, hasDefaultApp, commandProgram, APP_TIMEOUT_MS, APP_CACHE_MS } from '../lib/open.mjs';

const project = { name: 'Acme Web', path: String.raw`C:\dev\Development\Acme Web` };
// Git Bash's taskbar identity, as git-bash.exe gives its own mintty.
const taskbar = ['-o', 'AppID=GitForWindows.Bash', '-o', 'AppName=Git Bash', '-o', 'AppLaunchCmd=G:/Git/git-bash.exe', '--store-taskbar-properties'];
const snap = {
  online: true, sessions: ['main', 'acme-web'],
  agents: [{ session: 'acme-web', pane_id: 'w1:p2' }],
  workspaces: [{ session: 'main', workspace_id: 'w1', label: 'scratch' }, { session: 'acme-web', workspace_id: 'w1', label: 'Acme Web' }],
  panes: [
    { session: 'main', workspace_id: 'w1', tab_id: 'w1:t1', pane_id: 'w1:p1', cwd: 'C:\\dev\\Development\\Acme Web\\src\\' },
    { session: 'acme-web', workspace_id: 'w1', tab_id: 'w1:t2', pane_id: 'w1:p2', cwd: 'C:/dev/Development/Acme Web/' },
    { session: 'main', workspace_id: 'w2', tab_id: 'w2:t1', pane_id: 'w2:p1', cwd: 'C:\\dev\\Development\\Acme Web-other' },
  ],
};

test('findPane prefers a pane in the folder itself, then one in a subfolder, never a sibling with the same prefix', () => {
  assert.equal(findPane(project, snap).pane_id, 'w1:p2');
  assert.equal(findPane(project, { ...snap, panes: snap.panes.slice(0, 1) }).pane_id, 'w1:p1');
  assert.equal(findPane({ name: 'Acme W', path: String.raw`C:\dev\Development\Acme W` }, snap), null);
  assert.equal(findPane(project, { online: false }), null);
});

test('sessionName lowercases the folder name and dashes anything else', () => {
  assert.equal(sessionName('Acme Web'), 'acme-web');
  assert.equal(sessionName('orchestration-plugin'), 'orchestration-plugin');
  assert.equal(sessionName('Café & Co.'), 'caf-co');
  assert.equal(sessionName('!!!'), 'project');
});

const slash = s => s.replace(/\\/g, '/');
// `windows`: classes of the Git Bash windows already open (one launched here appears once launched).
// `shown`: workspace labels that some other herdr window's title shows.
const deps = (calls, s = snap, { windows = [], shown = [], serverUp = true } = {}) => ({
  snapshot: async () => s,
  raise: async sess => `window of ${sess}`,
  raiseClient: async label => (shown.includes(label) ? label : null),
  raiseClass: async prefix => ([...windows, ...calls.filter(c => c.exe).map(c => c.args[1])].some(w => w.startsWith(prefix)) ? prefix : null),
  serve: async (session, cwd) => { calls.push(`SERVE ${session} ${slash(cwd)}`); return { ok: true }; },
  gitDir: 'G:/Git', id: 7,
  wait: async () => {},
  launch: async (exe, args, env) => { calls.push({ exe: slash(exe), args: args.map(slash), env }); return { ok: true }; },
  run: async args => {
    calls.push(args.join(' '));
    if (args.includes('snapshot')) return serverUp ? { result: { snapshot: {} } } : { error: { message: 'no server' } };
    if (args.includes('create')) return { result: { root_pane: { pane_id: 'w3:p1' } } };
    return { result: { type: 'ok' } };
  },
});
const launches = calls => calls.filter(c => c.exe);
const strings = calls => calls.filter(c => typeof c === 'string');

test('openInHerdr focuses an agent pane directly and a shell pane by its tab, raising the window that shows it', async () => {
  let calls = [];
  const r = await openInHerdr(project, deps(calls, snap, { windows: ['cleon-herdr-acme-web-1'] }));
  assert.deepEqual(calls, ['--session acme-web agent focus w1:p2']);
  assert.deepEqual(r, { ok: true, session: 'acme-web', raised: 'Acme Web' }, 'the Git Bash window opened earlier for this session');
  calls = [];
  const viaTitle = await openInHerdr(project, deps(calls, snap, { shown: ['Acme Web'] }));
  assert.equal(viaTitle.raised, 'Acme Web', 'another herdr window titled with the pane\'s workspace');
  calls = [];
  const shell = await openInHerdr(project, deps(calls, { ...snap, panes: snap.panes.slice(0, 1) }));
  assert.deepEqual(calls, ['--session main tab focus w1:t1']);
  assert.equal(shell.raised, 'window of main', 'nothing else shows "main", so the VS Code window hosting it is raised');
});

test('when no window shows the pane\'s session (its window was closed), openInHerdr attaches a Git Bash window', async () => {
  const calls = [];
  const d = deps(calls);
  d.raise = async () => null;
  const r = await openInHerdr(project, d);
  assert.equal(calls[0], '--session acme-web agent focus w1:p2');
  const [w] = launches(calls);
  assert.equal(w.exe, 'G:/Git/usr/bin/mintty.exe');
  assert.deepEqual(w.args, ['--class', 'cleon-herdr-acme-web-7', '--icon', 'G:/Git/mingw64/share/git/git-for-windows.ico', ...taskbar,
    '--dir', slash(project.path), '-o', 'ConPTY=true', '/usr/bin/bash', '--login', '-i', '-c', 'herdr session attach acme-web || true && exec bash --login -i']);
  assert.ok(!strings(calls).some(c => c.includes('pane run') || c.includes('create')), 'the session already has its Claude');
  assert.deepEqual(r, { ok: true, attached: true, session: 'acme-web', raised: 'Acme Web' });
});

const noOwn = calls => assert.ok(!strings(calls).concat(launches(calls).map(c => c.args.join(' '))).some(c => c.includes('--session acme-web') || c.includes('attach acme-web')), 'never a session of the project\'s own');
const bare = { ...snap, sessions: ['default'], workspaces: [{ session: 'default', workspace_id: 'w1', label: 'scratch', focused: true }], agents: [], panes: [] };
const create = `--session default workspace create --cwd ${project.path} --label Acme Web --focus`;

test('with no pane in the folder, the project becomes a workspace of the default session with Claude, and a window showing it is raised', async () => {
  for (const [windows, shown, raised] of [[['cleon-herdr-default-4'], [], 'Acme Web'], [[], ['Acme Web'], 'Acme Web'], [[], ['scratch'], 'Acme Web']]) {
    const calls = [];
    const r = await openInHerdr(project, deps(calls, bare, { windows, shown }));
    assert.deepEqual(strings(calls), [create, '--session default pane run w3:p1 claude']);
    assert.deepEqual(launches(calls), [], 'a window shows it, so none is attached');
    assert.deepEqual(r, { ok: true, attached: false, created: true, claude: true, session: 'default', raised });
    noOwn(calls);
  }
});

test('when only another session\'s window is open, the target is still default and one window is attached to it', async () => {
  const calls = [];
  const d = deps(calls, bare, { windows: ['cleon-herdr-acme-web-9'] });
  d.raise = async () => null;
  const r = await openInHerdr(project, d);
  assert.deepEqual(strings(calls), [create, '--session default pane run w3:p1 claude']);
  assert.equal(launches(calls).length, 1);
  const [w] = launches(calls);
  assert.ok(w.args.includes('cleon-herdr-default-7') && w.args.includes('herdr session attach default || true && exec bash --login -i'));
  assert.equal(r.session, 'default');
  assert.equal(r.attached, true);
  noOwn(calls);
});

test('a default session that isn\'t running is started headless first, then the workspace is created and a window attached', async () => {
  const calls = [];
  const d = deps(calls, { online: false, reason: 'no herdr session running' });
  d.raise = async () => null;
  const r = await openInHerdr(project, d);
  const run = '--session default pane run w3:p1 claude';
  assert.equal(calls[0], `SERVE default ${slash(project.path)}`);
  assert.equal(calls[1], '--session default api snapshot');
  assert.ok(calls.indexOf(create) < calls.indexOf(run) && calls.indexOf(run) < calls.indexOf(launches(calls)[0]), 'Claude starts before the window attaches');
  assert.equal(launches(calls).length, 1);
  assert.equal(r.created, true);
  assert.equal(r.session, 'default');
  noOwn(calls);
});

test('openInHerdr honours deps.session, and on a headless machine only creates the workspace', async () => {
  const calls = [];
  const r = await openInHerdr(project, { ...deps(calls, { ...bare, sessions: ['work'] }), session: 'work', headless: true });
  assert.deepEqual(strings(calls), ['--session work workspace create --cwd ' + project.path + ' --label Acme Web --focus', '--session work pane run w3:p1 claude']);
  assert.deepEqual(launches(calls), []);
  assert.equal(r.raised, null);
  assert.equal(r.session, 'work');
  noOwn(calls);
  const h = [];
  await openInHerdr(project, { ...deps(h, bare), headless: true });
  assert.deepEqual(strings(h), [create, '--session default pane run w3:p1 claude']);
  assert.deepEqual(launches(h), []);
});

test('a VS Code window that raise() would find does not stand in for a herdr window: one is still attached to default', async () => {
  const calls = [];
  const d = deps(calls, bare);
  let asked = 0;
  d.raise = async () => { asked++; return 'a VS Code window'; };
  const r = await openInHerdr(project, d);
  assert.equal(asked, 0);
  assert.equal(launches(calls).length, 1);
  assert.equal(r.session, 'default');
  assert.equal(r.attached, true);
  noOwn(calls);
});

test('startInHerdr takes a session name and a window finder', async () => {
  const calls = [];
  const seen = [];
  const r = await startInHerdr(project, { command: 'claude x', session: 'work' }, { ...deps(calls, { ...bare, sessions: ['work'] }), show: async (n, l) => { seen.push([n, l]); return 'w'; } });
  assert.deepEqual(seen, [['work', 'Acme Web']]);
  assert.deepEqual(r, { ok: true, attached: false, ran: true, session: 'work', space: 'Acme Web', raised: 'Acme Web' });
  assert.ok(strings(calls).every(c => c.startsWith('--session work')));
});

test('startInHerdr runs its command in a new labelled workspace, and raises a window already showing the session instead of attaching another', async () => {
  const calls = [];
  const cmd = 'claude --permission-mode auto "/orchestration:orchestrate-work ACME-588"';
  const r = await startInHerdr(project, { command: cmd, label: 'ACME-588 orchestrator' }, deps(calls, snap, { windows: ['cleon-herdr-acme-web-3'] }));
  assert.deepEqual(strings(calls), [`--session acme-web workspace create --cwd ${project.path} --label ACME-588 orchestrator --focus`,
    `--session acme-web pane run w3:p1 ${cmd}`]);
  assert.deepEqual(launches(calls), []);
  assert.deepEqual(r, { ok: true, attached: false, ran: true, session: 'acme-web', space: 'ACME-588 orchestrator', raised: 'Acme Web' });
  const fresh = [];
  const t = await startInHerdr(project, { command: cmd }, deps(fresh, { online: false }));
  assert.equal(launches(fresh).length, 1, 'no window shows the session, so one is attached');
  assert.equal(t.attached, true);
});

test('startInHerdr on a headless machine (MC_HEADLESS) starts the command and never raises or attaches a window', async () => {
  const calls = [];
  const d = deps(calls, { online: false });
  let raised = 0;
  d.raiseClass = async () => { raised++; return 'a window'; };
  const r = await startInHerdr(project, { command: 'claude x' }, { ...d, headless: true });
  assert.ok(strings(calls).includes('--session acme-web pane run w3:p1 claude x'));
  assert.equal(raised, 0);
  assert.deepEqual(launches(calls), []);
  assert.deepEqual(r, { ok: true, attached: false, ran: true, session: 'acme-web', space: 'Acme Web', raised: null, headless: true });
});

test('startInHerdr puts the command in a new tab of a live workspace whose id and label both match, else in its own workspace', async () => {
  // The session as herdr restored it: the epic's workspace is back under its old id.
  const live = { workspaces: [{ workspace_id: 'wM', label: 'ACME-588' }, { workspace_id: 'w5', label: 'scratch' }] };
  const withLive = calls => ({ ...deps(calls), run: async args => {
    calls.push(args.join(' '));
    if (args.includes('snapshot')) return { result: { snapshot: live } };
    if (args.includes('create')) return { result: { root_pane: { pane_id: args.includes('tab') ? 'wM:p4' : 'w6:p1' } } };
    return { result: { type: 'ok' } };
  } });
  const how = id => ({ command: 'claude x', label: 'ACME-588 orchestrator', tab: { workspace: { id, label: 'ACME-588' }, label: 'orchestrator' } });
  const calls = [];
  const r = await startInHerdr(project, how('wM'), withLive(calls));
  assert.deepEqual(strings(calls), ['--session acme-web api snapshot',
    `--session acme-web tab create --workspace wM --cwd ${project.path} --label orchestrator --focus`, '--session acme-web pane run wM:p4 claude x']);
  assert.equal(r.space, 'ACME-588');
  const other = [];
  const o = await startInHerdr(project, how('w5'), withLive(other));
  assert.ok(strings(other).some(c => c.includes('workspace create') && c.includes('--label ACME-588 orchestrator')), 'w5 is now some other workspace');
  assert.equal(o.space, 'ACME-588 orchestrator');
});

test('openInHerdr reports a server that never comes up, and refuses a session name that isn\'t plain', async () => {
  const calls = [];
  const r = await openInHerdr(project, deps(calls, { online: false }, { serverUp: false }));
  assert.deepEqual(r, { ok: false, reason: 'herdr session default didn\'t start' });
  assert.deepEqual(launches(calls), []);
  const odd = { ...snap, panes: [{ ...snap.panes[1], session: 'x && rm -rf ~' }], agents: [] };
  const d = deps([], odd);
  d.raise = async () => null;
  assert.match((await openInHerdr(project, d)).reason, /isn't a plain name/);
});

test('openInVscode reports a missing code command, and raises the window once it appears', async () => {
  assert.equal((await openInVscode(project, async () => null, async () => null)).ok, false);
  let tries = 0;
  const r = await openInVscode(project, async name => (++tries === 3 ? name : null), async () => 'Code.exe', async () => {}, async () => ({ ok: true }));
  assert.deepEqual(r, { ok: true, raised: 'Acme Web' });
});

test('openInBash runs Claude in Git\'s terminal in the folder (MINGW64, Git icon), then raises the window by its own class', async () => {
  const calls = [];
  let tries = 0;
  const d = deps(calls);
  const r = await openInBash(project, 'G:/Git', { ...d, raiseClass: async cls => (++tries === 2 && cls === 'cleon-bash-acme-web-7' ? cls : null) });
  assert.equal(calls[0].exe, 'G:/Git/usr/bin/mintty.exe');
  assert.deepEqual(calls[0].args, ['--class', 'cleon-bash-acme-web-7', '--icon', 'G:/Git/mingw64/share/git/git-for-windows.ico', ...taskbar,
    '--dir', slash(project.path), '/usr/bin/bash', '--login', '-i', '-c', 'claude; exec bash --login -i']);
  assert.equal(calls[0].env.MSYSTEM, 'MINGW64');
  assert.equal(calls[0].env.CHERE_INVOKING, '1');
  assert.equal(calls[0].env.CLAUDECODE, undefined, 'a Claude session marker from the server never reaches the new window');
  assert.deepEqual(r, { ok: true, raised: 'Acme Web' });
});

test('cleanEnv drops the parent Claude session\'s markers but keeps user settings', () => {
  const env = cleanEnv({ PATH: 'p', CLAUDECODE: '1', CLAUDE_CODE_CHILD_SESSION: '1', CLAUDE_CODE_SESSION_ID: 's', CLAUDE_PID: '9',
    CODEX_COMPANION_SESSION_ID: 'c', CLAUDE_CONFIG_DIR: 'd', CLAUDE_CODE_GIT_BASH_PATH: 'g', ANTHROPIC_API_KEY: 'k' });
  assert.deepEqual(env, { PATH: 'p', CLAUDE_CONFIG_DIR: 'd', CLAUDE_CODE_GIT_BASH_PATH: 'g', ANTHROPIC_API_KEY: 'k' });
});

test('cleanEnv drops what Cleon\'s .env added, so its tokens never reach a window it opens', () => {
  assert.deepEqual(cleanEnv({ PATH: 'p', BITBUCKET_TOKEN: 't', LINEAR_API_KEY: 'l', MC_ROOT: 'r' }, ['BITBUCKET_TOKEN', 'LINEAR_API_KEY', 'MC_ROOT']),
    { PATH: 'p' });
});

// A stand-in for spawn: records the call, then reports the child started (or `fail`, as spawn's error event).
const fakeRun = (calls, fail) => (exe, args, opts) => {
  const child = new EventEmitter();
  child.unref = () => calls.push('unref');
  calls.push({ exe, args, opts });
  process.nextTick(() => (fail ? child.emit('error', fail) : child.emit('spawn')));
  return child;
};
const doc = String.raw`C:\dev\Acme Web\docs\Q3 plan & budget ^v2.docx`;

test('openFile on Windows runs explorer.exe with the path as one quoted verbatim argument: no cmd, so & and ^ are just characters', async () => {
  const calls = [];
  assert.deepEqual(await openFile(doc, { platform: 'win32', run: fakeRun(calls) }), { ok: true });
  const [{ exe, args, opts }] = calls;
  assert.equal(exe, 'explorer.exe');
  assert.deepEqual(args, [`"${doc}"`]);
  assert.deepEqual([opts.detached, opts.stdio, opts.windowsVerbatimArguments], [true, 'ignore', true]);
  assert.equal(calls[1], 'unref');
});

test('openFile runs open on macOS and xdg-open elsewhere, with the path as a plain argument', async () => {
  for (const [platform, exe] of [['darwin', 'open'], ['linux', 'xdg-open']]) {
    const calls = [];
    assert.deepEqual(await openFile('/home/acme/q3 plan.docx', { platform, run: fakeRun(calls) }), { ok: true });
    assert.deepEqual([calls[0].exe, calls[0].args, calls[0].opts.detached, calls[0].opts.windowsVerbatimArguments], [exe, ['/home/acme/q3 plan.docx'], true, undefined]);
  }
});

test('openFile reports a missing opener, and any other spawn error', async () => {
  assert.deepEqual(await openFile('/x.docx', { platform: 'linux', run: fakeRun([], Object.assign(new Error('spawn xdg-open ENOENT'), { code: 'ENOENT' })) }),
    { ok: false, reason: 'xdg-open not found' });
  assert.deepEqual(await openFile(doc, { platform: 'win32', run: fakeRun([], new Error('EACCES')) }), { ok: false, reason: 'EACCES' });
});

test('openFile passes on neither what .env set nor the parent Claude session\'s markers', async () => {
  const saved = { ...process.env };
  Object.assign(process.env, { ACME_ENV_TOKEN: 'secret', CLAUDECODE: '1' });
  try {
    const calls = [];
    await openFile(doc, { platform: 'win32', run: fakeRun(calls), drop: ['ACME_ENV_TOKEN'] });
    const { env } = calls[0].opts;
    assert.equal(env.ACME_ENV_TOKEN, undefined);
    assert.equal(env.CLAUDECODE, undefined);
    assert.equal(env.PATH ?? env.Path, process.env.PATH ?? process.env.Path);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in saved)) delete process.env[k];
    Object.assign(process.env, saved);
  }
});

// A stand-in for the PowerShell lookup: it answers `out` (never, when `out` is null) and records the call and a kill.
const fakeLookup = (calls, out) => (exe, args, opts) => {
  const child = new EventEmitter();
  child.stdout = new EventEmitter();
  child.kill = () => { calls.push('kill'); child.emit('close'); };
  calls.push({ exe, args, opts });
  if (out !== null) process.nextTick(() => { child.stdout.emit('data', out); child.emit('close'); });
  return child;
};
const lookup = (ext, calls, out, o = {}) => hasDefaultApp(ext, { platform: 'win32', cache: new Map(), run: fakeLookup(calls, out), ...o });

test('hasDefaultApp reads the lookup answer, and passes the extension in the environment, never in the script', async () => {
  const calls = [];
  assert.equal(await lookup('.DOCX', calls, '1\r\n'), true);
  const [{ exe, args, opts }] = calls;
  assert.equal(exe, 'powershell');
  assert.deepEqual(args.slice(0, 3), ['-NoProfile', '-NonInteractive', '-Command']);
  assert.equal(opts.env.CLEON_EXT, '.docx');
  assert.equal(opts.windowsHide, true);
  assert.ok(!args[3].includes('docx') && /^[\x20-\x7e\n]*$/.test(args[3]), 'the script names no extension and is plain ASCII');
  assert.equal(await lookup('.acmezz', [], '0\r\n'), false);
  assert.equal(await lookup('.acmezz', [], 'garbage'), null, 'an answer it cannot read is no answer');
});

test('hasDefaultApp never runs PowerShell for something that is not an extension, and answers true off Windows', async () => {
  for (const bad of ['', 'docx', '.', '.a b', '.a;b', '.$(x)', '.a"b', '..x', `.${'a'.repeat(21)}`, undefined, null, 5]) {
    const calls = [];
    assert.equal(await lookup(bad, calls, '1'), false, String(bad));
    assert.deepEqual(calls, [], String(bad));
  }
  const calls = [];
  for (const platform of ['darwin', 'linux']) assert.equal(await hasDefaultApp('.acmezz', { platform, run: fakeLookup(calls, '0') }), true);
  assert.deepEqual(calls, []);
});

test('hasDefaultApp keeps an answer per extension for 5 minutes: one run for two asks, a new one after, and a failed lookup is not kept', async () => {
  const cache = new Map(), calls = [];
  let t = 1_000_000;
  const ask = (ext, out = '1') => hasDefaultApp(ext, { platform: 'win32', cache, now: () => t, run: fakeLookup(calls, out) });
  assert.equal(await ask('.docx'), true);
  assert.equal(await ask('.DOCX', '0'), true, 'the second ask is answered from the first');
  assert.equal(calls.length, 1);
  assert.equal(await ask('.png', '0'), false);
  assert.equal(calls.length, 2, 'another extension is its own lookup');
  t += 4 * 60_000;
  await ask('.docx');
  assert.equal(calls.length, 2);
  t += 61_000;
  assert.equal(await ask('.docx', '0'), false, 'after 5 minutes it is asked again');
  assert.equal(calls.length, 3);
  assert.equal(await ask('.acmezz', 'nope'), null);
  assert.equal(await ask('.acmezz', '1'), true, 'a lookup that failed is asked again');
  assert.equal(calls.length, 5);
});

test('hasDefaultApp kills a lookup that takes over its limit and answers null, which is not kept', async () => {
  const calls = [], cache = new Map();
  const t0 = Date.now();
  assert.equal(await hasDefaultApp('.acmezz', { platform: 'win32', cache, run: fakeLookup(calls, null), timeoutMs: 30 }), null);
  assert.ok(Date.now() - t0 < 2000, 'it answered, rather than waiting on the lookup');
  assert.deepEqual(calls.map(c => (c === 'kill' ? c : 'run')), ['run', 'kill']);
  assert.equal(cache.size, 0);
  assert.equal(APP_TIMEOUT_MS, 3000);
  assert.equal(APP_CACHE_MS, 300_000);
});

test('hasDefaultApp answers code when the type opens in a script host, whatever its name, and true for an app', async () => {
  const B = String.fromCharCode(92);
  for (const cmd of [`"C:${B}Windows${B}System32${B}WScript.exe" "%1" %*`, `C:${B}Windows${B}System32${B}mshta.exe "%1"`, `"C:${B}Py${B}py.exe" "%L" %*`, '"bash.exe" "%1"'])
    assert.equal(await lookup('.txt', [], `1\r\n${cmd}\r\n`), 'code', cmd);
  assert.equal(await lookup('.docx', [], `1\r\n"C:${B}Office${B}WINWORD.EXE" /n "%1"\r\n`), true);
  assert.equal(await lookup('.png', [], '1\r\n'), true, 'a friendly name with no command (an AppX handler)');
  assert.deepEqual([commandProgram(`"C:${B}a b${B}WScript.EXE" "%1"`), commandProgram(`C:${B}x${B}rundll32.exe a,b %1`), commandProgram(''), commandProgram(undefined)],
    ['wscript', 'rundll32', '', '']);
});

test('hasDefaultApp runs one lookup for asks that arrive while it runs', async () => {
  const calls = [], cache = new Map();
  const run = (...a) => fakeLookup(calls, '1\r\n')(...a);
  const answers = await Promise.all([1, 2, 3].map(() => hasDefaultApp('.docx', { platform: 'win32', cache, run })));
  assert.deepEqual(answers, [true, true, true]);
  assert.equal(calls.length, 1);
});

test('hasDefaultApp answers null when PowerShell will not start', async () => {
  const run = () => { const c = new EventEmitter(); c.stdout = new EventEmitter(); c.kill = () => {}; process.nextTick(() => c.emit('error', new Error('ENOENT'))); return c; };
  assert.equal(await hasDefaultApp('.docx', { platform: 'win32', cache: new Map(), run }), null);
});

test('hasDefaultApp, on Windows, finds no app for a type nothing is set to open (the real lookup)', { skip: process.platform !== 'win32' && 'Windows only' }, async () => {
  assert.equal(await hasDefaultApp('.acme-none-zz', { cache: new Map(), timeoutMs: 10_000 }), false);
});
