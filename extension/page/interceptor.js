/*
 * Feed Firewall: page-world interceptor. Runs in X's own JavaScript world at document_start,
 * before X's code loads.
 *
 * X fetches every timeline as a GraphQL JSON response. This script wraps fetch() and
 * XMLHttpRequest (X-Posed's trick), pulls the posts out of each timeline response, asks the
 * extension for verdicts, and removes the rejected posts from the JSON before X's code reads
 * it. Rejected posts never reach the page: no flash, no layout jump, nothing for X's
 * virtualised list (or a layout script like xrev) to trip over.
 *
 * If verdicts take longer than `holdMs`, the response goes through unchanged and the
 * content script hides late rejects in the DOM instead (Bouncer's approach).
 *
 * This script never sees API keys. It talks to the content script with DOM events
 * carrying JSON strings.
 */
(() => {
  'use strict';
  if (window.__feedFirewall) return;

  const P2C = 'xfw:p2c';
  const C2P = 'xfw:c2p';
  const ALL_OPS = [
    'HomeTimeline',
    'HomeLatestTimeline',
    'TweetDetail',
    'SearchTimeline',
    'GenericTimelineById',
    'ListLatestTweetsTimeline',
    'CommunityTweetsTimeline',
    'UserTweets',
    'UserTweetsAndReplies',
    'UserMedia',
    'Likes',
    'Bookmarks',
  ];
  const DEFAULT_OPS = ['HomeTimeline', 'HomeLatestTimeline', 'TweetDetail', 'SearchTimeline', 'GenericTimelineById'];
  const IS_LIVE_X = /(^|\.)(x|twitter)\.com$/i.test(location.hostname);
  const cfg = { enabled: true, holdMs: 3000, ops: DEFAULT_OPS, debug: false, cfFirst: true, logFiltered: true, aiRemoves: true, hideModules: true };
  const stats = { responses: 0, judged: 0, stripped: 0, rewritten: 0, viaFetch: 0, viaXhr: 0, timeouts: 0 };
  const api = { stats, cfg };
  if (!IS_LIVE_X) window.__feedFirewall = api;

  let authTok = null;
  let cfgSynced = false;
  const cfgWaiters = [];

  const log = (...a) => {
    if (cfg.debug) console.debug('[firewall]', ...a);
  };
  const send = (msg) => {
    try {
      const payload = authTok && msg.t !== 'hello' ? { ...msg, tok: authTok } : msg;
      document.dispatchEvent(new CustomEvent(P2C, { detail: JSON.stringify(payload) }));
    } catch (e) {
      log('send failed', e);
    }
  };
  const nativeFetch = window.fetch;
  // Our own copies, taken before any other script in this page wraps them (xrev's feed filter and
  // unblur wrap JSON.parse; its filter also wraps Response.json). Feed Firewall reads X's data as X sent it,
  // e.g. the "sensitive media" flag that unblur clears for X's display.
  const nativeParse = JSON.parse;
  const nativeRespJson = Response.prototype.json;
  const nativeRespText = Response.prototype.text;

  // ---------------------------------------------------------------- the add-ons (xrev, Tweet Grabber)
  // For each timeline Feed Firewall handles, in this order and once: the post log gets the response as X
  // sent it, xrev's feed filter runs on it (posts it drops are never sent to the judge), then the judge.
  // The text X then parses is marked, so xrev's filter and the log don't handle it a second time.
  const hub = (() => {
    const texts = []; // { t, cf, log }: which add-on already had this response from us
    const api = {
      version: 1,
      mark(t, by) {
        if (typeof t !== 'string' || t.length < 300 || !by || (!by.cf && !by.log)) return;
        texts.push({ t, cf: !!by.cf, log: !!by.log });
        if (texts.length > 16) texts.shift();
      },
      // who: 'cf' (xrev's feed filter) or 'log' (Tweet Grabber)
      isHandled: (t, who = 'cf') => typeof t === 'string' && texts.some((e) => e[who] && e.t === t),
      // What X's own requests send as "authorization", for xrev's block and mute keys ('' until X has made one)
      auth: () => (apiHeaders && apiHeaders.authorization) || '',
    };
    try {
      Object.defineProperty(window, '__xfwHub', { value: api, configurable: true });
    } catch {}
    return api;
  })();
  const postLogRaw = () => {
    try {
      const xl = window.__xlog;
      return xl && xl.bundled && typeof xl.ingest === 'function' ? xl : null;
    } catch {
      return null;
    }
  };
  const postLog = () => (cfg.logFiltered !== false ? postLogRaw() : null);
  const handledBy = new WeakMap(); // parsed response -> { cf, log }
  /** Returns whether xrev's filter changed the response (X then has to get the changed copy). */
  function addonsFirst(json, url) {
    let changed = false;
    const xl = postLog();
    if (xl) {
      try {
        xl.ingest(json, url);
        handledBy.set(json, { cf: false, log: true });
      } catch (e) {
        log('post log failed', e);
      }
    }
    const xr = cfg.cfFirst !== false ? window.__xrevCfApi : null;
    if (xr && typeof xr.run === 'function') {
      try {
        const r = xr.run(json, url);
        changed = !r || r.changed !== false;
        handledBy.set(json, { ...(handledBy.get(json) || {}), cf: true });
        if (xl && r && Array.isArray(r.caught) && r.caught.length && typeof xl.tag === 'function') {
          const map = {};
          for (const c of r.caught) map[c.id] = { action: c.act, reasons: c.why ? [{ label: c.why }] : [] };
          xl.tag(map, 'xrev filter');
        }
      } catch (e) {
        log('xrev filter failed', e);
      }
    }
    return changed;
  }

  function waitCfg(maxMs = 350) {
    if (cfgSynced) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(t);
        resolve();
      };
      const t = setTimeout(() => {
        const i = cfgWaiters.indexOf(done);
        if (i >= 0) cfgWaiters.splice(i, 1);
        resolve();
      }, maxMs);
      cfgWaiters.push(done);
    });
  }

  // ---------------------------------------------------------------- verdict requests

  const waiting = new Map(); // rid -> { need:Set, got:{}, resolve, timer }
  let ridSeq = 0;

  document.addEventListener(C2P, (e) => {
    let m;
    try {
      m = nativeParse(e.detail);
    } catch {
      return;
    }
    if (!m || typeof m !== 'object') return;
    if (!authTok && typeof m.tok === 'string' && m.tok.length >= 16) authTok = m.tok;
    else if (authTok && m.tok !== authTok) return;

    if (m.t === 'bind') return;
    if (m.t === 'config' && m.cfg && typeof m.cfg === 'object') {
      if (typeof m.cfg.enabled === 'boolean') cfg.enabled = m.cfg.enabled;
      if (Number.isFinite(m.cfg.holdMs)) cfg.holdMs = m.cfg.holdMs;
      if (Array.isArray(m.cfg.ops)) cfg.ops = m.cfg.ops.map(String);
      cfg.debug = !!m.cfg.debug;
      cfg.cfFirst = m.cfg.cfFirst !== false;
      cfg.logFiltered = m.cfg.logFiltered !== false;
      cfg.aiRemoves = m.cfg.aiRemoves !== false;
      cfg.hideModules = m.cfg.hideModules !== false;
      // Your own account lookups switched off (or filtering paused): drop anything still queued, right away.
      if (m.cfg.lookups === false || m.cfg.enabled === false) {
        try {
          intel.queue.length = 0;
        } catch {
          /* config can arrive before the lookup queue below is set up: nothing queued yet then */
        }
      }
      cfgSynced = true;
      for (const fn of cfgWaiters.splice(0)) fn();
    } else if (m.t === 'verdicts' && m.rid != null) {
      const xl = postLogRaw();
      const w = waiting.get(m.rid);
      if (xl && typeof xl.tag === 'function') {
        try {
          xl.tag(m.verdicts, 'Feed Firewall');
        } catch {}
      }
      if (!w) return;
      for (const [id, v] of Object.entries(m.verdicts || {})) {
        w.got[id] = v;
        w.need.delete(id);
      }
      // The first answer has every rule and remembered verdict. If no AI filter is set to Hide, nothing that comes later
      // can take a post out, so X gets its timeline now instead of waiting for the judge.
      if (m.done || w.need.size === 0 || !cfg.aiRemoves) finish(m.rid);
    } else if (m.t === 'lookup' && Array.isArray(m.handles)) {
      intel.enqueue(m.handles, m.perMinute);
    }
  });
  send({ t: 'hello' });
  setTimeout(() => {
    if (!cfgSynced) send({ t: 'hello' });
  }, 35);
  setTimeout(() => {
    if (!cfgSynced) send({ t: 'hello' });
  }, 140);

  function finish(rid) {
    const w = waiting.get(rid);
    if (!w) return;
    waiting.delete(rid);
    clearTimeout(w.timer);
    w.resolve(w.got);
  }

  // ---------------------------------------------------------------- keeping the feed going
  // X asks for more posts when you come near the end of its list, and then only again when the list got longer. When a
  // whole batch is caught it doesn't, so X sat at the end for good ("loaded", no request, however much you scrolled).
  // So near the end X is asked again, through its own onNearEnd: it does nothing while it's loading already or when
  // there really is no more. On Home that happens a little earlier than X would, so posts are judged before you get there.
  {
    let foot = 200; // X's last cell: a spinner, or empty space
    let y = 0;
    let calls = 0; // since you last did something
    let last = 0;
    let busy = 0;
    /** How much there still is below the screen, in px. */
    function look() {
      const cells = document.querySelectorAll('[data-testid="primaryColumn"] [data-testid="cellInnerDiv"]');
      const end = cells[cells.length - 1];
      if (!end) return null;
      const list = end.parentElement;
      if (!end.querySelector('article')) foot = Math.min(end.offsetHeight, 1.5 * window.innerHeight);
      return { cell: cells[0], left: list.getBoundingClientRect().bottom - foot - window.innerHeight };
    }
    function scroller(cell) {
      const key = Object.keys(cell).find((k) => k.startsWith('__reactFiber$'));
      let near = null;
      let status = null;
      for (let f = key && cell[key], i = 0; f && i < 90; f = f.return, i++) {
        const p = f.memoizedProps;
        if (!p || typeof p !== 'object') continue;
        if (!near && typeof p.onNearEnd === 'function') near = p.onNearEnd;
        if ('bottomFetchStatus' in p) {
          status = p.bottomFetchStatus;
          break;
        }
      }
      return { near, status };
    }
    const touched = () => (calls = 0);
    for (const t of ['wheel', 'keydown', 'pointerdown', 'touchmove']) window.addEventListener(t, touched, { passive: true, capture: true });
    function tick() {
      try {
        if (!cfg.enabled || document.hidden || !stats.responses || /\/status\//.test(location.pathname)) return;
        if (Math.abs(window.scrollY - y) > 200) {
          y = window.scrollY;
          touched();
        }
        const now = Date.now();
        if (calls >= 3 || now - last < 1500) return;
        const at = look();
        if (!at || at.left > (location.pathname === '/home' ? 2.5 : 0.8) * window.innerHeight) return;
        const { near, status } = scroller(at.cell);
        if (status === 'loading') return void (busy = now);
        if (!near || (status && status !== 'loaded') || now - busy < 700) return; // (failed: X shows its own Retry; none: not asked yet)
        calls++;
        last = now;
        stats.nudges = (stats.nudges || 0) + 1;
        near({ triggerCause: 'MOVEMENT' });
      } catch (e) {
        log('keeping the feed going failed', e);
      }
    }
    setInterval(tick, 400);
  }

  function askVerdicts(op, posts) {
    const rid = `${Date.now().toString(36)}.${++ridSeq}`;
    return new Promise((resolve) => {
      const w = { need: new Set(posts.map((p) => p.id)), got: {}, resolve, timer: 0 };
      waiting.set(rid, w);
      w.timer = setTimeout(() => {
        if (w.need.size) stats.timeouts++;
        finish(rid);
      }, Math.max(0, cfg.holdMs));
      send({ t: 'judge', rid, op, path: location.pathname, posts });
    });
  }

  // ---------------------------------------------------------------- reading X's JSON

  const num = (x) => {
    const n = typeof x === 'string' && x.trim() !== '' ? Number(x) : x;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  };
  const unescapeHtml = (s) =>
    s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&');

  function parseXDate(s) {
    if (!s) return null;
    if (typeof s === 'number') return s;
    const t = Date.parse(s);
    if (Number.isFinite(t)) return t;
    // "Wed Jun 10 12:00:00 +0000 2009"
    const m = /^\w{3} (\w{3}) (\d{1,2}) (\d{2}:\d{2}:\d{2}) ([+-]\d{4}) (\d{4})$/.exec(String(s));
    if (!m) return null;
    const t2 = Date.parse(`${m[1]} ${m[2]}, ${m[5]} ${m[3]} GMT${m[4]}`);
    return Number.isFinite(t2) ? t2 : null;
  }

  function userOf(res) {
    const u = res && res.result ? res.result : res;
    if (!u || typeof u !== 'object' || u.__typename === 'UserUnavailable') return null;
    const L = u.legacy || {};
    const C = u.core || {};
    const handle = C.screen_name || L.screen_name || '';
    if (!handle) return null;
    const rel = u.relationship_perspectives || {};
    return {
      id: u.rest_id || null,
      handle,
      name: C.name || L.name || '',
      createdAt: parseXDate(C.created_at || L.created_at),
      followers: num(L.followers_count ?? (u.relationship_counts && u.relationship_counts.followers)),
      following: num(L.friends_count ?? (u.relationship_counts && u.relationship_counts.following)),
      posts: num(L.statuses_count ?? (u.tweet_counts && u.tweet_counts.tweets)),
      blue: !!(u.is_blue_verified ?? (u.verification && u.verification.is_blue_verified)),
      verifiedType: (u.verification && u.verification.verified_type) || L.verified_type || null,
      bio: String((u.profile_bio && u.profile_bio.description) ?? L.description ?? '').slice(0, 300),
      location: String((u.location && u.location.location) ?? L.location ?? '').slice(0, 80),
      youFollow: !!(rel.following ?? L.following),
      followsYou: !!(rel.followed_by ?? L.followed_by),
      defaultAvatar: !!L.default_profile_image,
      avatar: (u.avatar && u.avatar.image_url) || L.profile_image_url_https || null,
      affiliate: (u.affiliates_highlighted_label && u.affiliates_highlighted_label.label && u.affiliates_highlighted_label.label.description) || null,
      parody: u.parody_commentary_fan_label && u.parody_commentary_fan_label !== 'None' ? String(u.parody_commentary_fan_label) : null,
    };
  }

  /** Tweet results come wrapped (TweetWithVisibilityResults etc.); dig out the Tweet. */
  function unwrap(r) {
    for (let i = 0; i < 4 && r && typeof r === 'object'; i++) {
      if (r.__typename === 'Tweet') return r;
      if (r.tweet && typeof r.tweet === 'object') {
        r = r.tweet;
        continue;
      }
      if (!r.__typename && r.rest_id && (r.legacy || r.details)) return r;
      return null; // TweetTombstone, TweetUnavailable, ...
    }
    return null;
  }

  function cleanText(text, entities) {
    let s = String(text || '');
    const ents = entities || {};
    for (const u of ents.urls || []) if (u && u.url) s = s.split(u.url).join(u.display_url || u.expanded_url || '');
    for (const m of ents.media || []) if (m && m.url) s = s.split(m.url).join('');
    s = s.replace(/https?:\/\/t\.co\/\w+/g, '');
    return unescapeHtml(s).replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
  }

  function mediaOf(t, author) {
    const L = t.legacy || {};
    const authorId = author && author.id;
    const authorHandle = author && author.handle ? author.handle.toLowerCase() : '';
    const list = (L.extended_entities && L.extended_entities.media) || (L.entities && L.entities.media) || t.media_entities2 || [];
    const out = [];
    for (const m of Array.isArray(list) ? list : []) {
      if (!m) continue;
      const type = m.type === 'animated_gif' ? 'gif' : m.type === 'video' ? 'video' : 'photo';
      const ms = m.video_info && m.video_info.duration_millis;
      const su = m.additional_media_info && m.additional_media_info.source_user;
      const srcUser = userOf((su && su.user_results) || su);
      const srcId = (srcUser && srcUser.id) || m.source_user_id_str || null;
      const diffId = srcId && authorId && String(srcId) !== String(authorId);
      const diffHandle = srcUser && srcUser.handle && authorHandle && srcUser.handle.toLowerCase() !== authorHandle;
      const stolenFrom = diffId || diffHandle ? (srcUser && srcUser.handle) || String(srcId) : null;
      out.push({
        type,
        url: m.media_url_https || m.media_url || null,
        alt: String(m.ext_alt_text || '').slice(0, 300),
        secs: ms ? Math.round(ms / 1000) : null,
        ...(stolenFrom ? { stolenFrom } : {}),
      });
      if (out.length >= 4) break;
    }
    return out;
  }

  /** For the Cards panel (up to 10 items, with aspect ratio and MP4 video link). */
  function picsOf(t) {
    const L = t.legacy || {};
    const list = (L.extended_entities && L.extended_entities.media) || (L.entities && L.entities.media) || t.media_entities2 || [];
    const out = [];
    for (const m of Array.isArray(list) ? list : []) {
      if (!m) continue;
      const type = m.type === 'animated_gif' ? 'gif' : m.type === 'video' ? 'video' : 'photo';
      const vi = m.video_info || {};
      const ms = vi.duration_millis;
      const dims = m.original_info || (m.sizes && (m.sizes.large || m.sizes.medium));
      const shape = dims && dims.width > 0 && dims.height > 0 ? +(dims.width / dims.height).toFixed(3) : null;
      let mp4 = null;
      if (type === 'video' || type === 'gif') {
        const files = (vi.variants || []).filter((v) => v && v.content_type === 'video/mp4' && v.url).sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
        if (files[0]) mp4 = String(files[0].url);
      }
      out.push({
        type,
        url: m.media_url_https || m.media_url || null,
        secs: ms ? Math.round(ms / 1000) : null,
        ...(shape ? { shape } : {}),
        ...(mp4 ? { mp4 } : {}),
      });
      if (out.length >= 10) break;
    }
    return out;
  }

  function cardOf(t) {
    const c = t.card && (t.card.legacy || t.card);
    const bv = c && c.binding_values;
    if (!bv) return null;
    const get = (k) => {
      if (Array.isArray(bv)) {
        const hit = bv.find((x) => x && x.key === k);
        return hit && hit.value ? hit.value.string_value ?? null : null;
      }
      return bv[k] ? bv[k].string_value ?? null : null;
    };
    const title = get('title');
    const domain = get('vanity_url') || get('domain');
    return { kind: String(c.name || 'card'), title: title ? String(title).slice(0, 200) : null, domain: domain || null };
  }

  function tweetOf(raw, depth = 0) {
    const t = unwrap(raw);
    if (!t) return null;
    const L = t.legacy || {};
    const id = String(t.rest_id || L.id_str || '');
    if (!/^\d+$/.test(id)) return null;
    const author = userOf(t.core && t.core.user_results);

    // A repost wraps the original: judge the original, remember who reposted it.
    const rt = (L.retweeted_status_result && L.retweeted_status_result.result) || (t.retweeted_status_results && t.retweeted_status_results.result);
    if (rt && depth === 0) {
      const orig = tweetOf(rt, 1);
      if (orig) {
        orig.repost = { id, by: author ? { handle: author.handle, name: author.name, youFollow: author.youFollow } : null };
        return orig;
      }
    }

    const note = t.note_tweet && t.note_tweet.note_tweet_results && t.note_tweet.note_tweet_results.result;
    const text = note && note.text ? cleanText(note.text, note.entity_set) : cleanText(L.full_text ?? (t.details && t.details.full_text) ?? '', L.entities);

    let quote = null;
    const q = (t.quoted_status_result && t.quoted_status_result.result) || (t.quoted_tweet_results && t.quoted_tweet_results.result);
    if (q && depth < 2) {
      const qt = tweetOf(q, 2);
      if (qt) {
        quote = {
          id: qt.id,
          text: qt.text.slice(0, 800),
          author: qt.author ? { handle: qt.author.handle, name: qt.author.name } : null,
          media: qt.media.map((m) => ({ type: m.type, alt: m.alt, secs: m.secs, url: m.url })),
          pics: qt.pics || [],
          sensitive: !!qt.sensitive,
        };
      }
    }

    const media = mediaOf(t, author);
    return {
      id,
      text,
      lang: L.lang || null,
      createdAt: parseXDate(L.created_at) || (t.details && t.details.created_at_ms) || null,
      author,
      media,
      pics: picsOf(t),
      stolenMedia: media.some((m) => !!m.stolenFrom),
      card: cardOf(t),
      quote,
      repost: null,
      replyTo: L.in_reply_to_screen_name || null,
      isReply: !!L.in_reply_to_status_id_str,
      conv: L.conversation_id_str || null,
      counts: {
        likes: num(L.favorite_count),
        reposts: num(L.retweet_count),
        replies: num(L.reply_count),
        quotes: num(L.quote_count),
        bookmarks: num(L.bookmark_count),
        views: num(t.views && t.views.count),
      },
      sensitive: !!L.possibly_sensitive,
    };
  }

  // ---------------------------------------------------------------- timeline structure

  /** Find every `instructions` array (timelines nest them at different depths per operation). */
  function instructionLists(json) {
    const out = [];
    const stack = [[json, 0]];
    while (stack.length) {
      const [node, d] = stack.pop();
      if (!node || typeof node !== 'object' || d > 8) continue;
      if (Array.isArray(node)) continue; // instructions live under objects, never inside tweet arrays
      for (const k of Object.keys(node)) {
        const v = node[k];
        if (k === 'instructions' && Array.isArray(v)) out.push(v);
        else if (v && typeof v === 'object' && !Array.isArray(v) && k !== 'tweet_results' && k !== 'legacy') stack.push([v, d + 1]);
      }
    }
    return out;
  }

  const isTweetItem = (ic) => !!(ic && (ic.itemType === 'TimelineTweet' || ic.__typename === 'TimelineTweet') && ic.tweet_results);
  const isTweetModuleItem = (it) => isTweetItem(it && it.item && it.item.itemContent);

  function ctxFor(op, entryId, inModule) {
    const e = String(entryId || '');
    if (op === 'TweetDetail') {
      if (!inModule && /^tweet-/.test(e)) return 'focal'; // the post you opened, and the thread above it
      if (/related/i.test(e)) return 'related';
      return 'reply';
    }
    return 'timeline';
  }

  const SOCIAL_TYPES = new Set(['Like', 'Follow', 'Community']);
  function socialContextOf(ic) {
    const sc = ic && ic.socialContext;
    if (!sc || typeof sc !== 'object') return null;
    if (sc.type === 'TimelineTopicContext' || sc.topic) return 'topic' + (sc.topic && sc.topic.name ? `: ${sc.topic.name}` : '');
    const ct = String(sc.contextType || sc.type || '');
    return SOCIAL_TYPES.has(ct) ? String(sc.text || ct).slice(0, 80) : null;
  }

  const MODULE_DROP_PREFIXES = ['who-to-follow-', 'tweetdetailrelatedtweets-', 'community-to-join-', 'list-to-follow-', 'topics-to-follow-'];
  function isSuggestionModule(op, entry) {
    const eid = String((entry && entry.entryId) || '');
    if (MODULE_DROP_PREFIXES.some((p) => eid.startsWith(p))) return true;
    const c = entry && entry.content;
    if (!c || (c.entryType || c.__typename) !== 'TimelineTimelineModule' || !Array.isArray(c.items) || !c.items.length) return false;
    if (!['HomeTimeline', 'HomeLatestTimeline', 'TweetDetail'].includes(op)) return false;
    return c.items.every((it) => {
      const ic = it && it.item && it.item.itemContent;
      const t = ic && (ic.itemType || ic.__typename);
      return t === 'TimelineUser';
    });
  }

  function stripSuggestionModules(op, json) {
    if (!cfg.hideModules) return false;
    let removed = false;
    for (const list of instructionLists(json)) {
      for (const ins of list) {
        if (!ins || (ins.type || ins.__typename) !== 'TimelineAddEntries' || !Array.isArray(ins.entries)) continue;
        const arr = ins.entries;
        const hasCursor = arr.some(isCursorEntry);
        for (let i = arr.length - 1; i >= 0; i--) {
          if (!isSuggestionModule(op, arr[i])) continue;
          if (hasCursor && arr.filter((e, k) => k !== i && !isCursorEntry(e)).length === 0) continue;
          arr.splice(i, 1);
          removed = true;
        }
      }
    }
    return removed;
  }

  function addEntry(units, op, entry, entries, pin) {
    const c = entry && entry.content;
    if (!c) return;
    const eid = String(entry.entryId || '');
    const kind = c.entryType || c.__typename;
    if (kind === 'TimelineTimelineItem') {
      const ic = c.itemContent;
      if (!isTweetItem(ic)) return;
      const post = tweetOf(ic.tweet_results.result);
      if (!post) return;
      units.push({
        post,
        ctx: ctxFor(op, eid, false),
        promoted: !!ic.promotedMetadata || /^promoted-/.test(eid),
        socialContext: socialContextOf(ic),
        rm: pin ? { kind: 'pin', arr: pin.list, obj: pin.ins } : entries ? { kind: 'entry', arr: entries, obj: entry } : null,
      });
    } else if (kind === 'TimelineTimelineModule' && Array.isArray(c.items)) {
      const conv = /conversation|thread/i.test(eid) || c.displayType === 'VerticalConversation';
      c.items.forEach((item) => addItem(units, op, item, { arr: c.items, conv, moduleId: eid, entry, entries }));
    }
  }

  function addItem(units, op, item, where) {
    const ic = item && item.item && item.item.itemContent;
    if (!isTweetItem(ic)) return;
    const post = tweetOf(ic.tweet_results.result);
    if (!post) return;
    units.push({
      post,
      ctx: ctxFor(op, where.moduleId, true),
      promoted: !!ic.promotedMetadata,
      socialContext: socialContextOf(ic),
      rm: { kind: 'item', arr: where.arr, obj: item, conv: where.conv, entry: where.entry || null, entries: where.entries || null },
    });
  }

  const opAuthorsByConv = new Map(); // conversation id -> Set(lowercase handles of the post you opened + thread above)

  function collectUnits(op, json) {
    const units = [];
    for (const list of instructionLists(json)) {
      for (const ins of list) {
        if (!ins || typeof ins !== 'object') continue;
        const type = ins.type || ins.__typename;
        if (type === 'TimelineAddEntries' && Array.isArray(ins.entries)) {
          for (const entry of ins.entries) addEntry(units, op, entry, ins.entries, null);
        } else if (type === 'TimelinePinEntry' && ins.entry) {
          addEntry(units, op, ins.entry, null, { list, ins });
        } else if (type === 'TimelineReplaceEntry' && ins.entry) {
          addEntry(units, op, ins.entry, null, null); // judged for the DOM layer, never removed here
        } else if (type === 'TimelineAddToModule' && Array.isArray(ins.moduleItems)) {
          const conv = /conversation|thread/i.test(String(ins.moduleEntryId || ''));
          for (const item of ins.moduleItems) addItem(units, op, item, { arr: ins.moduleItems, conv, moduleId: ins.moduleEntryId });
        }
      }
    }
    if (op === 'TweetDetail') {
      // Never filter the thread's own author replying in their own thread.
      for (const u of units) {
        if (u.ctx !== 'focal' || !u.post.conv || !u.post.author) continue;
        let set = opAuthorsByConv.get(u.post.conv);
        if (!set) opAuthorsByConv.set(u.post.conv, (set = new Set()));
        set.add(u.post.author.handle.toLowerCase());
      }
      if (opAuthorsByConv.size > 200) opAuthorsByConv.delete(opAuthorsByConv.keys().next().value);
      for (const u of units) {
        const set = u.ctx === 'reply' && u.post.conv && opAuthorsByConv.get(u.post.conv);
        if (set && u.post.author && set.has(u.post.author.handle.toLowerCase())) u.ctx = 'focal';
      }
    }
    return units;
  }

  const isCursorEntry = (e) => {
    const c = e && e.content;
    return !!(c && (c.entryType === 'TimelineTimelineCursor' || c.__typename === 'TimelineTimelineCursor'));
  };
  const isTweetOrModEntry = (e) => {
    const c = e && e.content;
    if (!c) return false;
    const k = c.entryType || c.__typename;
    if (k === 'TimelineTimelineItem') return isTweetItem(c.itemContent);
    if (k === 'TimelineTimelineModule') return Array.isArray(c.items) && c.items.some(isTweetModuleItem);
    return false;
  };

  /** Remove units whose verdict is "hide". Returns the removed post ids. */
  function strip(units, verdicts) {
    const dead = new Map();
    const kill = (arr, obj) => {
      let set = dead.get(arr);
      if (!set) dead.set(arr, (set = new Set()));
      set.add(obj);
    };
    const removed = [];
    const byObj = new Map();
    for (const u of units) {
      const v = verdicts[u.post.id];
      if (!v || v.action !== 'hide' || !u.rm) continue;
      const r = u.rm;
      if (r.kind === 'item' && r.conv) {
        // In a conversation module, replies below a removed post would dangle: drop them too.
        const i = r.arr.indexOf(r.obj);
        for (let j = Math.max(0, i); j < r.arr.length; j++) kill(r.arr, r.arr[j]);
      } else {
        kill(r.arr, r.obj);
        byObj.set(r.obj, u.post.id);
      }
      removed.push(u.post.id);
    }
    if (!removed.length) return removed;

    // Never strip 100% of tweet entries out of a cursor-paginated TimelineAddEntries array,
    // or X's timeline reducer treats the 0-item page as "end of feed" and stops infinite scroll.
    // Spare 1 entry so pagination stays alive; content.js already has its 'hide' verdict and hides its cell in 0ms.
    for (const [arr, set] of dead) {
      const hasCursor = arr.some(isCursorEntry);
      if (!hasCursor) continue;
      const survivors = arr.filter((e) => !set.has(e) && isTweetOrModEntry(e));
      if (survivors.length === 0) {
        for (let i = arr.length - 1; i >= 0; i--) {
          if (set.has(arr[i]) && isTweetOrModEntry(arr[i])) {
            set.delete(arr[i]);
            const sparedId = byObj.get(arr[i]);
            const ri = sparedId ? removed.indexOf(sparedId) : -1;
            if (ri >= 0) removed.splice(ri, 1);
            break;
          }
        }
      }
    }

    for (const [arr, set] of dead) {
      for (let i = arr.length - 1; i >= 0; i--) if (set.has(arr[i])) arr.splice(i, 1);
    }
    for (const u of units) {
      const r = u.rm;
      if (r && r.kind === 'item' && r.entry && r.entries && !r.arr.some(isTweetModuleItem)) {
        // Check we don't leave a cursor-paginated entries list completely empty via module removal either.
        const wouldEmpty = r.entries.some(isCursorEntry) && r.entries.filter((e) => e !== r.entry && isTweetOrModEntry(e)).length === 0;
        if (!wouldEmpty) {
          const i = r.entries.indexOf(r.entry);
          if (i >= 0) r.entries.splice(i, 1);
        }
      }
    }
    return removed;
  }

  /** Judge a parsed response in place. Resolves to whether it changed (null: it isn't one of ours). */
  async function processPayload(op, json, url) {
    if (!cfgSynced) await waitCfg(350);
    if (!cfg.enabled || !cfg.ops.includes(op)) return null;
    const modStripped = stripSuggestionModules(op, json);
    const changed = addonsFirst(json, String(url || '')) || modStripped;
    stats.responses++;
    const units = collectUnits(op, json).filter((u) => u.ctx !== 'focal');
    if (!units.length) return changed;
    const posts = [];
    const seen = new Set();
    for (const u of units) {
      if (seen.has(u.post.id)) continue;
      seen.add(u.post.id);
      posts.push(Object.assign({}, u.post, { ctx: u.ctx, promoted: u.promoted, ...(u.socialContext ? { socialContext: u.socialContext } : {}) }));
    }
    stats.judged += posts.length;
    const verdicts = await askVerdicts(op, posts);
    const removed = strip(units, verdicts);
    if (removed.length) {
      stats.stripped += removed.length;
      send({ t: 'stripped', op, ids: removed });
    }
    log(op, `${posts.length} posts, removed ${removed.length}`);
    return changed || removed.length > 0;
  }

  const GQL = /\/graphql\/([A-Za-z0-9_-]+)\/([A-Za-z0-9_]+)(?:[?#]|$)/;
  function gqlOp(url) {
    const m = GQL.exec(String(url || ''));
    if (!m) return null;
    if (m[2] === 'AboutAccountQuery' && m[1]) intel.noteQueryId(m[1]);
    if (!cfgSynced) return ALL_OPS.includes(m[2]) ? m[2] : null;
    if (!cfg.enabled) return null;
    return cfg.ops.includes(m[2]) ? m[2] : null;
  }

  // ---------------------------------------------------------------- fetch

  if (typeof nativeFetch === 'function') {
    window.fetch = function fetch(input, init) {
      let url = '';
      try {
        url = typeof input === 'string' ? input : input instanceof URL ? input.href : (input && input.url) || '';
        captureFetchHeaders(url, input, init);
      } catch {}
      const pending = nativeFetch.apply(this, arguments);
      const op = gqlOp(url);
      if (!op) return pending;
      return pending.then((res) => filterFetchResponse(op, res));
    };
  }

  const rewritten = (json) => {
    stats.rewritten++;
    return JSON.stringify(json);
  };

  async function filterFetchResponse(op, res) {
    try {
      if (!res || !res.ok || !/json/i.test(res.headers.get('content-type') || '')) return res;
      const original = await nativeRespText.call(res.clone());
      const json = nativeParse(original);
      if (!json || typeof json !== 'object') return res;
      stats.viaFetch++;
      const changed = await processPayload(op, json, res.url);
      if (changed === null) return res;
      const text = changed ? rewritten(json) : original;
      hub.mark(text, handledBy.get(json));
      if (!changed) {
        if (handledBy.get(json)?.cf) Object.defineProperty(res, '__xfwDone', { value: true });
        return res;
      }
      const out = new Response(text, { status: res.status, statusText: res.statusText, headers: res.headers });
      try {
        if (handledBy.get(json)?.cf) Object.defineProperty(out, '__xfwDone', { value: true }); // xrev's Response.json hook leaves it alone
      } catch {}
      for (const k of ['url', 'redirected', 'type']) {
        try {
          Object.defineProperty(out, k, { value: res[k] });
        } catch {}
      }
      return out;
    } catch (e) {
      log('fetch filter failed', e);
      return res;
    }
  }

  // ---------------------------------------------------------------- XMLHttpRequest
  //
  // X's listeners are registered through our wrappers. When a timeline request finishes, the
  // wrappers queue X's readystatechange/load/loadend callbacks, we judge and rewrite the body,
  // then replay the callbacks with responseText/response returning the rewritten JSON.

  const XHR = window.XMLHttpRequest;
  if (XHR && XHR.prototype) {
    const XP = XHR.prototype;
    const ET = EventTarget.prototype;
    const nOpen = XP.open;
    const nSend = XP.send;
    const nSetHeader = XP.setRequestHeader;
    const getText = Object.getOwnPropertyDescriptor(XP, 'responseText').get;
    const getResp = Object.getOwnPropertyDescriptor(XP, 'response').get;
    const getType = Object.getOwnPropertyDescriptor(XP, 'responseType').get;
    const state = new WeakMap();
    const HELD = new Set(['readystatechange', 'load', 'loadend']);
    const wrappers = new WeakMap();

    const wrap = (fn) => {
      if (!fn || (typeof fn !== 'function' && typeof fn.handleEvent !== 'function')) return fn;
      let w = wrappers.get(fn);
      if (!w) {
        w = function (ev) {
          const st = state.get(this);
          if (st && st.op && st.phase !== 'released' && this.readyState === 4 && HELD.has(ev.type)) {
            st.queue.push([fn, this, ev]);
            hold(this, st);
            return undefined;
          }
          return typeof fn === 'function' ? fn.call(this, ev) : fn.handleEvent(ev);
        };
        wrappers.set(fn, w);
      }
      return w;
    };

    XP.open = function (method, url) {
      try {
        state.set(this, { url: String(url), op: null, phase: 'idle', queue: [], headers: {} });
      } catch {}
      return nOpen.apply(this, arguments);
    };
    XP.setRequestHeader = function (k, v) {
      try {
        const st = state.get(this);
        if (st) st.headers[String(k).toLowerCase()] = String(v);
      } catch {}
      return nSetHeader.apply(this, arguments);
    };
    XP.send = function () {
      try {
        const st = state.get(this);
        if (st) {
          captureHeaders(st.url, st.headers);
          st.op = gqlOp(st.url);
          st.phase = st.op ? 'armed' : 'idle';
        }
      } catch {}
      return nSend.apply(this, arguments);
    };
    XP.addEventListener = function (type, fn, opts) {
      return ET.addEventListener.call(this, type, HELD.has(type) ? wrap(fn) : fn, opts);
    };
    XP.removeEventListener = function (type, fn, opts) {
      return ET.removeEventListener.call(this, type, (HELD.has(type) && fn && wrappers.get(fn)) || fn, opts);
    };
    for (const prop of ['onreadystatechange', 'onload', 'onloadend']) {
      let owner = XP;
      let d = null;
      while (owner && !(d = Object.getOwnPropertyDescriptor(owner, prop))) owner = Object.getPrototypeOf(owner);
      if (!d || !d.get || !d.set) continue;
      const userFns = new WeakMap();
      Object.defineProperty(XP, prop, {
        configurable: true,
        enumerable: true,
        get() {
          return userFns.has(this) ? userFns.get(this) : d.get.call(this);
        },
        set(fn) {
          userFns.set(this, fn);
          d.set.call(this, typeof fn === 'function' ? wrap(fn) : fn);
        },
      });
    }

    const hold = (xhr, st) => {
      if (st.phase === 'holding') return;
      st.phase = 'holding';
      (async () => {
        let rep = null;
        try {
          const rtype = getType.call(xhr);
          if (xhr.status >= 200 && xhr.status < 300 && (rtype === '' || rtype === 'text' || rtype === 'json')) {
            let json = null;
            let original = '';
            if (rtype === 'json') json = getResp.call(xhr);
            else {
              original = getText.call(xhr);
              try {
                json = nativeParse(original);
              } catch {}
            }
            if (json && typeof json === 'object') {
              stats.viaXhr++;
              const changed = await processPayload(st.op, json, st.url);
              // Nothing taken out: X keeps its own text (writing a whole timeline out again takes time for nothing).
              const text = changed && rtype !== 'json' ? rewritten(json) : original;
              if (changed !== null) hub.mark(text, handledBy.get(json));
              if (changed) rep = { rtype, json, text };
            }
          }
        } catch (e) {
          log('xhr filter failed', e);
        }
        release(xhr, st, rep);
      })();
    };

    const release = (xhr, st, rep) => {
      if (rep) {
        try {
          Object.defineProperty(xhr, 'response', { configurable: true, get: () => (rep.rtype === 'json' ? rep.json : rep.text) });
          if (rep.rtype !== 'json') Object.defineProperty(xhr, 'responseText', { configurable: true, get: () => rep.text });
        } catch (e) {
          log('xhr override failed', e);
        }
      }
      st.phase = 'released';
      for (const [fn, target, ev] of st.queue.splice(0)) {
        try {
          Object.defineProperty(ev, 'currentTarget', { configurable: true, value: target });
        } catch {}
        try {
          if (typeof fn === 'function') fn.call(target, ev);
          else fn.handleEvent(ev);
        } catch (e) {
          setTimeout(() => {
            throw e;
          });
        }
      }
    };
  }

  // ---------------------------------------------------------------- account intel (X-Posed's trick)
  //
  // X shows "About this account" (country, how the account connects, username changes) via a
  // GraphQL query. With your logged-in session headers, borrowed from X's own requests, we can ask
  // it too. Off unless you turn on account intel or add country rules; rate-limited and cached
  // for 30 days by the extension.

  const API_URL_RE = /\/i\/api\/|\/\/api\.(?:x|twitter)\.com\/graphql\//i;
  let apiHeaders = null;
  let gqlBase = '/i/api/graphql';

  function captureHeaders(url, headers) {
    const uStr = String(url || '');
    if (!API_URL_RE.test(uStr)) return;
    if (/\/\/api\.x\.com\/graphql\//i.test(uStr)) gqlBase = 'https://api.x.com/graphql';
    if (apiHeaders) return;
    const h = {};
    for (const [k, v] of Object.entries(headers || {})) h[String(k).toLowerCase()] = String(v);
    if (!h.authorization || !h['x-csrf-token']) return;
    delete h['content-length'];
    delete h['content-type'];
    delete h['x-client-transaction-id']; // single-use request signature; reusing a stale one causes 403s
    apiHeaders = h;
  }

  function captureFetchHeaders(url, input, init) {
    if (!API_URL_RE.test(String(url || ''))) return;
    const h = {};
    const add = (src) => {
      if (!src) return;
      if (typeof Headers !== 'undefined' && src instanceof Headers) src.forEach((v, k) => (h[k.toLowerCase()] = v));
      else if (Array.isArray(src)) for (const [k, v] of src) h[String(k).toLowerCase()] = String(v);
      else for (const k of Object.keys(src)) h[k.toLowerCase()] = String(src[k]);
    };
    if (input && typeof input === 'object' && input.headers) add(input.headers);
    if (init && init.headers) add(init.headers);
    captureHeaders(url, h);
  }

  /** The headers of X's own requests; null until X has made one. */
  const sessionHeaders = () => apiHeaders;

  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

  const intel = {
    queue: [],
    busy: false,
    pausedUntil: 0,
    gapMs: 3000,
    failures: 0,
    queryIds: ['XRqGa7EeokUU5kppkh13EA', '3M2SBIjPPDiTvMXkIWTx_w'],
    qIdx: 0,
    scrapedBundles: false,
    noteQueryId(id) {
      if (id && !this.queryIds.includes(id)) {
        this.queryIds.unshift(id);
        this.qIdx = 0;
      }
    },
    async discoverQueryId() {
      if (this.scrapedBundles) return false;
      this.scrapedBundles = true;
      try {
        const scripts = [...document.querySelectorAll('script[src*="client-web"], script[src*="abs.twimg.com"]')].slice(0, 12);
        for (const s of scripts) {
          const r = await nativeFetch.call(window, s.src);
          if (!r.ok) continue;
          const txt = await r.text();
          const m =
            /queryId:"([A-Za-z0-9_-]{15,40})",operationName:"AboutAccountQuery"/.exec(txt) ||
            /operationName:"AboutAccountQuery"[^}]{0,120}queryId:"([A-Za-z0-9_-]{15,40})"/.exec(txt);
          if (m && m[1]) {
            this.noteQueryId(m[1]);
            return true;
          }
        }
      } catch {}
      return false;
    },
    enqueue(handles, perMinute) {
      if (Number.isFinite(perMinute) && perMinute > 0) this.gapMs = Math.max(1000, Math.round(60000 / perMinute));
      for (const h of handles) {
        if (typeof h === 'string' && /^[A-Za-z0-9_]{1,15}$/.test(h) && !this.queue.includes(h)) this.queue.push(h);
      }
      if (this.queue.length > 300) this.queue.splice(0, this.queue.length - 300);
      this.pump();
    },
    async pump() {
      if (this.busy) return;
      this.busy = true;
      try {
        while (this.queue.length && this.failures < 8) {
          const wait = this.pausedUntil - Date.now();
          if (wait > 0) await sleep(Math.min(wait, 60000));
          if (Date.now() < this.pausedUntil) continue;
          const handle = this.queue.shift();
          if (!handle) break;
          const data = await this.lookup(handle);
          if (data) send({ t: 'intel', handle, data });
          await sleep(this.gapMs);
        }
      } finally {
        this.busy = false;
      }
    },
    async lookup(handle, retried = false) {
      const headers = sessionHeaders();
      if (!headers) return null;
      const qid = this.queryIds[this.qIdx % this.queryIds.length];
      const vars = encodeURIComponent(JSON.stringify({ screenName: handle }));
      let r;
      try {
        r = await nativeFetch.call(window, `${gqlBase}/${qid}/AboutAccountQuery?variables=${vars}`, {
          headers,
          credentials: 'include',
        });
      } catch {
        this.failures++;
        return null;
      }
      if ((r.status === 400 || r.status === 404) && !retried) {
        await this.discoverQueryId();
        this.qIdx = (this.qIdx + 1) % this.queryIds.length;
        return this.lookup(handle, true);
      }
      if (r.status === 429) {
        const reset = Number(r.headers.get('x-rate-limit-reset')) * 1000;
        this.pausedUntil = reset > Date.now() ? reset : Date.now() + 15 * 60e3;
        this.queue.unshift(handle);
        log('account intel rate-limited until', new Date(this.pausedUntil).toLocaleTimeString());
        return null;
      }
      if (r.status === 401 || r.status === 403) {
        apiHeaders = null;
        this.failures++;
        return { handle, error: 'auth' };
      }
      if (!r.ok) {
        this.failures++;
        return { handle, error: `http ${r.status}` };
      }
      let j = null;
      try {
        j = await nativeRespJson.call(r);
      } catch {}
      const u = j && j.data && j.data.user_result_by_screen_name && j.data.user_result_by_screen_name.result;
      if (!u || u.__typename === 'UserUnavailable') return { handle, error: 'unavailable' };
      const ap = u.about_profile || {};
      this.failures = 0;
      return {
        handle,
        country: ap.account_based_in || null,
        accurate: ap.location_accurate !== false,
        device: ap.source || null,
        usernameChanges: num(ap.username_changes && ap.username_changes.count),
      };
    },
  };
})();
