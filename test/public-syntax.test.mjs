import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import vm from 'node:vm';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const publicDir = fileURLToPath(new URL('../public/', import.meta.url));
// Top-level only, so public/vendor/ is excluded by construction.
const files = readdirSync(publicDir, { withFileTypes: true })
  .filter((e) => e.isFile() && /\.m?js$/.test(e.name))
  .map((e) => e.name)
  .sort();

// The pages' entry scripts: one .js and two .mjs, so a listing that drops either extension fails.
test('public/ script list holds every page entry', () => {
  for (const entry of ['app.js', 'project.mjs', 'viewer.mjs']) assert.ok(files.includes(entry), entry);
});

// A script in a subfolder would not be parsed above, so none may exist outside vendor/.
test('public/ has no scripts in subfolders other than vendor/', () => {
  const nested = readdirSync(publicDir, { recursive: true })
    .map((p) => String(p).replaceAll('\\', '/'))
    .filter((p) => p.includes('/') && !p.startsWith('vendor/') && /\.m?js$/.test(p));
  assert.deepEqual(nested, []);
});

// package.json is "type": "module" and index.html loads app.js as a module, so --check
// parses every file as an ES module, as the browser does, without running it.
for (const name of files) {
  test(`public/${name} parses`, () => {
    const r = spawnSync(process.execPath, ['--check', publicDir + name], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });
}

// Inline <script> blocks in the pages are parsed too: a syntax error there blanks the whole page.
// Classic blocks compile as a sloppy Script (nothing runs); module blocks go through
// `node --check` as .mjs, so each is parsed in the mode the browser uses.
function checkClassic(src, filename, lineOffset = 0) {
  new vm.Script(src, { filename, lineOffset });
}

function checkModule(src, filename, line = 1) {
  const dir = mkdtempSync(join(tmpdir(), 'inline-module-'));
  try {
    const file = join(dir, 'block.mjs');
    // Pad with newlines so a reported error line is the line in the page.
    writeFileSync(file, '\n'.repeat(line - 1) + src);
    const r = spawnSync(process.execPath, ['--check', file], { encoding: 'utf8' });
    assert.equal(r.status, 0, `${filename}\n${r.stderr}`);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const pages = readdirSync(publicDir, { withFileTypes: true })
  .filter((e) => e.isFile() && /\.html$/.test(e.name))
  .map((e) => e.name)
  .sort();

// Exact counts keep the extraction from passing vacuously; a new page must be added here.
const expected = {
  'index.html': { classic: 1, module: 0 },
  'project.html': { classic: 1, module: 0 },
  'view.html': { classic: 1, module: 1 },
};

// Tag names are case-insensitive and an end tag may carry whitespace (`</script >`), as in the
// browser. Attribute names are anchored to whitespace so data-src= / data-type= do not count, and
// the type value is trimmed, as the browser trims it.
function extractBlocks(html) {
  const blocks = [];
  for (const m of html.matchAll(/<script(?=[\s/>])([^>]*)>([\s\S]*?)<\/script(?=[\s/>])[^>]*>/gi)) {
    const attrs = m[1];
    if (/(?:^|\s)src\s*=/i.test(attrs)) continue;
    const t = /(?:^|\s)type\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrs);
    const type = (t ? (t[1] ?? t[2] ?? t[3]) : '').trim().toLowerCase();
    const bodyStart = m.index + m[0].indexOf('>') + 1;
    const line = html.slice(0, bodyStart).split('\n').length;
    blocks.push({ type, kind: type === 'module' ? 'module' : 'classic', src: m[2], line });
  }
  return blocks;
}

const inlineBlocks = (name) => extractBlocks(readFileSync(publicDir + name, 'utf8'));

// The extraction must find every block the browser would run, or a new one goes unchecked.
test('inline extraction finds blocks the way the browser does', () => {
  const kinds = (html) => extractBlocks(html).map((b) => `${b.kind}:${b.src}`);
  assert.deepEqual(kinds('<SCRIPT>a</SCRIPT>'), ['classic:a']);
  assert.deepEqual(kinds('<script>a</script >\n<script>b</script>'), ['classic:a', 'classic:b']);
  assert.deepEqual(kinds('<script data-src="x">a</script>'), ['classic:a']);
  assert.deepEqual(kinds('<script data-type="module">a</script>'), ['classic:a']);
  assert.deepEqual(kinds('<script type=" Module ">a</script>'), ['module:a']);
  assert.deepEqual(kinds("<script defer type='module'>a</script>"), ['module:a']);
  assert.deepEqual(kinds('<script type=module>a</script>'), ['module:a']);
  assert.deepEqual(kinds('<script src="/x.js"></script><scripts>a</scripts>'), []);
});

test('public/ pages list holds every page', () => {
  for (const entry of ['index.html', 'project.html', 'view.html']) assert.ok(pages.includes(entry), entry);
});

for (const name of pages) {
  const blocks = inlineBlocks(name);

  test(`public/${name} inline script types and counts are as expected`, () => {
    assert.ok(expected[name], `${name} has no entry in the expected-count table`);
    // Any type other than module / classic JS is a failure, never a silent skip.
    for (const b of blocks) {
      assert.ok(['module', '', 'text/javascript'].includes(b.type), `unknown script type "${b.type}" at line ${b.line}`);
    }
    const count = (kind) => blocks.filter((b) => b.kind === kind).length;
    assert.deepEqual({ classic: count('classic'), module: count('module') }, expected[name]);
  });

  for (const b of blocks) {
    const label = b.kind === 'module' ? '<script type="module">' : '<script>';
    test(`public/${name} inline ${label} at line ${b.line} parses`, () => {
      if (b.kind === 'module') checkModule(b.src, `public/${name}`, b.line);
      else checkClassic(b.src, `public/${name}`, b.line - 1);
    });
  }
}

// The checkers must tell the two modes apart, or a green run proves nothing.
test('inline checkers distinguish classic from module mode', () => {
  assert.throws(() => checkClassic('await 1;', 'self'));
  assert.throws(() => checkClassic("import x from '/a.mjs';", 'self'));
  checkClassic('with ({}) {}', 'self');
  assert.throws(() => checkModule('with ({}) {}', 'self'));
  checkModule("import x from '/a.mjs';\nawait x;", 'self');
});
