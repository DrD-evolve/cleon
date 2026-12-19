// Edits one value in a JSON text without rewriting the rest of it: the file is tokenised, the member or list item is found
// (the LAST of any duplicate keys, as JSON.parse and Claude Code read it), and only that span is spliced. Key order, number
// spellings (1.0, 1e3), duplicates, a leading BOM, CRLF and every byte outside the span stay as they were; an insert copies
// the object's own indent and newline. Every edit is checked before it is returned: the new text must parse to the old
// value with exactly the intended change, else EditError. Messages here are fixed text: a JSON.parse error quotes its input,
// which may hold secrets, so none is ever surfaced.
import { isDeepStrictEqual } from 'node:util';

export class EditError extends Error { constructor(msg) { super(msg); this.name = 'EditError'; } }
const fail = m => { throw new EditError(m); };
const WS = /[ \t\r\n]/;

// text → { kind, start, end, open, close, entries: [{ start, end, key?, kend?, value }] } for the root value.
function scan(text) {
  try {
    let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;
    const skip = () => { while (i < text.length && WS.test(text[i])) i++; };
    const str = () => { const s = i++; while (i < text.length && text[i] !== '"') i += text[i] === '\\' ? 2 : 1; if (i >= text.length) fail('unterminated string'); return [s, ++i]; };
    const value = () => {
      skip();
      const c = text[i], start = i;
      if (c === '{' || c === '[') {
        const obj = c === '{', end = obj ? '}' : ']', node = { kind: obj ? 'object' : 'array', start, open: i, entries: [] };
        i++; skip();
        if (text[i] === end) i++;
        else for (;;) {
          skip();
          const es = i;
          let key, kend;
          if (obj) { if (text[i] !== '"') fail('expected key'); const [a, b] = str(); key = JSON.parse(text.slice(a, b)); kend = b; skip(); if (text[i++] !== ':') fail('expected colon'); }
          const v = value();
          node.entries.push({ start: es, end: v.end, key, kend, value: v });
          skip();
          if (text[i] === ',') { i++; continue; }
          if (text[i++] === end) break;
          fail('expected comma or close');
        }
        node.close = i - 1; node.end = i;
        return node;
      }
      if (c === '"') { const [a, b] = str(); return { kind: 'string', start: a, end: b }; }
      while (i < text.length && !/[,\]}\s]/.test(text[i])) i++;
      if (i === start) fail('expected value');
      return { kind: 'scalar', start, end: i };
    };
    const root = value();
    skip();
    if (i !== text.length) fail('trailing text');
    return root;
  } catch (e) { throw e instanceof EditError ? e : new EditError('not valid JSON'); }
}

// The nodes along `path` that exist: [root, child, ...]; shorter than path.length + 1 where the path stops.
function walk(root, path) {
  const chain = [root];
  for (const k of path) {
    const n = chain.at(-1), e = n.kind === 'object' ? [...n.entries].reverse().find(x => x.key === k) : null;
    if (!e) break;
    chain.push(e.value);
  }
  return chain;
}

const lineIndent = (text, at) => /^[ \t]*/.exec(text.slice(text.lastIndexOf('\n', at - 1) + 1))[0];
const styleOf = (text, root) => {
  const first = root.kind === 'object' && root.entries[0];
  return { nl: text.includes('\r\n') ? '\r\n' : '\n', multi: text.includes('\n'), unit: /\n([ \t]+)\S/.exec(text)?.[1] ?? '  ',
    colon: first ? text.slice(first.kend, first.value.start) : ': ' };
};
// A JS value as JSON text, laid out the way the document is: `indent` is the indent of the line the value starts on.
function ser(v, indent, c) {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  const inner = indent + c.unit, arr = Array.isArray(v);
  const parts = arr ? v.map(x => ser(x, inner, c)) : Object.entries(v).map(([k, x]) => `${JSON.stringify(k)}${c.colon}${ser(x, inner, c)}`);
  if (!parts.length) return arr ? '[]' : '{}';
  const [o, e] = arr ? ['[', ']'] : ['{', '}'];
  return c.multi ? `${o}${c.nl}${inner}${parts.join(`,${c.nl}${inner}`)}${c.nl}${indent}${e}` : `${o}${parts.join(c.colon === ':' ? ',' : ', ')}${e}`;
}

// Adds an entry (`"key": value` for an object, the value for a list) at the end of a container.
function insertEntry(text, root, host, key, value) {
  const c = styleOf(text, root), es = host.entries, hostIndent = lineIndent(text, host.open);
  const ls = es.length ? text.lastIndexOf('\n', es[0].start - 1) : -1, own = ls > host.open && /^[ \t]*$/.test(text.slice(ls + 1, es[0].start)); // the first entry starts its own line
  const indent = own ? lineIndent(text, es[0].start) : hostIndent + c.unit;
  const body = (host.kind === 'object' ? `${JSON.stringify(key)}${c.colon}` : '') + ser(value, indent, c);
  if (es.length) {
    const last = es.at(-1), lead = text.slice(host.open + 1, es[0].start); // one entry: its own lead is the gap to copy, a tight one-liner gets the document's spacing
    const sep = es.length > 1 ? text.slice(es.at(-2).end, last.start) : `,${lead || (c.colon === ':' ? '' : ' ')}`;
    return text.slice(0, last.end) + sep + body + text.slice(last.end);
  }
  return text.slice(0, host.open + 1) + (c.multi ? `${c.nl}${hostIndent + c.unit}${body}${c.nl}${hostIndent}` : body) + text.slice(host.close);
}
// Removes entry `at` of a container with its comma (the only entry leaves the container empty: `{}` or `[]`).
function removeEntry(text, host, at) {
  const es = host.entries, e = es[at];
  if (es.length === 1) return text.slice(0, host.open + 1) + text.slice(host.close);
  return at < es.length - 1 ? text.slice(0, e.start) + text.slice(es[at + 1].start) : text.slice(0, es[at - 1].end) + text.slice(e.end);
}

const strip = t => (t.charCodeAt(0) === 0xfeff ? t.slice(1) : t);
const get = (o, path) => path.reduce((v, k) => (v && typeof v === 'object' ? v[k] : undefined), o);
const put = (o, path, v) => { let n = o; for (const k of path.slice(0, -1)) n = Object.hasOwn(n, k) && n[k] && typeof n[k] === 'object' ? n[k] : (n[k] = {}); n[path.at(-1)] = v; };
const del = (o, path) => { const n = get(o, path.slice(0, -1)); if (n && typeof n === 'object') delete n[path.at(-1)]; };
// Throws unless `after` parses to `before` with `change(value)` applied (and only that); returns `after`.
export function checkEdit(before, after, change) {
  let a, b;
  try { a = JSON.parse(strip(before)); b = JSON.parse(strip(after)); } catch { fail('not valid JSON'); }
  change(a);
  if (!isDeepStrictEqual(a, b)) fail('the edit would change something else');
  return after;
}

// The value at `path` (an array of keys), as JSON text, or undefined.
export function valueAt(text, path) {
  const chain = walk(scan(text), path);
  return chain.length === path.length + 1 ? text.slice(chain.at(-1).start, chain.at(-1).end) : undefined;
}
// Sets the member at `path` to a JS value: replaces it, or adds it (and any missing object above it).
export function setValue(text, path, value) {
  const root = scan(text), chain = walk(root, path);
  let out;
  if (chain.length === path.length + 1) {
    const n = chain.at(-1);
    out = text.slice(0, n.start) + ser(value, lineIndent(text, n.start), styleOf(text, root)) + text.slice(n.end);
  } else {
    const at = chain.length - 1;
    if (chain[at].kind !== 'object') fail('not an object');
    let v = value;
    for (let j = path.length - 1; j > at; j--) v = { [path[j]]: v };
    out = insertEntry(text, root, chain[at], path[at], v);
  }
  return checkEdit(text, out, o => put(o, path, value));
}
// Removes the member at `path` (every duplicate of it) with its comma; no such member leaves the text as it is.
export function removeMember(text, path) {
  let out = text;
  for (;;) {
    const root = scan(out), chain = walk(root, path.slice(0, -1));
    const host = chain.length === path.length ? chain.at(-1) : null, at = host?.kind === 'object' ? host.entries.findLastIndex(e => e.key === path.at(-1)) : -1;
    if (at < 0) break;
    out = removeEntry(out, host, at);
  }
  return out === text ? text : checkEdit(text, out, o => del(o, path));
}
const items = (text, node) => node.entries.map(e => (e.value.kind === 'string' ? JSON.parse(text.slice(e.value.start, e.value.end)) : undefined));
// Adds a string to the list at `path` (making the list if there is none); already there: unchanged.
export function addItem(text, path, item) {
  const root = scan(text), chain = walk(root, path), node = chain.length === path.length + 1 ? chain.at(-1) : null;
  if (!node) return setValue(text, path, [item]);
  if (node.kind !== 'array') fail('not a list');
  if (items(text, node).includes(item)) return text;
  return checkEdit(text, insertEntry(text, root, node, undefined, item), o => get(o, path).push(item));
}
// Removes a string from the list at `path`; the list itself goes when that empties it. Not there: unchanged.
export function removeItem(text, path, item) {
  const node = (c => (c.length === path.length + 1 ? c.at(-1) : null))(walk(scan(text), path));
  if (!node) return text;
  if (node.kind !== 'array') fail('not a list');
  const all = items(text, node);
  if (!all.includes(item)) return text;
  if (all.every(x => x === item)) return removeMember(text, path);
  let out = text;
  for (;;) {
    const n = walk(scan(out), path).at(-1), at = items(out, n).lastIndexOf(item);
    if (at < 0) break;
    out = removeEntry(out, n, at);
  }
  return checkEdit(text, out, o => { const l = get(o, path); l.splice(0, l.length, ...l.filter(x => x !== item)); });
}
