const fs = require('fs'), os = require('os'), path = require('path');
// Caps: AskUserQuestion asks 1 to 4 questions of 2 to 4 options; anything past these bounds is not a dialog Cleon shows.
const cut = (v, n) => String(v ?? '').slice(0, n);
const list = (v, n) => (Array.isArray(v) ? v.slice(0, n) : []);
let tmp = null;
try {
  const p = JSON.parse(fs.readFileSync(0, 'utf8'));
  const id = String(p.session_id ?? '');
  if (!/^[A-Za-z0-9-]{1,100}$/.test(id)) process.exit(0);
  const dir = process.env.MC_SPOOL_DIR || path.join(os.homedir(), '.cleon', 'spool');
  // A relative folder would land inside whatever project the session has open.
  if (!path.isAbsolute(dir)) process.exit(0);
  const file = path.join(dir, id + '.json');
  const ev = p.hook_event_name, ask = p.tool_name === 'AskUserQuestion';
  const use = String(p.tool_use_id ?? '');
  // The answer's tombstone: PostToolUse and the background PreToolUse write can land in either order. PostToolUse leaves
  // .<tool_use_id>.done unless it removed the record itself; a write that finds it removes both.
  const done = /^[A-Za-z0-9_-]{1,100}$/.test(use) ? path.join(dir, '.' + use + '.done') : null;
  if (ev === 'PostToolUse' && ask) {
    if (done) try { fs.writeFileSync(done, ''); } catch {}
    try { fs.unlinkSync(file); if (done) fs.unlinkSync(done); } catch {}
    process.exit(0);
  }
  if (ev === 'UserPromptSubmit' || ev === 'Stop') {
    try { fs.unlinkSync(file); } catch {}
    process.exit(0);
  }
  if (ev !== 'PreToolUse' || !ask) process.exit(0);
  // Exclusion fails closed: a pattern from Cleon's file or from this environment must exist, even an empty one.
  const srcs = [process.env.MC_EXCLUDE];
  try { srcs.push(fs.readFileSync(path.join(dir, '.exclude'), 'utf8')); } catch {}
  if (srcs.every(s => s === undefined)) process.exit(0);
  const cwd = String(p.cwd ?? '');
  for (const src of srcs) {
    if (!src || !src.trim()) continue;
    const re = new RegExp(src.trim(), 'i');
    const hit = s => re.test(s) || re.test(s.replace(/\\/g, '/'));
    if (hit(cwd) || hit(cwd + path.sep)) process.exit(0);
  }
  const questions = list(p.tool_input && p.tool_input.questions, 4).map(q => ({
    header: cut(q.header, 200),
    question: cut(q.question, 4000),
    multiSelect: Boolean(q.multiSelect),
    options: list(q.options, 10).map(o => ({ label: cut(o.label, 200), description: cut(o.description, 1000) })),
  }));
  const rec = { event: 'PreToolUse', sessionId: id, tool: 'AskUserQuestion', at: Date.now(), questions };
  fs.mkdirSync(dir, { recursive: true });
  tmp = path.join(dir, '.' + id + '.' + process.pid + '.tmp');
  fs.writeFileSync(tmp, JSON.stringify(rec));
  fs.renameSync(tmp, file);
  tmp = null;
  if (done && fs.existsSync(done)) { fs.unlinkSync(file); fs.unlinkSync(done); }
} catch {
  if (tmp) try { fs.unlinkSync(tmp); } catch {}
}
