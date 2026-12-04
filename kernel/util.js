'use strict';
const crypto = require('crypto');

const uuid = () => crypto.randomUUID();
const sha256 = (s) => crypto.createHash('sha256').update(String(s)).digest('hex');
const now = () => new Date().toISOString();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Deterministic JSON: sorted keys at every depth. Used for payload hashes so an
// approval is bound to exactly one payload.
function canonical(v) {
  if (Array.isArray(v)) return '[' + v.map(canonical).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v).sort().map((k) => JSON.stringify(k) + ':' + canonical(v[k])).join(',') + '}';
  }
  return JSON.stringify(v === undefined ? null : v);
}

function pick(arr) { return arr[Math.floor(Math.random() * arr.length)]; }
function round(n, d = 4) { const f = 10 ** d; return Math.round(n * f) / f; }

// Pull the first JSON object out of a model reply (models sometimes wrap JSON in prose or fences).
function extractJson(text) {
  if (!text) return null;
  const t = String(text).replace(/```(?:json)?/gi, '');
  const start = t.indexOf('{');
  if (start < 0) return null;
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < t.length; i++) {
    const c = t[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { try { return JSON.parse(t.slice(start, i + 1)); } catch { return null; } } }
  }
  return null;
}

module.exports = { uuid, sha256, now, sleep, canonical, pick, round, extractJson };
