/* System apps: Files, Editor, Terminal (ACOS shell), Settings. */
'use strict';
(function (A) {
  const E = A.esc;
  const size = (n) => n == null ? '' : n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';

  // ------------------------------------------------------------ Files
  A.registerApp({
    id: 'files', title: 'Files', icon: 'files', colors: ['#f59e0b', '#d97706'], w: 900, h: 580, single: false, pinned: true, desktop: true,
    mount(win, opts) {
      let cwd = opts.path || '/', sel = null;
      win.body.innerHTML = `<div class="app flush"><div class="fx-path"><button class="btn sm" data-up><span class="i">${A.icons.up}</span></button><div class="fx-crumbs" data-crumbs></div><button class="btn sm" data-new>+ New file</button></div><div class="fx-grid" data-grid style="flex:1;overflow:auto"></div><div class="statusbar" data-status></div></div>`;
      const $ = (s) => win.body.querySelector(s);
      const join = (name) => (cwd === '/' ? '' : cwd) + '/' + name;
      async function go(p) {
        cwd = p; sel = null;
        const parts = cwd.split('/').filter(Boolean);
        $('[data-crumbs]').innerHTML = `<button data-p="/">ACOS</button>` + parts.map((x, i) => `<span class="dim">›</span><button data-p="/${parts.slice(0, i + 1).join('/')}">${E(x)}</button>`).join('');
        $('[data-crumbs]').querySelectorAll('[data-p]').forEach((b) => b.onclick = () => go(b.dataset.p));
        win.setTitle('Files: ' + (parts.at(-1) || 'ACOS'));
        try {
          const items = await A.get('/api/fs?path=' + encodeURIComponent(cwd));
          $('[data-grid]').innerHTML = items.length ? items.map((it) => `<div class="fx-item ${it.type}" data-name="${E(it.name)}" data-type="${it.type}" title="${E(it.note || it.name)}"><span class="i">${it.type === 'dir' ? A.icons.folder : A.icons.file}</span><div>${E(it.name)}</div><small>${E(it.note || (it.type === 'file' ? size(it.size) : ''))}</small></div>`).join('') : '<div class="empty" style="grid-column:1/-1">Empty folder</div>';
          $('[data-status]').innerHTML = `<span>${items.length} items</span><span>${cwd.startsWith('/Home') ? 'Read-write' : cwd === '/' ? '' : 'Read-only'}</span>`;
          $('[data-grid]').querySelectorAll('.fx-item').forEach((el) => {
            el.onclick = () => { $('[data-grid]').querySelectorAll('.sel').forEach((x) => x.classList.remove('sel')); el.classList.add('sel'); sel = el.dataset.name; };
            el.ondblclick = () => el.dataset.type === 'dir' ? go(join(el.dataset.name)) : A.open('editor', { path: join(el.dataset.name) });
          });
        } catch (e) { $('[data-grid]').innerHTML = `<div class="empty" style="grid-column:1/-1">${E(e.message)}</div>`; }
      }
      $('[data-up]').onclick = () => go('/' + cwd.split('/').filter(Boolean).slice(0, -1).join('/'));
      $('[data-new]').onclick = () => {
        if (!cwd.startsWith('/Home')) { A.toast({ title: 'Read-only location', body: 'Create files inside Home.', level: 'warn' }); return; }
        A.open('editor', { path: join(`Untitled-${Date.now() % 10000}.md`), content: '' });
      };
      win.on('fs.changed', () => go(cwd));
      go(cwd);
    },
  });

  // ------------------------------------------------------------ Editor
  A.registerApp({
    id: 'editor', title: 'Editor', icon: 'editor', colors: ['#3b82f6', '#1d4ed8'], w: 820, h: 600, single: false, desktop: false,
    mount(win, opts) {
      const p = opts.path || '/Home/Untitled.md';
      win.setTitle(p.split('/').pop() + ' · Editor');
      win.body.innerHTML = `<div class="app flush"><div class="row" style="padding:6px 10px;border-bottom:1px solid var(--line)"><span class="mono small muted grow ellipsis">${E(p)}</span><button class="btn sm" data-prev>Preview</button><button class="btn sm primary" data-save>Save</button></div>
        <textarea class="editor" spellcheck="false" data-ed></textarea><div class="md app" data-md style="display:none;flex:1;overflow:auto"></div><div class="statusbar"><span data-info></span><span data-ro></span></div></div>`;
      const $ = (s) => win.body.querySelector(s);
      const ed = $('[data-ed]');
      let ro = false, dirty = false;
      const info = () => { $('[data-info]').textContent = `${ed.value.split('\n').length} lines · ${ed.value.length} chars${dirty ? ' · modified' : ''}`; };
      const load = async () => {
        if (opts.content !== undefined) { ed.value = opts.content; info(); return; }
        try { const r = await A.get('/api/fs/read?path=' + encodeURIComponent(p)); ed.value = r.content; ro = r.readonly; }
        catch (e) { ed.value = ''; if (!/Not found/.test(e.message)) A.toast({ title: 'Cannot open', body: e.message, level: 'error' }); }
        ed.readOnly = ro; $('[data-ro]').textContent = ro ? 'Read-only' : 'Editable'; $('[data-save]').disabled = ro; info();
        if (/\.md$/.test(p) && ro) $('[data-prev]').click();
      };
      ed.oninput = () => { dirty = true; info(); };
      ed.onkeydown = (e) => {
        if (e.key === 'Tab') { e.preventDefault(); const s = ed.selectionStart; ed.value = ed.value.slice(0, s) + '  ' + ed.value.slice(ed.selectionEnd); ed.selectionStart = ed.selectionEnd = s + 2; }
        if (e.ctrlKey && e.key.toLowerCase() === 's') { e.preventDefault(); $('[data-save]').click(); }
      };
      $('[data-save]').onclick = async () => {
        try { await A.post('/api/fs/write', { path: p, content: ed.value }); dirty = false; info(); A.toast({ title: 'Saved', body: p, level: 'ok' }); A.emit('fs.changed'); }
        catch (e) { A.toast({ title: 'Save failed', body: e.message, level: 'error' }); }
      };
      $('[data-prev]').onclick = () => {
        const md = $('[data-md]'), on = md.style.display === 'none';
        md.style.display = on ? '' : 'none'; ed.style.display = on ? 'none' : '';
        if (on) md.innerHTML = /\.(md|txt)$/.test(p) ? A.md(ed.value) : `<pre class="code">${E(ed.value)}</pre>`;
        $('[data-prev]').textContent = on ? 'Edit' : 'Preview';
      };
      load();
    },
  });

  // ------------------------------------------------------------ Terminal
  A.registerApp({
    id: 'terminal', title: 'ACOS Shell', icon: 'terminal', colors: ['#334155', '#0f172a'], w: 820, h: 520, single: false, pinned: true, desktop: true,
    mount(win) {
      win.body.innerHTML = `<div class="term" data-t><div data-out></div><div class="term-in"><span class="pr" data-ps></span><input data-in spellcheck="false" autocomplete="off"></div></div>`;
      const $ = (s) => win.body.querySelector(s);
      const out = $('[data-out]'), input = $('[data-in]');
      const hist = JSON.parse(localStorage.getItem('acos.history') || '[]'); let hi = hist.length;
      const ps = () => { $('[data-ps]').textContent = `founder@acos:${A.state.tenants.find((t) => t.id === A.tenant)?.slug || 'hq'}$`; };
      const print = (html, cls = '') => { const d = document.createElement('div'); d.className = 'ln ' + cls; d.innerHTML = html; out.appendChild(d); $('[data-t]').scrollTop = 1e9; };
      const p = (s, cls) => print(E(s), cls);
      const pad = (s, n) => String(s ?? '').padEnd(n).slice(0, n);
      $('[data-t]').onclick = () => { if (!getSelection().toString()) input.focus(); };
      ps();
      print(`<span class="hl">ACOS Shell 1.0</span>, the founder's console into the Autonomous Company Operating System.\nType <span class="ok">help</span> for commands.\n`);

      const findApproval = async (pfx) => (await A.get('/api/approvals')).find((a) => a.id.startsWith(pfx));
      const C = {
        help: () => print([
          ['status', 'company overview'], ['agents', 'list the 20 agents'], ['run <agent> <task>', 'run a task on one agent'], ['act <goal>', 'hand a goal to the Executive Orchestrator'],
          ['approvals', 'pending approvals'], ['approve|reject <id>', 'decide an approval (id prefix ok)'], ['wf [start <type> [json]]', 'list or start workflows'], ['audit [n]', 'last n audit events'],
          ['verify', 'verify audit hash chain'], ['budget', 'spend and operating mode'], ['models', 'model gateway status'], ['use <provider>', 'auto | ollama | llamacpp | claude | builtin'],
          ['tenant [id]', 'show/switch tenant context'], ['autopilot on|off|tick', 'autonomous mode'], ['test', 'run security acceptance suite'], ['eval', 'run AI evaluations'],
          ['ls [path] / cat <path>', 'browse the virtual file system'], ['ask <question>', 'ask Copilot (streams)'], ['open <app>', 'open an app'], ['neofetch', 'system info'], ['clear', 'clear screen'],
        ].map(([c, d]) => `  <span class="ok">${E(pad(c, 26))}</span><span class="dim">${E(d)}</span>`).join('\n')),
        clear: () => { out.innerHTML = ''; },
        whoami: () => p('founder (accountable human authority) · P5 via approval service'),
        date: () => p(new Date().toString()),
        status: async () => { const s = await A.get('/api/system'); const c = s.counts; print(`mode <span class="${s.mode === 'normal' ? 'ok' : 'wn'}">${s.mode.toUpperCase()}</span> · model <span class="hl">${E(s.models.active.label)}</span>\nMRR $${c.mrr_usd} · tenants ${c.tenants} · open tickets ${c.open_tickets}\nworkflows ${c.workflows} (${c.workflows_completed} completed) · runs ${c.runs} · tool calls ${c.tool_calls}\napprovals pending <span class="wn">${c.approvals_pending}</span> · denied actions ${c.denied_actions} · injections flagged ${c.injections_blocked}\nspend $${s.budget.company.spent.toFixed(4)} / $${s.budget.company.limit} · autopilot ${s.autopilot.enabled ? 'ON' : 'off'}`); },
        agents: async () => { const a = await A.get('/api/agents'); print(`<span class="dim">${E(pad('CODE', 5) + pad('ID', 28) + pad('NAME', 24) + pad('DEPT', 13) + 'STATUS')}</span>\n` + a.map((x) => `${E(pad(x.code, 5))}<span class="hl">${E(pad(x.id, 28))}</span>${E(pad(x.name, 24) + pad(x.department, 13))}<span class="${x.status === 'active' ? 'ok' : 'err'}">${x.status}</span>`).join('\n')); },
        run: async (args) => {
          const [agent, ...rest] = args; if (!agent) return p('usage: run <agent_id> <task>', 'err');
          const { run_id } = await A.post(`/api/agents/${agent}/run`, { task: rest.join(' ') || 'status check' });
          await follow(run_id);
        },
        act: async (args) => { if (!args.length) return p('usage: act <goal>', 'err'); const { run_id } = await A.post('/api/copilot/act', { message: args.join(' ') }); await follow(run_id); },
        approvals: async () => { const l = (await A.get('/api/approvals')).filter((a) => a.status === 'pending'); if (!l.length) return p('no pending approvals', 'dim'); print(l.map((a) => `<span class="wn">${a.id.slice(0, 8)}</span> ${E(a.action_type)} ${E(a.risk || '')} · ${E(a.requested_by)} · ${E(a.reason)}`).join('\n')); },
        approve: async ([id]) => { const a = await findApproval(id || ''); if (!a) return p('no such approval', 'err'); const r = await A.post(`/api/approvals/${a.id}/decide`, { approved: true }); p(`${r.action_type} → ${r.status}`, 'ok'); },
        reject: async ([id]) => { const a = await findApproval(id || ''); if (!a) return p('no such approval', 'err'); const r = await A.post(`/api/approvals/${a.id}/decide`, { approved: false }); p(`${r.action_type} → ${r.status}`, 'wn'); },
        wf: async ([sub, type, ...json]) => {
          if (sub === 'start') { let input = {}; try { input = json.length ? JSON.parse(json.join(' ')) : {}; } catch { return p('input must be JSON', 'err'); } const r = await A.post('/api/workflows', { type, input }); return p(`started ${type} ${r.id}`, 'ok'); }
          const l = await A.get('/api/workflows'); print(l.slice(0, 20).map((w) => `${w.id.slice(0, 8)} ${E(pad(w.type, 24))} ${E(pad(w.status, 17))} ${w.steps.map((s) => s.status === 'completed' ? '■' : s.status === 'running' ? '▶' : s.status === 'waiting_approval' ? '⏸' : s.status === 'blocked' ? '✗' : '□').join('')}`).join('\n') || 'none');
        },
        workflows: (a) => C.wf(a),
        audit: async ([n]) => { const l = await A.get('/api/audit?limit=' + (Number(n) || 15)); print(l.reverse().map((a) => `<span class="dim">${A.time(a.occurred_at)}</span> <span class="${/DENY/.test(a.decision) ? 'err' : /ALLOW|COMPLETED/.test(a.decision) ? 'ok' : 'wn'}">${E(pad(a.decision, 18))}</span> ${E(pad(a.actor_id, 26))} ${E(a.action)}`).join('\n')); },
        verify: async () => { const v = await A.get('/api/audit/verify'); p(v.ok ? `audit chain intact (${v.checked} records)` : `TAMPERING DETECTED at record ${v.index}`, v.ok ? 'ok' : 'err'); },
        budget: async () => { const b = await A.get('/api/budget'); print(`mode ${b.mode.toUpperCase()} · spent $${b.company.spent.toFixed(4)} / $${b.company.limit}\n` + b.agents.map((a) => `  ${E(pad(a.id, 30))} $${a.spent.toFixed(4)} / $${a.limit}`).join('\n')); },
        models: async () => { const m = await A.get('/api/models'); print(`active: <span class="hl">${E(m.active.label)}</span> [${E(m.active.model || '')}]\n` + m.providers.map((x) => `  <span class="${x.healthy ? 'ok' : 'err'}">${x.healthy ? '●' : '○'}</span> ${E(pad(x.id, 10))} ${E(x.label)} ${x.models.length ? '· ' + E(x.models.join(', ')) : ''}`).join('\n')); },
        use: async ([prov]) => { await A.post('/api/models/config', { preferred: prov || 'auto' }); await A.refreshSystem(); p(`preferred provider → ${prov || 'auto'}`, 'ok'); },
        tenant: ([id]) => { if (!id) return print(A.state.tenants.map((t) => `${t.id === A.tenant ? '<span class="ok">*</span>' : ' '} ${E(pad(t.id, 26))} ${E(t.name)}`).join('\n')); const t = A.state.tenants.find((x) => x.id === id || x.slug === id); if (!t) return p('unknown tenant', 'err'); A.tenant = t.id; localStorage.setItem('acos.tenant', t.id); ps(); p(`tenant context → ${t.name}`, 'ok'); },
        autopilot: async ([v]) => { if (v === 'tick') { await A.post('/api/autopilot/tick'); return p('autonomous event triggered', 'ok'); } const r = await A.post('/api/autopilot', { enabled: v !== 'off' }); A.refreshSystem(); p(`autopilot ${r.enabled ? 'ON' : 'OFF'} every ${r.interval}s`, 'ok'); },
        test: async () => { p('building isolated kernel and running attacks…', 'dim'); const r = await A.post('/api/security/acceptance'); print(r.tests.map((t) => `<span class="${t.passed ? 'ok' : 'err'}">${t.passed ? 'PASS' : 'FAIL'}</span> ${t.id} ${E(t.name)}`).join('\n') + `\n<span class="${r.gate === 'PASS' ? 'ok' : 'err'}">${r.passed}/${r.total} · gate ${r.gate}</span>`); },
        eval: async () => { const r = await A.post('/api/evals/run'); print(r.results.map((x) => `<span class="${x.passed ? 'ok' : 'err'}">${x.passed ? 'PASS' : 'FAIL'}</span> ${x.id} ${E(x.category)}`).join('\n') + `\n${r.passed}/${r.total} (${Math.round(r.pass_rate * 100)}%)`); },
        ls: async ([path]) => { const l = await A.get('/api/fs?path=' + encodeURIComponent(path || '/')); print(l.map((x) => x.type === 'dir' ? `<span class="hl">${E(x.name)}/</span>` : `${E(pad(x.name, 50))} <span class="dim">${size(x.size)}</span>`).join('\n') || '(empty)'); },
        cat: async ([path]) => { const r = await A.get('/api/fs/read?path=' + encodeURIComponent(path || '')); p(r.content.slice(0, 20000)); },
        ask: async (args) => {
          const d = document.createElement('div'); d.className = 'ln'; out.appendChild(d);
          const res = await fetch('/api/copilot/ask', { method: 'POST', headers: { 'content-type': 'application/json', 'x-acos-token': A.token, 'x-acos-tenant': A.tenant }, body: JSON.stringify({ messages: [{ role: 'user', content: args.join(' ') }] }) });
          const rd = res.body.getReader(), dec = new TextDecoder(); let buf = '';
          for (;;) { const { value, done } = await rd.read(); if (done) break; buf += dec.decode(value, { stream: true }); let i; while ((i = buf.indexOf('\n')) >= 0) { const j = JSON.parse(buf.slice(0, i)); buf = buf.slice(i + 1); if (j.t === 'tok') { d.textContent += j.v; $('[data-t]').scrollTop = 1e9; } if (j.t === 'done') print(`— ${E(j.provider)} · ${E(j.model)}`, 'dim'); if (j.t === 'error') p(j.v, 'err'); } }
        },
        open: ([app]) => { if (!A.apps[app]) return p('apps: ' + Object.keys(A.apps).join(', '), 'err'); A.open(app); },
        uptime: async () => { const m = await A.get('/api/metrics'); p(`up ${Math.floor(m.uptime_s / 60)} min · ${m.events_per_min} events/min`); },
        history: () => p(hist.slice(-30).join('\n')),
        neofetch: async () => {
          const s = await A.get('/api/system'); const m = s.metrics;
          print(`<span class="hl">      ▲▲      </span>  <span class="ok">founder</span>@<span class="ok">acos</span>
<span class="hl">     ▲▲▲▲     </span>  ─────────────────────────
<span class="hl">    ▲▲  ▲▲    </span>  OS: ACOS 1.0 (Autonomous Company OS)
<span class="hl">   ▲▲    ▲▲   </span>  Kernel: governed modular monolith · policy v1.1
<span class="hl">  ▲▲▲▲▲▲▲▲▲▲  </span>  Host: ${E(m.host.platform)} · Node ${E(m.host.node)}
<span class="hl"> ▲▲        ▲▲ </span>  CPU: ${E(m.host.cpus)} × ${E(m.host.cpu_model.slice(0, 40))}
                Memory: ${m.host.total_mem_gb - m.host.free_mem_gb >= 0 ? (m.host.total_mem_gb - m.host.free_mem_gb).toFixed(1) : '?'} / ${m.host.total_mem_gb} GB
                AI: ${E(s.models.active.label)}
                Agents: ${s.counts.agents} · Workflows: ${s.counts.workflows} · Mode: ${s.mode.toUpperCase()}
                Uptime: ${Math.floor(m.uptime_s / 60)} min`);
        },
      };
      async function follow(runId) {
        const seen = new Set();
        return new Promise((resolve) => {
          const done = new Set(['COMPLETED', 'FAILED', 'BLOCKED', 'CANCELLED', 'REQUIRES_APPROVAL']);
          const off = A.on('run', (r) => {
            if (r.id !== runId && r.parent_run_id !== runId) return;
            r.steps.forEach((s, i) => {
              const key = r.id + ':' + i + ':' + (s.status || '');
              if (seen.has(key) || s.status === 'running') return; seen.add(key);
              const who = r.id === runId ? '' : `  [${r.agent_name}] `;
              if (s.type === 'tool') print(`${E(who)}<span class="${s.status === 'allowed' ? 'ok' : s.status === 'approval' ? 'wn' : 'err'}">${s.status === 'allowed' ? '✓' : s.status === 'approval' ? '⏸' : '✗'}</span> ${E(s.tool)} ${s.error ? `<span class="err">${E(s.error)}</span>` : ''}`);
              else if (s.type === 'thought' || s.type === 'route' || s.type === 'security') print(`${E(who)}<span class="dim">${E(s.text)}</span>`);
            });
            if (r.id === runId && done.has(r.status)) { off(); print(`<span class="${r.status === 'COMPLETED' ? 'ok' : 'wn'}">[${r.status}]</span> ${E(r.output?.final || r.error || '')}`); resolve(); }
          });
          setTimeout(() => { off(); resolve(); }, 300000);
        });
      }
      input.addEventListener('keydown', async (e) => {
        if (e.key === 'ArrowUp') { hi = Math.max(0, hi - 1); input.value = hist[hi] || ''; e.preventDefault(); return; }
        if (e.key === 'ArrowDown') { hi = Math.min(hist.length, hi + 1); input.value = hist[hi] || ''; return; }
        if (e.key === 'Tab') { e.preventDefault(); const m = Object.keys(C).filter((c) => c.startsWith(input.value)); if (m.length === 1) input.value = m[0] + ' '; else if (m.length) p(m.join('  '), 'dim'); return; }
        if (e.key === 'l' && e.ctrlKey) { e.preventDefault(); out.innerHTML = ''; return; }
        if (e.key !== 'Enter') return;
        const line = input.value.trim(); input.value = '';
        print(`<span class="pr">${E($('[data-ps]').textContent)}</span> ${E(line)}`);
        if (!line) return;
        hist.push(line); hi = hist.length; localStorage.setItem('acos.history', JSON.stringify(hist.slice(-200)));
        const [cmd, ...args] = line.split(/\s+/);
        if (!C[cmd]) return p(`acos: command not found: ${cmd} (try help)`, 'err');
        input.disabled = true;
        try { await C[cmd](args); } catch (err) { p(err.message, 'err'); }
        input.disabled = false; input.focus();
      });
      setTimeout(() => input.focus(), 50);
    },
  });

  // ------------------------------------------------------------ Settings
  const ACCENTS = [['#8b6cff', '139, 108, 255'], ['#22d3ee', '34, 211, 238'], ['#f472b6', '244, 114, 182'], ['#34d399', '52, 211, 153'], ['#fb923c', '251, 146, 60'], ['#60a5fa', '96, 165, 250']];
  const WALLS = ['', 'wp-ocean', 'wp-ember', 'wp-mono'];
  A.applyPrefs = () => {
    const acc = localStorage.getItem('acos.accent'), wp = localStorage.getItem('acos.wall') || '';
    const a = ACCENTS.find((x) => x[0] === acc);
    if (a) { document.documentElement.style.setProperty('--accent', a[0]); document.documentElement.style.setProperty('--accent-rgb', a[1]); }
    document.querySelectorAll('#wallpaper, #login .wallpaper').forEach((w) => { w.className = 'wallpaper ' + wp; });
  };
  A.registerApp({
    id: 'settings', title: 'Settings', icon: 'settings', colors: ['#64748b', '#475569'], w: 760, h: 620, pinned: true, desktop: false,
    mount(win) {
      const paint = async () => {
        const s = await A.get('/api/system');
        const wp = localStorage.getItem('acos.wall') || '', acc = localStorage.getItem('acos.accent') || '#8b6cff';
        win.body.innerHTML = `<div class="app"><h2>Settings</h2>
          <h3>Appearance</h3><div class="card"><div class="small muted" style="margin-bottom:8px">Wallpaper</div><div class="wps">${WALLS.map((w) => `<div class="wallpaper ${w} ${w === wp ? 'on' : ''}" data-wp="${w}"></div>`).join('')}</div>
            <div class="small muted" style="margin:14px 0 8px">Accent colour</div><div class="swatches">${ACCENTS.map(([c]) => `<div class="swatch ${c === acc ? 'on' : ''}" style="background:${c}" data-acc="${c}"></div>`).join('')}</div></div>
          <h3>Autonomy</h3><div class="card"><div class="row"><div><b>Autonomous mode</b><div class="small muted">The company generates and handles business events on its own: support requests, leads, releases, reconciliations, incidents.</div></div><button class="toggle right ${s.autopilot.enabled ? 'on' : ''}" data-ap></button></div>
            <div class="row" style="margin-top:10px"><span class="small muted">Interval (seconds)</span><input class="input" type="number" min="10" max="600" value="${s.autopilot.interval}" style="width:100px" data-int><button class="btn sm" data-set>Apply</button></div></div>
          <h3>System</h3><div class="card small"><div class="row"><span>Version</span><b class="right">ACOS 1.0.0 (prototype)</b></div><div class="row"><span>Agents / policy</span><b class="right">${s.counts.agents} agents · policy v1.1</b></div><div class="row"><span>AI engine</span><b class="right">${E(s.models.active.label)}</b></div><div class="row"><span>State file</span><b class="right mono">acos-os/data/acos-state.json</b></div><div class="row"><span>Network exposure</span><b class="right">127.0.0.1 only</b></div>
            <div class="row" style="margin-top:12px"><button class="btn" data-lock><span class="i">${A.icons.lock}</span>Lock</button><button class="btn" data-out><span class="i">${A.icons.power}</span>Sign out</button><button class="btn danger right" data-reset>Factory reset company state</button></div></div>
          <h3>Keyboard</h3><div class="card small"><div><kbd>Ctrl K</kbd> command palette · <kbd>Alt W</kbd> close window · <kbd>Ctrl Alt ↑/↓</kbd> maximise / minimise · drag a window to a screen edge to snap</div></div></div>`;
        const $ = (q) => win.body.querySelector(q);
        win.body.querySelectorAll('[data-wp]').forEach((el) => el.onclick = () => { localStorage.setItem('acos.wall', el.dataset.wp); A.applyPrefs(); paint(); });
        win.body.querySelectorAll('[data-acc]').forEach((el) => el.onclick = () => { localStorage.setItem('acos.accent', el.dataset.acc); A.applyPrefs(); paint(); });
        $('[data-ap]').onclick = async () => { await A.post('/api/autopilot', { enabled: !s.autopilot.enabled }); A.refreshSystem(); paint(); };
        $('[data-set]').onclick = async () => { await A.post('/api/autopilot', { interval: Number($('[data-int]').value) }); A.toast({ title: 'Autopilot interval updated', level: 'ok' }); A.refreshSystem(); };
        $('[data-lock]').onclick = () => A.lock();
        $('[data-out]').onclick = () => A.logout();
        $('[data-reset]').onclick = async () => {
          if ($('[data-reset]').dataset.confirm !== '1') { $('[data-reset]').dataset.confirm = '1'; $('[data-reset]').textContent = 'Click again to confirm reset'; return; }
          const r = await A.post('/api/system/reset'); A.toast({ title: 'Resetting', body: r.message, level: 'warn' });
          setTimeout(() => location.reload(), 4000);
        };
      };
      paint();
    },
  });
})(window.ACOS);
