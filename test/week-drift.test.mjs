import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { blank, weekDrift } from '../lib/usage.mjs';
import { scanUsageFiles } from '../lib/scan.mjs';

// Tuesday 2026-12-01, noon local; its week starts Monday 2026-11-30.
const NOW = new Date(2026, 11, 1, 12).getTime(), WEEK = '2026-11-30', TODAY = '2026-12-01';
const projects = [{ name: 'ACME-alpha', path: '/w/ACME-alpha' }, { name: 'ACME-beta', path: '/w/ACME-beta' }];
const outcomes = [{ project: 'acme-ALPHA', done: null }, { project: null, done: null }];
const MODEL = 'claude-sonnet-5-5'; // $2 per million input tokens, so n million input tokens cost $2n
const rec = (cwd, millions, extra = {}, d = TODAY) => ({ ...blank(), cwd, days: { [d]: { [MODEL]: [millions * 1e6, 0, 0, 0, 0] } }, ...extra });
const drift = (files, extra = {}) => weekDrift(files, { projects, outcomes, week: WEEK, now: NOW, ...extra });
// Hand count: you in alpha 5M = $10, you in beta 2M = $4. Total $14. On outcomes 10/14 = 71%; other ACME-beta 4/14 = 29%.
const base = () => ({ 'f/a.jsonl': rec('/w/ACME-alpha', 5), 'f/b.jsonl': rec('/w/ACME-beta', 2) });
const LINE = '71% of your spend on week outcomes; largest other: ACME-beta 29%';

test('the drift line is the share of your own spend on outcome projects, and the largest other project', () => {
  const t = drift(base()).today;
  assert.equal(t.day, TODAY);
  assert.ok(Math.abs(t.you - 14) < 1e-9);
  assert.ok(Math.abs(t.share - 10 / 14) < 1e-9);
  assert.equal(t.other.project, 'ACME-beta');
  assert.ok(Math.abs(t.other.share - 4 / 14) < 1e-9);
  assert.equal(t.line, LINE);
});

test('an outcome whose project matches no session or folder is named as not measured and changes no figure', () => {
  const t = drift(base(), { outcomes: [...outcomes, { project: 'ACME-ghost', done: null }] });
  const want = drift(base()).today;
  assert.equal(t.today.share, want.share);
  assert.deepEqual(t.today.other, want.other);
  assert.equal(t.today.line, LINE + '; not measured: no sessions found for ACME-ghost');
  assert.deepEqual(t.unmeasured, ['ACME-ghost']);
});

test('with only unmeasured outcomes no day has a share or a percentage', () => {
  const d = drift(base(), { outcomes: [{ project: 'ACME-ghost', done: null }, { project: 'acme-GHOST', done: null }] });
  assert.deepEqual(d.unmeasured, ['ACME-ghost']);
  for (const x of d.days) {
    assert.equal(x.share, null);
    assert.equal(x.other, null);
    assert.equal(x.line, 'Not measured: no sessions found for ACME-ghost');
    assert.ok(!x.line.includes('%'));
  }
  assert.ok(Math.abs(d.today.you - 14) < 1e-9);
});

test('a project folder with no spend is measured, at 0%', () => {
  const p = [...projects, { name: 'ACME-gamma', path: '/w/ACME-gamma' }];
  const t = weekDrift(base(), { projects: p, outcomes: [{ project: 'ACME-gamma', done: null }], week: WEEK, now: NOW });
  assert.deepEqual(t.unmeasured, []);
  assert.equal(t.today.share, 0);
  assert.equal(t.today.line, '0% of your spend on week outcomes; largest other: ACME-alpha 71%');
});

test('implementer, reviewer and orchestrator sessions are left out', () => {
  const want = drift(base()).today;
  const files = { ...base(),
    'f/i.jsonl': rec('/w/ACME-alpha-wt-ACME-12', 50), 'f/i2.jsonl': rec('/w/ACME-beta-wt-ACME-13', 50),
    'f/r.jsonl': rec('/w/ACME-beta-wt-ACME-14', 50, { reviewer: true, workTicket: 'ACME-14' }),
    'f/o.jsonl': rec('/w/ACME-alpha', 50, { epic: 'ACME-9' }), 'f/o2.jsonl': rec('/w/ACME-beta', 50, { epic: 'ACME-9' }) };
  assert.deepEqual(drift(files).today, want);
});

test('no outcome with a project gives null', () => {
  assert.equal(drift(base(), { outcomes: [{ project: null, done: null }] }), null);
  assert.equal(drift(base(), { outcomes: [] }), null);
});

test('a day with no spend in your own sessions has no share and no percentage', () => {
  const t = drift({ 'f/o.jsonl': rec('/w/ACME-alpha', 50, { epic: 'ACME-9' }) }).today;
  assert.equal(t.share, null);
  assert.equal(t.other, null);
  assert.equal(t.line, 'No spend in your own sessions today');
  assert.ok(!t.line.includes('%'));
});

test('excluded spend counts in the total but is never named', () => {
  // $10 alpha + $4 beta + $20 excluded transcript (10M) + $16 in ACME-secret (8M) = $50: 10/50 = 20%, beta 4/50 = 8%.
  const files = { ...base(), 'f/x.jsonl': rec('/w/ACME-x', 10, { excluded: true }), 'f/s.jsonl': rec('/w/ACME-secret', 8) };
  const t = drift(files, { exclude: /acme-secret/i }).today;
  assert.ok(Math.abs(t.you - 50) < 1e-9);
  assert.equal(t.line, '20% of your spend on week outcomes; largest other: ACME-beta 8%');
  assert.equal(t.other.project, 'ACME-beta');
});

test('an outcome whose project MC_EXCLUDE names is left out and never named', () => {
  // The outcome was stored before MC_EXCLUDE named its project: its sessions are now excluded and its folder is not listed.
  const files = { ...base(), 'f/s.jsonl': rec('/w/ACME-secret', 8, { excluded: true }) };
  const d = drift(files, { outcomes: [...outcomes, { project: 'ACME-secret', done: null }], exclude: /acme-secret/i });
  assert.deepEqual(d.unmeasured, []);
  assert.ok(!JSON.stringify(d).toLowerCase().includes('secret'));
  assert.equal(d.today.line, '33% of your spend on week outcomes; largest other: ACME-beta 13%');
  assert.equal(drift(files, { outcomes: [{ project: 'ACME-secret', done: null }], exclude: /acme-secret/i }), null);
});

test('Cleon’s own runs change nothing, and scanUsageFiles marks them', () => {
  const want = drift(base()).today;
  const runs = [{ at: NOW, turns: 3, models: { [MODEL]: [100e6, 0, 0, 0, 0] } }];
  const own = scanUsageFiles(runs, '/w/ACME-alpha');
  for (const st of Object.values(own)) assert.equal(st.cleon, true);
  assert.equal(Object.keys(own).length, 1);
  assert.deepEqual(drift({ ...base(), ...own }).today, want);
});

test('it says so when peers are configured', () => {
  assert.equal(drift(base(), { peers: 1 }).note, "this machine's sessions only");
  assert.equal(drift(base(), { peers: 0 }).note, null);
});

test('the days run from Monday to today, each with its own figure', () => {
  // Monday: you in alpha 1M = $2 and in beta 1M = $2: 50%, other ACME-beta 50%. Tuesday as above; a later day is not listed.
  const files = { ...base(), 'f/m.jsonl': rec('/w/ACME-alpha', 1, {}, WEEK),
    'f/m2.jsonl': rec('/w/ACME-beta', 1, {}, WEEK), 'f/future.jsonl': rec('/w/ACME-beta', 9, {}, '2026-12-02') };
  const d = drift(files);
  assert.deepEqual(d.days.map(x => x.day), [WEEK, TODAY]);
  assert.equal(d.days[0].line, '50% of your spend on week outcomes; largest other: ACME-beta 50%');
  assert.equal(d.days[1].line, LINE);
  assert.equal(drift({}).days[0].line, 'No spend in your own sessions that day');
});

test('the route reads the shared usage read and the week file, and nothing scans the transcripts a second time', async () => {
  const src = await readFile(new URL('../server.mjs', import.meta.url), 'utf8');
  assert.equal(src.split('scanUsage(').length - 1, 1);
  const line = src.split('\n').find(l => l.includes("'/api/week/drift'"));
  assert.ok(line.includes('usageFiles()') && line.includes('weekView(') && !line.includes('plan.outcomes'));
});

// Linked project: 'ACME Alpha Project' has no folder by that name, so it is unmeasured until linked to ACME-alpha (hand count above: 10/14).
const linked = [{ project: 'ACME Alpha Project', done: null }];
const LINKS = { 'ACME Alpha Project': 'ACME-alpha' };

test('a project linked to a folder is measured against it: the same share and line as a name match', () => {
  const d = drift(base(), { outcomes: linked, links: LINKS });
  assert.ok(Math.abs(d.today.share - 10 / 14) < 1e-9);
  assert.equal(d.today.line, LINE);
  assert.deepEqual(d.unmeasured, []);
});

test('without the link the same outcome is unmeasured by its project name', () => {
  const d = drift(base(), { outcomes: linked });
  assert.deepEqual(d.unmeasured, ['ACME Alpha Project']);
  assert.equal(d.today.share, null);
  assert.equal(d.today.line, 'Not measured: no sessions found for ACME Alpha Project');
});

test('a link to an excluded folder is ignored: the line never names the folder and the outcome reads as not measured', () => {
  const d = drift(base(), { outcomes: linked, links: LINKS, exclude: /acme-alpha/i });
  assert.deepEqual(d.unmeasured, ['ACME Alpha Project']);
  assert.ok(!JSON.stringify(d).toLowerCase().includes('acme-alpha'));
  assert.equal(d.today.share, null);
});
