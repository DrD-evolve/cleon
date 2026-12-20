import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as K from '../public/knowledge-panel.mjs';
import { tidyTool, toolKind, toolGroups, toolCounts, mcpToolsHtml, mcpCardHtml, cardPlace, MCP_NOT_SEEN, kpMcpOf, bringsText, whereText, mcpApproveText, mcpSatWhyNot, mcpWhyNot, MCP_NOT_TRUSTED } from '../public/knowledge-panel.mjs';

// project-panel.mjs imports the page's absolute '/…' modules, so node can't load it: its markup is pinned by reading the source.
const panel = await readFile(new URL('../public/project-panel.mjs', import.meta.url), 'utf8');
const app = await readFile(new URL('../public/app.js', import.meta.url), 'utf8');

const all = { servers: [], plugins: [{ id: 'acme-p@mkt', name: 'acme-p', brings: { skills: 3, agents: 0, commands: 1, hooks: true } }],
  projects: { 'tools/acme-app': { servers: [{ id: 'global:acme', name: 'acme', source: 'global', state: 'on' }], plugins: [{ id: 'acme-p@mkt', on: true, setIn: 'user' }] } } };

test('kpMcpOf is undefined until the answer is in, empty for a project it does not list', () => {
  assert.equal(kpMcpOf(null, 'tools/acme-app'), undefined);
  assert.equal(kpMcpOf({ failed: true }, 'tools/acme-app'), null, 'a failed read is not still loading');
  assert.deepEqual(kpMcpOf(all, 'tools/acme-none'), { servers: [], plugins: [], recorded: false, trusted: true, brings: { 'acme-p@mkt': all.plugins[0].brings }, tools: {} });
  assert.equal(kpMcpOf({ ...all, projects: { 'tools/acme-app': { servers: [], plugins: [], recorded: true } } }, 'tools/acme-app').recorded, true);
  assert.equal(kpMcpOf(all, 'tools/acme-app').servers[0].name, 'acme');
});

test('bringsText leaves zeros out and says so when nothing was found', () => {
  assert.equal(bringsText(all.plugins[0].brings), '3 skills · 1 command · hooks');
  assert.equal(bringsText({ skills: 1, agents: 5, commands: 0, hooks: false }), '1 skill · 5 agents');
  assert.equal(bringsText(null), 'nothing found');
  assert.equal(bringsText({ skills: 0, agents: 0, commands: 0, hooks: false }), 'nothing found');
});

test('whereText says where a plugin is set', () => {
  assert.equal(whereText('user'), 'from your settings, all projects');
  assert.equal(whereText('project'), 'set for this project');
  assert.equal(whereText('local'), 'set for this project');
  assert.equal(whereText(null), 'not set anywhere: its default');
});

test('the panel escapes every name and the groups are not document sections; a click on an orbit diamond chooses the server, and the diamonds round the hub switch', () => {
  const html = panel.slice(panel.indexOf('export function kpMcpHtml'), panel.indexOf('// The related projects'));
  assert.ok(html.includes('esc(s.name)') && html.includes('esc(s.id)') && html.includes('esc(p.id)') && html.includes('esc(name)'));
  assert.ok(!/KP_SECTIONS\s*=\s*\[[^\]]*mcp/.test(panel));
  assert.match(app, /function kmClick\(h\) \{\r?\n  if \(!h\) return;\r?\n  if \(h\.type === 'mcp' && !h\.sat\) \{ if \(kp\.server === h\.id\) kpServerBack\(\); else kpServerSelect\(h\.id\); return; \}/);
  assert.match(app, /type: 'mcp', sat: true/, 'the diamonds round the hub are marked');
  assert.equal(app.match(/type: 'mcp'/g).length, 2, 'the orbit push and the satellite one: no other hit is an mcp hit');
});

test('every server and plugin row has a switch, with the note under the groups, and the page code sends the key, never a path', () => {
  const html = panel.slice(panel.indexOf('export function kpMcpHtml'), panel.indexOf('// The related projects'));
  assert.equal(html.match(/mcpSwitchHtml\(/g).length, 2, 'one for servers, one for plugins');
  assert.ok(panel.includes('role="switch"') && panel.includes('aria-checked=') && panel.includes('aria-label='));
  assert.ok(panel.includes('A switch changes this project only. Claude sessions started here from now on use it; running sessions keep what they loaded.'));
  assert.ok(html.includes('data-mcpg="note"'), 'the note is redrawn with the groups');
  assert.match(panel, /body: JSON\.stringify\(\{ project, kind, id, on \}\)/);
});

test('the group counts come from the number of servers and plugins, not the rows (which include topic headers)', () => {
  const html = panel.slice(panel.indexOf('export function kpMcpHtml'), panel.indexOf('// The related projects'));
  assert.ok(!html.includes('rows.length'));
  assert.ok(html.includes('if (mcp === null)') && html.indexOf('if (mcp === null)') < html.indexOf('if (!mcp)'), 'a failed read draws its own state');
  assert.ok(html.includes('${on}/${total}') && html.includes('list.length)') && html.includes("(mcp?.plugins ?? []).length)"));
});

// project-panel.mjs imports the page's absolute modules; a copy with those two pointed at files (and the palette stubbed) runs here.
async function loadPanel() {
  const { mkdtempSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { pathToFileURL } = await import('node:url');
  const src = panel.replace(/import \{ KM_SRC[^\n]*\n/, 'const KM_SRC = {}, KM_HOW = {}, PMAP_STATE = {}, pmapState = () => {};\n')
    .replace("'/knowledge-panel.mjs'", JSON.stringify(new URL('../public/knowledge-panel.mjs', import.meta.url).href));
  const file = join(mkdtempSync(join(tmpdir(), 'cleon-panel-')), 'panel.mjs');
  writeFileSync(file, src);
  return import(pathToFileURL(file).href);
}

test('a not-approved repo server says in words what approving does, naming the server and nothing else', async () => {
  const { kpMcpHtml } = await loadPanel();
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const draw = servers => kpMcpHtml({ esc, kp: { open: new Set(['mcp']) }, pal: {}, mcp: { servers, plugins: [], brings: {}, recorded: true } });
  const sentence = name => `Approving lets Claude start ${name} from this repo's .mcp.json when a session starts here.`;
  const pending = draw([{ id: 'mcpjson:acme_unasked', name: 'acme_unasked', source: 'mcpjson', approval: true, state: 'pending' }]);
  assert.ok(pending.includes(sentence('acme_unasked')));
  assert.ok(pending.includes('role="switch"'));
  assert.ok(!draw([{ id: 'mcpjson:acme_repo', name: 'acme_repo', source: 'mcpjson', state: 'on' }]).includes('Approving lets Claude'));
  assert.ok(draw([{ id: 'mcpjson:<b>x', name: '<b>x', source: 'mcpjson', state: 'pending' }]).includes(sentence('&lt;b&gt;x')), 'the name is escaped');
});

test('a diamond round the hub never approves a repo .mcp.json server: it says what approving does and points at the panel switch', () => {
  const sentence = "Approving lets Claude start acme_unasked from this repo's .mcp.json when a session starts here.";
  assert.equal(mcpApproveText('acme_unasked'), sentence);
  const why = mcpSatWhyNot({ name: 'acme_unasked', source: 'mcpjson', approval: true, state: 'pending' }, true);
  assert.ok(why.startsWith(sentence) && /side panel/.test(why));
  assert.equal(mcpSatWhyNot({ name: 'acme_repo', source: 'mcpjson', approval: true, state: 'on' }, true), '', 'an approved one switches off from the map');
  assert.equal(mcpSatWhyNot({ name: 'acme_repo', source: 'mcpjson', approval: true, state: 'off' }, true), '', 'one switched off here (already approved) goes back on');
  assert.match(mcpSatWhyNot({ name: 'acme', source: 'global', state: 'on' }, false), /no record of this folder/);
  assert.equal(mcpSatWhyNot({ name: 'acme', source: 'global', state: 'off' }, true), '');
  assert.match(app, /function kmSwitchSat\(h\) \{[\s\S]*?const why = mcpSatWhyNot\(row, inv\.recorded, inv\.trusted !== false\);\r?\n  if \(why\) \{ toast\(why/, 'the map asks the same helper before it switches');
  assert.ok(panel.includes('mcpApproveText(esc(s.name), s.source)'), 'the panel row says the same sentence');
});

test('kpMcpOf carries trusted (absent counts as trusted), and the not-trusted reason comes before the approve sentence', () => {
  const mk = trusted => ({ ...all, projects: { 'tools/acme-app': { servers: [], plugins: [], recorded: true, ...(trusted === undefined ? {} : { trusted }) } } });
  assert.deepEqual([undefined, true, false].map(t => kpMcpOf(mk(t), 'tools/acme-app').trusted), [true, true, false]);
  assert.match(MCP_NOT_TRUSTED, /^This folder is not trusted: Claude Code ignores this project's \.mcp\.json approvals here\./);
  const pending = { name: 'acme_repo', source: 'mcpjson', approval: true, state: 'pending' };
  assert.equal(mcpSatWhyNot(pending, true, false), MCP_NOT_TRUSTED);
  assert.equal(mcpSatWhyNot({ ...pending, state: 'on' }, true, false), MCP_NOT_TRUSTED);
  assert.match(mcpSatWhyNot(pending, true, true), /^Approving lets Claude start acme_repo/);
  assert.equal(mcpWhyNot('global', true, false), '', 'only a .mcp.json row depends on trust');
  assert.match(mcpWhyNot('global', false, false), /no record of this folder/);
});

test('a row set by policy has a disabled switch with the reason, and a row policy may block keeps its switch with a note', async () => {
  const { kpMcpHtml, kpServerHtml, MCP_SOURCES } = await loadPanel();
  const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  const servers = [{ id: 'managed:acme_corp', name: 'acme_corp', source: 'managed', state: 'on', policy: 'managed' }, { id: 'mcpjson:acme_no', name: 'acme_no', source: 'mcpjson', state: 'off', policy: 'forced' },
    { id: 'global:acme_cmd', name: 'acme_cmd', source: 'global', state: 'on', policy: 'unknown' }];
  const html = kpMcpHtml({ esc, kp: { open: new Set(['mcp', 'plugins']) }, pal: {}, mcp: { servers, plugins: [{ id: 'acme-p@mkt', on: false, setIn: 'managed', policy: true }], brings: {}, recorded: true } });
  const row = id => html.match(new RegExp(`<div class="kp-mcp" data-(?:server|plugin)="${id}".*?</div>`))[0];
  for (const id of ['managed:acme_corp', 'mcpjson:acme_no', 'acme-p@mkt']) assert.ok(/role="switch"[^>]* disabled/.test(row(id)) && row(id).includes(esc(K.MCP_POLICY)), id);
  assert.ok(!/ disabled/.test(row('global:acme_cmd')), 'an unknown one is not disabled');
  assert.ok(row('global:acme_cmd').includes(esc(K.MCP_POLICY_UNKNOWN)));
  assert.ok(html.includes('Set by policy</span>') && html.indexOf('Set by policy') < html.indexOf('All projects'), 'the group comes first');
  assert.equal(MCP_SOURCES[0][0], 'managed');
  const srv = kpServerHtml({ esc, pal: {} }, servers[0], { rows: [{ key: 'x/a', name: 'acme_corp', source: 'managed', state: 'on', policy: 'managed', recorded: true, trusted: true, n: 1 }], n: 1, on: 1 }, new Map());
  assert.ok(/role="switch"[^>]* disabled/.test(srv) && srv.includes(esc(K.MCP_POLICY)));
});

test('the reason for a policy row, in the helper the map click shares; mcpUsers carries policy; a plugin set in managed says so', () => {
  assert.equal(K.MCP_POLICY, "Set by policy: your organization's managed settings decide this.");
  assert.equal(K.mcpWhyNot('managed', true, true, 'managed'), K.MCP_POLICY);
  assert.equal(K.mcpWhyNot('mcpjson', true, true, 'forced'), K.MCP_POLICY);
  assert.equal(K.mcpWhyNot('global', true, true, 'unknown'), '');
  assert.equal(K.mcpSatWhyNot({ source: 'managed', state: 'on', name: 'acme_corp', policy: 'managed' }, true, true), K.MCP_POLICY);
  assert.equal(K.mcpPluginWhyNot('managed'), K.MCP_POLICY);
  assert.equal(K.mcpPluginWhyNot('user'), '');
  assert.equal(K.whereText('managed'), 'set by policy');
  const all = { projects: { 'tools/acme-app': { servers: [{ id: 'managed:acme_corp', name: 'acme_corp', source: 'managed', state: 'on', policy: 'managed' }] } } };
  assert.equal(K.mcpUsers(all, 'managed:acme_corp').rows[0].policy, 'managed');
  assert.match(app, /mcpSatWhyNot\(row, inv\.recorded, inv\.trusted !== false\)/, 'the map click passes the whole row, so its policy');
});

const esc = s => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const T = (...names) => ({ at: Date.parse('2026-12-03T10:00:00Z'), tools: names.map(n => (typeof n === 'string' ? { name: n } : n)) });

test('kpMcpOf carries the answer\'s tools by server id', () => {
  const tools = { 'global:acme': T('get_thing') };
  assert.deepEqual(kpMcpOf({ ...all, tools }, 'tools/acme-app').tools, tools);
});

test('tidyTool splits snake_case and camelCase and drops the server\'s own prefix', () => {
  assert.equal(tidyTool('addOrEditJiraIssueComment', 'claude.ai Atlassian'), 'add or edit jira issue comment');
  assert.equal(tidyTool('merge_pull_request', 'bitbucket'), 'merge pull request');
  assert.equal(tidyTool('executeRead', 'x'), 'execute read');
  assert.equal(tidyTool('jira_get_issue', 'acme-jira'), 'get issue');
  assert.equal(tidyTool('acme_get_issue', 'plugin:p:acme'), 'get issue');
  assert.equal(tidyTool('sf_query', 'salesforce'), 'query');
  assert.equal(tidyTool('get_issue', 'acme'), 'get issue', 'a verb is never dropped as a prefix');
  assert.equal(tidyTool('acme', 'acme'), 'acme', 'the only word stays');
});

test('toolKind: execute goes by its second word, else a change word anywhere, else a read word first', () => {
  const k = n => toolKind(tidyTool(n, 'acme'));
  assert.equal(k('addOrEditJiraIssueComment'), 'change');
  assert.equal(k('create_thing'), 'change');
  assert.equal(k('executeRead'), 'read');
  assert.equal(k('executeWrite'), 'change');
  assert.equal(k('executeDestructive'), 'change');
  assert.equal(k('get_thing'), 'read');
  assert.equal(k('search_docs'), 'read');
  assert.equal(k('run_query'), 'other');
  assert.equal(k('merge_pull_request'), 'change');
});

test('toolKind: a change word anywhere in the name makes it a change', () => {
  const k = n => toolKind(tidyTool(n, 'acme'));
  assert.equal(k('get_or_create_x'), 'change');
  assert.equal(k('search_and_replace'), 'change');
  for (const v of ['remove', 'send', 'post', 'publish', 'upload', 'set', 'replace']) assert.equal(k(`${v}_x`), 'change', v);
  assert.equal(k('run_query'), 'other');
  assert.equal(k('executeRead'), 'read');
  assert.equal(k('executeWrite'), 'change');
  assert.equal(k('get_x'), 'read');
});

test('toolGroups sorts into changes, reads and other, and toolCounts counts them', () => {
  const info = T('run_query', 'get_b', 'delete_x', 'get_a', { name: 'update_y', desc: 'Updates y' });
  const g = toolGroups(info, 'acme');
  assert.deepEqual(g.changes.map(t => t.tidy), ['delete x', 'update y']);
  assert.equal(g.changes[1].desc, 'Updates y');
  assert.deepEqual(g.reads.map(t => t.tidy), ['get a', 'get b']);
  assert.deepEqual(g.other.map(t => t.tidy), ['run query']);
  assert.deepEqual(toolCounts(info, 'acme'), { n: 5, changes: 2 });
  assert.equal(toolCounts(null, 'acme'), null);
});

test('the card lists Changes, Reads, then Other, escaped, with when it was seen', () => {
  const html = mcpCardHtml(esc, 'ac<me>', T('run_query', 'get_a', { name: 'create_<b>', desc: '<img src=x onerror=1> Makes it' }), 'acme');
  assert.ok(html.includes('ac&lt;me&gt;') && html.includes('3 tools \u00b7 1 change things'));
  assert.ok(html.indexOf('Changes things') < html.indexOf('Reads') && html.indexOf('Reads') < html.indexOf('Other'));
  assert.ok(html.includes("title=\"Judged from the tool's name\""));
  assert.ok(!html.includes('<img') && html.includes('&lt;img src=x onerror=1&gt;'));
  assert.ok(html.includes('Seen in a session on 2026-12-03'));
});

test('the card says when no session has loaded the server, and leaves empty groups out', () => {
  assert.ok(mcpCardHtml(esc, 'acme', null, 'acme').includes(MCP_NOT_SEEN));
  assert.equal(MCP_NOT_SEEN, 'Tools not seen yet: no session has loaded this server.');
  const only = mcpToolsHtml(esc, T('get_a'), 'acme');
  assert.ok(only.includes('Reads') && !only.includes('Changes things') && !only.includes('Other'));
});

test('cardPlace puts the card under the name, flips left at the right edge and stays in the window', () => {
  const a = { left: 100, right: 160, top: 50, bottom: 70 };
  assert.deepEqual(cardPlace(a, { w: 300, h: 200 }, { w: 1000, h: 800 }), { left: 100, top: 74, flip: false });
  assert.deepEqual(cardPlace({ left: 800, right: 900, top: 50, bottom: 70 }, { w: 300, h: 200 }, { w: 1000, h: 800 }), { left: 496, top: 74, flip: true });
  assert.equal(cardPlace({ ...a, top: 700, bottom: 720 }, { w: 300, h: 200 }, { w: 1000, h: 800 }).top, 496, 'above the name, not over it');
  assert.equal(cardPlace({ ...a, top: 150, bottom: 170 }, { w: 300, h: 200 }, { w: 1000, h: 300 }).top, 96, 'fits neither way: kept inside the window');
  assert.equal(cardPlace({ left: 10, right: 20, top: 0, bottom: 10 }, { w: 300, h: 200 }, { w: 200, h: 800 }).left, 4);
});

test('the panel draws N \u00b7 M beside a server name, a focusable name, and the page toggles the list inline', async () => {
  assert.match(panel, /class="mcp-nm" data-tools="\$\{esc\(s\.id\)\}"/);
  assert.match(panel, /mcpCountHtml\(/);
  assert.match(panel, /export const mcpCountHtml = /);
  assert.match(panel, /class="mcp-n"/);
  const card = await readFile(new URL('../public/mcp-card.mjs', import.meta.url), 'utf8');
  assert.match(card, /export function attachMcpCard/);
  assert.match(card, /'Escape'/);
  assert.match(card, /export const mcpCardOpen = /);
  assert.match(card, /addEventListener\('scroll', e => \{ if \(anchor && !card\.contains\(e\.target\)\) place\(anchor\); \}/, 'a scroll (keyboard focus scrolling the name into view) moves the card rather than closing it');
  assert.match(app, /\|\| mcpCardOpen\(\)\) return;/, "the panel's own Esc leaves the key to an open card");
  assert.match(card, /'focusout', e => \{ if \(nameOf\(e\) && !card\.contains\(e\.relatedTarget\)/, 'focus moving into the card keeps it open');
  assert.match(card, /aria-describedby/);
  const proj = await readFile(new URL('../public/project.mjs', import.meta.url), 'utf8');
  assert.match(proj, /attachMcpCard\(/);
  assert.match(proj, /mcp-inline/);
  assert.match(app, /attachMcpCard\(kpBody/);
});
