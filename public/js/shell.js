/* ACOS shell: boot, login, desktop, taskbar, start menu, palette, notifications. */
'use strict';
(function (A) {
  const E = A.esc;
  const $ = (s) => document.querySelector(s);
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  document.querySelectorAll('[data-icon]').forEach((el) => { el.innerHTML = A.icons[el.dataset.icon] || ''; });
  A.applyPrefs();

  // ------------------------------------------------------------ boot
  async function boot() {
    const log = $('#bootLog');
    const line = async (html, ms = 70) => { log.innerHTML += html + '\n'; await sleep(ms); };
    let h = {};
    try { h = await (await fetch('/api/health')).json(); } catch { /* kernel offline */ }
    if (!h.ok) { await line('<span style="color:#f87171">ACOS kernel not reachable. Start it with start-acos.bat (or: node server.js) and reload.</span>'); return; }
    const quick = sessionStorage.getItem('acos.booted');
    if (!quick) {
      await line(`<span class="hl">ACOS firmware 1.0</span>  ·  Autonomous Company Operating System`, 200);
      await line(`CPU: ${navigator.hardwareConcurrency || '?'} logical cores · Memory: ${navigator.deviceMemory ? navigator.deviceMemory + ' GB+' : 'available'} · Display: ${screen.width}×${screen.height}`);
      await line('Loading governed kernel…', 160);
      await line(`[ <span class="ok">OK</span> ] Durable state store mounted`);
      await line(`[ <span class="ok">OK</span> ] Policy engine v${E(h.policy_version)}: ${h.policy_actions} actions, default deny`);
      await line(`[ <span class="ok">OK</span> ] Agent registry: ${h.agents} manifests validated (least privilege)`);
      await line(`[ <span class="ok">OK</span> ] Tool gateway: authorization pipeline online`);
      await line(`[ <span class="ok">OK</span> ] Approval service: payload-bound, single-use, expiring`);
      await line(`[ <span class="ok">OK</span> ] Budget controller: mode ${E(String(h.mode).toUpperCase())}`);
      await line(`[ ${h.audit_ok ? '<span class="ok">OK</span>' : '<span style="color:#f87171">!!</span>'} ] Audit ledger hash chain ${h.audit_ok ? 'verified' : 'BROKEN'} (${h.audit_records} records)`);
      await line(`[ <span class="ok">OK</span> ] Workflow engine: ${h.workflows} workflows on record, running ones resumed`);
      await line(`[ <span class="ok">OK</span> ] Model gateway: ${E(h.model)}`);
      await line(`[ <span class="ok">OK</span> ] Network: bound to 127.0.0.1 (no cloud, no VM)`);
      await line('Starting desktop session…', 300);
    }
    $('#bootBrand').classList.add('show');
    log.style.transition = 'opacity .5s'; log.style.opacity = 0;
    for (let p = 0; p <= 100; p += quick ? 34 : 12) { $('#bootBar').style.width = p + '%'; await sleep(quick ? 60 : 120); }
    sessionStorage.setItem('acos.booted', '1');
    await sleep(250);
    $('#boot').style.transition = 'opacity .5s'; $('#boot').style.opacity = 0;
    await sleep(450);
    $('#boot').classList.add('hidden');
    if (A.token) { try { await A.get('/api/system'); return enterDesktop(); } catch { A.token = null; } }
    showLogin();
  }

  // ------------------------------------------------------------ login / lock
  function tickLock() { const d = new Date(); $('#lockTime').textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); $('#lockDate').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }); }
  setInterval(tickLock, 1000); tickLock();
  function showLogin(msg) {
    $('#login').classList.remove('hidden');
    $('#password').value = '';
    if (msg) { $('#loginHint').textContent = msg; }
    setTimeout(() => $('#password').focus(), 50);
  }
  $('#loginForm').addEventListener('submit', async (e) => {
    e.preventDefault();
    try {
      const r = await A.post('/api/auth/login', { password: $('#password').value });
      A.token = r.token; sessionStorage.setItem('acos.token', r.token);
      $('#login').style.transition = 'opacity .4s'; $('#login').style.opacity = 0;
      await sleep(380); $('#login').classList.add('hidden'); $('#login').style.opacity = '';
      enterDesktop();
    } catch (err) {
      $('#loginHint').textContent = err.message; $('#loginHint').classList.add('err');
      $('.login-card').classList.remove('shake'); void $('.login-card').offsetWidth; $('.login-card').classList.add('shake');
    }
  });
  A.lock = () => { A.disconnectStream(); showLogin('Locked. Enter your password to continue.'); A.post('/api/auth/logout').catch(() => {}); A.token = null; sessionStorage.removeItem('acos.token'); };
  A.logout = () => { A.wins.slice().forEach((w) => A.wm.close(w)); A.lock(); $('#desktop').classList.add('hidden'); };
  A.on('session.expired', () => { if ($('#login').classList.contains('hidden')) showLogin('Session expired. Please sign in again.'); });

  // ------------------------------------------------------------ desktop
  let started = false;
  async function enterDesktop() {
    $('#desktop').classList.remove('hidden');
    A.state.tenants = await A.get('/api/tenants');
    await A.refreshSystem();
    A.connectStream();
    if (started) return;
    started = true;
    buildIcons(); buildStart(); buildWidgets(); paintTaskbar(); paintTray(); clock(); setInterval(clock, 1000);
    setInterval(A.refreshSystem, 5000);
    A.get('/api/notifications').then((n) => { notes = n.slice(0, 30); paintNotes(); });
    setTimeout(() => {
      if (!localStorage.getItem('acos.welcomed')) { localStorage.setItem('acos.welcomed', '1'); A.open('command'); setTimeout(() => A.open('copilot'), 250); }
      else A.open('command');
    }, 300);
  }

  let sysTimer = null;
  A.refreshSystem = async () => {
    try { A.state.system = await A.get('/api/system'); A.emit('system', A.state.system); paintTray(); paintTaskbar(); paintWidgets(); } catch { /* ignore */ }
  };
  const soon = () => { clearTimeout(sysTimer); sysTimer = setTimeout(A.refreshSystem, 600); };
  ['approval', 'workflow', 'budget', 'models', 'autopilot'].forEach((ev) => A.on(ev, soon));
  A.on('business', (b) => { if (b.kind === 'document') A.emit('fs.changed'); });
  A.on('memory', () => {});

  function buildIcons() {
    const wrap = $('#icons');
    wrap.innerHTML = Object.values(A.apps).filter((a) => a.desktop).map((a) => `<div class="dicon" data-app="${a.id}"><div class="ico">${A.appIcon(a.id)}</div>${E(a.title)}</div>`).join('');
    wrap.querySelectorAll('.dicon').forEach((el) => {
      el.onclick = (e) => { wrap.querySelectorAll('.sel').forEach((x) => x.classList.remove('sel')); el.classList.add('sel'); e.stopPropagation(); };
      el.ondblclick = () => A.open(el.dataset.app);
    });
  }

  // ------------------------------------------------------------ widgets
  const feedItems = [];
  function buildWidgets() {
    $('#widgets').innerHTML = `<div class="widget glass w-clock"><div class="t" data-wt></div><div class="d" data-wd></div></div>
      <div class="widget glass"><h4>Company <span data-wmode></span></h4><div class="w-kpis" data-wk></div></div>
      <div class="widget glass"><h4>Live activity <span class="dot ok pulse"></span></h4><div class="w-feed" data-wf></div></div>`;
    const interesting = (a) => !['kernel.memory.seed'].includes(a.action) && (a.decision !== 'ALLOW' || /workflow.start|agent.run|approval/.test(a.action));
    A.on('audit', (a) => {
      if (!interesting(a)) return;
      feedItems.unshift(a); if (feedItems.length > 8) feedItems.pop();
      $('[data-wf]').innerHTML = feedItems.map((x) => `<div><time>${A.time(x.occurred_at).slice(0, 5)}</time><span>${A.badge(x.decision)} <span class="small">${E(x.action)}</span></span></div>`).join('');
    });
  }
  function paintWidgets() {
    const s = A.state.system; if (!s || !$('[data-wk]')) return;
    const c = s.counts;
    $('[data-wk]').innerHTML = [['MRR', A.money(c.mrr_usd, 0)], ['Approvals', c.approvals_pending], ['Workflows', `${c.workflows_completed}/${c.workflows}`], ['Denied', c.denied_actions]].map(([l, v]) => `<div class="w-kpi"><b>${v}</b><small>${l}</small></div>`).join('');
    $('[data-wmode]').innerHTML = A.badge(s.mode.toUpperCase());
  }
  function clock() {
    const d = new Date();
    $('#clock').innerHTML = `${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}<br><span class="muted">${d.toLocaleDateString()}</span>`;
    const wt = document.querySelector('[data-wt]');
    if (wt) { wt.textContent = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }); document.querySelector('[data-wd]').textContent = d.toLocaleDateString([], { weekday: 'long', month: 'long', day: 'numeric' }); }
  }

  // ------------------------------------------------------------ taskbar + tray
  function paintTaskbar() {
    const pinned = Object.values(A.apps).filter((a) => a.pinned).map((a) => a.id);
    const running = [...new Set(A.wins.map((w) => w.appId))];
    const ids = [...pinned, ...running.filter((r) => !pinned.includes(r))];
    const pend = A.state.system?.counts?.approvals_pending || 0;
    $('#tbApps').innerHTML = ids.map((id) => {
      const isRun = running.includes(id), isAct = A.focused && A.focused.appId === id && !A.focused.min;
      return `<button class="tb-app ${isRun ? 'running' : ''} ${isAct ? 'active' : ''}" data-app="${id}">${A.appIcon(id)}<span class="tip">${E(A.apps[id].title)}</span>${id === 'approvals' && pend ? `<em>${pend}</em>` : ''}</button>`;
    }).join('');
    $('#tbApps').querySelectorAll('[data-app]').forEach((b) => b.onclick = () => A.activateApp(b.dataset.app));
  }
  A.on('wm.change', paintTaskbar);
  let streamState = 'connecting';
  A.on('stream.status', (s) => { streamState = s; paintTray(); });
  A.on('hello', () => { streamState = 'live'; paintTray(); });
  function paintTray() {
    const s = A.state.system; if (!s) return;
    const ap = s.autopilot, m = s.models.active;
    $('#trayAutopilot').innerHTML = `<span class="dot ${ap.enabled ? 'ok pulse' : ''}"></span>${ap.enabled ? 'Autonomous' : 'Manual'}`;
    $('#trayModel').innerHTML = `<span class="dot ${m.provider === 'builtin' ? 'warn' : 'ok'}"></span>${E(m.provider === 'builtin' ? 'Core engine' : (m.model || m.provider))}`;
    $('#trayMode').innerHTML = A.badge(s.mode.toUpperCase());
    $('#trayStream').innerHTML = `<span class="dot ${streamState === 'live' ? 'ok' : 'warn pulse'}"></span>`;
    $('#trayStream').title = 'Kernel link: ' + streamState;
  }
  $('#trayAutopilot').onclick = async () => { const s = A.state.system; const r = await A.post('/api/autopilot', { enabled: !s.autopilot.enabled }); A.toast({ title: `Autonomous mode ${r.enabled ? 'ON' : 'OFF'}`, body: r.enabled ? `The company will generate and handle business events every ${r.interval}s.` : 'Only founder-initiated work will run.', level: 'info' }); A.refreshSystem(); };
  $('#trayModel').onclick = () => A.open('models');
  $('#trayMode').onclick = () => A.open('finance');
  $('#trayStream').onclick = () => A.open('monitor');

  // ------------------------------------------------------------ start menu
  function buildStart() {
    const grid = $('#smGrid');
    const paint = (q = '') => {
      const list = Object.values(A.apps).filter((a) => a.title.toLowerCase().includes(q.toLowerCase()));
      grid.innerHTML = list.map((a) => `<button class="sm-app" data-app="${a.id}">${A.appIcon(a.id)}${E(a.title)}</button>`).join('') || '<div class="muted small" style="grid-column:1/-1;padding:10px">No apps match. Press Enter to send it to Copilot.</div>';
      grid.querySelectorAll('[data-app]').forEach((b) => b.onclick = () => { toggleStart(false); A.open(b.dataset.app); });
    };
    paint();
    $('#smSearch').oninput = (e) => paint(e.target.value);
    $('#smSearch').onkeydown = (e) => {
      if (e.key !== 'Enter') return;
      const first = grid.querySelector('[data-app]');
      toggleStart(false);
      if (first) A.open(first.dataset.app); else A.open('copilot', { prompt: e.target.value, mode: 'act' });
    };
    document.querySelectorAll('[data-power]').forEach((b) => b.onclick = () => { toggleStart(false); b.dataset.power === 'lock' ? A.lock() : A.logout(); });
  }
  function toggleStart(force) {
    const on = force !== undefined ? force : $('#startMenu').classList.contains('hidden');
    $('#startMenu').classList.toggle('hidden', !on); $('#startBtn').classList.toggle('on', on);
    if (on) { $('#notifCenter').classList.add('hidden'); $('#smSearch').value = ''; $('#smSearch').dispatchEvent(new Event('input')); setTimeout(() => $('#smSearch').focus(), 30); }
  }
  $('#startBtn').onclick = (e) => { e.stopPropagation(); toggleStart(); };

  // ------------------------------------------------------------ notifications
  let notes = [], unread = 0;
  function paintNotes() {
    $('#ncList').innerHTML = notes.length ? notes.map((n) => `<div class="nc-item ${n.level || ''}"><time>${A.ago(n.at)}</time><b>${E(n.title)}</b><p>${E(n.body || '')}</p></div>`).join('') : '<div class="empty">You are all caught up.</div>';
    $('#bellCount').textContent = unread || ''; $('#bellCount').style.display = unread ? '' : 'none';
  }
  A.toast = ({ title, body = '', level = 'info', app = null, ms = 5200 }) => {
    const t = document.createElement('div');
    t.className = `toast glass ${level}`;
    t.innerHTML = `<b>${E(title)}</b>${body ? `<p>${E(body)}</p>` : ''}`;
    t.onclick = () => { if (app) A.open(app); t.remove(); };
    $('#toasts').appendChild(t);
    while ($('#toasts').children.length > 4) $('#toasts').firstChild.remove();
    setTimeout(() => { t.classList.add('out'); setTimeout(() => t.remove(), 260); }, ms);
  };
  A.on('notify', (n) => {
    notes.unshift({ ...n, at: n.at || new Date().toISOString() }); notes = notes.slice(0, 60); unread++; paintNotes();
    A.toast({ ...n, app: n.level === 'approval' ? 'approvals' : n.title.includes('injection') ? 'security' : n.title.includes('Workflow') ? 'workflows' : n.title.includes('mode') ? 'finance' : null });
  });
  A.on('approval', (a) => {
    if (a.status === 'pending' && a.requested_by && !a.requested_by.startsWith('workflow:') && !notes.some((n) => n.ref === a.id)) {
      notes.unshift({ title: 'Approval required', body: `${a.action_type}: ${a.reason}`, level: 'approval', at: a.created_at, ref: a.id }); unread++; paintNotes();
      A.toast({ title: 'Approval required', body: `${a.requested_by} → ${a.action_type}`, level: 'approval', app: 'approvals' });
    }
  });
  $('#trayBell').onclick = (e) => { e.stopPropagation(); const on = $('#notifCenter').classList.toggle('hidden'); if (!on) { unread = 0; paintNotes(); toggleStart(false); } };
  $('#ncClear').onclick = () => { notes = []; unread = 0; paintNotes(); };

  // ------------------------------------------------------------ command palette
  let palSel = 0, palItems = [];
  const COMMANDS = [
    ['Run security acceptance suite', 'security', () => A.open('security')],
    ['Toggle autonomous mode', 'bolt', () => $('#trayAutopilot').click()],
    ['Trigger an autonomous business event', 'bolt', () => A.post('/api/autopilot/tick').then(() => A.toast({ title: 'Event triggered', level: 'ok' }))],
    ['Verify audit ledger hash chain', 'audit', async () => { const v = await A.get('/api/audit/verify'); A.toast({ title: v.ok ? 'Audit chain intact' : 'Audit chain BROKEN', body: `${v.checked} records checked`, level: v.ok ? 'ok' : 'error' }); }],
    ['Lock screen', 'lock', () => A.lock()],
  ];
  function palPaint(q) {
    const ql = q.toLowerCase();
    const apps = Object.values(A.apps).filter((a) => !q || a.title.toLowerCase().includes(ql)).map((a) => ({ label: `Open ${a.title}`, icon: A.appIcon(a.id), hint: 'app', run: () => A.open(a.id) }));
    const cmds = COMMANDS.filter(([l]) => !q || l.toLowerCase().includes(ql)).map(([l, i, run]) => ({ label: l, icon: `<span class="i" style="width:28px;height:28px;padding:5px">${A.icons[i]}</span>`, hint: 'command', run }));
    const ai = q ? [{ label: `Ask the company to: “${q}”`, icon: A.appIcon('copilot'), hint: 'Act · Orchestrator', run: () => A.open('copilot', { prompt: q, mode: 'act' }) }, { label: `Ask Copilot: “${q}”`, icon: A.appIcon('copilot'), hint: 'Ask', run: () => A.open('copilot', { prompt: q, mode: 'ask' }) }] : [];
    palItems = q && apps.length + cmds.length === 0 ? ai : [...apps, ...cmds, ...ai].slice(0, 14);
    palSel = Math.min(palSel, palItems.length - 1);
    $('#palList').innerHTML = palItems.map((it, i) => `<div class="pal-item ${i === palSel ? 'sel' : ''}" data-i="${i}">${it.icon}<span>${E(it.label)}</span><small>${E(it.hint)}</small></div>`).join('');
    $('#palList').querySelectorAll('[data-i]').forEach((el) => el.onclick = () => { closePal(); palItems[+el.dataset.i].run(); });
  }
  function openPal() { $('#palette').classList.remove('hidden'); $('#palInput').value = ''; palSel = 0; palPaint(''); setTimeout(() => $('#palInput').focus(), 20); toggleStart(false); }
  function closePal() { $('#palette').classList.add('hidden'); }
  $('#searchBtn').onclick = openPal;
  $('#palInput').oninput = (e) => { palSel = 0; palPaint(e.target.value); };
  $('#palInput').onkeydown = (e) => {
    if (e.key === 'ArrowDown') { palSel = Math.min(palItems.length - 1, palSel + 1); palPaint($('#palInput').value); e.preventDefault(); }
    else if (e.key === 'ArrowUp') { palSel = Math.max(0, palSel - 1); palPaint($('#palInput').value); e.preventDefault(); }
    else if (e.key === 'Enter') { const it = palItems[palSel]; closePal(); if (it) it.run(); }
    else if (e.key === 'Escape') closePal();
  };
  $('#palette').onclick = (e) => { if (e.target.id === 'palette') closePal(); };
  document.addEventListener('keydown', (e) => {
    if ($('#desktop').classList.contains('hidden')) return;
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') { e.preventDefault(); $('#palette').classList.contains('hidden') ? openPal() : closePal(); }
    if (e.key === 'Escape') { toggleStart(false); $('#notifCenter').classList.add('hidden'); $('#ctxMenu').classList.add('hidden'); }
    if (e.key === 'Meta' || (e.ctrlKey && e.key === 'Escape')) toggleStart();
  });

  // ------------------------------------------------------------ desktop context menu
  $('#desktop').addEventListener('contextmenu', (e) => {
    if (e.target.closest('.win') || e.target.closest('#taskbar')) return;
    e.preventDefault();
    const m = $('#ctxMenu');
    m.innerHTML = `<button data-c="terminal">Open ACOS Shell</button><button data-c="files">Open Files</button><button data-c="copilot">Ask Copilot…</button><hr><button data-c="palette">Command palette (Ctrl K)</button><button data-c="settings">Personalize…</button><button data-c="refresh">Refresh</button><hr><button data-c="lock">Lock</button>`;
    m.style.left = Math.min(e.clientX, innerWidth - 220) + 'px'; m.style.top = Math.min(e.clientY, innerHeight - 280) + 'px';
    m.classList.remove('hidden');
    m.querySelectorAll('[data-c]').forEach((b) => b.onclick = () => {
      m.classList.add('hidden');
      const c = b.dataset.c;
      if (c === 'palette') openPal(); else if (c === 'refresh') A.refreshSystem(); else if (c === 'lock') A.lock(); else A.open(c);
    });
  });
  document.addEventListener('click', (e) => {
    $('#ctxMenu').classList.add('hidden');
    if (!e.target.closest('#startMenu') && !e.target.closest('#startBtn')) toggleStart(false);
    if (!e.target.closest('#notifCenter') && !e.target.closest('#trayBell')) $('#notifCenter').classList.add('hidden');
    if (!e.target.closest('.dicon')) document.querySelectorAll('.dicon.sel').forEach((x) => x.classList.remove('sel'));
  });

  boot();
})(window.ACOS);
