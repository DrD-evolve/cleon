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
