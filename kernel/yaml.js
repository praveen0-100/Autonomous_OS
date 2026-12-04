'use strict';
// Minimal YAML reader for ACOS manifests and policies (maps, lists, scalars,
// folded/literal blocks, flow lists). Zero dependencies by design.

function stripComment(s) {
  let inS = false, inD = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === "'" && !inD) inS = !inS;
    else if (c === '"' && !inS) inD = !inD;
    else if (c === '#' && !inS && !inD && (i === 0 || /\s/.test(s[i - 1]))) return s.slice(0, i);
  }
  return s;
}

function parseScalar(raw) {
  const s = raw.trim();
  if (s === '' || s === '~' || s === 'null') return null;
  if (s.startsWith('"') && s.endsWith('"')) return JSON.parse(s);
  if (s.startsWith("'") && s.endsWith("'")) return s.slice(1, -1).replace(/''/g, "'");
  if (s === 'true') return true;
  if (s === 'false') return false;
  if (/^-?\d+(\.\d+)?$/.test(s)) return Number(s);
  if (s === '[]') return [];
  if (s === '{}') return {};
  if (s.startsWith('[') && s.endsWith(']')) {
    return s.slice(1, -1).split(',').map((x) => parseScalar(x)).filter((x) => x !== null);
  }
  return s;
}

function parse(text) {
  const lines = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const content = stripComment(raw).trimEnd();
    if (!content.trim()) { lines.push({ blank: true, raw }); continue; }
    lines.push({ indent: content.search(/\S/), content: content.trim(), raw });
  }
  let i = 0;
  const skipBlank = () => { while (i < lines.length && lines[i].blank) i++; };
  const isItem = (l) => l.content === '-' || l.content.startsWith('- ');

  function parseBlock() {
    skipBlank();
    if (i >= lines.length) return null;
    return isItem(lines[i]) ? parseList(lines[i].indent) : parseMap(lines[i].indent);
  }

  function parseMap(indent) {
    const obj = {};
    for (;;) {
      skipBlank();
      if (i >= lines.length) break;
      const l = lines[i];
      if (l.indent !== indent || isItem(l)) break;
      const m = l.content.match(/^("[^"]*"|'[^']*'|[^:]+?):(?:\s+(.*))?$/);
      if (!m) throw new Error(`YAML parse error near: ${l.content}`);
      const key = String(parseScalar(m[1]));
      const rest = (m[2] || '').trim();
      i++;
      if (rest === '') {
        skipBlank();
        const n = lines[i];
        if (n && (n.indent > indent || (n.indent === indent && isItem(n)))) obj[key] = parseBlock();
        else obj[key] = null;
      } else if (/^[>|][+-]?$/.test(rest)) {
        const parts = [];
        while (i < lines.length && (lines[i].blank || lines[i].indent > indent)) {
          parts.push(lines[i].blank ? '' : lines[i].raw.trim());
          i++;
        }
        while (parts.length && parts[parts.length - 1] === '') parts.pop();
        obj[key] = rest.startsWith('>') ? parts.join(' ').replace(/\s+/g, ' ').trim() : parts.join('\n');
      } else {
        obj[key] = parseScalar(rest);
      }
    }
    return obj;
  }

  function parseList(indent) {
    const arr = [];
    for (;;) {
      skipBlank();
      if (i >= lines.length) break;
      const l = lines[i];
      if (l.indent !== indent || !isItem(l)) break;
      const item = l.content.slice(1).trim();
      if (item === '') { i++; arr.push(parseBlock()); }
      else if (/^[A-Za-z0-9_.\-"']+:(\s|$)/.test(item)) {
        lines[i] = { indent: indent + 2, content: item, raw: item };
        arr.push(parseMap(indent + 2));
      } else { arr.push(parseScalar(item)); i++; }
    }
    return arr;
  }

  return parseBlock();
}

module.exports = { parse };
