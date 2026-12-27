/*
 * Feed Firewall: upgraded Cards panel (copies of caught posts docked on the right, with inline photos/videos,
 * engagement counts, optional synced scroll, and clean coexistence with xrev's split post panel).
 * Replaces the older iframe-hijacking Side Feed and unfinished Two halves layout.
 */
(() => {
  'use strict';
  const FW = globalThis.__xfw;
  if (!FW || FW.cards) return;
  const { log, info, revealed, shown, post, notifyLayoutReflow, homeTab, cardsHere, markNotSlop, neverFilter } = FW;

  function el(tag, cls, text) {
    const n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text != null) n.textContent = text;
    return n;
  }

  let host = null;
  let R = null;
  let timer = 0;
  let shape = '';
  const drawn = new Map();
  const ACT = { hide: 'removed', collapse: 'collapsed', blur: 'blurred', stamp: 'stamped', blur_stamp: 'blurred + stamped', label: 'labelled' };

  const CSS = `
    :host { all: initial; }
    * { box-sizing: border-box; }
    .bd { position: absolute; inset: 0; display: flex; flex-direction: column; font: 14px/1.35 system-ui, -apple-system, "Segoe UI", sans-serif;
          color: var(--fg); background: var(--bg); border-left: 1px solid var(--line); }
    .hd { position: relative; display: flex; align-items: center; gap: 6px; padding: 8px 10px; border-bottom: 1px solid var(--line); flex: none; }
    .hd .ttl { display: flex; align-items: baseline; gap: 8px; flex: 1; min-width: 0; white-space: nowrap; }
    .hd b { font-size: 14.5px; }
    .hd .n { color: var(--muted); font-size: 12px; overflow: hidden; text-overflow: ellipsis; }
    .hd button { margin: 0; font: 600 12px/1 system-ui, sans-serif; color: var(--fg); background: transparent; border: 1px solid var(--line); border-radius: 999px; height: 26px; min-width: 28px; padding: 0 9px; cursor: pointer; display: inline-flex; align-items: center; justify-content: center; }
    .hd button:hover { border-color: #1d9bf0; }
    .hd button.on { border-color: #1d9bf0; color: #1d9bf0; }
    .menu { position: absolute; right: 8px; top: calc(100% + 4px); z-index: 5; display: grid; gap: 2px; width: min(268px, calc(100% - 16px)); padding: 8px; border: 1px solid var(--line); border-radius: 14px; background: var(--bg); box-shadow: 0 8px 28px rgba(0,0,0,.45); }
    .menu[hidden] { display: none; }
    .menu label { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 4px 6px; font-size: 12.5px; }
    .menu select { max-width: 150px; background: var(--bg); color: var(--fg); border: 1px solid var(--line); border-radius: 8px; padding: 3px 6px; font: 12px system-ui, sans-serif; }
    .hd .menu button { display: flex; justify-content: space-between; gap: 8px; width: 100%; height: auto; border: 0; border-radius: 8px; padding: 7px 6px; font-size: 12.5px; text-align: left; color: var(--fg); }
    .hd .menu button:hover { background: var(--line); }
    .hd .menu button:not(.more)::after { content: 'Off'; color: var(--muted); }
    .hd .menu button.on:not(.more)::after { content: 'On'; color: #1d9bf0; font-weight: 700; }
    .hd .menu button.more { color: #1d9bf0; }
    .scroll { flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; overscroll-behavior: contain; overflow-anchor: none; scrollbar-width: thin; scrollbar-color: var(--line) transparent; }
    .grid { display: flex; align-items: flex-start; gap: 10px; padding: 10px 10px 120px; }
    .col { flex: 1 1 0; min-width: 0; }
    .empty { color: var(--muted); padding: 30px 12px; text-align: center; font-size: 13px; }
    .card { margin: 0 0 10px; border: 1px solid var(--line); border-radius: 14px; padding: 10px 11px 8px; background: var(--card); }
    .who { display: flex; align-items: center; gap: 8px; min-width: 0; }
    .who img { width: 32px; height: 32px; border-radius: 50%; flex: none; background: var(--line); }
    .who .nm { min-width: 0; display: flex; flex-direction: column; }
    .who .nm b { font-size: 13px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .who .nm span { font-size: 12px; color: var(--muted); white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
    .rep { font-size: 12px; color: var(--muted); margin-top: 4px; }
    .tx { margin-top: 6px; white-space: pre-wrap; overflow-wrap: anywhere; font-size: 13.5px; }
    .tx.clamp { display: -webkit-box; -webkit-line-clamp: 9; -webkit-box-orient: vertical; overflow: hidden; cursor: pointer; }
    .pics { display: grid; gap: 3px; margin-top: 8px; border-radius: 12px; overflow: hidden; }
    .pics.n1 { grid-template-columns: 1fr; }
    .pics.n2, .pics.n3, .pics.n4 { grid-template-columns: 1fr 1fr; }
    .pic { position: relative; background: var(--line); cursor: pointer; }
    .pic img { display: block; width: 100%; height: 100%; max-height: 360px; object-fit: cover; }
    .pics:not(.n1) .pic img { aspect-ratio: 1; }
    .pic.fit img { max-height: none; }
    .pics.n3 .pic:first-child { grid-row: span 2; }
    .pics.n3 .pic:first-child img { position: absolute; inset: 0; aspect-ratio: auto; max-height: none; }
    .pics.n4 .pic:last-child:nth-child(odd) { grid-column: span 2; }
    .pics.n4 .pic:last-child:nth-child(odd) img { aspect-ratio: 2; }
    .pics:not(.n1) .pic:not(:has(img)) { aspect-ratio: 1; }
    .pic video { position: absolute; inset: 0; width: 100%; height: 100%; object-fit: contain; background: #000; }
    .pic .pl { position: absolute; left: 6px; bottom: 6px; font: 700 11px system-ui; color: #fff; background: rgba(0,0,0,.66); border-radius: 6px; padding: 2px 6px; }
    .qt { margin-top: 8px; border: 1px solid var(--line); border-radius: 12px; padding: 7px 9px; font-size: 13px; }
    .qt .qh { color: var(--muted); font-size: 12px; }
    .nums { display: flex; flex-wrap: wrap; gap: 4px 14px; margin-top: 8px; color: var(--muted); font-size: 12px; }
    .nums span { display: inline-flex; align-items: center; gap: 4px; }
    .nums svg { width: 14px; height: 14px; fill: none; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; stroke-linejoin: round; }
    .why { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 8px; }
    .pill { font-size: 11px; font-weight: 700; padding: 2px 8px; border-radius: 999px; background: rgba(244,33,46,.14); color: #ff5964; }
    .pill.act { background: rgba(113,118,123,.16); color: var(--muted); font-weight: 600; }
    .acts { display: flex; gap: 6px; margin-top: 7px; flex-wrap: wrap; }
    .acts button { font: 600 11.5px/1.2 system-ui, sans-serif; color: var(--fg); background: transparent; border: 1px solid var(--line); border-radius: 999px; padding: 3px 9px; cursor: pointer; }
    .acts button:hover { color: #1d9bf0; border-color: #1d9bf0; }
    .acts button:disabled { opacity: .6; cursor: default; }
    .grip { position: absolute; left: -4px; top: 0; bottom: 0; width: 8px; cursor: col-resize; z-index: 3; touch-action: none; }
    .tab { position: fixed; right: 0; top: 42%; z-index: 901; writing-mode: vertical-rl; transform: rotate(180deg); padding: 12px 6px; border: 1px solid var(--line); border-left: 0;
           border-radius: 0 10px 10px 0; background: var(--bg); color: var(--fg); font: 700 12px system-ui, sans-serif; cursor: pointer; box-shadow: 0 2px 12px rgba(0,0,0,.35); }
    .tab:hover { color: #1d9bf0; border-color: #1d9bf0; }
    .tab[hidden] { display: none; }
  `;

  function theme() {
    let light = false;
    try {
      const bg = getComputedStyle(document.body).backgroundColor.match(/\d+/g) || [0, 0, 0];
      light = (Number(bg[0]) + Number(bg[1]) + Number(bg[2])) / 3 > 128;
    } catch {}
    return light
      ? { '--bg': '#ffffff', '--card': '#f7f9f9', '--fg': '#0f1419', '--muted': '#536471', '--line': '#cfd9de' }
      : { '--bg': '#000000', '--card': '#15181c', '--fg': '#e7e9ea', '--muted': '#8b98a5', '--line': '#2f3336' };
  }

  const want = () => !!FW.cfg.enabled && cardsHere();
  let room = 0;

  const xrevPanel = () => {
    const p = document.getElementById('xrev-panel');
    const h = document.documentElement;
    return p && h.classList.contains('xrev-split') && !h.classList.contains('xrev-panel-min') && getComputedStyle(p).display !== 'none' ? p : null;
  };
  const splitOn = () => document.documentElement.classList.contains('xrev-split') && document.documentElement.getAttribute('data-xfw-xrev') === 'on';

  function save(patch) {
    FW.cfg.board = { ...FW.cfg.board, ...patch };
    post({ t: 'setKeep', board: patch });
  }

  function build() {
    host = document.createElement('feed-firewall-board');
    host.setAttribute('data-feed-firewall-ui', 'board');
    const sh = host.attachShadow({ mode: 'open' });
    sh.innerHTML = `<style>${CSS}</style><div class="bd"><div class="hd"><span class="ttl"><b>⛨ Caught Cards</b><span class="n"></span></span>
      <button type="button" class="gear" title="Cards panel options" aria-expanded="false">⚙</button>
      <button type="button" class="min" title="Fold panel into an edge tab">–</button>
      <div class="menu" hidden>
        <label>Columns<select class="cols"><option value="1">1</option><option value="2">2</option><option value="3">3</option><option value="4">4</option></select></label>
        <label>Show<select class="show"><option value="all">All caught</option><option value="out">Only hidden from feed</option></select></label>
        <label>Order<select class="flow"><option value="new">Newest on top</option><option value="feed">Feed order</option><option value="linked">Feed order + synced scroll</option></select></label>
        <button type="button" class="half">Half of the screen</button>
        <button type="button" class="beside" title="Off: shares xrev's post panel slot">Keep xrev post panel beside it</button>
        <button type="button" class="counts">Likes, replies &amp; views</button>
        <button type="button" class="pics">Pictures &amp; video</button>
        <button type="button" class="more">More settings…</button>
      </div></div>
      <div class="scroll"><div class="empty" hidden>Nothing caught yet on this page.</div><div class="grid"></div></div><div class="grip" title="Drag edge to resize"></div></div><button type="button" class="tab" hidden></button>`;
    R = {
      sh,
      bd: sh.querySelector('.bd'),
      n: sh.querySelector('.n'),
      grid: sh.querySelector('.grid'),
      empty: sh.querySelector('.empty'),
      scroll: sh.querySelector('.scroll'),
      cols: sh.querySelector('.cols'),
      show: sh.querySelector('.show'),
      pics: sh.querySelector('.pics'),
      half: sh.querySelector('.half'),
      beside: sh.querySelector('.beside'),
      counts: sh.querySelector('.counts'),
      flow: sh.querySelector('.flow'),
      gear: sh.querySelector('.gear'),
      menu: sh.querySelector('.menu'),
      min: sh.querySelector('.min'),
      grip: sh.querySelector('.grip'),
      tab: sh.querySelector('.tab'),
    };
    const openMenu = (open) => {
      R.menu.hidden = !open;
      R.gear.setAttribute('aria-expanded', String(open));
      R.gear.classList.toggle('on', open);
    };
    R.gear.addEventListener('click', () => openMenu(R.menu.hidden));
    sh.addEventListener('pointerdown', (e) => {
      if (!R.menu.hidden && !e.target.closest('.menu, .gear')) openMenu(false);
    });
    sh.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') openMenu(false);
    });
    sh.querySelector('.more').addEventListener('click', () => {
      openMenu(false);
      post({ t: 'openOptions', tab: 'onpage' });
    });
    R.cols.addEventListener('change', () => {
      save({ cols: Number(R.cols.value) });
      render();
    });
    R.show.addEventListener('change', () => {
      save({ show: R.show.value });
      render();
    });
    R.flow.addEventListener('change', () => {
      save({ feedOrder: R.flow.value !== 'new', follow: R.flow.value === 'linked' });
      render();
    });
    R.pics.addEventListener('click', () => {
      save({ pictures: !FW.cfg.board.pictures });
      render();
    });
    R.half.addEventListener('click', () => {
      save({ half: !FW.cfg.board.half });
      render();
    });
    R.beside.addEventListener('click', () => {
      save({ beside: FW.cfg.board.beside === false });
      render();
    });
    R.counts.addEventListener('click', () => {
      save({ counts: !FW.cfg.board.counts });
      render();
    });
    R.grid.addEventListener('mousedown', (e) => {
      if (e.button === 1 && e.target.closest('.card')) e.preventDefault();
    });
    R.grid.addEventListener('auxclick', (e) => {
      const c = e.button === 1 && e.target.closest('.card');
      if (!c) return;
      e.preventDefault();
      post({ t: 'postAction', id: c.dataset.id, kind: 'clicked' });
      post({ t: 'openTab', id: c.dataset.id, handle: info.get(c.dataset.id)?.handle || '' });
    });
    followCards();
    R.min.addEventListener('click', () => {
      save({ min: true });
      render();
    });
    R.tab.addEventListener('click', () => {
      save({ min: false });
      render();
    });
    for (const t of ['keydown', 'keyup', 'keypress']) host.addEventListener(t, (e) => e.stopPropagation());
    R.grip.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      R.grip.setPointerCapture(e.pointerId);
    });
    R.grip.addEventListener('pointermove', (e) => {
      if (!R.grip.hasPointerCapture(e.pointerId)) return;
      FW.cfg.board.width = Math.min(Math.max(260, host.getBoundingClientRect().right - e.clientX), Math.max(300, window.innerWidth - 320));
      place();
    });
    const end = (e) => {
      if (!R.grip.hasPointerCapture(e.pointerId)) return;
      R.grip.releasePointerCapture(e.pointerId);
      save({ width: Math.round(FW.cfg.board.width) });
    };
    R.grip.addEventListener('pointerup', end);
    R.grip.addEventListener('pointercancel', end);
  }

  let dockStyle = null;
  function setDockRoom(px, { split = 0, post: side = 0 } = {}) {
    if (!px) {
      if (dockStyle) {
        dockStyle.remove();
        dockStyle = null;
        notifyLayoutReflow();
        window.dispatchEvent(new Event('resize'));
      }
      return;
    }
    if (!dockStyle) {
      dockStyle = document.createElement('style');
      dockStyle.id = 'xfw-board-room';
      (document.head || document.documentElement).append(dockStyle);
    }
    const css = split
      ? `html{--xrev-split:${split}!important}`
      : side && document.documentElement.classList.contains('xrev-grid')
        ? `html.xrev-grid.xrev-split:not(.xrev-panel-min) body main[role="main"]{width:calc(100% - ${68 + px + side}px)!important}`
        : `html{--xfw-board-w:${px}px}body{margin-right:${px + side}px!important}`;
    if (dockStyle.textContent !== css) {
      dockStyle.textContent = css;
      notifyLayoutReflow();
      window.dispatchEvent(new Event('resize'));
    }
  }

  function halfWidth(side) {
    const h = document.documentElement;
    const menu = h.classList.contains('xrev-grid') ? 68 : 0;
    return Math.max(260, Math.round((h.clientWidth - menu - side) / 2));
  }

  function place() {
    if (!want()) {
      host?.remove();
      setDockRoom(0);
      return false;
    }
    if (!host) build();
    for (const [k, v] of Object.entries(theme())) host.style.setProperty(k, v);
    const b = FW.cfg.board;
    const min = !!b.min;
    R.bd.hidden = min;
    R.bd.style.display = min ? 'none' : '';
    R.grip.hidden = min;
    R.tab.hidden = !min;
    if (host.parentNode !== document.documentElement) document.documentElement.append(host);
    const xp = xrevPanel();
    const half = !!b.half && !min;
    const side = xp && b.beside !== false ? Math.round(xp.getBoundingClientRect().width) : 0;
    const inPlace = xp && !side;
    if (half || inPlace) R.grip.hidden = true;
    const w = half ? halfWidth(side) : inPlace ? Math.round(xp.getBoundingClientRect().width) : Math.min(Math.round(b.width || 460), Math.max(260, window.innerWidth - 320 - side));
    const busy = inPlace && (xp.classList.contains('xrev-open') || xp.classList.contains('xrev-loading'));
    // When minimized, keep the host width 0 so it blocks nothing in the middle of the screen, and dock the vertical tab cleanly at the right edge.
    R.tab.style.right = '0px';
    Object.assign(host.style, {
      position: 'fixed',
      inset: `0 ${min ? 0 : side}px 0 auto`,
      width: (min ? 0 : w) + 'px',
      zIndex: '900',
      display: busy ? 'none' : 'block',
    });
    if (half && inPlace) setDockRoom(w, { split: (w / document.documentElement.clientWidth).toFixed(4) });
    else setDockRoom(min || inPlace ? 0 : w, { post: side });
    room = w;
    return true;
  }

  const ago = (t) => {
    if (!t) return '';
    const s = Math.max(0, (Date.now() - t) / 1000);
    return s < 3600 ? `${Math.max(1, Math.round(s / 60))}m` : s < 86400 ? `${Math.round(s / 3600)}h` : `${Math.round(s / 86400)}d`;
  };
  const small = (u) => {
    if (!/^https:\/\/pbs\.twimg\.com\//.test(u || '')) return '';
    const b = u.split('?')[0];
    return /\/(media|ext_tw_video_thumb|amplify_video_thumb|tweet_video_thumb)\//.test(b) ? `${b}?format=jpg&name=small` : b;
  };
  function openPost(id, handle) {
    const url = `${location.origin}/${handle || 'i/web'}/status/${id}`;
    post({ t: 'postAction', id, kind: 'clicked' });
    if (splitOn()) document.dispatchEvent(new CustomEvent('xfw:open-post', { detail: url }));
    else window.open(url, '_blank', 'noopener');
  }

  const films = (() => {
    const of = new WeakMap();
    const seen = new Set();
    let io = null;
    let t = 0;
    const stop = (p) => {
      const v = p.querySelector('video');
      if (!v) return;
      v.pause();
      if (!v.dataset.auto) return;
      v.removeAttribute('src');
      v.load();
      v.remove();
    };
    function start(p, byYou) {
      const m = of.get(p);
      if (!m || p.dataset.bad) return;
      const v = document.createElement('video');
      v.playsInline = true;
      v.muted = !byYou || m.type === 'gif';
      v.loop = m.type === 'gif' || (m.secs > 0 && m.secs <= 60);
      v.controls = m.type !== 'gif';
      if (!byYou) v.dataset.auto = '1';
      v.addEventListener('volumechange', () => {
        if (!v.muted) delete v.dataset.auto;
      });
      v.addEventListener('pointerdown', () => delete v.dataset.auto);
      v.addEventListener('error', () => {
        if (!v.isConnected) return;
        p.dataset.bad = '1';
        v.remove();
      });
      v.src = m.mp4;
      p.append(v);
      if (byYou) for (const o of seen) if (o !== p && of.get(o).type !== 'gif') stop(o);
      v.play().catch(() => {});
    }
    function choose() {
      t = 0;
      if (FW.cfg.board.autoplay === false) return;
      const at = [...seen].filter((p) => p.isConnected && !p.dataset.bad).sort((a, b) => a.getBoundingClientRect().top - b.getBoundingClientRect().top);
      const video = at.filter((p) => of.get(p).type !== 'gif');
      const yours = video.some((p) => p.querySelector('video:not([data-auto])'));
      for (const p of at) {
        const on = of.get(p).type === 'gif' || (!yours && p === video[0]);
        const has = p.querySelector('video');
        if (on && !has) start(p, false);
        else if (!on && has?.dataset.auto) stop(p);
      }
    }
    function watch(p, m) {
      of.set(p, m);
      io ||= new IntersectionObserver(
        (list) => {
          for (const e of list) {
            if (e.intersectionRatio >= 0.6) seen.add(e.target);
            else {
              seen.delete(e.target);
              if (e.intersectionRatio < 0.2) stop(e.target);
            }
          }
          t ||= setTimeout(choose, 250);
        },
        { threshold: [0, 0.2, 0.6] },
      );
      io.observe(p);
    }
    return { watch, start };
  })();

  const ICON = {
    replies: '<path d="M4 11a7 7 0 0 1 7-7h2a7 7 0 0 1 0 14h-1v3c-4-1.5-8-5-8-10z"/>',
    reposts: '<path d="M4 9l3.5-3.5L11 9M7.5 6v10a2 2 0 0 0 2 2H13M20 15l-3.5 3.5L13 15M16.5 18V8a2 2 0 0 0-2-2H11"/>',
    likes: '<path d="M12 20S4 15 4 9.5A4.3 4.3 0 0 1 12 7a4.3 4.3 0 0 1 8 2.5C20 15 12 20 12 20z"/>',
    views: '<path d="M5 20v-7M10 20V4M15 20v-9M20 20V8"/>',
  };
  const brief = (n) => (n < 1000 ? String(n) : n < 999950 ? `${+(n / 1000).toFixed(n < 10000 ? 1 : 0)}K` : `${+(n / 1e6).toFixed(1)}M`);
  function numbers(counts) {
    const box = el('div', 'nums');
    for (const k of Object.keys(ICON)) {
      const n = counts && counts[k];
      if (typeof n !== 'number') continue;
      const s = el('span');
      s.innerHTML = `<svg viewBox="0 0 24 24" aria-hidden="true">${ICON[k]}</svg>`;
      s.append(brief(n));
      s.title = `${n.toLocaleString()} ${k}`;
      box.append(s);
    }
    return box.childNodes.length ? box : null;
  }

  function card(entry) {
    const i = info.get(entry.id) || {};
    const v = shown(entry.v) || entry.v;
    const b = FW.cfg.board;
    const c = el('div', 'card');
    c.dataset.id = entry.id;
    const who = el('div', 'who');
    if (i.avatar && b.pictures) {
      const img = document.createElement('img');
      img.loading = 'lazy';
      img.referrerPolicy = 'no-referrer';
      img.src = i.avatar.replace('_normal.', '_bigger.');
      img.alt = '';
      img.addEventListener('error', () => (img.style.visibility = 'hidden'), { once: true });
      who.append(img);
    }
    const nm = el('div', 'nm');
    nm.append(el('b', '', i.name || (i.handle ? '@' + i.handle : `Post ${entry.id}`)), el('span', '', [i.handle ? '@' + i.handle : '', ago(i.at)].filter(Boolean).join(' · ')));
    who.append(nm);
    c.append(who);
    if (i.reply) c.append(el('div', 'rep', `Replying to @${i.reply}`));
    const text = i.full || i.text || '';
    if (text) {
      const tx = el('div', 'tx clamp', text);
      tx.title = 'Click to expand';
      tx.addEventListener('click', () => tx.classList.toggle('clamp'));
      c.append(tx);
    }
    const picsOf = (list) => {
      if (!b.pictures || !list || !list.length) return null;
      const box = el('div', `pics n${Math.min(4, list.length)}`);
      for (const m of list) {
        const src = small(m.url);
        if (!src) continue;
        const p = el('div', 'pic');
        if (list.length === 1 && m.shape) {
          p.classList.add('fit');
          p.style.aspectRatio = String(Math.max(0.9, m.shape));
        }
        const img = document.createElement('img');
        img.loading = 'lazy';
        img.referrerPolicy = 'no-referrer';
        img.src = src;
        img.alt = '';
        const plays = !!m.mp4 && b.videos !== false;
        img.addEventListener('error', () => (plays ? img.remove() : p.remove()), { once: true });
        p.append(img);
        if (m.type === 'video' || m.type === 'gif') {
          p.append(el('span', 'pl', m.type === 'gif' ? 'GIF' : `▶ ${m.secs ? `${Math.floor(m.secs / 60)}:${String(m.secs % 60).padStart(2, '0')}` : 'video'}`));
        }
        if (plays) films.watch(p, m);
        p.addEventListener('click', () => {
          if (!plays || p.dataset.bad) openPost(entry.id, i.handle);
          else if (!p.querySelector('video')) films.start(p, true);
        });
        box.append(p);
      }
      return box.childNodes.length ? box : null;
    };
    const pics = picsOf(i.pics);
    if (pics) c.append(pics);
    if (i.quote && (i.quote.text || (i.quote.pics || []).length)) {
      const q = el('div', 'qt');
      q.append(el('div', 'qh', i.quote.handle ? `Quoting @${i.quote.handle}` : 'Quoting'));
      if (i.quote.text) q.append(el('div', '', i.quote.text));
      const qp = picsOf(i.quote.pics);
      if (qp) q.append(qp);
      c.append(q);
    }
    const nums = b.counts !== false && numbers(i.counts);
    if (nums) c.append(nums);
    const why = el('div', 'why');
    for (const r of (entry.v.reasons || []).slice(0, 6)) {
      why.append(el('span', 'pill', typeof r.p === 'number' ? `${r.label} ${Math.round(r.p * 100)}%` : r.label));
    }
    why.append(el('span', 'pill act', entry.net ? 'removed before draw' : ACT[v.action] || v.action));
    c.append(why);
    const acts = el('div', 'acts');
    const wrong = el('button', '', 'Not slop');
    wrong.type = 'button';
    wrong.title = 'Restore post and save as a false positive';
    wrong.addEventListener('click', () => {
      markNotSlop(entry.id);
      wrong.textContent = '✓ Saved';
      wrong.disabled = true;
    });
    const never = el('button', '', 'Never filter');
    never.type = 'button';
    never.hidden = !i.handle;
    never.title = `Add @${i.handle} to your allowlist`;
    never.addEventListener('click', () => {
      neverFilter(i.handle);
      never.textContent = '✓ Allowed';
      never.disabled = true;
    });
    const right = el('button', '', '✓ Correct');
    right.type = 'button';
    right.addEventListener('click', () => {
      post({ t: 'feedback', id: entry.id, label: 'ok' });
      right.textContent = '✓ Saved';
      right.disabled = true;
    });
    const open = el('button', '', splitOn() ? 'Open' : 'Open ↗');
    open.type = 'button';
    open.addEventListener('click', () => openPost(entry.id, i.handle));
    acts.append(wrong, never, right, open);
    c.append(acts);
    return c;
  }

  let tab = null;
  const isOut = (e) => {
    const v = shown(e.v) || e.v;
    return e.net || v.action === 'hide';
  };
  const placeOf = (e) => {
    const places = info.get(e.id)?.places || {};
    return places[tab] || Object.values(places)[0];
  };
  const list = () => {
    const seen = new Set();
    const out = [];
    const b = FW.cfg.board;
    for (const e of log.slice().reverse()) {
      if (seen.has(e.id) || revealed.has(e.id)) continue;
      const v = shown(e.v) || e.v;
      if (!v || v.action === 'show') continue;
      if (b.show === 'out' && !isOut(e)) continue;
      const places = info.get(e.id)?.places;
      if (places && b.homeOnly !== false) {
        if (!Object.keys(places).length) continue;
        if (tab !== null && !places[tab]) continue;
      }
      seen.add(e.id);
      out.push(e);
    }
    if (b.feedOrder !== false) {
      const spot = new Map(out.map((e, k) => [e, placeOf(e) || { key: '', n: -k }]));
      out.sort((a, b) => {
        const [x, y] = [spot.get(a), spot.get(b)];
        return x.key === y.key ? x.n - y.n : x.key < y.key ? 1 : -1;
      });
    }
    return out;
  };

  let lastY = 0;
  let mark = null;
  let expect = 0;
  let yours = 0;
  let settle = 0;
  const tabTops = new Map();
  const following = () =>
    !!host?.isConnected && host.style.display !== 'none' && !FW.cfg.board.min && FW.cfg.board.follow !== false && FW.cfg.board.feedOrder !== false && want();
  function setTop(v) {
    R.scroll.scrollTop = v;
    expect = R.scroll.scrollTop;
  }
  function look() {
    lastY = window.scrollY;
    if (mark?.a.isConnected) {
      const r = mark.a.getBoundingClientRect();
      mark.top = r.top;
      if (r.bottom > 80 && r.top < window.innerHeight - 40) return;
    }
    mark = null;
    for (const a of document.querySelectorAll('[data-testid="primaryColumn"] article')) {
      const r = a.getBoundingClientRect();
      if (r.height > 0 && r.bottom > 80 && r.top < window.innerHeight - 40) {
        mark = { a, top: r.top };
        break;
      }
    }
  }
  window.addEventListener(
    'scroll',
    () => {
      if (!following()) {
        lastY = window.scrollY;
        mark = null;
        return;
      }
      const from = lastY;
      let d = window.scrollY - from;
      if (mark?.a.isConnected) {
        const moved = mark.top - mark.a.getBoundingClientRect().top;
        if (Math.abs(moved) < Math.abs(d)) d = moved * d > 0 ? moved : 0;
      }
      look();
      if (Date.now() < settle || !d) return;
      const top = R.scroll.scrollTop;
      if (window.scrollY <= 1) setTop(0);
      else setTop(d < 0 && top > from && from > 0 ? (top * Math.max(0, from + d)) / from : top + d);
      if (R.scroll.scrollTop < 4) dropPads();
    },
    { passive: true },
  );
  for (const t of ['wheel', 'keydown', 'pointerdown', 'touchstart']) window.addEventListener(t, () => (settle = 0), { passive: true, capture: true });

  function followCards() {
    for (const t of ['wheel', 'keydown', 'pointerdown', 'touchstart']) R.scroll.addEventListener(t, () => (yours = Date.now()), { passive: true });
    R.scroll.addEventListener(
      'scroll',
      () => {
        if (R.scroll.scrollTop < 4) dropPads();
        const d = R.scroll.scrollTop - expect;
        if (Math.abs(d) < 1) return;
        expect = R.scroll.scrollTop;
        if (!following() || Date.now() - yours > 1500) return;
        yours = Date.now();
        window.scrollBy({ top: d, behavior: 'instant' });
        look();
      },
      { passive: true },
    );
  }

  const pad = (lane, px) => {
    lane.dataset.pad = String((Number(lane.dataset.pad) || 0) + px);
    lane.style.paddingTop = lane.dataset.pad + 'px';
  };
  function dropPads() {
    for (const l of R.grid.children) {
      if (l.dataset.pad) {
        delete l.dataset.pad;
        l.style.paddingTop = '';
      }
    }
  }
  const shortest = (lanes) => lanes.reduce((a, b) => (b.offsetHeight < a.offsetHeight ? b : a));
  function deal(items, lanes, flow) {
    const rank = new Map(items.map((e, k) => [e.id, k]));
    const have = items.filter((e) => drawn.has(e.id));
    const first = have.length ? rank.get(have[0].id) : 0;
    const last = have.length ? rank.get(have[have.length - 1].id) : -1;
    const topBatch = have.length ? placeOf(have[0])?.batch : null;
    const heads = [];
    const put = (e, where) => {
      const node = card(e);
      where(node);
      drawn.set(e.id, { node, sig: sigOf(e) });
    };
    items.forEach((e, k) => {
      if (drawn.has(e.id)) return;
      if (k > last) return put(e, (n) => shortest(lanes).append(n));
      if (k < first && (!flow || placeOf(e)?.batch !== topBatch)) return heads.push(e);
      const end = R.scroll.getBoundingClientRect().bottom;
      let next = null;
      for (const [id, d] of drawn) {
        const r = rank.get(id);
        if (r > k && (!next || r < next.r) && d.node.getBoundingClientRect().top >= end) next = { r, node: d.node };
      }
      put(e, (n) => (next ? next.node.before(n) : shortest(lanes).append(n)));
    });
    if (!heads.length) return;
    const were = lanes.map((l) => l.offsetHeight);
    const grew = () => lanes.map((l, k) => l.offsetHeight - were[k]);
    for (const e of heads.reverse()) {
      put(e, (n) => {
        const g = grew();
        lanes[g.indexOf(Math.min(...g))].prepend(n);
      });
    }
    const top = R.scroll.scrollTop;
    if (top < 4) return;
    const g = grew();
    const most = Math.max(...g);
    lanes.forEach((l, k) => most > g[k] && pad(l, most - g[k]));
    setTop(top + most);
  }
  const sigOf = (e) => JSON.stringify([!!e.net, (shown(e.v) || e.v).action, (e.v.reasons || []).map((r) => [r.label, r.p])]);

  function render() {
    if (!place()) return;
    const b = FW.cfg.board;
    const flow = b.feedOrder !== false;
    const wasTab = tab;
    tab = b.homeOnly !== false ? homeTab() ?? tab : null;
    const items = flow ? list() : list().slice(0, 200);
    if (b.min) {
      R.tab.textContent = `⛨ Caught · ${items.length}`;
      return;
    }
    const cols = Math.min(b.cols || 2, Math.max(1, Math.floor(room / 200)));
    R.n.textContent = `${items.length} on this page`;
    R.cols.value = String(b.cols || 2);
    R.show.value = b.show || 'all';
    R.flow.value = !flow ? 'new' : b.follow === false ? 'feed' : 'linked';
    R.pics.classList.toggle('on', !!b.pictures);
    R.half.classList.toggle('on', !!b.half);
    R.scroll.style.overscrollBehavior = flow && b.follow !== false ? 'auto' : 'contain';
    R.beside.hidden = !xrevPanel();
    R.beside.style.display = R.beside.hidden ? 'none' : '';
    R.beside.classList.toggle('on', b.beside !== false);
    R.counts.classList.toggle('on', b.counts !== false);

    const now = JSON.stringify([cols, b.pictures, b.show, b.counts !== false, b.videos !== false, flow, tab]);
    let back = null;
    if (now !== shape) {
      if (tab !== wasTab) {
        tabTops.set(wasTab, R.scroll.scrollTop);
        settle = Date.now() + 1500;
        back = tabTops.get(tab) || 0;
      } else back = R.scroll.scrollTop;
      shape = now;
      drawn.clear();
      R.grid.textContent = '';
      for (let k = 0; k < cols; k++) R.grid.append(el('div', 'col'));
    }
    R.empty.hidden = items.length > 0;
    const ids = new Set(items.map((e) => e.id));
    for (const [id, d] of drawn) {
      if (ids.has(id)) continue;
      if (flow && d.node.getBoundingClientRect().bottom <= R.scroll.getBoundingClientRect().top) pad(d.node.parentNode, d.node.offsetHeight + 10);
      d.node.remove();
      drawn.delete(id);
    }
    const lanes = [...R.grid.children];
    for (const e of items.slice().reverse()) {
      const sig = sigOf(e);
      const d = drawn.get(e.id);
      if (!d || d.sig === sig) continue;
      const node = card(e);
      d.node.replaceWith(node);
      drawn.set(e.id, { node, sig });
    }
    deal(items, lanes, flow);
    if (back !== null) R.scroll.scrollTop = back;
    expect = R.scroll.scrollTop;
  }

  function soon() {
    if (timer || !want()) return;
    timer = setTimeout(() => {
      timer = 0;
      render();
    }, 250);
  }
  window.addEventListener('resize', (e) => {
    if (e.isTrusted && want()) render();
  });

  let watched = null;
  const mo = new MutationObserver(() => {
    if (want()) render();
  });
  const ro = new ResizeObserver(() => {
    if (want()) render();
  });
  setInterval(() => {
    const p = want() ? document.getElementById('xrev-panel') : null;
    if (p === watched && (p || !want())) return;
    mo.disconnect();
    ro.disconnect();
    watched = p;
    if (!want()) return;
    if (p) ro.observe(p);
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['class'] });
    if (p) mo.observe(p, { attributes: true, attributeFilter: ['class', 'style'] });
    render();
  }, 1000);

  document.addEventListener(
    'click',
    (e) => {
      if (want() && e.target instanceof Element && e.target.closest('[role="tab"]')) {
        for (const ms of [60, 400, 1200]) {
          setTimeout(() => {
            if (want() && homeTab() !== tab) render();
          }, ms);
        }
      }
    },
    true,
  );

  let left = 0;
  function moved() {
    if (R && host?.isConnected) left = R.scroll.scrollTop;
    settle = Date.now() + 1500;
    render();
    if (R && want()) setTop(left);
  }

  FW.cards = { soon, update: render, moved };
})();
