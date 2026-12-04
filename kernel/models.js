'use strict';
// Model Gateway (blueprint section 8). Provider-independent routing with privacy
// classes. Local providers first; cloud is opt-in; the built-in engine keeps the
// OS working fully offline and is always labelled as such (no silent downgrade).
const { uuid, now, round } = require('./util');

async function readLines(res, onLine) {
  const reader = res.body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let i;
    while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (line) onLine(line); }
  }
  if (buf.trim()) onLine(buf.trim());
}

class OllamaProvider {
  constructor(cfg) { this.cfg = cfg; this.id = 'ollama'; this.label = 'Ollama (local)'; this.privacy = ['standard', 'confidential']; this.models = []; this.healthy = false; }
  get url() { return (this.cfg().ollama_url || 'http://127.0.0.1:11434').replace(/\/$/, ''); }
  get model() { const want = this.cfg().ollama_model; return (want && this.models.includes(want)) ? want : this.models[0]; }
  async health() {
    try {
      const r = await fetch(this.url + '/api/tags', { signal: AbortSignal.timeout(1500) });
      const j = await r.json();
      this.models = (j.models || []).map((m) => m.name).filter((n) => !/embed|bge|minilm/i.test(n));
      this.healthy = this.models.length > 0;
    } catch { this.healthy = false; this.models = []; }
    return this.healthy;
  }
  async generate({ system, messages, json, onToken }) {
    const model = this.model;
    const res = await fetch(this.url + '/api/chat', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout((this.cfg().llm_timeout_s || 180) * 1000),
      body: JSON.stringify({ model, stream: true, think: false, format: json ? 'json' : undefined, options: { temperature: 0.3, num_ctx: 8192, num_predict: this.cfg().max_output_tokens || 700 }, messages: [{ role: 'system', content: system }, ...messages] }),
    });
    if (!res.ok) throw new Error(`Ollama HTTP ${res.status}: ${(await res.text()).slice(0, 200)}`);
    let text = '', tin = 0, tout = 0;
    await readLines(res, (line) => {
      const j = JSON.parse(line);
      if (j.error) throw new Error('Ollama: ' + j.error);
      const piece = j.message?.content || '';
      if (piece) { text += piece; onToken && onToken(piece); }
      if (j.done) { tin = j.prompt_eval_count || 0; tout = j.eval_count || 0; }
    });
    if (!text.trim()) throw new Error('Ollama returned an empty answer (model may be a reasoning-only model or out of memory)');
    return { text, model, tokens_in: tin, tokens_out: tout, cost_usd: 0 };
  }
}

class LlamaCppProvider {
  constructor(cfg) { this.cfg = cfg; this.id = 'llamacpp'; this.label = 'llama.cpp server (local)'; this.privacy = ['standard', 'confidential']; this.models = []; this.healthy = false; }
  get url() { return (this.cfg().llamacpp_url || 'http://127.0.0.1:8080').replace(/\/$/, ''); }
  get model() { return this.models[0] || 'local-gguf'; }
  async health() {
    try {
      const r = await fetch(this.url + '/v1/models', { signal: AbortSignal.timeout(1500) });
      const j = await r.json();
      this.models = (j.data || []).map((m) => m.id);
      this.healthy = r.ok;
    } catch { this.healthy = false; }
    return this.healthy;
  }
  async generate({ system, messages, json, onToken }) {
    const res = await fetch(this.url + '/v1/chat/completions', {
      method: 'POST', headers: { 'content-type': 'application/json' }, signal: AbortSignal.timeout(300000),
      body: JSON.stringify({ model: this.model, stream: true, temperature: 0.3, response_format: json ? { type: 'json_object' } : undefined, messages: [{ role: 'system', content: system }, ...messages] }),
    });
    if (!res.ok) throw new Error(`llama.cpp HTTP ${res.status}`);
    let text = '', usage = {};
    await readLines(res, (line) => {
      if (!line.startsWith('data:')) return;
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      const j = JSON.parse(data);
      const piece = j.choices?.[0]?.delta?.content || '';
      if (piece) { text += piece; onToken && onToken(piece); }
      if (j.usage) usage = j.usage;
    });
    return { text, model: this.model, tokens_in: usage.prompt_tokens || 0, tokens_out: usage.completion_tokens || 0, cost_usd: 0 };
  }
}

// Optional cloud provider via the official Anthropic SDK (optionalDependency).
// Off unless the founder enables it; never receives confidential-class tasks.
class ClaudeProvider {
  constructor(cfg) { this.cfg = cfg; this.id = 'claude'; this.label = 'Claude (Anthropic cloud, opt-in)'; this.privacy = ['standard']; this.healthy = false; this.sdk = undefined; this.reason = ''; }
  get model() { return this.cfg().claude_model || 'claude-opus-5-5'; }
  get models() { return [this.model]; }
  async loadSdk() {
    if (this.sdk !== undefined) return this.sdk;
    try { this.sdk = (await import('@anthropic-ai/sdk')).default; } catch { this.sdk = null; }
    return this.sdk;
  }
  async health() {
    const sdk = await this.loadSdk();
    if (!this.cfg().claude_enabled) { this.healthy = false; this.reason = 'disabled in Model Gateway settings'; return false; }
    if (!sdk) { this.healthy = false; this.reason = 'SDK not installed (run: npm install)'; return false; }
    if (!this.client) this.client = new sdk();
    this.healthy = true; this.reason = '';
    return true;
  }
  async generate({ system, messages, json, onToken }) {
    if (!this.client) await this.health();
    const stream = this.client.beta.messages.stream({
      model: this.model,
      max_tokens: 16000,
      thinking: { type: 'adaptive' },
      output_config: { effort: json ? 'medium' : 'low' },
      betas: ['server-side-fallback-2026-07-01'],
      fallbacks: 'default',
      system: system + (json ? '\nReply with a single JSON object and nothing else.' : ''),
      messages,
    });
    stream.on('text', (t) => onToken && onToken(t));
    const msg = await stream.finalMessage();
    if (msg.stop_reason === 'refusal') throw new Error(`Claude declined this request (${msg.stop_details?.category || 'policy'}).`);
    const text = msg.content.filter((b) => b.type === 'text').map((b) => b.text).join('');
    const tin = msg.usage?.input_tokens || 0, tout = msg.usage?.output_tokens || 0;
    return { text, model: msg.model || this.model, tokens_in: tin, tokens_out: tout, cost_usd: round((tin * 4 + tout * 20) / 1e6, 6) };
  }
}

// Always-available offline engine: retrieval over company memory + deterministic
// planning (see runtime.js). Clearly labelled; it is not a large language model.
class BuiltinProvider {
  constructor(respond) { this.id = 'builtin'; this.label = 'ACOS Core Engine (offline, rule-based)'; this.privacy = ['standard', 'confidential']; this.healthy = true; this.models = ['acos-core-1']; this.model = 'acos-core-1'; this.respond = respond; }
  async health() { return true; }
  async generate({ messages, onToken }) {
    const last = [...messages].reverse().find((m) => m.role === 'user');
    const text = await this.respond(last ? last.content : '');
    const words = text.split(/(\s+)/);
    for (let i = 0; i < words.length; i += 6) { onToken && onToken(words.slice(i, i + 6).join('')); await new Promise((r) => setTimeout(r, 12)); }
    return { text, model: this.model, tokens_in: 0, tokens_out: 0, cost_usd: 0 };
  }
}

class ModelRouter {
  constructor(k, respond) {
    this.k = k;
    const cfg = () => this.config();
    this.providers = [new OllamaProvider(cfg), new LlamaCppProvider(cfg), new ClaudeProvider(cfg), new BuiltinProvider(respond)];
    this.lastHealth = 0;
  }

  config() {
    const c = this.k.store.obj('model_config');
    if (c.preferred === undefined) Object.assign(c, { preferred: 'auto', ollama_model: null, ollama_url: process.env.OLLAMA_URL || 'http://127.0.0.1:11434', llamacpp_url: process.env.LLAMACPP_URL || 'http://127.0.0.1:8080', claude_enabled: process.env.ACOS_ENABLE_CLAUDE === '1', claude_model: 'claude-opus-5-5' });
    if (c.llm_timeout_s === undefined) Object.assign(c, { llm_timeout_s: Number(process.env.ACOS_LLM_TIMEOUT_S) || 180, max_output_tokens: 700 });
    return c;
  }

  setConfig(patch, auth) {
    if (!auth?.is_founder) throw new Error('Only the founder may change model routing.');
    const c = this.config();
    for (const key of ['preferred', 'ollama_model', 'ollama_url', 'llamacpp_url', 'claude_enabled', 'claude_model']) if (patch[key] !== undefined) c[key] = patch[key];
    this.k.store.save();
    return this.refresh(true);
  }

  async refresh(force) {
    if (!force && Date.now() - this.lastHealth < 10000) return this.status();
    this.lastHealth = Date.now();
    const before = this.providers.map((p) => p.healthy).join();
    await Promise.all(this.providers.map((p) => p.health().catch(() => false)));
    if (before !== this.providers.map((p) => p.healthy).join()) this.k.bus.emit('models', this.status());
    return this.status();
  }

  status() {
    const active = this.select('standard');
    return {
      config: this.config(), active: { provider: active.id, model: active.model, label: active.label },
      providers: this.providers.map((p) => ({ id: p.id, label: p.label, healthy: p.healthy, models: p.models || [], model: p.model, privacy: p.privacy, reason: p.reason || '' })),
    };
  }

  // Privacy filter first, then the founder's preference, then local-first order.
  select(privacy = 'standard') {
    const ok = this.providers.filter((p) => p.healthy && p.privacy.includes(privacy));
    const pref = this.config().preferred;
    return ok.find((p) => p.id === pref) || ok.find((p) => p.id === 'ollama') || ok.find((p) => p.id === 'llamacpp') || ok.find((p) => p.id === 'claude') || this.providers[3];
  }

  async generate({ system, messages, json = false, onToken, privacy = 'standard', purpose = 'chat', agent_id = null }) {
    await this.refresh();
    const p = this.select(privacy);
    if (p.id === 'claude' && this.k.budget.mode() === 'emergency') throw new Error('Emergency budget mode: cloud inference paused. Use a local model or reset the budget.');
    const started = Date.now();
    let out;
    try { out = await p.generate({ system, messages, json, onToken }); }
    catch (e) {
      if (p.id === 'builtin' || purpose === 'agent') throw e;
      this.k.store.insert('model_calls', { id: uuid(), provider: p.id, model: p.model, purpose, agent_id, privacy, tokens_in: 0, tokens_out: 0, cost_usd: 0, latency_ms: Date.now() - started, error: e.message, at: now() });
      this.k.bus.emit('notify', { level: 'warn', title: 'Model fallback', body: `${p.label} failed (${e.message.slice(0, 120)}). Answered with the offline ACOS Core Engine.` });
      const b = this.providers[3];
      out = await b.generate({ system, messages, json, onToken });
      return { ...out, provider: 'builtin', builtin: true, fallback_from: p.id };
    }
    const call = { id: uuid(), provider: p.id, model: out.model, purpose, agent_id, privacy, tokens_in: out.tokens_in, tokens_out: out.tokens_out, cost_usd: out.cost_usd, latency_ms: Date.now() - started, at: now() };
    this.k.store.insert('model_calls', call);
    if (out.cost_usd > 0) {
      try { this.k.budget.checkAndReserve({ scopeType: 'model', scopeId: p.id, amount: out.cost_usd, limit: this.k.budget.config.limits.company_daily_usd }); }
      catch (e) { this.k.bus.emit('notify', { level: 'warn', title: 'Budget', body: e.message }); }
    }
    this.k.bus.emit('model.call', call);
    return { ...out, provider: p.id, builtin: p.id === 'builtin' };
  }
}

module.exports = { ModelRouter };
