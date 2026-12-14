import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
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
