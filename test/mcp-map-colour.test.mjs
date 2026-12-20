import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { SOURCES } from '../lib/mcp-inventory.mjs';

const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('every MCP server source has a colour on the map, and it is a palette name', () => {
  const m = /KM_MCP_SRC\s*=\s*\{([^}]*)\}/.exec(app);
  assert.ok(m, 'KM_MCP_SRC is in public/app.js');
  const map = Object.fromEntries([...m[1].matchAll(/(\w+)\s*:\s*'([^']*)'/g)].map(x => [x[1], x[2]]));
  for (const s of SOURCES) {
    assert.ok(s in map, `${s} has a colour`);
    assert.match(map[s], /^(accent|working|cat\d)$/, `${s} colour is a palette name`);
  }
});
