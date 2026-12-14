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

test('public/ script list is not empty', () => {
  assert.ok(files.includes('app.js'));
});

// package.json is "type": "module" and index.html loads app.js as a module, so --check
// parses every file as an ES module, as the browser does, without running it.
for (const name of files) {
  test(`public/${name} parses`, () => {
    const r = spawnSync(process.execPath, ['--check', publicDir + name], { encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
  });
}
