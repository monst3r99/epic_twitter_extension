/*
 * Feed Firewall: unified on-page ⛨ controls and window (what was caught and why, caught-post mode, and quick filters).
 * Docks natively inside xrev's bottom bar (#xrev-toolbar > #xfw-bar-slot) in Auto mode so there is zero overlap
 * across floating bars, or runs as a draggable floating dock when xrev is off or Floating mode is chosen.
 */
(() => {
  'use strict';
  const FW = globalThis.__xfw;
  if (!FW || FW.ui) return;
  const { log, info, revealed, shown, post, refreshAll, applyFeedWidth, markNotSlop, neverFilter } = FW;

  let host = null;
  let root = null;
  let panelOpen = false;
  let winTab = 'caught'; // 'caught' | 'filters'

  const UI_CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .wrap { position: fixed; z-index: 2147482950; display: inline-flex; align-items: center; gap: 5px; touch-action: none;
            font: 13px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; color: var(--fg); }
    .chip { display: inline-flex; align-items: center; gap: 6px; padding: 6px 11px; border-radius: 999px; border: 1px solid var(--line);
            background: var(--bg); color: var(--fg); cursor: pointer; box-shadow: 0 3px 12px rgba(0,0,0,.28); font: inherit; font-weight: 600; white-space: nowrap; }
    .chip:hover, .chip.open { border-color: var(--accent); }
    .chip.mini { position: relative; width: 34px; height: 34px; padding: 0; justify-content: center; border-radius: 50%; font-size: 16px; }
    .chip.mini .dot { position: absolute; right: 2px; top: 2px; width: 8px; height: 8px; box-shadow: 0 0 0 2px var(--bg); }
    .dock-btn { display: inline-flex; align-items: center; justify-content: center; gap: 4px; padding: 6px 10px; border-radius: 999px; border: 1px solid var(--line);
                background: var(--bg); color: var(--fg2); cursor: pointer; box-shadow: 0 3px 12px rgba(0,0,0,.28); font: 600 12px/1.35 system-ui, sans-serif; white-space: nowrap; }
    .dock-btn.mini { width: 34px; height: 34px; padding: 0; border-radius: 50%; font-size: 14px; }
    .dock-btn:hover { border-color: var(--accent); color: var(--fg); }
    .dock-btn[hidden] { display: none; }
    .dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); flex: none; }
    .dot.bad { background: var(--bad); } .dot.off { background: var(--muted); } .dot.warn { background: var(--warn); }
    .chip.dragging { cursor: grabbing; opacity: .85; }

    .win { position: fixed; z-index: 2147483001; display: flex; flex-direction: column; min-width: 310px; min-height: 240px;
           background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 14px; overflow: hidden;
           box-shadow: 0 14px 44px rgba(0,0,0,.44); font: 13px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif; }
    .win[hidden] { display: none; }
    .win.moving, .win.sizing { user-select: none; }
    .tb { flex: none; display: flex; align-items: center; gap: 4px; padding: 7px 7px 7px 12px; border-bottom: 1px solid var(--line);
          background: var(--bg2); cursor: move; user-select: none; touch-action: none; }
    .tb .title { flex: 1; min-width: 0; font-weight: 700; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .ib { flex: none; height: 28px; min-width: 28px; padding: 0 8px; display: inline-flex; align-items: center; justify-content: center; gap: 4px; border-radius: 7px;
          border: 1px solid transparent; background: transparent; color: var(--fg2); cursor: pointer; font: 600 12px/1 system-ui, sans-serif; }
    .ib[hidden] { display: none; }
    .ib.on { color: var(--ok); }
    .ib.paused { color: var(--warn); }
    .ib:hover { background: var(--pill); color: var(--fg); }
    .ib.sym { font-size: 15px; padding: 0; width: 28px; }
    .ib.close:hover { background: var(--bad); color: #fff; }
    .head { flex: none; padding: 8px 12px; border-bottom: 1px solid var(--line); display: grid; gap: 5px; background: var(--bg); }
    .row { display: flex; align-items: center; justify-content: space-between; gap: 8px; flex-wrap: wrap; }
    .muted { color: var(--muted); }
    .status { font-size: 12px; } .status.bad { color: var(--bad); font-weight: 600; } .status.warn { color: var(--warn, #ffad1f); font-weight: 600; }

    .wtabs { flex: none; display: flex; gap: 4px; padding: 6px 10px; border-bottom: 1px solid var(--line); background: var(--bg2); }
    .wtab { flex: 1; padding: 5px 10px; border-radius: 8px; border: 1px solid transparent; background: transparent; color: var(--muted);
            font: 600 12px/1.25 system-ui, sans-serif; cursor: pointer; text-align: center; }
    .wtab:hover { color: var(--fg); }
    .wtab.active { background: var(--bg); border-color: var(--line); color: var(--fg); box-shadow: 0 1px 2px rgba(0,0,0,.08); }

    .toast { position: fixed; z-index: 2147483647; width: 300px; max-width: calc(100vw - 16px); box-sizing: border-box; padding: 12px 14px; border-radius: 14px; background: var(--bg); color: var(--fg); border: 2px solid var(--warn); box-shadow: 0 8px 28px rgba(0,0,0,.35); font: 13px/1.4 system-ui, -apple-system, 'Segoe UI', sans-serif; }
    .toast .tt { font-weight: 800; padding-right: 18px; }
    .toast .tm { color: var(--fg2); margin-top: 3px; }
    .toast .tx { position: absolute; top: 6px; right: 8px; border: 0; background: none; color: var(--muted); cursor: pointer; font-size: 14px; }
    .toast .tb2 { display: flex; flex-direction: column; gap: 6px; margin-top: 10px; }
    .toast .tb2 button { border: 1px solid var(--line); background: var(--bg2); color: var(--fg); border-radius: 999px; padding: 6px 10px; cursor: pointer; font: inherit; font-weight: 600; }
    .toast .tb2 button.primary { background: var(--accent); border-color: var(--accent); color: #fff; }
    .toast .rem { display: flex; align-items: center; gap: 6px; margin-top: 8px; color: var(--muted); font-size: 12px; cursor: pointer; }

    .list, .fil { scrollbar-width: thin; scrollbar-color: var(--line) transparent; }
    .list { flex: 1 1 auto; overflow: auto; min-height: 0; padding: 2px 0; }
    .list[hidden], .fil[hidden] { display: none; }
    .item { padding: 9px 12px; border-bottom: 1px solid var(--line2); display: grid; gap: 5px; }
    .item.restored { opacity: .68; }
    .who { font-weight: 600; font-size: 12.5px; }
    .text { color: var(--fg2); display: -webkit-box; -webkit-line-clamp: 3; -webkit-box-orient: vertical; overflow: hidden; white-space: pre-wrap; word-break: break-word; font-size: 12.5px; }
    .why { display: flex; flex-wrap: wrap; gap: 4px; }
    .pill { font-size: 11px; padding: 1px 7px; border-radius: 999px; background: var(--pill); color: var(--fg2); font-weight: 600; }
    .pill.net { background: transparent; border: 1px solid var(--line); color: var(--muted); font-weight: 400; }
    .acts { display: flex; gap: 6px; flex-wrap: wrap; }
    .sws { display: flex; gap: 6px; flex-wrap: wrap; align-items: center; margin-bottom: 7px; }
    .sws .sw { font: inherit; font-size: 12px; font-weight: 600; padding: 3px 10px; border-radius: 999px; border: 1px solid var(--line); background: transparent; color: var(--muted); cursor: pointer; }
    .sws .sw::before { content: '○ '; }
    .sws .sw.on { color: var(--ok); border-color: var(--ok); }
    .sws .sw.on::before { content: '● '; }
    button.b, a.b { font: inherit; font-size: 11.5px; font-weight: 600; padding: 3px 10px; border-radius: 999px; border: 1px solid var(--line); background: transparent; color: var(--fg); cursor: pointer; text-decoration: none; display: inline-flex; align-items: center; }
    button.b:hover, a.b:hover { border-color: var(--accent); }
    button.b.on { background: var(--accent); border-color: var(--accent); color: #fff; }
    button.b:disabled { opacity: .6; cursor: default; }
    .empty { padding: 22px 14px; color: var(--muted); text-align: center; }

    .fil { flex: 1 1 auto; overflow: auto; min-height: 0; padding: 10px 12px 12px; }
    .frow { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 0; font-size: 12.5px; border-bottom: 1px solid var(--line2); }
    .frow:last-of-type { border-bottom: 0; }
    .fsw { display: inline-flex; align-items: center; gap: 8px; min-width: 0; cursor: pointer; flex: 1; }
    .fsw input { accent-color: var(--accent); margin: 0; }
    .frow.all, .mrow { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 5px 0 8px; margin-bottom: 2px; border-bottom: 1px solid var(--line); font-size: 12.5px; font-weight: 700; }
    .look { display: flex; align-items: center; gap: 8px; padding: 6px 0; font-size: 12.5px; border-bottom: 1px solid var(--line2); }
    .look input[type="range"] { flex: 1; min-width: 60px; margin: 0; accent-color: #e85054; cursor: pointer; }
    .look output { width: 28px; text-align: right; color: var(--muted); font-variant-numeric: tabular-nums; }
    .look .fsw { flex: none; }
    .win select.act-mixed { color: inherit; }
    .fname { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .win select { font: inherit; font-size: 12px; padding: 4px 7px; border-radius: 8px; border: 1px solid var(--line); background: var(--bg); color: var(--fg); cursor: pointer; max-width: 100%; }
    .win select:disabled { opacity: .5; cursor: default; }
    .win select.act { font-weight: 700; border-radius: 999px; padding: 2px 8px; }
    .win select.act-hide { color: var(--bad); }
    .win select.act-collapse { color: var(--warn); }
    .win select.act-stamp, .win select.act-blur_stamp, .win select.act-blur { color: #ff5a66; }
    .note { font-size: 11.5px; margin-top: 8px; line-height: 1.4; }
    .lrow { display: flex; align-items: center; justify-content: space-between; gap: 8px; font-size: 12px; flex-wrap: wrap; }
    .rz { position: absolute; z-index: 3; touch-action: none; }
    .rz.n { top: 0; left: 12px; right: 12px; height: 6px; cursor: ns-resize; }
    .rz.s { bottom: 0; left: 12px; right: 12px; height: 6px; cursor: ns-resize; }
    .rz.e { right: 0; top: 12px; bottom: 12px; width: 6px; cursor: ew-resize; }
    .rz.w { left: 0; top: 12px; bottom: 12px; width: 6px; cursor: ew-resize; }
    .rz.ne, .rz.nw, .rz.se, .rz.sw { width: 14px; height: 14px; }
    .rz.ne { right: 0; top: 0; cursor: nesw-resize; } .rz.nw { left: 0; top: 0; cursor: nwse-resize; }
    .rz.se { right: 0; bottom: 0; cursor: nwse-resize; } .rz.sw { left: 0; bottom: 0; cursor: nesw-resize; }
    .grip { position: absolute; right: 3px; bottom: 3px; width: 9px; height: 9px; pointer-events: none; opacity: .55;
            background: linear-gradient(135deg, transparent 45%, var(--muted) 45%, var(--muted) 55%, transparent 55%, transparent 70%, var(--muted) 70%, var(--muted) 80%, transparent 80%); }
  `;

  function theme() {
    let dark = true;
    try {
      const bg = getComputedStyle(document.body).backgroundColor;
      const m = bg.match(/\d+/g);
      if (m && m.length >= 3) dark = 0.299 * +m[0] + 0.587 * +m[1] + 0.114 * +m[2] < 128;
    } catch {}
    return dark
      ? 'color-scheme:dark;--bg:#15181c;--bg2:#1b1f24;--fg:#e7e9ea;--fg2:#c4c8cc;--muted:#8b98a5;--line:#2f3336;--line2:#202327;--pill:#22303c;--accent:#1d9bf0;--ok:#00ba7c;--bad:#f4212e;--warn:#ffad1f'
      : 'color-scheme:light;--bg:#ffffff;--bg2:#f7f9f9;--fg:#0f1419;--fg2:#3a4248;--muted:#536471;--line:#cfd9de;--line2:#eff3f4;--pill:#e8f5fd;--accent:#1d9bf0;--ok:#00ba7c;--bad:#f4212e;--warn:#b26b00';
  }

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  let wrap = null;
  let chip = null;
  let logDockBtn = null;
  let win = null;
  let barShieldBtn = null;
  let barLogBtn = null;
  let barSep = null;
  const W = {};

  /** Can we dock cleanly inside xrev's bottom bar (#xrev-toolbar > #xfw-bar-slot)? */
  function xrevSlot() {
    if (FW.cfg.showChip === false || FW.cfg.dockMode === 'float') return null;
    const tb = document.getElementById('xrev-toolbar');
    const slot = document.getElementById('xfw-bar-slot');
    if (!tb || !slot || tb.hidden || tb.classList.contains('xrev-min') || getComputedStyle(tb).display === 'none') return null;
    return slot;
  }

  function activeAnchorRect() {
    const slot = xrevSlot();
    if (slot && barShieldBtn && barShieldBtn.isConnected) return barShieldBtn.getBoundingClientRect();
    if (FW.cfg.showChip !== false && wrap && wrap.style.display !== 'none') return wrap.getBoundingClientRect();
    return { left: innerWidth - 160, right: innerWidth - 14, top: innerHeight - 60, bottom: innerHeight - 24, width: 120, height: 34 };
  }

  function toggleGrabberMenu(anchorEl) {
    const r0 = anchorEl && anchorEl.getBoundingClientRect?.();
    const rect = r0 && (r0.width > 0 || r0.height > 0) ? r0 : activeAnchorRect();
    if (panelOpen && !FW.cfg.panel) setPanelOpen(false);
    document.dispatchEvent(new CustomEvent('xfw:toggle-xlog', { detail: JSON.stringify({ left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }) }));
  }

  function syncBarSlot() {
    const slot = document.getElementById('xfw-bar-slot');
    if (!slot) return false;
    const active = xrevSlot();
    if (!active) {
      slot.hidden = true;
      return false;
    }
    if (!barShieldBtn || !barShieldBtn.isConnected) {
      slot.textContent = '';
      barShieldBtn = el('button', 'xfw-tb-btn xfw-tb-shield');
      barShieldBtn.type = 'button';
      barShieldBtn.addEventListener('click', () => setPanelOpen(!panelOpen));
      barLogBtn = el('button', 'xfw-tb-btn xfw-tb-log');
      barLogBtn.type = 'button';
      barLogBtn.hidden = true;
      barLogBtn.addEventListener('click', () => toggleGrabberMenu(barLogBtn));
      barSep = el('span', 'xrev-sep');
      slot.append(barShieldBtn, barLogBtn, barSep);
    }
    slot.hidden = false;

    const filtered = filteredCount();
    const dotCls = 'xfw-tb-dot' + (!FW.cfg.enabled ? ' off' : !FW.status.ok ? ' bad' : FW.status.warn ? ' warn' : '');
    barShieldBtn.textContent = '';
    barShieldBtn.append(
      el('span', dotCls),
      el('span', '', FW.cfg.chipMini ? '⛨' : FW.cfg.allOn === false ? '⛨ Off' : !FW.cfg.enabled ? '⛨' : `⛨ ${filtered}`),
    );
    barShieldBtn.setAttribute('aria-pressed', String(panelOpen));
    barShieldBtn.title = chip?.title || 'Feed Firewall';

    const h = document.documentElement;
    const grabOn = h?.getAttribute('data-xfw-grabber') === 'on' && (h?.getAttribute('data-xfw-grabber-pos') || 'fw') === 'fw';
    barLogBtn.hidden = !grabOn;
    if (grabOn) {
      const n = h?.getAttribute('data-xfw-grabber-count') || '0';
      const rec = h?.getAttribute('data-xfw-grabber-on') !== '0';
      barLogBtn.textContent = FW.cfg.chipMini ? '📋' : `📋 ${n}`;
      barLogBtn.title = `Post logger (${n} captured${rec ? '' : ', paused'}) — click to copy or export`;
    }
    return true;
  }

  function ensureUI() {
    if (host || !document.body) return;
    host = document.createElement('feed-firewall');
    host.setAttribute('data-feed-firewall-ui', '1');
    root = host.attachShadow({ mode: 'open' });
    root.innerHTML = `<style>${UI_CSS}</style><div class="wrap"><button class="chip" type="button"></button><button class="dock-btn log-btn" type="button" hidden></button></div><div class="win" role="dialog" aria-label="Feed Firewall" hidden></div>`;
    wrap = root.querySelector('.wrap');
    chip = root.querySelector('.chip');
    logDockBtn = root.querySelector('.log-btn');
    win = root.querySelector('.win');
    buildWindow();

    logDockBtn.addEventListener('click', () => toggleGrabberMenu(logDockBtn));

    let drag = null;
    chip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      const r = wrap.getBoundingClientRect();
      drag = { x0: e.clientX, y0: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
      try {
        chip.setPointerCapture(e.pointerId);
      } catch {}
    });
    chip.addEventListener('pointermove', (e) => {
      if (!drag) return;
      if (!drag.moved && Math.hypot(e.clientX - drag.x0, e.clientY - drag.y0) < 5) return;
      drag.moved = true;
      chip.classList.add('dragging');
      const left = clamp(e.clientX - drag.dx, 0, innerWidth - wrap.offsetWidth);
      const top = clamp(e.clientY - drag.dy, 0, innerHeight - wrap.offsetHeight);
      Object.assign(wrap.style, { left: `${left}px`, top: `${top}px`, right: 'auto', bottom: 'auto' });
      if (panelOpen && !FW.cfg.panel) layoutWin();
    });
    const endDrag = (e) => {
      if (!drag) return;
      const d = drag;
      drag = null;
      chip.classList.remove('dragging');
      try {
        chip.releasePointerCapture(e.pointerId);
      } catch {}
      if (d.moved) {
        const r = wrap.getBoundingClientRect();
        FW.cfg.chip = { x: +(r.left / innerWidth).toFixed(4), y: +(r.top / innerHeight).toFixed(4) };
        post({ t: 'chipPos', pos: FW.cfg.chip });
        placeChip();
        chip.dataset.justDragged = '1';
        setTimeout(() => delete chip.dataset.justDragged, 0);
      }
    };
    chip.addEventListener('pointerup', endDrag);
    chip.addEventListener('pointercancel', endDrag);
    chip.addEventListener('click', () => {
      if (chip.dataset.justDragged) return;
      setPanelOpen(!panelOpen);
    });

    addEventListener(
      'resize',
      () => {
        placeChip();
        if (panelOpen) layoutWin();
      },
      { passive: true },
    );

    new MutationObserver(() => {
      renderChip();
      placeChip();
      if (panelOpen && W.logBtn) syncLogBtn();
    }).observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-xfw-grabber', 'data-xfw-grabber-count', 'data-xfw-grabber-on', 'data-xfw-grabber-pos', 'data-xfw-xrev', 'class'],
    });

    // Also watch #xrev-toolbar appearing or minimizing/expanding so Auto dock transitions smoothly.
    let watchedTb = null;
    const tbObserver = new MutationObserver(() => {
      renderChip();
      placeChip();
    });
    const bindTb = () => {
      const tb = document.getElementById('xrev-toolbar');
      if (tb === watchedTb) return;
      tbObserver.disconnect();
      watchedTb = tb;
      if (tb) tbObserver.observe(tb, { attributes: true, attributeFilter: ['class', 'hidden', 'style'] });
      renderChip();
      placeChip();
    };
    setTimeout(bindTb, 300);
    setTimeout(bindTb, 1500);
    setInterval(bindTb, 3000);

    document.addEventListener('xfw:toggle-panel', () => setPanelOpen(!panelOpen));
    document.addEventListener('xfw:xrev-settings-opened', () => {
      if (panelOpen && !FW.cfg.panel) setPanelOpen(false);
    });

    let overHost = false;
    host.addEventListener('pointerenter', () => (overHost = true));
    host.addEventListener('pointerleave', () => (overHost = false));
    const xrevOpen = () => !!document.querySelector('.xrev-open, .xrev-mini, #xrev-settings:not([hidden])');
    window.addEventListener(
      'keydown',
      (e) => {
        if (e.key !== 'Escape' || !panelOpen) return;
        const a = document.activeElement;
        if (a && a !== host && (a.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName))) return;
        const mine = overHost || a === host;
        if (!mine && xrevOpen()) return;
        if (mine) e.stopImmediatePropagation();
        setPanelOpen(false);
      },
      true,
    );
    document.documentElement.appendChild(host);
    applyFeedWidth();
    renderChip();
    placeChip();
  }

  function setPanelOpen(open) {
    panelOpen = !!open;
    win.hidden = !panelOpen;
    chip.classList.toggle('open', panelOpen);
    chip.setAttribute('aria-expanded', String(panelOpen));
    if (barShieldBtn) barShieldBtn.setAttribute('aria-pressed', String(panelOpen));
    if (panelOpen) {
      if (!FW.cfg.panel) {
        try {
          document.dispatchEvent(new Event('xfw:close-xrev-settings'));
          document.dispatchEvent(new Event('xfw:close-xlog'));
        } catch {}
      }
      renderPanel();
    }
  }

  function setWinTab(tab) {
    winTab = tab === 'filters' ? 'filters' : 'caught';
    if (!W.tabCaught) return;
    W.tabCaught.classList.toggle('active', winTab === 'caught');
    W.tabFilters.classList.toggle('active', winTab === 'filters');
    W.list.hidden = winTab !== 'caught';
    W.fil.hidden = winTab !== 'filters';
    if (panelOpen) layoutWin();
  }

  function syncLogBtn() {
    const h = document.documentElement;
    const on = h?.getAttribute('data-xfw-grabber') === 'on';
    const n = h?.getAttribute('data-xfw-grabber-count') || '0';
    const recording = h?.getAttribute('data-xfw-grabber-on') !== '0';
    if (W.logBtn) {
      W.logBtn.hidden = !on;
      W.logBtn.textContent = `📋 ${n}`;
      W.logBtn.title = `Tweet Grabber post log (${n} captured${recording ? '' : ', paused'}) — click to export or configure`;
    }
  }

  /** Judge, xrev and post logger, each with its own switch. The one for everything is in the title bar. */
  function switchRow() {
    const row = el('div', 'sws');
    const h = document.documentElement;
    const runs = { xrev: /^(on|dup)$/.test(h.getAttribute('data-xfw-xrev') || ''), grabber: /^(on|dup)$/.test(h.getAttribute('data-xfw-grabber') || '') };
    const all = FW.cfg.allOn !== false;
    for (const [key, name, on, title] of [
      ['judge', 'Judge', all && !!FW.cfg.enabled, 'AI filters and free rules'],
      ['xrev', 'xrev', all && FW.cfg.modules?.xrev !== false, 'Columns, split panel, player, hotkeys (changes when X reloads)'],
      ['grabber', 'Post logger', all && FW.cfg.modules?.grabber !== false, 'Tweet Grabber post logger'],
    ]) {
      const b = el('button', 'sw' + (on ? ' on' : ''), name);
      b.type = 'button';
      b.title = title;
      b.dataset.sw = key;
      b.setAttribute('aria-pressed', String(!!on));
      b.addEventListener('click', () => post({ t: 'setSwitch', key, value: !on }));
      row.append(b);
    }
    const wantXrev = all && FW.cfg.modules?.xrev !== false;
    const wantGrab = all && FW.cfg.modules?.grabber !== false;
    // Live pause works when grabber is already loaded; reload is only needed if xrev changed or grabber needs to be injected fresh.
    if (FW.cfgReady && (wantXrev !== runs.xrev || (wantGrab && !runs.grabber))) {
      const r = el('button', 'b on reload', 'Reload X');
      r.type = 'button';
      r.title = 'Reload X so add-on changes take effect';
      r.addEventListener('click', () => location.reload());
      row.append(r);
    }
    return row;
  }

  function buildWindow() {
    const tb = el('div', 'tb');
    W.title = el('span', 'title', 'Feed Firewall');
    W.logBtn = el('button', 'ib');
    W.logBtn.type = 'button';
    W.logBtn.hidden = true;
    W.logBtn.addEventListener('click', () => toggleGrabberMenu(W.logBtn));
    const gear = el('button', 'ib sym', '⚙');
    gear.type = 'button';
    gear.title = 'Open full Feed Firewall settings';
    gear.addEventListener('click', () => post({ t: 'openOptions' }));
    const min = el('button', 'ib sym close', '–');
    min.type = 'button';
    min.title = 'Minimize window (Esc)';
    min.setAttribute('aria-label', 'Collapse');
    min.addEventListener('click', () => setPanelOpen(false));
    W.toggle = el('button', 'ib');
    W.toggle.type = 'button';
    W.toggle.addEventListener('click', () => post({ t: 'setSwitch', key: 'all', value: FW.cfg.allOn === false }));
    tb.append(W.title, W.logBtn, W.toggle, gear, min);
    W.tb = tb;

    W.head = el('div', 'head');

    const tabs = el('div', 'wtabs');
    W.tabCaught = el('button', 'wtab active', 'Caught');
    W.tabCaught.type = 'button';
    W.tabCaught.addEventListener('click', () => setWinTab('caught'));
    W.tabFilters = el('button', 'wtab', 'Filters & Mode');
    W.tabFilters.type = 'button';
    W.tabFilters.addEventListener('click', () => setWinTab('filters'));
    tabs.append(W.tabCaught, W.tabFilters);

    W.list = el('div', 'list');
    W.fil = el('div', 'fil');
    W.fil.hidden = true;
    W.filBody = el('div', 'filbody');
    W.fil.append(W.filBody);

    win.append(tb, W.head, tabs, W.list, W.fil);
    for (const dir of ['n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']) win.append(resizeHandle(dir));
    win.append(el('div', 'grip'));

    let mv = null;
    tb.addEventListener('pointerdown', (e) => {
      if (e.button !== 0 || e.target.closest('button, input, a, select')) return;
      const r = win.getBoundingClientRect();
      mv = { dx: e.clientX - r.left, dy: e.clientY - r.top, w: r.width };
      try {
        tb.setPointerCapture(e.pointerId);
      } catch {}
      win.classList.add('moving');
    });
    tb.addEventListener('pointermove', (e) => {
      if (!mv) return;
      const left = clamp(e.clientX - mv.dx, 0, Math.max(0, innerWidth - mv.w));
      const top = clamp(e.clientY - mv.dy, 0, Math.max(0, innerHeight - 40));
      Object.assign(win.style, { left: `${left}px`, top: `${top}px` });
    });
    const endMove = (e) => {
      if (!mv) return;
      mv = null;
      win.classList.remove('moving');
      try {
        tb.releasePointerCapture(e.pointerId);
      } catch {}
      const r = win.getBoundingClientRect();
      FW.cfg.panel = { x: +(r.left / innerWidth).toFixed(4), y: +(r.top / innerHeight).toFixed(4) };
      post({ t: 'uiPatch', patch: { panel: FW.cfg.panel } });
      layoutWin();
    };
    tb.addEventListener('pointerup', endMove);
    tb.addEventListener('pointercancel', endMove);
    tb.addEventListener('dblclick', (e) => {
      if (e.target.closest('button')) return;
      FW.cfg.panel = null;
      layoutWin();
      post({ t: 'uiPatch', patch: { panel: null } });
    });
  }

  function resizeHandle(dir) {
    const h = el('div', `rz ${dir}`);
    let rs = null;
    h.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const r = win.getBoundingClientRect();
      rs = { x0: e.clientX, y0: e.clientY, left: r.left, top: r.top, width: r.width, height: r.height };
      try {
        h.setPointerCapture(e.pointerId);
      } catch {}
      win.classList.add('sizing');
    });
    h.addEventListener('pointermove', (e) => {
      if (!rs) return;
      const dx = e.clientX - rs.x0;
      const dy = e.clientY - rs.y0;
      const minW = 310;
      const minH = 240;
      let { left, top, width, height } = rs;
      if (dir.includes('e')) width = clamp(rs.width + dx, minW, innerWidth - rs.left);
      if (dir.includes('s')) height = clamp(rs.height + dy, minH, innerHeight - rs.top);
      if (dir.includes('w')) {
        const right = rs.left + rs.width;
        left = clamp(rs.left + dx, 0, right - minW);
        width = right - left;
      }
      if (dir.includes('n')) {
        const bottom = rs.top + rs.height;
        top = clamp(rs.top + dy, 0, bottom - minH);
        height = bottom - top;
      }
      Object.assign(win.style, { left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`, maxHeight: 'none' });
    });
    const end = (e) => {
      if (!rs) return;
      rs = null;
      win.classList.remove('sizing');
      try {
        h.releasePointerCapture(e.pointerId);
      } catch {}
      const r = win.getBoundingClientRect();
      FW.cfg.panelWidth = Math.round(r.width);
      FW.cfg.panelHeight = Math.round(r.height);
      FW.cfg.panel = { x: +(r.left / innerWidth).toFixed(4), y: +(r.top / innerHeight).toFixed(4) };
      post({ t: 'uiPatch', patch: { panelWidth: FW.cfg.panelWidth, panelHeight: FW.cfg.panelHeight, panel: FW.cfg.panel } });
    };
    h.addEventListener('pointerup', end);
    h.addEventListener('pointercancel', end);
    return h;
  }

  function layoutWin() {
    if (!win || win.hidden) return;
    const w = clamp(Number(FW.cfg.panelWidth) || 380, 310, Math.max(310, innerWidth - 16));
    const fixedH = Number(FW.cfg.panelHeight) > 0 ? clamp(Number(FW.cfg.panelHeight), 240, Math.max(240, innerHeight - 16)) : 0;
    win.style.width = `${w}px`;
    let left;
    let top;
    if (FW.cfg.panel && Number.isFinite(FW.cfg.panel.x) && Number.isFinite(FW.cfg.panel.y)) {
      left = clamp(FW.cfg.panel.x * innerWidth, 8, Math.max(8, innerWidth - w - 8));
      top = clamp(FW.cfg.panel.y * innerHeight, 8, Math.max(8, innerHeight - 60));
      if (fixedH) {
        win.style.height = `${Math.min(fixedH, innerHeight - top - 8)}px`;
        win.style.maxHeight = 'none';
      } else {
        win.style.height = '';
        win.style.maxHeight = `${Math.max(240, Math.min(innerHeight * 0.75, innerHeight - top - 8))}px`;
      }
    } else {
      const cr = activeAnchorRect();
      const rightHalf = (cr.left + cr.right) / 2 > innerWidth / 2;
      left = clamp(rightHalf ? cr.right - w : cr.left, 8, Math.max(8, innerWidth - w - 8));
      const above = cr.top - 8;
      const below = innerHeight - cr.bottom - 8;
      const up = above >= below;
      const room = Math.max(240, (up ? above : below) - 8);
      if (fixedH) {
        win.style.height = `${Math.min(fixedH, room)}px`;
        win.style.maxHeight = 'none';
      } else {
        win.style.height = '';
        win.style.maxHeight = `${Math.min(innerHeight * 0.75, room)}px`;
      }
      const h = win.offsetHeight;
      top = up ? Math.max(8, cr.top - 8 - h) : cr.bottom + 8;
    }
    Object.assign(win.style, { left: `${left}px`, top: `${top}px` });
  }

  function placeChip() {
    if (!root) return;
    if (syncBarSlot()) {
      wrap.style.display = 'none';
      placeLimitNotice();
      return;
    }
    wrap.style.display = FW.cfg.showChip === false ? 'none' : '';
    if (FW.cfg.showChip === false) return;
    const p = FW.cfg.chip;
    const w = wrap.offsetWidth || 120;
    const h = wrap.offsetHeight || 34;
    let left;
    let top;
    if (p && Number.isFinite(p.x) && Number.isFinite(p.y)) {
      left = clamp(p.x * innerWidth, 8, Math.max(8, innerWidth - w - 8));
      top = clamp(p.y * innerHeight, 8, Math.max(8, innerHeight - h - 8));
    } else {
      left = Math.max(8, innerWidth - w - 16);
      let bottomPad = 16;
      const xr = document.getElementById('xrev-toolbar');
      if (xr && getComputedStyle(xr).display !== 'none') {
        const xrRect = xr.getBoundingClientRect();
        if (xrRect.height > 0 && xrRect.top > innerHeight - 130) {
          left = clamp(xrRect.right - w, 8, Math.max(8, innerWidth - w - 16));
          bottomPad = Math.max(16, Math.round(innerHeight - xrRect.top + 8));
        }
      }
      top = Math.max(8, innerHeight - h - bottomPad);
    }
    const rightHalf = left + w / 2 > innerWidth / 2;
    Object.assign(wrap.style, rightHalf ? { left: 'auto', right: `${Math.max(8, innerWidth - left - w)}px` } : { left: `${left}px`, right: 'auto' });
    Object.assign(wrap.style, { top: `${top}px`, bottom: 'auto' });
    placeLimitNotice();
  }

  // ---------------------------------------------------------------- usage limit toast
  const PROV = { claude: 'Claude', codex: 'ChatGPT', gemini: 'Gemini', agy: 'Antigravity' };
  const seenLimits = new Set(JSON.parse(sessionStorage.getItem('xfw.limitsSeen') || '[]'));
  let toast = null;
  function closeLimitNotice(key) {
    if (key) {
      seenLimits.add(key);
      try {
        sessionStorage.setItem('xfw.limitsSeen', JSON.stringify([...seenLimits].slice(-20)));
      } catch {}
    }
    toast?.remove();
    toast = null;
  }
  function renderLimitNotice() {
    const lim = FW.status.limit;
    if (!root || !lim || FW.cfg.limitNotice === false || !FW.cfg.enabled) return closeLimitNotice();
    const key = `${lim.provider}|${lim.until}`;
    if (seenLimits.has(key)) return closeLimitNotice();
    if (toast && toast.dataset.key === key && toast.dataset.mode === lim.mode) return;
    toast?.remove();
    const name = PROV[lim.provider] || 'Your subscription';
    const at = lim.until ? new Date(lim.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : '';
    toast = el('div', 'toast');
    toast.dataset.key = key;
    toast.dataset.mode = lim.mode || '';
    toast.setAttribute('role', 'alertdialog');
    const x = el('button', 'tx', '✕');
    x.type = 'button';
    x.title = "Close (this limit won't be mentioned again)";
    x.addEventListener('click', () => closeLimitNotice(key));
    toast.append(x, el('div', 'tt', `⛨ ${name} hit its usage limit`), el('div', 'tm', at ? `It resets about ${at}.` : ''));
    const answer = (run) => {
      post({ t: 'limitAnswer', run, remember: !!rem.checked });
      closeLimitNotice(key);
    };
    const btns = el('div', 'tb2');
    const b = (label, run, cls = '') => {
      const e = el('button', cls, label);
      e.type = 'button';
      e.addEventListener('click', () => answer(run));
      btns.append(e);
    };
    if (lim.mode === 'switched') {
      toast.append(el('div', 'tm', `The backup model judges meanwhile: ${String(lim.model || '').replace(/^[a-z]+:/, '') || PROV[lim.to] || 'another model'}.`));
      b('Stay paused instead', false);
      const ok = el('button', 'primary', 'OK');
      ok.type = 'button';
      ok.addEventListener('click', () => closeLimitNotice(key));
      btns.append(ok);
    } else {
      toast.append(el('div', 'tm', 'Judging is paused until then.'));
      b('Run backup model', true, 'primary');
      if (lim.mode === 'ask') b('Stay paused', false);
    }
    const remLab = el('label', 'rem');
    const rem = document.createElement('input');
    rem.type = 'checkbox';
    remLab.append(rem, el('span', '', 'Always do this (Settings › AI Judge)'));
    if (lim.mode === 'switched') rem.checked = true;
    toast.append(btns, ...(lim.mode === 'switched' ? [] : [remLab]));
    root.append(toast);
    placeLimitNotice();
  }
  function placeLimitNotice() {
    if (!toast) return;
    const r = activeAnchorRect();
    const above = r.top > 230;
    const right = r.left + (r.width || 60) / 2 > innerWidth / 2;
    Object.assign(toast.style, {
      top: above ? 'auto' : `${Math.round(r.bottom + 8)}px`,
      bottom: above ? `${Math.round(innerHeight - r.top + 8)}px` : 'auto',
      left: right ? 'auto' : `${Math.max(8, Math.round(r.left))}px`,
      right: right ? `${Math.max(8, Math.round(innerWidth - r.right))}px` : 'auto',
    });
  }
  addEventListener('resize', () => placeLimitNotice());

  const filteredCount = () => FW.caught;

  function renderChip() {
    if (!root) return;
    host.setAttribute('style', theme());
    const filtered = filteredCount();
    const pct = FW.judged ? Math.round((filtered / FW.judged) * 100) : 0;
    chip.textContent = '';
    chip.classList.toggle('mini', !!FW.cfg.chipMini);
    const dot = el('span', 'dot' + (!FW.cfg.enabled ? ' off' : !FW.status.ok ? ' bad' : FW.status.warn ? ' warn' : ''));
    const label = el(
      'span',
      '',
      FW.cfg.chipMini ? '⛨' : FW.cfg.allOn === false ? '⛨ All off' : !FW.cfg.enabled ? '⛨ Judge off' : `⛨ ${filtered} filtered${FW.judged ? ` · ${pct}%` : ''}`,
    );
    chip.append(dot, label);
    const what = FW.cfg.allOn === false ? 'everything is off' : !FW.cfg.enabled ? 'the judge is off' : `${filtered} filtered${FW.judged ? ` of ${FW.judged}` : ''}`;
    chip.title = `Feed Firewall: ${what}. ${FW.status.ok ? FW.status.msg || 'ok' : FW.status.msg}. Click to open, drag to move.`;
    chip.setAttribute('aria-label', `Feed Firewall: ${what}`);

    if (logDockBtn) {
      const h = document.documentElement;
      // Never hide 📋 just because chipMini is on: render a matching compact circular 📋 icon in mini mode.
      const grabDocked = h?.getAttribute('data-xfw-grabber') === 'on' && (h?.getAttribute('data-xfw-grabber-pos') || 'fw') === 'fw';
      logDockBtn.hidden = !grabDocked;
      logDockBtn.classList.toggle('mini', !!FW.cfg.chipMini);
      if (grabDocked) {
        const n = h?.getAttribute('data-xfw-grabber-count') || '0';
        const on = h?.getAttribute('data-xfw-grabber-on') !== '0';
        logDockBtn.textContent = FW.cfg.chipMini ? '📋' : `📋 ${n}`;
        logDockBtn.title = `Post logger (${n} captured${on ? '' : ', paused'}) — click to copy or export`;
      }
    }
    syncBarSlot();
  }

  const ACTION_TEXT = {
    show: 'shown (filter off)',
    hide: 'hidden',
    collapse: 'collapsed',
    blur: 'blurred',
    stamp: 'stamped',
    blur_stamp: 'blurred + stamped',
    label: 'labelled',
  };

  const FILTER_ACTIONS = [
    ['hide', 'Hide'],
    ['collapse', 'Collapse'],
    ['stamp', 'SLOP stamp'],
    ['blur_stamp', 'Blur + stamp'],
    ['blur', 'Blur'],
    ['label', 'Label only'],
  ];
  const CAUGHT_MODES = [
    ['log', 'In place'],
    ['cards', 'Cards panel'],
    ['both', 'Preview mode'],
  ];

  function selectOf(opts, value, label) {
    const s = document.createElement('select');
    for (const [v, t] of opts) {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = t;
      s.append(o);
    }
    s.value = value;
    if (label) s.setAttribute('aria-label', label);
    return s;
  }

  const filSig = () => JSON.stringify([FW.cfg.filters, FW.cfg.linkActions, FW.cfg.keepInFeed, FW.cfg.board?.on, FW.cfg.caughtTint, FW.cfg.caughtGlow]);

  function renderWinFilters() {
    const sig = filSig();
    if (W.filSig === sig) return;
    W.filSig = sig;
    const cfg = FW.cfg;
    const box = W.filBody;
    box.textContent = '';
    const fl = cfg.filters || [];
    const linked = !!cfg.linkActions || fl.length < 2;
    const redraw = () => {
      W.filSig = '';
      renderPanel();
      refreshAll();
    };

    // Caught-post layout / preview switcher (uses .mrow so .frow:not(.all) strictly matches filter items)
    const modeRow = el('div', 'mrow');
    const curMode = cfg.keepInFeed ? 'both' : cfg.board?.on ? 'cards' : 'log';
    const modeSel = selectOf(CAUGHT_MODES, curMode, 'Where caught posts go');
    modeSel.className = 'act act-mixed';
    modeSel.addEventListener('change', () => {
      const val = modeSel.value;
      cfg.keepInFeed = val === 'both';
      cfg.board = { ...(cfg.board || {}), on: val === 'cards', min: false };
      post({ t: 'setKeep', keepInFeed: cfg.keepInFeed, board: { on: val === 'cards', min: false } });
      redraw();
    });
    modeRow.append(el('span', 'fname', 'Where caught posts go'), modeSel);
    box.append(modeRow);

    if (fl.length) {
      const top = el('div', 'frow all');
      const now = linked ? fl[0].action || 'hide' : 'each';
      const all = selectOf([...FILTER_ACTIONS, ...(fl.length > 1 ? [['each', 'Different per filter']] : [])], now, 'When a post is caught');
      all.className = `act act-${now}`;
      all.addEventListener('change', () => {
        cfg.linkActions = all.value !== 'each';
        if (cfg.linkActions) for (const f of fl) f.action = all.value;
        post({ t: 'setAllActions', link: cfg.linkActions, ...(cfg.linkActions ? { action: all.value } : {}) });
        redraw();
      });
      top.append(el('span', 'fname', 'When a post is caught'), all);
      box.append(top);
    }

    // How red stamped and labelled posts are. Shown on the posts while you drag.
    const lookRow = el('div', 'look');
    const tint = document.createElement('input');
    Object.assign(tint, { type: 'range', min: 0, max: 40, step: 1, value: cfg.caughtTint ?? 6 });
    tint.setAttribute('aria-label', 'Red tint on caught posts');
    const tintOut = el('output', '');
    const glow = document.createElement('input');
    glow.type = 'checkbox';
    glow.checked = cfg.caughtGlow !== false;
    const glowLab = el('label', 'fsw');
    glowLab.title = 'A soft red glow at the sides of stamped and labelled posts';
    glowLab.append(glow, el('span', 'fname', 'Red glow'));
    const showLook = () => {
      cfg.caughtTint = +tint.value;
      cfg.caughtGlow = glow.checked;
      tintOut.textContent = cfg.caughtTint ? `${cfg.caughtTint}%` : 'off';
      W.filSig = filSig();
      FW.applyCaughtLook();
    };
    const saveLook = () => {
      showLook();
      post({ t: 'uiPatch', patch: { caughtTint: cfg.caughtTint, caughtGlow: cfg.caughtGlow } });
    };
    tint.addEventListener('input', showLook);
    tint.addEventListener('change', saveLook);
    glow.addEventListener('change', saveLook);
    showLook();
    lookRow.append(el('span', 'fname', 'Red tint'), tint, tintOut, glowLab);
    box.append(lookRow);

    for (const f of fl) {
      const r = el('div', 'frow');
      const lab = el('label', 'fsw');
      const cb = document.createElement('input');
      cb.type = 'checkbox';
      cb.checked = !!f.enabled;
      lab.append(cb, el('span', 'fname', f.name || f.id));
      cb.addEventListener('change', () => {
        f.enabled = cb.checked;
        post({ t: 'setFilter', id: f.id, patch: { enabled: cb.checked } });
        redraw();
      });
      r.append(lab);
      if (!linked) {
        const sel = selectOf(FILTER_ACTIONS, f.action || 'hide', `When "${f.name || f.id}" catches a post`);
        sel.className = `act act-${f.action || 'hide'}`;
        sel.disabled = !f.enabled;
        sel.addEventListener('change', () => {
          f.action = sel.value;
          post({ t: 'setFilter', id: f.id, patch: { action: sel.value } });
          redraw();
        });
        r.append(sel);
      }
      box.append(r);
    }
    const foot = el('div', 'lrow note');
    foot.append(el('span', 'muted', fl.length ? 'Changes apply immediately to posts on screen.' : 'No filters yet.'));
    const acts = el('div', 'acts');
    const rulesBtn = el('button', 'b', 'Free Rules');
    rulesBtn.type = 'button';
    rulesBtn.addEventListener('click', () => post({ t: 'openOptions', tab: 'rules' }));
    const more = el('button', 'b', fl.length ? 'Edit filters' : 'Add a filter');
    more.type = 'button';
    more.addEventListener('click', () => post({ t: 'openOptions', tab: 'filters' }));
    acts.append(rulesBtn, more);
    foot.append(acts);
    box.append(foot);
  }

  function renderPanel() {
    if (!root || !panelOpen) return;
    const { cfg, status, judged: judgedCount } = FW;
    const ver = chrome.runtime.getManifest?.().version || '';
    W.title.textContent = `⛨ Feed Firewall${ver ? ` v${ver}` : ''}`;
    syncLogBtn();

    const nf = filteredCount();
    const pct = judgedCount ? Math.round((nf / judgedCount) * 100) : 0;
    const nOn = (cfg.filters || []).filter((f) => f.enabled).length;
    W.tabCaught.textContent = `Caught (${nf})`;
    W.tabFilters.textContent = `Filters (${nOn} on)`;
    const all = cfg.allOn !== false;
    W.toggle.textContent = all ? '● All on' : '● All off';
    W.toggle.className = 'ib ' + (all ? 'on' : 'paused');
    W.toggle.title = `Everything (judge, xrev and post logger) is ${all ? 'on: click to switch it all off' : 'off: click to switch it back on'}`;

    W.head.textContent = '';
    W.head.append(switchRow());
    W.head.append(el('div', 'muted', judgedCount ? `${nf} of ${judgedCount} posts caught (${pct}%)` : 'No posts judged on this page yet'));
    const statusRow = el('div', 'row');
    statusRow.append(el('div', 'status' + (!status.ok ? ' bad' : status.warn ? ' warn' : ' muted'), status.msg || ''));
    const headActs = el('div', 'acts');
    if (!status.ok && (status.kind === 'network' || /bridge/i.test(status.msg || ''))) {
      const needsSetup = /not set up|enable-autostart|different copy/i.test(status.msg || '');
      const start = el('button', 'b on', needsSetup ? 'Fix setup' : 'Start bridge');
      start.type = 'button';
      start.title = needsSetup ? 'Open Feed Firewall settings for the one-time setup' : 'Start the local Subscription Bridge now';
      start.addEventListener('click', () => {
        if (needsSetup) return post({ t: 'openOptions' });
        start.disabled = true;
        start.textContent = 'Starting…';
        post({ t: 'startBridge' });
      });
      headActs.append(start);
    }
    if (headActs.childElementCount) statusRow.append(headActs);
    W.head.append(statusRow);

    const keepScroll = W.list.scrollTop;
    W.list.textContent = '';
    const items = log.slice().reverse();
    if (!items.length) W.list.append(el('div', 'empty', 'Nothing caught yet on this page.'));
    const splitActive = document.documentElement.classList.contains('xrev-split') && document.documentElement.getAttribute('data-xfw-xrev') === 'on';
    for (const entry of items.slice(0, 150)) {
      const i = info.get(entry.id) || {};
      const isRestored = revealed.has(entry.id);
      const item = el('div', 'item' + (isRestored ? ' restored' : ''));
      item.append(el('div', 'who', i.handle ? `@${i.handle}${i.name ? ' · ' + i.name : ''}` : `Post ${entry.id}`));
      if (i.text) item.append(el('div', 'text', i.text));
      const why = el('div', 'why');
      for (const r of (entry.v.reasons || []).slice(0, 8)) {
        why.append(el('span', 'pill', typeof r.p === 'number' ? `${r.label} ${Math.round(r.p * 100)}%` : r.label));
      }
      const v = shown(entry.v);
      const disp = isRestored ? 'shown again' : entry.net ? 'removed before X drew it' : ACTION_TEXT[v.action] || v.action;
      why.append(el('span', 'pill net', disp));
      item.append(why);
      const acts = el('div', 'acts');
      const wrong = el('button', 'b', entry.userLabel === 'fp' ? '✓ Not slop' : 'Not slop');
      wrong.type = 'button';
      wrong.disabled = entry.userLabel === 'fp';
      wrong.title = 'Show this post again, and remember it as a wrong catch';
      wrong.addEventListener('click', () => markNotSlop(entry.id));
      const never = el('button', 'b', entry.allowed ? '✓ Never filtered' : 'Never filter this account');
      never.type = 'button';
      never.hidden = !i.handle;
      never.disabled = !!entry.allowed;
      never.title = `Put @${i.handle} on your allowlist (Settings › Free Rules)`;
      never.addEventListener('click', () => neverFilter(i.handle));
      const url = `https://x.com/${i.handle || 'i/web'}/status/${entry.id}`;
      const open = el('a', 'b', splitActive ? 'Open' : 'Open ↗');
      open.href = url;
      open.target = '_blank';
      open.rel = 'noopener';
      open.addEventListener('click', (e) => {
        post({ t: 'postAction', id: entry.id, kind: 'clicked' });
        if (splitActive && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
          e.preventDefault();
          document.dispatchEvent(new CustomEvent('xfw:open-post', { detail: url }));
        }
      });
      acts.append(wrong, never, open);
      item.append(acts);
      W.list.append(item);
    }
    W.list.scrollTop = keepScroll;
    renderWinFilters();
    setWinTab(winTab);
  }

  let drawTimer = 0;
  function soon() {
    if (drawTimer) return;
    drawTimer = setTimeout(() => {
      drawTimer = 0;
      renderChip();
      placeChip();
      if (panelOpen) renderPanel();
    }, 60);
  }

  FW.ui = {
    soon,
    configChanged() {
      W.filSig = '';
      renderChip();
      placeChip();
      renderLimitNotice();
      if (panelOpen) renderPanel();
    },
    statusChanged() {
      renderChip();
      renderLimitNotice();
      if (panelOpen) renderPanel();
    },
  };

  if (document.body) ensureUI();
  else addEventListener('DOMContentLoaded', ensureUI, { once: true });
})();
