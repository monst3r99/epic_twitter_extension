/*
 * Feed Firewall: content script (isolated world).
 *
 *  1. Bridge: page interceptor <-> service worker (a long-lived port, reconnected if the worker restarts).
 *  2. Posts X has already drawn: hide, collapse, stamp, blur or label them, and mark the ones still being judged.
 *  3. Reading what the X-Posed extension writes onto the page, and syncing xrev / Post logger state.
 *
 * Cards panel is in cards.js and the ⛨ button / window are in ui.js; they share globalThis.__xfw.
 */
(() => {
  'use strict';
  if (window.__feedFirewallContent) return;
  window.__feedFirewallContent = true;

  const P2C = 'xfw:p2c';
  const C2P = 'xfw:c2p';
  const PENDING_TIMEOUT_MS = 15000;
  const IS_LIVE_X = /(^|\.)(x|twitter)\.com$/i.test(location.hostname);
  const TOK =
    typeof crypto !== 'undefined' && crypto.randomUUID
      ? crypto.randomUUID()
      : `${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;

  let cfg = {
    enabled: true,
    allOn: true,
    holdMs: 3000,
    pendingStyle: 'glow',
    debug: false,
    ops: null,
    showChip: true,
    dockMode: 'auto',
    chip: null,
    chipMini: false,
    showPostFlag: true,
    stampAngle: -16,
    stampText: 'SLOP',
    caughtTint: 6,
    caughtGlow: true,
    panelWidth: 380,
    panelHeight: 0,
    panel: null,
    feedWidth: 0,
    keepInFeed: false,
    keepStyle: 'stamp',
    board: {
      on: false,
      take: 'all',
      cols: 2,
      width: 460,
      min: false,
      pictures: true,
      show: 'all',
      half: true,
      beside: true,
      counts: true,
      follow: true,
      feedOrder: true,
      homeOnly: true,
      videos: true,
      autoplay: true,
    },
    xposed: true,
    lookups: false,
    filters: [],
    linkActions: false,
  };
  let cfgReady = false;
  let status = { ok: true, msg: 'Starting' };
  const verdicts = new Map(); // tweetId -> verdict
  const info = new Map(); // tweetId -> post details for ⛨ window & Cards panel
  const pending = new Map(); // tweetId -> { since, post, op }
  const revealed = new Set(); // ids you chose to show anyway
  const log = []; // filtered this session, newest last: { id, v, at, net }
  const stripped = new Set();
  let judgedCount = 0;
  const caughtIds = new Set(); // every post caught on this page, whatever was done with it

  const toPage = (msg) => document.dispatchEvent(new CustomEvent(C2P, { detail: JSON.stringify({ ...msg, tok: TOK }) }));
  const pageCfg = () => ({
    enabled: cfg.enabled,
    holdMs: cfg.holdMs,
    debug: cfg.debug,
    ops: cfg.ops,
    lookups: cfg.lookups !== false,
    cfFirst: cfg.modules?.cfFirst !== false,
    logFiltered: cfg.modules?.logFiltered !== false,
    aiRemoves: cfg.aiRemoves !== false,
    hideModules: cfg.hideModules !== false,
  });

  function rememberModules() {
    const m = cfg.modules || {};
    const want = JSON.stringify({ xrev: m.xrev !== false, grabber: m.grabber !== false });
    try {
      if (localStorage.getItem('xfw-modules') !== want) localStorage.setItem('xfw-modules', want);
    } catch {}
    // Also sync live recording switch inside Tweet Grabber so both switches always agree.
    try {
      document.dispatchEvent(new CustomEvent('xfw:set-xlog-on', { detail: !!m.grabber }));
    } catch {}
  }

  function reportModules() {
    const h = document.documentElement;
    if (!h) return;
    const xr = h.getAttribute('data-xfw-xrev');
    const gr = h.getAttribute('data-xfw-grabber');
    const xrevSeen = !!document.getElementById('xrev-toolbar') || /\bxrev-/.test(h.className || '');
    const grabSeen = !!document.getElementById('xlog-host');
    const state = (mark, seen, dupNode) => (mark === 'dup' ? 'twice' : mark === 'on' ? (dupNode ? 'twice' : 'bundled') : seen ? 'userscript' : 'off');
    post({
      t: 'modules',
      xrev: state(xr, xrevSeen, document.getElementById('xrev-dup-warning')),
      grabber: state(gr, grabSeen, document.querySelectorAll('#xlog-host').length > 1),
      at: Date.now(),
    });
  }
  setTimeout(reportModules, 4000);
  setTimeout(reportModules, 15000);

  // Sync xrev & Tweet Grabber localStorage into extension storage so full backups include everything.
  let addonSyncTimer = 0;
  function scheduleAddonSync() {
    clearTimeout(addonSyncTimer);
    addonSyncTimer = setTimeout(() => {
      try {
        const xrev = {};
        for (let i = 0; i < localStorage.length; i++) {
          const k = localStorage.key(i);
          if (k && k.startsWith('xrev-')) xrev[k.slice(5)] = localStorage.getItem(k);
        }
        let grabber = null;
        try {
          const raw = localStorage.getItem('xlog-settings');
          if (raw) grabber = JSON.parse(raw);
        } catch {}
        post({ t: 'syncAddonStorage', addonStorage: { xrev, grabber } });
      } catch {}
    }, 600);
  }
  setTimeout(scheduleAddonSync, 5000);
  document.addEventListener('xfw:xrev-saved', scheduleAddonSync);
  document.addEventListener('xfw:xlog-saved', (e) => {
    scheduleAddonSync();
    try {
      const s = JSON.parse(e.detail || '{}');
      if (typeof s.on === 'boolean' && cfgReady && (cfg.modules?.grabber !== false) !== s.on) {
        post({ t: 'setSwitch', key: 'grabber', value: s.on });
      }
    } catch {}
  });
  document.addEventListener('xfw:open-options', (e) => post({ t: 'openOptions', tab: typeof e.detail === 'string' ? e.detail : '' }));

  function migrateXrevFeedRulesOnce() {
    if (!IS_LIVE_X) return;
    try {
      if (localStorage.getItem('xfw-cf-migrated-v122') === '1') return;
      localStorage.setItem('xfw-cf-migrated-v122', '1');
      const raw = localStorage.getItem('xrev-cf-settings');
      if (!raw) return;
      const cf = JSON.parse(raw);
      if (!cf || typeof cf !== 'object') return;
      const hasCustom =
        Boolean(String(cf.spare || '').trim()) ||
        Object.entries(cf.rules || {}).some(([k, v]) => k !== 'modules' && v && v.mode && v.mode !== 'off');
      if (hasCustom) post({ t: 'migrateXrevRules', cf });
      // Turn off xrev's duplicate post rules now that Free Rules owns them (preventing silent double-filtering).
      if (cf.rules && typeof cf.rules === 'object') {
        for (const k of Object.keys(cf.rules)) {
          if (cf.rules[k] && typeof cf.rules[k] === 'object') cf.rules[k].mode = 'off';
        }
        localStorage.setItem('xrev-cf-settings', JSON.stringify(cf));
      }
    } catch {}
  }
  setTimeout(migrateXrevFeedRulesOnce, 1500);

  // Only apply feedWidth in single-column X mode — never crush xrev's multi-column masonry grid.
  let feedWidthStyle = null;
  /** How red stamped and labelled posts are: content.css reads these two. */
  let caughtLookStyle = null;
  function applyCaughtLook() {
    if (!caughtLookStyle?.isConnected) {
      caughtLookStyle = document.createElement('style');
      caughtLookStyle.id = 'xfw-caught-look';
      (document.head || document.documentElement).appendChild(caughtLookStyle);
    }
    const css = `:root { --xfw-tint: ${(Number(cfg.caughtTint) || 0) / 100}; --xfw-glow: ${cfg.caughtGlow === false ? 0 : 1}; }`;
    if (caughtLookStyle.textContent !== css) caughtLookStyle.textContent = css;
  }

  function applyFeedWidth() {
    const w = Number(cfg.feedWidth) || 0;
    if (w <= 0) {
      if (feedWidthStyle) {
        feedWidthStyle.remove();
        feedWidthStyle = null;
        notifyLayoutReflow();
      }
      return;
    }
    if (!feedWidthStyle) {
      feedWidthStyle = document.createElement('style');
      feedWidthStyle.id = 'xfw-feed-width';
      (document.head || document.documentElement).appendChild(feedWidthStyle);
    }
    const css = `
      html:not(.xrev-grid) [data-testid="primaryColumn"] {
        max-width: ${w}px !important;
        width: min(100%, ${w}px) !important;
        margin-inline: auto !important;
      }
    `;
    if (feedWidthStyle.textContent !== css) {
      feedWidthStyle.textContent = css;
      notifyLayoutReflow();
    }
  }

  let reflowTimer = 0;
  function notifyLayoutReflow() {
    if (reflowTimer) return;
    reflowTimer = setTimeout(() => {
      reflowTimer = 0;
      if (document.documentElement.getAttribute('data-xfw-xrev') === 'on') document.dispatchEvent(new Event('xfw:layout'));
      else if (document.documentElement.matches('.xrev-grid, [class*="xrev-"]')) window.dispatchEvent(new Event('resize'));
    }, 90);
  }

  // ------------------------------------------------------------ Home tab & Cards panel helpers

  function homeTab() {
    if (!/^\/home\/?$/.test(location.pathname)) return null;
    const tabs = document.querySelectorAll('[data-testid="primaryColumn"] [role="tablist"] [role="tab"]');
    for (let i = 0; i < tabs.length; i++) if (tabs[i].getAttribute('aria-selected') === 'true') return String(i);
    return '0';
  }
  const cardsHere = () => !cfg.keepInFeed && !!cfg.board?.on && (cfg.board.homeOnly === false || /^\/home\/?$/.test(location.pathname));

  let batchSeq = 0;
  function recordPlaces(posts, op) {
    if (!/^Home(Latest)?Timeline$/.test(op || '') && !/^\/home\/?$/.test(location.pathname)) return;
    const tab = homeTab() || (op === 'HomeLatestTimeline' ? '1' : '0');
    const batch = ++batchSeq;
    const key = String(1e9 - batch).padStart(10, '0');
    posts.forEach((p, idx) => {
      if (!p || !p.id) return;
      const cur = info.get(p.id) || {};
      const places = { ...(cur.places || {}), [tab]: { batch, key, n: idx } };
      info.set(p.id, { ...cur, places });
    });
  }

  // ------------------------------------------------------------ service worker port

  let port = null;
  let dead = false;
  const backlog = [];

  function connect() {
    if (dead || port) return;
    try {
      port = chrome.runtime.connect({ name: 'xfw' });
    } catch {
      dead = true;
      setStatus({ ok: false, msg: 'Extension was reloaded: refresh this tab' });
      return;
    }
    port.onMessage.addListener(onWorker);
    port.onDisconnect.addListener(() => {
      port = null;
      void chrome.runtime.lastError;
      setTimeout(() => {
        if (pending.size) resendPending();
      }, 300);
    });
    for (const m of backlog.splice(0)) post(m);
  }

  function post(msg) {
    if (dead) return;
    if (!port) connect();
    if (!port) {
      backlog.push(msg);
      return;
    }
    try {
      port.postMessage(msg);
    } catch {
      port = null;
      backlog.push(msg);
      connect();
    }
  }

  function resendPending() {
    const byOp = new Map();
    for (const [, p] of pending) {
      if (!p.post) continue;
      if (!byOp.has(p.op)) byOp.set(p.op, []);
      byOp.get(p.op).push(p.post);
    }
    for (const [op, posts] of byOp) post({ t: 'judge', rid: `resend.${Date.now()}`, op, path: location.pathname, posts });
  }

  const looks = () =>
    JSON.stringify([
      cfg.enabled,
      cfg.stampAngle,
      cfg.stampText,
      cfg.pendingStyle,
      cfg.filters,
      cfg.keepInFeed,
      cfg.keepStyle,
      cfg.board,
      cfg.showPostFlag,
    ]);

  function onWorker(m) {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'verdicts') {
      setVerdicts(m.verdicts || {});
      if (m.rid != null) toPage({ t: 'verdicts', rid: m.rid, verdicts: m.verdicts || {}, done: !!m.done });
    } else if (m.t === 'config' && m.cfg) {
      const before = looks();
      const xposedOn = !cfg.xposed && m.cfg.xposed;
      const flagBefore = cfg.showPostFlag;
      cfg = { ...cfg, ...m.cfg };
      cfgReady = true;
      rememberModules();
      toPage({ t: 'config', cfg: pageCfg() });
      if (cfg.showPostFlag !== flagBefore) syncFlagButtons();
      if (looks() !== before) refreshAll();
      if (xposedOn) readXposed(document.documentElement);
      applyFeedWidth();
      applyCaughtLook();
      FW.cards?.update();
      FW.ui?.configChanged();
    } else if (m.t === 'status' && m.status) {
      setStatus(m.status);
    } else if (m.t === 'lookup' && Array.isArray(m.handles)) {
      toPage({ t: 'lookup', handles: m.handles, perMinute: m.perMinute });
    } else if (m.t === 'restoreAddonStorage' && m.addonStorage) {
      try {
        if (m.addonStorage.xrev && typeof m.addonStorage.xrev === 'object') {
          for (let i = localStorage.length - 1; i >= 0; i--) {
            const k = localStorage.key(i);
            if (k && k.startsWith('xrev-')) localStorage.removeItem(k);
          }
          for (const [k, v] of Object.entries(m.addonStorage.xrev)) localStorage.setItem('xrev-' + k, String(v));
        }
        if (m.addonStorage.grabber && typeof m.addonStorage.grabber === 'object') {
          localStorage.setItem('xlog-settings', JSON.stringify(m.addonStorage.grabber));
        }
      } catch {}
    }
  }

  // ------------------------------------------------------------ page interceptor events

  document.addEventListener(P2C, (e) => {
    let m;
    try {
      m = JSON.parse(e.detail);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    if (m.t === 'hello') {
      toPage({ t: 'bind' });
      if (cfgReady) toPage({ t: 'config', cfg: pageCfg() });
      return;
    }
    if (m.tok !== TOK) return;
    if (m.t === 'judge' && Array.isArray(m.posts)) {
      const now = Date.now();
      for (const p of m.posts) {
        if (!p || typeof p.id !== 'string') continue;
        remember(p);
        if (!verdicts.has(p.id)) pending.set(p.id, { since: now, post: p, op: m.op });
      }
      recordPlaces(m.posts, m.op);
      post({ t: 'judge', rid: m.rid, op: m.op, path: m.path || location.pathname, posts: m.posts });
      schedule();
    } else if (m.t === 'stripped' && Array.isArray(m.ids)) {
      for (const id of m.ids) stripped.add(String(id));
      for (const entry of log) if (stripped.has(entry.id)) entry.net = true;
      post({ t: 'stripped', ids: m.ids });
      FW.cards?.soon();
      FW.ui?.soon();
    } else if (m.t === 'intel' && m.data) {
      post({ t: 'intel', data: m.data });
    }
  });

  /** Store post metadata for both the ⛨ window and the Cards panel. */
  function remember(p) {
    const prev = info.get(p.id) || {};
    const full = String(p.text || (p.quote && p.quote.text) || '');
    info.set(p.id, {
      ...prev,
      handle: (p.author && p.author.handle) || prev.handle || '',
      name: (p.author && p.author.name) || prev.name || '',
      avatar: (p.author && p.author.avatar) || prev.avatar || null,
      at: p.createdAt || prev.at || null,
      reply: p.replyTo || prev.reply || null,
      text: full.slice(0, 400),
      full: full.slice(0, 4000),
      pics: Array.isArray(p.pics) ? p.pics : prev.pics || [],
      quote: p.quote
        ? {
            handle: p.quote.author?.handle || '',
            text: String(p.quote.text || '').slice(0, 800),
            pics: Array.isArray(p.quote.pics) ? p.quote.pics : [],
          }
        : prev.quote || null,
      counts: p.counts || prev.counts || null,
    });
    if (info.size > 4000) info.delete(info.keys().next().value);
  }

  function applyTo(ids) {
    for (const a of document.querySelectorAll('article[data-xfw-id]')) if (ids.has(a.dataset.xfwId)) apply(a, a.dataset.xfwId);
  }
  function setVerdicts(map) {
    const changed = new Set();
    for (const [id, v] of Object.entries(map)) {
      if (!v || typeof v !== 'object') continue;
      const prev = verdicts.get(id);
      if (prev && prev.src === 'you' && v.src !== 'you') continue;
      verdicts.set(id, v);
      pending.delete(id);
      judgedCount += prev ? 0 : 1;
      if (v.action !== 'show' && (!prev || prev.action !== v.action)) {
        if (caughtIds.has(id)) {
          const i = log.findIndex((e) => e.id === id); // caught again with another action: one line per post
          if (i >= 0) log.splice(i, 1);
        }
        caughtIds.add(id);
        log.push({ id, v, at: Date.now(), net: stripped.has(id) });
      }
      changed.add(id);
    }
    if (!changed.size) return;
    if (log.length > 400) log.splice(0, log.length - 400);
    if (verdicts.size > 8000) for (const id of [...verdicts.keys()].slice(0, 2000)) verdicts.delete(id);
    applyTo(changed);
    FW.cards?.soon();
    FW.ui?.soon();
  }

  function reveal(id) {
    revealed.add(id);
    post({ t: 'postAction', id, kind: 'unblocked' });
    applyTo(new Set([id]));
    FW.cards?.soon();
    FW.ui?.soon();
  }
  function markNotSlop(id) {
    post({ t: 'feedback', id, label: 'fp' });
    for (const entry of log) if (entry.id === id) entry.userLabel = 'fp';
    reveal(id);
  }
  function neverFilter(handle) {
    const h = String(handle || '').toLowerCase();
    if (!h) return;
    post({ t: 'allowAccount', handle });
    for (const entry of log) {
      if ((info.get(entry.id)?.handle || '').toLowerCase() !== h) continue;
      entry.allowed = true;
      revealed.add(entry.id);
    }
    refreshAll();
    FW.cards?.soon();
    FW.ui?.soon();
  }

  // ------------------------------------------------------------ DOM layer

  const ARTICLE = 'article[data-testid="tweet"], li article';
  const QUOTE_FRAME = '[data-slot="embedded-tweet-frame"]';

  function tweetIdOf(article) {
    for (const time of article.querySelectorAll('time')) {
      const a = time.closest('a[href*="/status/"]');
      if (!a || a.closest('article') !== article) continue;
      const m = /\/status\/(\d+)/.exec(a.getAttribute('href') || '');
      if (m) return m[1];
    }
    const wrap = article.closest('[data-href*="/status/"]');
    const m = wrap && /\/status\/(\d+)/.exec(wrap.getAttribute('data-href') || '');
    return m ? m[1] : null;
  }

  const isFocalStatus = (article, id) => {
    if (article.hasAttribute('data-xrev') && /\bxrev-original-status\b/.test(article.getAttribute('data-xrev') || '')) return true;
    const m = /^\/[^/]+\/status\/(\d+)/.exec(location.pathname || '');
    return !!(m && id && m[1] === id);
  };

  const cellOf = (article) => article.closest('[data-testid="cellInnerDiv"]') || article.closest('li') || article;

  function processArticle(article) {
    if (article.closest(QUOTE_FRAME)) return;
    const id = tweetIdOf(article);
    if (!id) return;
    if (article.dataset.xfwId !== id) {
      resetArticle(article);
      article.dataset.xfwId = id;
    }
    addFlagButton(article, id);
    apply(article, id);
  }

  function resetArticle(article) {
    delete article.dataset.xfwPending;
    delete article.dataset.xfwCollapsed;
    delete article.dataset.xfwBlur;
    delete article.dataset.xfwStamp;
    delete article.dataset.xfwLabel;
    article.querySelectorAll(':scope > .xfw-bar, :scope > .xfw-overlay, :scope > .xfw-tag, :scope > .xfw-again').forEach((n) => n.remove());
    const cell = cellOf(article);
    if (cell && cell.dataset.xfwHidden) delete cell.dataset.xfwHidden;
  }

  const RANK = { show: 0, label: 1, stamp: 2, blur: 3, blur_stamp: 4, collapse: 5, hide: 6 };

  function adaptMode(v) {
    if (!v || v.src === 'you') return v;
    const rawAct = v.kept || v.side || v.action;
    const base = rawAct !== v.action ? { ...v, action: rawAct } : v;
    if (cfg.keepInFeed) {
      if (base.action !== 'hide' && base.action !== 'collapse') return base;
      const style = ['stamp', 'blur_stamp', 'blur', 'label'].includes(cfg.keepStyle) ? cfg.keepStyle : 'stamp';
      return { ...base, action: style, kept: base.action };
    }
    if (cardsHere() && base.action && base.action !== 'show' && base.action !== 'hide') {
      if (base.action === 'collapse' || cfg.board?.take !== 'removed') {
        return { ...base, action: 'hide', side: base.action };
      }
    }
    return base;
  }

  function shown(v) {
    if (!v) return v;
    if (v.src === 'you') return v;
    let out = v;
    const reasons = v.reasons || [];
    if (Array.isArray(cfg.filters) && cfg.filters.length && reasons.length && reasons.every((r) => r && r.kind === 'ai' && r.id)) {
      const byId = new Map(cfg.filters.map((f) => [f.id, f]));
      let action = 'show';
      const keep = [];
      for (const r of reasons) {
        const f = byId.get(r.id);
        const a = f ? (f.enabled ? (r.nearMiss && f.action === 'hide' ? 'collapse' : f.action) : null) : v.kept || v.side || v.action;
        if (!a) continue;
        keep.push(r);
        if ((RANK[a] ?? 0) > (RANK[action] ?? 0)) action = a;
      }
      out = { ...v, action, reasons: keep };
      delete out.kept;
      delete out.side;
    }
    return adaptMode(out);
  }

  function apply(article, id) {
    const cell = cellOf(article);
    const v = shown(verdicts.get(id));
    if (!cfg.enabled || revealed.has(id) || v?.action !== 'label') clearLabel(article);
    if (!cfg.enabled || revealed.has(id)) {
      unmask(article);
      uncollapse(article);
      clearOverlay(article);
      unhide(cell);
      if (cfg.enabled && v && v.action !== 'show' && v.action !== 'label') againBar(article, id, v);
      else clearAgain(article);
      return;
    }
    clearAgain(article);
    if (!v) {
      const style = cfg.pendingStyle;
      if (pending.has(id) && style === 'blur') article.dataset.xfwPending = '1';
      else if (pending.has(id) && style === 'glow') article.dataset.xfwPending = 'glow';
      return;
    }
    unmask(article);
    if (v.action === 'hide') {
      clearOverlay(article);
      hideCell(cell, id);
    } else if (v.action === 'collapse') {
      clearOverlay(article);
      unhide(cell);
      collapse(article, id, v);
    } else if (v.action === 'blur' || v.action === 'stamp' || v.action === 'blur_stamp') {
      uncollapse(article);
      unhide(cell);
      paintOverlay(article, id, v);
    } else if (v.action === 'label') {
      uncollapse(article);
      clearOverlay(article);
      unhide(cell);
      label(article, id, v);
    } else {
      uncollapse(article);
      clearOverlay(article);
      unhide(cell);
    }
  }

  const unmask = (a) => delete a.dataset.xfwPending;

  const deferred = new Set();
  function hideCell(cell, id) {
    if (!cell || cell.dataset.xfwHidden) return;
    const r = cell.getBoundingClientRect();
    if (r.bottom <= 0) {
      cell.dataset.xfwDeferred = id;
      deferred.add(cell);
      return;
    }
    cell.dataset.xfwHidden = id;
    pauseVideos(cell);
    notifyLayoutReflow();
  }
  function pauseVideos(node) {
    try {
      for (const v of node.querySelectorAll('video')) if (!v.paused) v.pause();
    } catch {}
  }
  function unhide(cell) {
    if (!cell) return;
    const wasHidden = !!cell.dataset.xfwHidden;
    delete cell.dataset.xfwHidden;
    delete cell.dataset.xfwDeferred;
    deferred.delete(cell);
    if (wasHidden) notifyLayoutReflow();
  }
  window.addEventListener(
    'scroll',
    () => {
      if (!deferred.size) return;
      for (const cell of deferred) {
        if (!cell.isConnected) {
          deferred.delete(cell);
          continue;
        }
        if (cell.getBoundingClientRect().top >= 100) {
          deferred.delete(cell);
          const id = cell.dataset.xfwDeferred;
          delete cell.dataset.xfwDeferred;
          const v = shown(verdicts.get(id));
          if (v && v.action === 'hide' && cfg.enabled && !revealed.has(id)) cell.dataset.xfwHidden = id;
        }
      }
    },
    { passive: true },
  );

  const reasonList = (v) => (v.reasons || []).map((r) => (typeof r.p === 'number' ? `${r.label} ${Math.round(r.p * 100)}%` : r.label));
  const reasonNodes = (v, max, cls) => {
    const all = reasonList(v);
    const box = document.createElement('span');
    box.className = cls;
    const items = all.length ? all.slice(0, max) : ['filtered'];
    if (all.length > max) items.push(`+${all.length - max} more`);
    for (const t of items) {
      const r = document.createElement('span');
      r.className = 'xfw-r';
      r.textContent = t;
      box.append(r);
    }
    box.title = all.join('\n');
    return box;
  };

  const AGAIN_TEXT = { collapse: 'Collapse again', hide: 'Hide again', blur: 'Blur again', stamp: 'Stamp again', blur_stamp: 'Blur again' };
  function againBar(article, id, v) {
    const old = article.querySelector(':scope > .xfw-again');
    const back = AGAIN_TEXT[v.action] || 'Filter again';
    if (old && old.dataset.for === `${id}|${back}`) return;
    old?.remove();
    const bar = document.createElement('div');
    bar.className = 'xfw-again';
    bar.dataset.for = `${id}|${back}`;
    const txt = reasonNodes(v, 8, 'xfw-rs');
    txt.prepend(Object.assign(document.createElement('b'), { textContent: '⛨ Shown anyway' }));
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = back;
    btn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      revealed.delete(id);
      applyTo(new Set([id]));
    });
    bar.append(btn, txt); // button first: it floats on the first line (content.css)
    bar.addEventListener('click', (e) => e.stopPropagation());
    article.prepend(bar);
    notifyLayoutReflow();
  }
  const clearAgain = (article) => {
    const bars = article.querySelectorAll(':scope > .xfw-again');
    if (!bars.length) return;
    bars.forEach((n) => n.remove());
    notifyLayoutReflow();
  };

  function collapse(article, id, v) {
    if (article.dataset.xfwCollapsed === id && article.querySelector(':scope > .xfw-bar')) return;
    article.dataset.xfwCollapsed = id;
    pauseVideos(article);
    article.querySelectorAll(':scope > .xfw-bar').forEach((n) => n.remove());
    const bar = document.createElement('div');
    bar.className = 'xfw-bar';
    const txt = reasonNodes(v, 8, 'xfw-rs');
    txt.prepend(Object.assign(document.createElement('b'), { textContent: 'Filtered' }));
    const acts = document.createElement('div');
    acts.className = 'xfw-bar-acts';
    const wrongBtn = document.createElement('button');
    wrongBtn.type = 'button';
    wrongBtn.textContent = 'Not slop';
    wrongBtn.title = 'Show this post and save it as a wrong catch';
    wrongBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      markNotSlop(id);
    });
    const showBtn = document.createElement('button');
    showBtn.type = 'button';
    showBtn.textContent = 'Show';
    showBtn.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      reveal(id);
    });
    acts.append(showBtn, wrongBtn); // (drawn right to left)
    bar.append(acts, txt); // buttons first: they float on the first line (content.css)
    bar.addEventListener('click', (e) => e.stopPropagation());
    article.prepend(bar);
    notifyLayoutReflow();
  }
  function uncollapse(article) {
    const was = !!article.dataset.xfwCollapsed;
    delete article.dataset.xfwCollapsed;
    article.querySelectorAll(':scope > .xfw-bar').forEach((n) => n.remove());
    if (was) notifyLayoutReflow();
  }
  function label(article, id, v) {
    if (article.dataset.xfwLabel !== id) article.dataset.xfwLabel = id;
    const key = [id, reasonList(v).join('|')].join('\n');
    const old = article.querySelector(':scope > .xfw-tag');
    if (old && old.xfwKey === key) return;
    old?.remove();
    const tag = document.createElement('div');
    tag.className = 'xfw-tag';
    tag.xfwKey = key;
    tag.append(reasonNodes(v, 8, 'xfw-rs'));
    article.prepend(tag);
    notifyLayoutReflow();
  }
  function clearLabel(article) {
    delete article.dataset.xfwLabel;
    const tag = article.querySelector(':scope > .xfw-tag');
    if (!tag) return;
    tag.remove();
    notifyLayoutReflow();
  }

  function clearOverlay(article) {
    delete article.dataset.xfwBlur;
    delete article.dataset.xfwStamp;
    article.querySelectorAll(':scope > .xfw-overlay').forEach((n) => n.remove());
  }

  function paintOverlay(article, id, v) {
    const wantBlur = v.action === 'blur' || v.action === 'blur_stamp';
    const wantStamp = v.action === 'stamp' || v.action === 'blur_stamp';
    if (wantBlur) article.dataset.xfwBlur = id;
    else delete article.dataset.xfwBlur;
    if (wantStamp) article.dataset.xfwStamp = id;
    else delete article.dataset.xfwStamp;

    const angle = Number.isFinite(+cfg.stampAngle) ? +cfg.stampAngle : -16;
    const key = [id, v.action, angle, cfg.stampText, reasonList(v).join('|')].join('\n');
    const old = article.querySelectorAll(':scope > .xfw-overlay');
    if (old.length === 1 && old[0].xfwKey === key) return;
    old.forEach((n) => n.remove());
    const ov = document.createElement('div');
    ov.className = 'xfw-overlay';
    ov.xfwKey = key;
    ov.style.setProperty('--xfw-angle', `${angle}deg`);

    const makeBtn = (txt, title, fn) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'xfw-peek';
      btn.textContent = txt;
      if (title) btn.title = title;
      btn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        fn();
      });
      return btn;
    };

    if (wantStamp) {
      const stamp = document.createElement('div');
      stamp.className = 'xfw-stamp';
      const word = document.createElement('div');
      word.className = 'xfw-stamp-word';
      word.textContent = String(cfg.stampText || 'SLOP').trim() || 'SLOP';
      const sub = reasonNodes(v, 4, 'xfw-stamp-sub');
      stamp.append(word, sub);
      const acts = document.createElement('div');
      acts.className = 'xfw-ov-acts';
      acts.append(
        makeBtn('Not slop', 'Clear mark and remember this as a wrong catch', () => markNotSlop(id)),
        makeBtn(wantBlur ? 'Show' : 'Clear stamp', 'Show this post normally', () => reveal(id)),
      );
      ov.append(stamp, acts);
    } else if (wantBlur) {
      const pill = document.createElement('div');
      pill.className = 'xfw-blur-pill';
      pill.append(
        reasonNodes(v, 4, 'xfw-rs'),
        makeBtn('Not slop', 'Unblur and remember this as a wrong catch', () => markNotSlop(id)),
        makeBtn('Show', 'Show this post normally', () => reveal(id)),
      );
      ov.append(pill);
    }

    article.append(ov);
  }

  /** Per-post ⛨ button in X's real tweet action row (never on the focal status post you opened). */
  function addFlagButton(article, id = article.dataset.xfwId) {
    const existing = [...article.querySelectorAll('.xfw-flag')].filter((x) => x.closest('article') === article);
    if (cfg.showPostFlag === false || isFocalStatus(article, id)) {
      for (const x of existing) (x.closest('.xfw-flag-wrap') || x).remove();
      delete article.dataset.xfwFloat;
      return;
    }
    if (existing.length) return;

    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'xfw-flag';
    b.title = 'Feed Firewall: mark as slop (takes it out of your feed and saves it as a missed example)';
    b.setAttribute('aria-label', 'Mark post as slop');
    b.textContent = '⛨';
    b.addEventListener('click', (e) => {
      e.preventDefault();
      e.stopPropagation();
      const tid = article.dataset.xfwId;
      if (!tid) return;
      const i = info.get(tid) || {};
      post({ t: 'feedback', id: tid, label: 'fn', post: { handle: i.handle, name: i.name, text: i.text || article.innerText.slice(0, 1000) } });
      const v = { action: 'hide', reasons: [{ kind: 'you', label: 'marked by you' }], src: 'you' };
      revealed.delete(tid);
      setVerdicts({ [tid]: v });
      const cell = cellOf(article);
      if (cell) cell.dataset.xfwHidden = tid;
    });

    // Only attach to X's real tweet action bar (reply / repost / like / bookmark), never polls or media groups.
    const groups = [...article.querySelectorAll('[role="group"]')].filter(
      (g) => g.closest('article') === article && g.querySelector('[data-testid="reply"], [data-testid="like"], [data-testid="unlike"], [data-testid="bookmark"]'),
    );
    const bar = groups[groups.length - 1];
    if (bar) {
      const wrap = document.createElement('div');
      wrap.className = 'xfw-flag-wrap';
      wrap.append(b);
      bar.append(wrap);
    } else {
      b.classList.add('float');
      article.dataset.xfwFloat = '1';
      article.append(b);
    }
  }

  function syncFlagButtons() {
    for (const a of document.querySelectorAll('article[data-xfw-id]')) addFlagButton(a, a.dataset.xfwId);
  }

  function refreshAll() {
    for (const a of document.querySelectorAll('article[data-xfw-id]')) apply(a, a.dataset.xfwId);
    FW.cards?.soon();
  }

  function runScan() {
    const nodes = scanAll ? [document] : [...scanQ];
    scanAll = false;
    scanQ.clear();
    for (const n of nodes) {
      if (n !== document && !n.isConnected) continue;
      if (n.matches && n.matches(ARTICLE)) processArticle(n);
      else if (n.closest) {
        const a = n.closest(ARTICLE);
        if (a) processArticle(a);
      }
      if (n.querySelectorAll) n.querySelectorAll(ARTICLE).forEach(processArticle);
      if (cfg.xposed) readXposed(n === document ? document.documentElement : n);
    }
  }

  const scanQ = new Set();
  let scanAll = false;
  let scanScheduled = false;
  function schedule(node) {
    if (node) scanQ.add(node);
    else scanAll = true;
    if (scanScheduled) return;
    scanScheduled = true;
    let ran = false;
    const once = () => {
      if (ran) return;
      ran = true;
      scanScheduled = false;
      runScan();
    };
    if (document.visibilityState === 'visible') requestAnimationFrame(once);
    setTimeout(once, 60);
  }

  // Watch SPA route changes on X for Cards panel Home-only visibility and focal post detection.
  let lastPath = location.pathname;
  setInterval(() => {
    if (location.pathname !== lastPath) {
      lastPath = location.pathname;
      syncFlagButtons();
      refreshAll();
      FW.cards?.moved();
    }
  }, 450);

  // X-Posed integration (zero extra requests).
  const xposedSeen = new Map();
  const xposedSoon = new Set();
  let xposedTimer = 0;
  function readXposed(node) {
    if (!cfg.xposed || !node || node.nodeType !== 1) return;
    if (node.hasAttribute('data-x-screen-name')) xposedSoon.add(node);
    for (const n of node.querySelectorAll('[data-x-screen-name]')) xposedSoon.add(n);
    if (xposedSoon.size && !xposedTimer) xposedTimer = setTimeout(passOnXposed, 250);
  }
  function passOnXposed() {
    xposedTimer = 0;
    const list = [...xposedSoon];
    xposedSoon.clear();
    for (const n of list) {
      if (!n.isConnected || !cfg.xposed) continue;
      const handle = (n.getAttribute('data-x-screen-name') || '').trim().replace(/^@/, '');
      if (!/^[A-Za-z0-9_]{1,15}$/.test(handle)) continue;
      let country = (n.getAttribute('data-x-country') || '').trim();
      if (country.length > 60) country = '';
      const block = n.getAttribute('data-x-block');
      if (!country && block == null) continue;
      const k = handle.toLowerCase();
      const was = xposedSeen.get(k) || {};
      const now = { country: country || was.country || '', hidden: block == null ? was.hidden : block === 'hide' };
      if (now.country === was.country && now.hidden === was.hidden) continue;
      xposedSeen.set(k, now);
      if (xposedSeen.size > 5000) xposedSeen.delete(xposedSeen.keys().next().value);
      post({ t: 'intel', data: { handle, country: now.country, ...(typeof now.hidden === 'boolean' ? { hidden: now.hidden } : {}), source: 'xposed' } });
    }
  }

  const watcher = new MutationObserver((muts) => {
    for (const m of muts) {
      if (m.type === 'attributes') readXposed(m.target);
      else for (const n of m.addedNodes) if (n.nodeType === 1) schedule(n);
    }
  });
  watcher.observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-x-country', 'data-x-block'] });

  setInterval(() => {
    const now = Date.now();
    let expired = 0;
    for (const [id, p] of pending) {
      if (now - p.since > PENDING_TIMEOUT_MS) {
        pending.delete(id);
        expired++;
        for (const a of document.querySelectorAll(`article[data-xfw-id="${id}"]`)) unmask(a);
      }
    }
    if (expired && status.ok) setStatus({ ok: false, msg: `Judge is slow: ${expired} post${expired === 1 ? '' : 's'} shown unjudged` });
  }, 2000);

  function setStatus(st) {
    status = st || status;
    FW.ui?.statusChanged();
  }

  const FW = (globalThis.__xfw = {
    get cfg() {
      return cfg;
    },
    get cfgReady() {
      return cfgReady;
    },
    get status() {
      return status;
    },
    get judged() {
      return judgedCount;
    },
    get caught() {
      return caughtIds.size;
    },
    log,
    info,
    revealed,
    shown,
    post,
    refreshAll,
    applyFeedWidth,
    applyCaughtLook,
    notifyLayoutReflow,
    homeTab,
    cardsHere,
    markNotSlop,
    neverFilter,
    cards: null,
    ui: null,
  });

  toPage({ t: 'bind' });
  connect();
  schedule();
})();
