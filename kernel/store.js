'use strict';
// Durable state store. One JSON document on disk, written atomically
// (temp file + rename) and debounced. With file = null it is in-memory only,
// which the acceptance tests use to get an isolated kernel.
const fs = require('fs');
const path = require('path');

const CAPS = { audit: 3000, tool_executions: 2000, agent_runs: 600, workflow_events: 4000, notifications: 200, chat: 200 };

class Store {
  constructor(file) {
    this.file = file;
    this.data = {};
    this.fresh = true;
    this._timer = null;
    if (file && fs.existsSync(file)) {
      try { this.data = JSON.parse(fs.readFileSync(file, 'utf8')); this.fresh = false; }
      catch (e) {
        const bad = file + '.corrupt-' + Date.now();
        fs.renameSync(file, bad);
        console.warn(`[store] state file unreadable, moved to ${bad}; starting fresh`);
      }
    }
  }

  col(name) { if (!Array.isArray(this.data[name])) this.data[name] = []; return this.data[name]; }
  obj(name) { if (!this.data[name] || typeof this.data[name] !== 'object') this.data[name] = {}; return this.data[name]; }
  find(name, id) { return this.col(name).find((r) => r.id === id); }

  insert(name, row) {
    const c = this.col(name);
    c.push(row);
    const cap = CAPS[name];
    if (cap && c.length > cap) c.splice(0, c.length - cap);
    this.save();
    return row;
  }

  save() {
    if (!this.file) return;
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this.flush(), 250);
  }

  flush() {
    if (!this.file) return;
    clearTimeout(this._timer);
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.data));
    fs.renameSync(tmp, this.file);
  }
}

module.exports = { Store };
