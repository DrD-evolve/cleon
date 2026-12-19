import { test } from 'node:test';
import assert from 'node:assert/strict';
import { setValue, removeMember, addItem, removeItem, valueAt, checkEdit, EditError } from '../lib/json-edit.mjs';

test('the last of duplicate keys is the one read and the one changed', () => {
  const t = '{"a": ["x"], "b": 1, "a": ["y"]}';
  assert.equal(valueAt(t, ['a']), '["y"]');
  assert.equal(addItem(t, ['a'], 'z'), '{"a": ["x"], "b": 1, "a": ["y", "z"]}');
  assert.equal(setValue(t, ['a'], 5), '{"a": ["x"], "b": 1, "a": 5}');
  assert.equal(removeMember('{"a":1,"b":2,"a":3}', ['a']), '{"b":2}', 'every duplicate goes, or the earlier one would show through');
});

test('numbers, key order and the text outside the edit are kept byte for byte', () => {
  const t = '{\n  "n": 1.0,\n  "big": 1e3,\n  "neg": -0.50,\n  "o": {"k": 12345678901234567890},\n  "list": ["a"]\n}\n';
  const out = addItem(t, ['list'], 'b');
  assert.ok(out.includes('"n": 1.0,') && out.includes('"big": 1e3,') && out.includes('"neg": -0.50,') && out.includes('12345678901234567890'));
  assert.equal(out, '{\n  "n": 1.0,\n  "big": 1e3,\n  "neg": -0.50,\n  "o": {"k": 12345678901234567890},\n  "list": ["a", "b"]\n}\n');
  assert.equal(removeItem(out, ['list'], 'b'), t);
});

test('CRLF and a leading BOM survive, and an insert copies the indent and the newline', () => {
  const t = '\uFEFF{\r\n\t"a": 1,\r\n\t"o": {\r\n\t\t"x": true\r\n\t}\r\n}\r\n';
  const out = setValue(t, ['o', 'list'], ['p', 'q']);
  assert.ok(out.startsWith('\uFEFF{\r\n\t"a": 1,'));
  assert.ok(!/[^\r]\n/.test(out), 'no bare LF');
  assert.equal(out, '\uFEFF{\r\n\t"a": 1,\r\n\t"o": {\r\n\t\t"x": true,\r\n\t\t"list": [\r\n\t\t\t"p",\r\n\t\t\t"q"\r\n\t\t]\r\n\t}\r\n}\r\n');
  assert.equal(removeMember(out, ['o', 'list']), t);
});

test('insert into an empty, a one-line and a multi-line object', () => {
  assert.equal(setValue('{}', ['a'], 1), '{"a": 1}');
  assert.equal(setValue('{}\n', ['a'], 1), '{\n  "a": 1\n}\n');
  assert.equal(setValue('{ "a": 1 }', ['b'], 2), '{ "a": 1, "b": 2 }');
  assert.equal(setValue('{"a":1}', ['b'], 2), '{"a":1,"b":2}');
  assert.equal(setValue('{\n    "a": 1\n}', ['b'], { c: ['d'] }), '{\n    "a": 1,\n    "b": {\n        "c": [\n            "d"\n        ]\n    }\n}');
  assert.equal(setValue('{"a": {"x": {}}}', ['a', 'x', 'y', 'z'], 1), '{"a": {"x": {"y": {"z": 1}}}}');
  assert.equal(setValue('{\n  "a": {}\n}\n', ['a', 'b'], 1), '{\n  "a": {\n    "b": 1\n  }\n}\n');
});

test('remove the first, a middle and the last member, and the only one', () => {
  const t = '{\n  "a": 1,\n  "b": 2,\n  "c": 3\n}';
  assert.equal(removeMember(t, ['a']), '{\n  "b": 2,\n  "c": 3\n}');
  assert.equal(removeMember(t, ['b']), '{\n  "a": 1,\n  "c": 3\n}');
  assert.equal(removeMember(t, ['c']), '{\n  "a": 1,\n  "b": 2\n}');
  assert.equal(removeMember('{ "a": 1 }', ['a']), '{}');
  assert.equal(removeMember(t, ['nope']), t, 'no such member: unchanged');
  assert.equal(removeMember(t, ['a', 'deeper']), t);
});

test('adding then removing an item or member gives back the same bytes where the original lacked it', () => {
  for (const t of ['{"p": {"k": 1}}', '{\n  "p": {\n    "k": 1\n  }\n}\n', '{\r\n  "p": {\r\n    "k": 1,\r\n    "j": [\r\n      "x"\r\n    ]\r\n  }\r\n}\r\n', '{ "p": {} }']) {
    const on = addItem(t, ['p', 'off'], 'srv');
    assert.notEqual(on, t);
    assert.deepEqual(JSON.parse(on).p.off, ['srv']);
    assert.equal(removeItem(on, ['p', 'off'], 'srv'), t === '{ "p": {} }' ? '{ "p": {} }' : t);
  }
});

test('an item goes from a list of several and the list goes when it empties', () => {
  const t = '{"l": ["a", "b", "a", "c"]}';
  assert.equal(removeItem(t, ['l'], 'a'), '{"l": ["b", "c"]}');
  assert.equal(removeItem('{"l": ["a"], "m": 1}', ['l'], 'a'), '{"m": 1}');
  assert.equal(addItem('{"l": ["a"]}', ['l'], 'a'), '{"l": ["a"]}');
  assert.equal(removeItem(t, ['l'], 'zz'), t);
  assert.equal(removeItem(t, ['none'], 'a'), t);
});

test('strings with escapes and braces inside are read as strings', () => {
  const t = '{"k\\"ey": "a}b,\\"c", "l": ["]x", "\\\\"]}';
  const out = addItem(t, ['l'], 'n');
  assert.equal(out, '{"k\\"ey": "a}b,\\"c", "l": ["]x", "\\\\", "n"]}');
  assert.equal(valueAt(t, ['k"ey']), '"a}b,\\"c"');
});

test('a text that is not JSON, or a path through a non-object, is refused with a fixed message', () => {
  const secret = 'acme-secret-token-123';
  for (const bad of [`{"a": "${secret}"`, `{"a": ${secret}}`, `[${secret}]`, '']) {
    assert.throws(() => setValue(bad, ['x'], 1), e => e instanceof EditError && !e.message.includes(secret));
  }
  assert.throws(() => setValue('{"a": 1}', ['a', 'b'], 1), EditError);
  assert.throws(() => addItem('{"l": 1}', ['l'], 'x'), EditError);
});

test('checkEdit refuses a text that differs by more than the intended change', () => {
  assert.equal(checkEdit('{"a":1}', '{"a":1,"b":2}', o => { o.b = 2; }), '{"a":1,"b":2}');
  assert.throws(() => checkEdit('{"a":1}', '{"a":2,"b":2}', o => { o.b = 2; }), EditError);
  assert.throws(() => checkEdit('{"a":1}', '{"a":', () => {}), e => e instanceof EditError && e.message === 'not valid JSON');
});
