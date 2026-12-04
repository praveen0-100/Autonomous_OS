/* ACOS client core: API, live event bus, formatting, markdown, icons. */
'use strict';
window.ACOS = window.ACOS || {};
(function (A) {
  A.token = sessionStorage.getItem('acos.token') || null;
  A.tenant = localStorage.getItem('acos.tenant') || 'org-hq';
  A.apps = {};
  A.state = { system: null, tenants: [] };

  // ---------------------------------------------------------------- API
  A.api = async function (method, url, body) {
    const res = await fetch(url, {
      method, headers: { 'content-type': 'application/json', 'x-acos-token': A.token || '', 'x-acos-tenant': A.tenant },
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    if (res.status === 401 && !url.includes('/auth/')) { A.emit('session.expired'); throw new Error('Session expired'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
    return data;
  };
  A.get = (u) => A.api('GET', u);
  A.post = (u, b) => A.api('POST', u, b || {});

  // ---------------------------------------------------------------- event bus
  const handlers = {};
  A.on = (ev, fn) => { (handlers[ev] = handlers[ev] || new Set()).add(fn); return () => handlers[ev].delete(fn); };
  A.emit = (ev, data) => { (handlers[ev] || []).forEach((fn) => { try { fn(data); } catch (e) { console.error(e); } }); };

  let es = null;
  A.connectStream = function () {
    if (es) es.close();
    es = new EventSource('/api/stream?token=' + encodeURIComponent(A.token));
    const evs = ['audit', 'tool', 'run', 'workflow', 'approval', 'budget', 'models', 'notify', 'autopilot', 'business', 'memory', 'model.call', 'metrics', 'hello'];
    evs.forEach((ev) => es.addEventListener(ev, (m) => { let d; try { d = JSON.parse(m.data); } catch { d = m.data; } A.emit(ev, d); A.emit('*', { ev, d }); }));
    es.onerror = () => { A.emit('stream.status', 'reconnecting'); };
    es.onopen = () => A.emit('stream.status', 'live');
  };
  A.disconnectStream = () => { if (es) es.close(); es = null; };

  // ---------------------------------------------------------------- formatting
  A.esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  A.ago = (iso) => {
    if (!iso) return '—';
    const s = Math.max(0, (Date.now() - new Date(iso).getTime()) / 1000);
    if (s < 5) return 'just now'; if (s < 60) return Math.floor(s) + 's ago'; if (s < 3600) return Math.floor(s / 60) + 'm ago';
    if (s < 86400) return Math.floor(s / 3600) + 'h ago'; return Math.floor(s / 86400) + 'd ago';
  };
  A.time = (iso) => iso ? new Date(iso).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit' }) : '—';
  A.money = (n, d = 2) => '$' + Number(n || 0).toFixed(d);
  A.short = (id) => String(id || '').slice(0, 8);
  A.pct = (n) => n == null ? '—' : Math.round(n * 100) + '%';
  A.tenantName = (id) => (A.state.tenants.find((t) => t.id === id) || {}).name || id || '—';

  A.badge = (status) => {
    const s = String(status || '').toLowerCase();
    const cls = /complet|allow|approved|pass|healthy|resolved|active|released|consumed|qualified|refunded|live|contained|paid/.test(s) ? 'ok'
      : /deny|fail|block|reject|error|expired|cancel|disabled|sev1|security/.test(s) ? 'bad'
      : /wait|pending|approval|requires|retry|open|triaged|economy|draft|sev2/.test(s) ? 'warn' : 'info';
    return `<span class="badge ${cls}">${A.esc(status)}</span>`;
  };
  A.risk = (r) => `<span class="risk risk-${A.esc(r)}">${A.esc(r)}</span>`;

  // tiny, safe markdown (input is escaped first)
  A.md = function (src) {
    const blocks = [];
    let t = String(src || '').replace(/```(\w*)\n?([\s\S]*?)```/g, (_, l, code) => { blocks.push(`<pre class="code"><code>${A.esc(code.replace(/\n$/, ''))}</code></pre>`); return `\u0000${blocks.length - 1}\u0000`; });
    t = A.esc(t);
    const inline = (s) => s.replace(/`([^`]+)`/g, '<code>$1</code>').replace(/\*\*([^*]+)\*\*/g, '<b>$1</b>').replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<i>$2</i>').replace(/_([^_\n]+)_/g, '<i>$1</i>')
      .replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
    const lines = t.split('\n');
    let out = '', list = null, table = [];
    const flushList = () => { if (list) { out += `</${list}>`; list = null; } };
    const flushTable = () => {
      if (!table.length) return;
      const rows = table.filter((r) => !/^\|?\s*:?-{2,}/.test(r)).map((r) => r.replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim())));
      out += '<table class="md-table"><thead><tr>' + rows[0].map((c) => `<th>${c}</th>`).join('') + '</tr></thead><tbody>' + rows.slice(1).map((r) => '<tr>' + r.map((c) => `<td>${c}</td>`).join('') + '</tr>').join('') + '</tbody></table>';
      table = [];
    };
    for (const line of lines) {
      if (/^\s*\|.*\|\s*$/.test(line)) { flushList(); table.push(line.trim()); continue; } else flushTable();
      let m;
      if ((m = line.match(/^(#{1,4})\s+(.*)/))) { flushList(); out += `<h${m[1].length + 2}>${inline(m[2])}</h${m[1].length + 2}>`; }
      else if ((m = line.match(/^\s*[-*•]\s+(.*)/))) { if (list !== 'ul') { flushList(); out += '<ul>'; list = 'ul'; } out += `<li>${inline(m[1])}</li>`; }
      else if ((m = line.match(/^\s*\d+\.\s+(.*)/))) { if (list !== 'ol') { flushList(); out += '<ol>'; list = 'ol'; } out += `<li>${inline(m[1])}</li>`; }
      else if (/^\u0000\d+\u0000$/.test(line.trim())) { flushList(); out += line.trim(); }
      else if (!line.trim()) { flushList(); out += ''; }
      else { flushList(); out += `<p>${inline(line)}</p>`; }
    }
    flushList(); flushTable();
    return out.replace(/\u0000(\d+)\u0000/g, (_, i) => blocks[+i]);
  };

  // ---------------------------------------------------------------- charts
  A.spark = (values, { w = 220, h = 46, color = 'var(--accent)', max } = {}) => {
    const v = values.length ? values : [0];
    const mx = max ?? Math.max(1, ...v);
    const step = w / Math.max(1, v.length - 1);
    const pts = v.map((x, i) => `${(i * step).toFixed(1)},${(h - (x / mx) * (h - 4) - 2).toFixed(1)}`).join(' ');
    return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none" width="100%" height="${h}"><polyline fill="none" stroke="${color}" stroke-width="2" points="${pts}"/><polygon fill="${color}" opacity=".12" points="0,${h} ${pts} ${w},${h}"/></svg>`;
  };
  A.bar = (value, max, cls = '') => `<div class="bar ${cls}"><i style="width:${Math.min(100, max > 0 ? (value / max) * 100 : 0).toFixed(1)}%"></i></div>`;
  A.donut = (parts, size = 120) => {
    const total = parts.reduce((n, p) => n + p.v, 0) || 1;
    let a = 0; const r = size / 2 - 10, c = size / 2, C = 2 * Math.PI * r;
    const segs = parts.map((p) => { const len = (p.v / total) * C; const s = `<circle r="${r}" cx="${c}" cy="${c}" fill="none" stroke="${p.color}" stroke-width="14" stroke-dasharray="${len} ${C - len}" stroke-dashoffset="${-a}" transform="rotate(-90 ${c} ${c})"/>`; a += len; return s; });
    return `<svg width="${size}" height="${size}" viewBox="0 0 ${size} ${size}"><circle r="${r}" cx="${c}" cy="${c}" fill="none" stroke="rgba(255,255,255,.06)" stroke-width="14"/>${segs.join('')}</svg>`;
  };

  // ---------------------------------------------------------------- icons (inline SVG)
  const I = (d, extra = '') => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ${extra}>${d}</svg>`;
  A.icons = {
    copilot: I('<path d="M12 3l1.8 4.7L18.5 9.5l-4.7 1.8L12 16l-1.8-4.7L5.5 9.5l4.7-1.8z"/><path d="M19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z"/>'),
    command: I('<rect x="3" y="3" width="7" height="9" rx="1.5"/><rect x="14" y="3" width="7" height="5" rx="1.5"/><rect x="14" y="12" width="7" height="9" rx="1.5"/><rect x="3" y="16" width="7" height="5" rx="1.5"/>'),
    agents: I('<circle cx="9" cy="8" r="3.2"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6"/><circle cx="17.5" cy="9" r="2.5"/><path d="M16 14.2c2.9.2 5 2.6 5 5.8"/>'),
    workflows: I('<circle cx="5" cy="6" r="2.2"/><circle cx="19" cy="6" r="2.2"/><circle cx="12" cy="18" r="2.2"/><path d="M7.2 6h9.6M6.2 8l4.6 8M17.8 8l-4.6 8"/>'),
    approvals: I('<path d="M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6z"/><path d="M8.5 12l2.5 2.5L16 9.5"/>'),
    security: I('<rect x="4" y="10" width="16" height="11" rx="2"/><path d="M8 10V7a4 4 0 018 0v3"/><circle cx="12" cy="15.5" r="1.5"/>'),
    audit: I('<path d="M6 3h9l4 4v14H6z"/><path d="M15 3v4h4M9 12h7M9 16h7M9 8h3"/>'),
    finance: I('<path d="M3 20h18"/><rect x="5" y="11" width="3" height="7"/><rect x="10.5" y="7" width="3" height="11"/><rect x="16" y="4" width="3" height="14"/>'),
    business: I('<rect x="3" y="7" width="18" height="13" rx="2"/><path d="M8 7V5a2 2 0 012-2h4a2 2 0 012 2v2M3 13h18"/>'),
    portal: I('<circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c2.8 3 2.8 15 0 18M12 3c-2.8 3-2.8 15 0 18"/>'),
    models: I('<rect x="6" y="6" width="12" height="12" rx="2"/><path d="M9 2v4M15 2v4M9 18v4M15 18v4M2 9h4M2 15h4M18 9h4M18 15h4"/><rect x="9.5" y="9.5" width="5" height="5" rx="1"/>'),
    memory: I('<ellipse cx="12" cy="5.5" rx="8" ry="2.8"/><path d="M4 5.5v13c0 1.5 3.6 2.8 8 2.8s8-1.3 8-2.8v-13M4 12c0 1.5 3.6 2.8 8 2.8s8-1.3 8-2.8"/>'),
    files: I('<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z"/>'),
    editor: I('<path d="M4 20h4L19 9l-4-4L4 16z"/><path d="M13.5 6.5l4 4"/>'),
    terminal: I('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M7 9l3 3-3 3M12.5 15H17"/>'),
    monitor: I('<path d="M3 12h4l2.5-6 4 12 2.5-6H21"/>'),
    policies: I('<path d="M5 3h14v18H5z"/><path d="M9 7h6M9 11h6M9 15h3"/><circle cx="16" cy="16" r="0"/>'),
    settings: I('<circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.7 1.7 0 00.3 1.8l.1.1a2 2 0 11-2.8 2.8l-.1-.1a1.7 1.7 0 00-1.8-.3 1.7 1.7 0 00-1 1.5V21a2 2 0 11-4 0v-.1a1.7 1.7 0 00-1.1-1.5 1.7 1.7 0 00-1.8.3l-.1.1a2 2 0 11-2.8-2.8l.1-.1a1.7 1.7 0 00.3-1.8 1.7 1.7 0 00-1.5-1H3a2 2 0 110-4h.1a1.7 1.7 0 001.5-1.1 1.7 1.7 0 00-.3-1.8l-.1-.1a2 2 0 112.8-2.8l.1.1a1.7 1.7 0 001.8.3H9a1.7 1.7 0 001-1.5V3a2 2 0 114 0v.1a1.7 1.7 0 001 1.5 1.7 1.7 0 001.8-.3l.1-.1a2 2 0 112.8 2.8l-.1.1a1.7 1.7 0 00-.3 1.8V9a1.7 1.7 0 001.5 1H21a2 2 0 110 4h-.1a1.7 1.7 0 00-1.5 1z"/>'),
    bell: I('<path d="M18 8a6 6 0 00-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 01-3.4 0"/>'),
    power: I('<path d="M18.4 6.6a9 9 0 11-12.8 0M12 2v10"/>'),
    lock: I('<rect x="5" y="11" width="14" height="10" rx="2"/><path d="M8 11V7a4 4 0 018 0v4"/>'),
    search: I('<circle cx="11" cy="11" r="7"/><path d="M21 21l-4.3-4.3"/>'),
    bolt: I('<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>'),
    close: I('<path d="M6 6l12 12M18 6L6 18"/>'),
    min: I('<path d="M5 12h14"/>'),
    max: I('<rect x="5" y="5" width="14" height="14" rx="1.5"/>'),
    restore: I('<rect x="8" y="4" width="12" height="12" rx="1.5"/><path d="M4 8v12h12"/>'),
    folder: I('<path d="M3 7a2 2 0 012-2h4l2 2h8a2 2 0 012 2v9a2 2 0 01-2 2H5a2 2 0 01-2-2z" fill="currentColor" fill-opacity=".18"/>'),
    file: I('<path d="M6 3h8l5 5v13H6z" fill="currentColor" fill-opacity=".1"/><path d="M14 3v5h5"/>'),
    play: I('<path d="M7 4l13 8-13 8z"/>'),
    refresh: I('<path d="M20 11a8 8 0 10-2.3 5.7M20 4v7h-7"/>'),
    send: I('<path d="M22 2L11 13M22 2l-7 20-4-9-9-4z"/>'),
    up: I('<path d="M12 19V5M5 12l7-7 7 7"/>'),
  };
})(window.ACOS);
