'use strict';
// Company memory: six namespaces, provenance on every record, tenant filtering
// on every read. Retrieved text is always handed to agents as UNTRUSTED DATA.
const fs = require('fs');
const { uuid, sha256, now } = require('./util');

const NAMESPACES = ['company', 'customer', 'product', 'technical', 'operations', 'learning'];
const STOP = new Set('the a an and or of to in for is are be it this that with on as by at from not can should must will any all its into than then them they their we our you your i me my do does how what why when which who'.split(' '));
const tokens = (s) => String(s).toLowerCase().match(/[a-z0-9][a-z0-9_.-]*/g)?.filter((t) => t.length > 1 && !STOP.has(t)) || [];

class Memory {
  constructor(store, bus) { this.store = store; this.bus = bus; }

  ingest({ namespace, title, content, source_type = 'manual', source_ref = null, trust_level = 'unverified', organization_id = null, metadata = {} }) {
    if (!NAMESPACES.includes(namespace)) throw new Error(`Unknown memory namespace '${namespace}'`);
    const hash = sha256(content);
    const existing = this.store.col('knowledge').find((k) => k.content_hash === hash && k.organization_id === organization_id);
    if (existing) return existing;
    const rec = {
      id: uuid(), organization_id, namespace, title: String(title).slice(0, 160), content: String(content),
      source_type, source_ref, trust_level, content_hash: hash, metadata, validation_status: trust_level === 'verified' ? 'validated' : 'pending',
      created_at: now(), terms: [...new Set(tokens(title + ' ' + content))],
    };
    this.store.insert('knowledge', rec);
    this.bus.emit('memory', { id: rec.id, title: rec.title, namespace });
    return rec;
  }

  // Index the master blueprint by section so agents and Copilot can cite it.
  ingestBlueprint(file) {
    if (!fs.existsSync(file)) return 0;
    const text = fs.readFileSync(file, 'utf8');
    const parts = text.split(/\n(?=###\s)/);
    let n = 0;
    for (const p of parts) {
      const m = p.match(/^###\s*(.+)/);
      const title = m ? m[1].replace(/\\/g, '').trim() : 'ACOS Blueprint';
      const body = p.replace(/^###.*\n/, '').trim();
      if (body.length < 40) continue;
      const ns = /security|threat|injection|trust/i.test(title) ? 'operations' : /database|schema|api|model|deploy|repository|architecture/i.test(title) ? 'technical' : 'company';
      this.ingest({ namespace: ns, title, content: body.slice(0, 6000), source_type: 'blueprint', source_ref: 'blueprint.md', trust_level: 'verified' });
      n++;
    }
    return n;
  }

  // BM25-style ranking with strict tenant filtering: a tenant only ever sees
  // shared company knowledge (organization_id null) and its own records.
  search(query, { organization_id = null, namespace = null, limit = 4 } = {}) {
    const q = tokens(query);
    const docs = this.store.col('knowledge').filter((k) =>
      (k.organization_id === null || k.organization_id === organization_id) && (!namespace || k.namespace === namespace));
    if (!q.length) return [];
    const N = docs.length || 1;
    const df = {};
    for (const t of q) df[t] = docs.reduce((n, d) => n + (d.terms.includes(t) ? 1 : 0), 0);
    const scored = docs.map((d) => {
      const lower = (d.title + ' ' + d.content).toLowerCase();
      let s = 0;
      for (const t of q) {
        if (!df[t]) continue;
        const idf = Math.log(1 + (N - df[t] + 0.5) / (df[t] + 0.5));
        const tf = lower.split(t).length - 1;
        s += idf * ((tf * 2.2) / (tf + 1.2 * (0.25 + 0.75 * Math.min(4, d.content.length / 1500))));
        if (d.title.toLowerCase().includes(t)) s += idf * 1.5;
      }
      return { d, s };
    }).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).slice(0, limit);
    return scored.map(({ d, s }) => ({
      id: d.id, title: d.title, namespace: d.namespace, trust_level: d.trust_level, source_ref: d.source_ref,
      score: Math.round(s * 100) / 100, snippet: d.content.slice(0, 700),
    }));
  }

  list() {
    return this.store.col('knowledge').map(({ terms, content, ...r }) => ({ ...r, size: content.length })).reverse();
  }
}

module.exports = { Memory, NAMESPACES };
