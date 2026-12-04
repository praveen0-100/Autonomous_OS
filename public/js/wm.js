/* ACOS window manager: windows, drag/resize/snap, z-order, taskbar integration. */
'use strict';
(function (A) {
  const layer = () => document.getElementById('windows');
  const wins = [];
  let z = 100, cascade = 0, seq = 0;
  A.wins = wins;

  A.registerApp = (def) => { A.apps[def.id] = Object.assign({ w: 900, h: 600, single: true, colors: ['#7c5cff', '#4f46e5'] }, def); };
  A.appIcon = (id, cls = '') => {
    const a = A.apps[id];
    return `<div class="app-ico ${cls}" style="--c1:${a.colors[0]};--c2:${a.colors[1]}">${A.icons[a.icon] || A.icons.command}</div>`;
  };

  function area() { const r = layer().getBoundingClientRect(); return { w: r.width, h: r.height }; }

  A.open = function (appId, opts = {}) {
    const app = A.apps[appId];
    if (!app) return null;
    if (app.single) {
      const ex = wins.find((w) => w.appId === appId);
      if (ex) { if (ex.min) restore(ex); ex.focus(); if (ex.onReopen) ex.onReopen(opts); return ex; }
    }
    const { w: W, h: H } = area();
    const w = Math.min(opts.w || app.w, W - 40), h = Math.min(opts.h || app.h, H - 30);
    const x = Math.max(10, Math.min(W - w - 10, (W - w) / 2 + (cascade % 6) * 28 - 70));
    const y = Math.max(8, Math.min(H - h - 8, (H - h) / 2 + (cascade % 6) * 24 - 50));
    cascade++;
    const el = document.createElement('div');
    el.className = 'win';
    el.style.cssText = `left:${x}px;top:${y}px;width:${w}px;height:${h}px;z-index:${++z}`;
    el.innerHTML = `<div class="win-bar">${A.appIcon(appId)}<div class="win-title">${A.esc(opts.title || app.title)}</div>
      <div class="win-btns"><button class="mn" title="Minimize"><span class="i">${A.icons.min}</span></button><button class="mx" title="Maximize"><span class="i">${A.icons.max}</span></button><button class="x" title="Close"><span class="i">${A.icons.close}</span></button></div></div>
      <div class="win-body"></div>${['e', 's', 'w', 'se', 'sw'].map((d) => `<div class="rz ${d}" data-d="${d}"></div>`).join('')}`;
    layer().appendChild(el);
    const subs = [], timers = [];
    const win = {
      id: ++seq, appId, el, body: el.querySelector('.win-body'), opts, min: false, max: false,
      setTitle: (t) => { el.querySelector('.win-title').textContent = t; A.emit('wm.change'); },
      on: (ev, fn) => { subs.push(A.on(ev, fn)); },
      every: (ms, fn) => { timers.push(setInterval(fn, ms)); },
      focus: () => focus(win), close: () => close(win), title: () => el.querySelector('.win-title').textContent,
      _cleanup: () => { subs.forEach((u) => u()); timers.forEach(clearInterval); if (win.onClose) win.onClose(); },
    };
    wins.push(win);
    el.addEventListener('mousedown', () => focus(win), true);
    el.querySelector('.x').onclick = () => close(win);
    el.querySelector('.mn').onclick = () => minimize(win);
    el.querySelector('.mx').onclick = () => toggleMax(win);
    const bar = el.querySelector('.win-bar');
    bar.addEventListener('dblclick', (e) => { if (!e.target.closest('.win-btns')) toggleMax(win); });
    bar.addEventListener('mousedown', (e) => { if (!e.target.closest('.win-btns') && e.button === 0) startDrag(win, e); });
    el.querySelectorAll('.rz').forEach((h) => h.addEventListener('mousedown', (e) => startResize(win, e, h.dataset.d)));
    focus(win);
    try { app.mount(win, opts); } catch (e) { win.body.innerHTML = `<div class="empty">App failed to start: ${A.esc(e.message)}</div>`; console.error(e); }
    A.emit('wm.change');
    return win;
  };

  function focus(win) {
    wins.forEach((w) => w.el.classList.toggle('focused', w === win));
    if (+win.el.style.zIndex !== z) win.el.style.zIndex = ++z;
    A.focused = win;
    A.emit('wm.change');
  }
  function close(win) {
    win.el.classList.add('closing');
    win._cleanup();
    setTimeout(() => { win.el.remove(); const i = wins.indexOf(win); if (i >= 0) wins.splice(i, 1); if (A.focused === win) A.focused = null; A.emit('wm.change'); }, 130);
  }
  function minimize(win) {
    win.el.classList.add('minimizing');
    setTimeout(() => { win.el.style.display = 'none'; win.el.classList.remove('minimizing'); win.min = true; win.el.classList.remove('focused'); if (A.focused === win) A.focused = null; A.emit('wm.change'); }, 180);
  }
  function restore(win) { win.el.style.display = ''; win.min = false; focus(win); }
  function toggleMax(win, force) {
    const el = win.el;
    const toMax = force !== undefined ? force : !win.max;
    if (toMax) {
      if (!win.max) win.prev = { left: el.style.left, top: el.style.top, width: el.style.width, height: el.style.height };
      Object.assign(el.style, { left: '0px', top: '0px', width: '100%', height: '100%' });
      win.max = true; el.classList.add('max');
      el.querySelector('.mx .i').innerHTML = A.icons.restore;
    } else if (win.prev) {
      Object.assign(el.style, win.prev);
      win.max = false; el.classList.remove('max');
      el.querySelector('.mx .i').innerHTML = A.icons.max;
    }
  }
  A.wm = { focus, close, minimize, restore, toggleMax };

  // taskbar click semantics
  A.activateApp = function (appId) {
    const list = wins.filter((w) => w.appId === appId);
    if (!list.length) return A.open(appId);
    const top = list.find((w) => w === A.focused);
    if (top && !top.min) return minimize(top);
    const target = list.find((w) => w.min) || list[0];
    if (target.min) restore(target); else focus(target);
  };

  // ------------------------------------------------------------- drag + snap
  const preview = () => document.getElementById('snapPreview');
  function startDrag(win, e) {
    e.preventDefault();
    const el = win.el;
    let sx = e.clientX, sy = e.clientY, ox = el.offsetLeft, oy = el.offsetTop, snap = null, moved = false;
    const { w: W, h: H } = area();
    const mm = (ev) => {
      if (!moved && Math.abs(ev.clientX - sx) + Math.abs(ev.clientY - sy) < 4) return;
      if (!moved && win.max) {
        // pull a maximised window out under the cursor
        toggleMax(win, false);
        const ww = el.offsetWidth;
        ox = Math.max(0, ev.clientX - ww / 2); oy = 0; sx = ev.clientX; sy = ev.clientY;
      }
      moved = true;
      el.style.left = Math.min(W - 80, Math.max(-el.offsetWidth + 120, ox + ev.clientX - sx)) + 'px';
      el.style.top = Math.min(H - 38, Math.max(0, oy + ev.clientY - sy)) + 'px';
      const p = preview();
      snap = ev.clientX < 6 ? 'left' : ev.clientX > window.innerWidth - 6 ? 'right' : ev.clientY < 4 ? 'max' : null;
      if (snap) {
        p.style.display = 'block';
        Object.assign(p.style, snap === 'left' ? { left: '6px', top: '6px', width: W / 2 - 9 + 'px', height: H - 12 + 'px' } : snap === 'right' ? { left: W / 2 + 3 + 'px', top: '6px', width: W / 2 - 9 + 'px', height: H - 12 + 'px' } : { left: '6px', top: '6px', width: W - 12 + 'px', height: H - 12 + 'px' });
      } else p.style.display = 'none';
    };
    const mu = () => {
      document.removeEventListener('mousemove', mm); document.removeEventListener('mouseup', mu);
      preview().style.display = 'none';
      if (snap === 'max') toggleMax(win, true);
      else if (snap) {
        win.prev = { left: ox + 'px', top: oy + 'px', width: el.style.width, height: el.style.height };
        Object.assign(el.style, { left: snap === 'left' ? '0px' : W / 2 + 'px', top: '0px', width: W / 2 + 'px', height: H + 'px' });
      }
    };
    document.addEventListener('mousemove', mm); document.addEventListener('mouseup', mu);
  }
  function startResize(win, e, d) {
    e.preventDefault(); e.stopPropagation();
    if (win.max) return;
    const el = win.el, sx = e.clientX, sy = e.clientY, r = { x: el.offsetLeft, y: el.offsetTop, w: el.offsetWidth, h: el.offsetHeight };
    const mm = (ev) => {
      const dx = ev.clientX - sx, dy = ev.clientY - sy;
      if (d.includes('e')) el.style.width = Math.max(360, r.w + dx) + 'px';
      if (d.includes('s')) el.style.height = Math.max(240, r.h + dy) + 'px';
      if (d.includes('w')) { const nw = Math.max(360, r.w - dx); el.style.width = nw + 'px'; el.style.left = r.x + (r.w - nw) + 'px'; }
    };
    const mu = () => { document.removeEventListener('mousemove', mm); document.removeEventListener('mouseup', mu); };
    document.addEventListener('mousemove', mm); document.addEventListener('mouseup', mu);
  }

  // keyboard: Alt+W closes focused window, Win+Arrow style snaps with Ctrl+Alt+Arrows
  document.addEventListener('keydown', (e) => {
    const f = A.focused;
    if (!f) return;
    if (e.altKey && e.key.toLowerCase() === 'w') { e.preventDefault(); close(f); }
    if (e.ctrlKey && e.altKey && e.key === 'ArrowUp') { e.preventDefault(); toggleMax(f, true); }
    if (e.ctrlKey && e.altKey && e.key === 'ArrowDown') { e.preventDefault(); if (f.max) toggleMax(f, false); else minimize(f); }
  });
})(window.ACOS);
