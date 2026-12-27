// Bundled into Feed Firewall (the Tweet Grabber userscript, 3.0).
// Runs in X's page like the userscript did, after Feed Firewall's page script, so the order of the
// hooks on X's data is fixed: Feed Firewall reads first, then hands each response to xrev's feed
// filter and the post log itself, once. Switch it off in Feed Firewall › On X (applies on reload).
(() => {
  let on = false; // set by Feed Firewall once the person has agreed to the first-start screen
  try { on = JSON.parse(localStorage.getItem('xfw-modules') || '{}')['grabber'] === true; } catch (_) {}
  if (!on) return;
  const GM_info = { script: { name: 'grabber', version: '3.0', bundledBy: 'Feed Firewall' } };
// ==UserScript==
// @name         Twitter Tweet Grabber v3
// @namespace    http://tampermonkey.net/
// @author       firmclaw189
// @license      MIT
// @version      3.0
// @description  Logs the posts X loads, read from X's own API responses (no extra requests to X). On/off switch, date / account / likes / replies / reposts / quotes, reposts and nested quotes, image and video links; copy, or save as text, Markdown, HTML (images linked or embedded) or JSON. Memory only: wiped on reload.
// @match        https://x.com/*
// @match        https://twitter.com/*
// @exclude      https://x.com/robots.txt*
// @exclude      https://twitter.com/robots.txt*
// @run-at       document-start
// @noframes
// @grant        none
// ==/UserScript==

// 3.0: rewrite of v2 (same button, same place, same Copy).
//  - v2 searched every response for "full_text" / "text" / "content" strings: that also caught
//    bios, card text and notifications, and flattened quoted posts into separate entries.
//    v3 reads X's post objects, so each post is one entry with its quote nested inside it.
//  - Logging has its own on/off switch (the dot on the button), kept across reloads.
//    The log itself is memory only: a reload wipes it, X's in-page navigation does not.
//  - Turn v2 off in Tampermonkey: both would hook the same requests and show two buttons.

(function () {
    'use strict';

    const markCopy = v => {
        const go = () => { try { document.documentElement.setAttribute('data-xfw-grabber', v); } catch (_) {} };
        if (document.documentElement) go(); else document.addEventListener('readystatechange', go, { once: true });
    };
    if (window.__xlog) { markCopy('dup'); return; } // another copy (the Tampermonkey one) is already running
    markCopy('on');

    const VERSION = (() => { try { return String(GM_info.script.version || '3.0'); } catch (_) { return '3.0'; } })();

    // =========================================================================
    // 1. SETTINGS (localStorage 'xlog-settings'; prefix kept out of xrev's own 'xrev-' export)
    // =========================================================================
    const SETTINGS_KEY = 'xlog-settings';
    const DEFAULTS = {
        on: true,               // logging switch
        scope: 'loaded',        // 'loaded' = everything X loaded (as v2) · 'seen' = only posts that were on screen · 'filtered' = only posts a filter caught
        order: 'captured',      // 'captured' · 'newest' · 'oldest'
        f_account: true, f_date: true, f_replyTo: true,
        f_replies: true, f_reposts: true, f_quotes: true, f_likes: true,
        f_views: false, f_bookmarks: false,
        f_link: true, f_media: true, f_card: true,
        f_filtered: true,       // "caught by": Feed Firewall's or xrev's filter, what it did and why
        reposts: 'nested',      // 'nested' = "reposted by" + the post · 'original' = the post only · 'skip'
        quotes: 'nested',       // 'nested' · 'skip'
        htmlImages: 'links',    // 'links' = <img> pointing at X's image server · 'embed' = downloaded into the file
        imgSize: 'medium',      // small · medium · large · orig
        pos: 'fw'               // button corner: fw (inside Feed Firewall ⛨) · br · tr · tl · bl
    };
    function loadSettings() {
        const out = { ...DEFAULTS };
        try {
            const v = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}');
            for (const k in DEFAULTS) if (v && typeof v[k] === typeof DEFAULTS[k]) out[k] = v[k];
        } catch (_) {}
        return out;
    }
    let S = loadSettings();
    function save(patch, fromFw = false) {
        S = { ...S, ...patch };
        try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(S)); } catch (_) {}
        refresh();
        if (!fromFw) {
            try { document.dispatchEvent(new CustomEvent('xfw:xlog-saved', { detail: JSON.stringify(S) })); } catch (_) {}
        }
    }
    document.addEventListener('xfw:set-xlog-on', e => {
        const want = !!e.detail;
        if (S.on !== want) save({ on: want }, true);
    });
    // Another tab changed the settings.
    window.addEventListener('storage', e => { if (e.key === SETTINGS_KEY) { S = loadSettings(); refresh(); } });

    // =========================================================================
    // 2. STORE (memory only)
    // =========================================================================
    const MAX_RECORDS = 20000;
    const records = new Map();   // key -> record, in the order first captured. key: post id, or 'rt:<repost id>'
    const seenIds = new Set();   // post ids that were on screen
    const stats = { responses: 0, errors: 0, lastError: '' };
    const tags = new Map();
    const ACT_WORDS = { hide: 'removed', drop: 'removed', collapse: 'collapsed', stamp: 'stamped', blur: 'blurred', blur_stamp: 'blurred + stamped', label: 'labelled', down: 'moved down', watch: 'noted' };
    function tag(map, by) {
        if (!map || typeof map !== 'object') return;
        let n = 0;
        for (const id of Object.keys(map)) {
            const v = map[id];
            const action = v && (v.kept || v.action);
            if (!action || action === 'show' || v.src === 'error') continue;
            const why = Array.isArray(v.reasons) ? v.reasons.map(r => r && r.label).filter(Boolean).slice(0, 4).join(', ') : String(v.why || '');
            tags.set(String(id), { by: String(by || 'filter'), action, why });
            n++;
        }
        while (tags.size > MAX_RECORDS) tags.delete(tags.keys().next().value);
        if (n) refreshSoon();
    }
    const tagOf = r => tags.get(String(r.post && r.post.id)) || tags.get(String(r.key || '').replace(/^rt:/, '')) || null;
    const tagLine = t => `⛨ ${t.by}: ${ACT_WORDS[t.action] || t.action}${t.why ? ' (' + t.why + ')' : ''}`;

    // =========================================================================
    // 3. READING X's POST OBJECTS
    //    Same paths as xrev's counterfeed ("CF X DATA PATHS"); repair both when X changes.
    // =========================================================================
    const API_RE = /\/i\/api\/|\/graphql\//;
    const opFromUrl = url => /\/graphql\/[^/?#]+\/([A-Za-z0-9_]+)/.exec(url || '')?.[1] || '';
    const num = x => typeof x === 'number' ? x : (typeof x === 'string' && /^\d+$/.test(x) ? Number(x) : null);
    const decode = s => String(s || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

    function unwrap(r) {
        if (r && r.__typename === 'TweetWithVisibilityResults' && r.tweet) r = r.tweet;
        if (!r || !r.legacy || r.__typename === 'TweetTombstone' || r.__typename === 'TweetUnavailable') return null;
        return r;
    }
    // Account fields moved in 2025 (user.core); read the new place first, then the old one.
    function readUser(u) {
        if (!u || u.__typename === 'UserUnavailable') return null;
        const core = u.core || {}, leg = u.legacy || {};
        const handle = String(core.screen_name || leg.screen_name || '');
        if (!handle) return null;
        return { id: String(u.rest_id || ''), handle, name: decode(core.name || leg.name || '') };
    }
    const userOf = t => readUser(t && t.core && t.core.user_results && t.core.user_results.result);

    function readMedia(leg) {
        const list = (leg.extended_entities && leg.extended_entities.media) || (leg.entities && leg.entities.media) || [];
        const out = [];
        for (const m of list) {
            if (!m || !m.media_url_https) continue;
            const item = { type: m.type || 'photo', img: String(m.media_url_https), alt: m.ext_alt_text || '' };
            if (m.type === 'video' || m.type === 'animated_gif') {
                const vi = m.video_info || {};
                const mp4 = (vi.variants || []).filter(v => v && v.content_type === 'video/mp4' && v.url);
                mp4.sort((a, b) => (b.bitrate || 0) - (a.bitrate || 0));
                if (mp4[0]) item.video = mp4[0].url;
                if (vi.duration_millis) item.ms = vi.duration_millis;
            }
            out.push(item);
        }
        return out;
    }
    // A pbs.twimg.com picture in the given size (small 680 · medium 1200 · large 2048 · orig).
    function sized(url, size) {
        const m = /^(https:\/\/pbs\.twimg\.com\/[^?]+?)\.(jpe?g|png|webp)(\?.*)?$/i.exec(url || '');
        if (!m) return url;
        const fmt = m[2].toLowerCase() === 'jpeg' ? 'jpg' : m[2].toLowerCase();
        return `${m[1]}?format=${fmt}&name=${size}`;
    }

    function readCard(t) {
        const c = t.card && t.card.legacy;
        if (!c || !Array.isArray(c.binding_values)) return null;
        const v = {};
        for (const b of c.binding_values) {
            if (!b || !b.value) continue;
            v[b.key] = b.value.string_value != null ? b.value.string_value
                : b.value.boolean_value != null ? b.value.boolean_value : undefined;
        }
        const name = String(c.name || '');
        if (/poll\d?choice/.test(name)) {
            const options = [];
            for (let i = 1; i <= 4; i++) {
                if (v['choice' + i + '_label'] == null) continue;
                options.push({ label: String(v['choice' + i + '_label']), votes: num(v['choice' + i + '_count']) || 0 });
            }
            return options.length ? { poll: options, final: v.counts_are_final === true } : null;
        }
        if (v.title) return { title: decode(v.title), domain: String(v.vanity_url || v.domain || ''), url: String(v.card_url || c.url || '') };
        return null;
    }

    function expandUrls(text, urls) {
        for (const u of urls || []) {
            if (u && u.url && u.expanded_url) text = text.split(u.url).join(u.expanded_url);
        }
        return text;
    }

    // depth 0 = the post, 1 = its quote, 2 = a quote inside the quote (X seldom sends that one).
    function parsePost(raw, depth) {
        const t = unwrap(raw);
        if (!t) return null;
        const leg = t.legacy;
        const id = String(t.rest_id || leg.id_str || '');
        if (!id) return null;
        const user = userOf(t);
        const media = readMedia(leg);
        const note = t.note_tweet && t.note_tweet.note_tweet_results && t.note_tweet.note_tweet_results.result;

        let text;
        if (note && note.text) {
            // Long post: the full text is here, not in legacy.full_text (cut at 280).
            text = expandUrls(decode(note.text), note.entity_set && note.entity_set.urls);
        } else {
            let full = String(leg.full_text || '');
            // The leading "@a @b " of a reply. Only the start of the range is used: it covers
            // handles and spaces only, so code points and escaping can't shift it.
            const r = leg.display_text_range;
            if (Array.isArray(r) && r[0] > 0) full = Array.from(full).slice(r[0]).join('');
            text = expandUrls(decode(full), leg.entities && leg.entities.urls);
            // The t.co link X appends for the pictures.
            for (const m of (leg.entities && leg.entities.media) || []) if (m && m.url) text = text.split(m.url).join('');
        }

        const post = {
            id,
            url: `https://x.com/${user ? user.handle : 'i'}/status/${id}`,
            user,
            created: Date.parse(leg.created_at || '') || 0,
            text: '',
            lang: String(leg.lang || ''),
            replyTo: leg.in_reply_to_status_id_str
                ? { id: String(leg.in_reply_to_status_id_str), handle: String(leg.in_reply_to_screen_name || '') } : null,
            metrics: {
                replies: num(leg.reply_count), reposts: num(leg.retweet_count), quotes: num(leg.quote_count),
                likes: num(leg.favorite_count), bookmarks: num(leg.bookmark_count), views: num(t.views && t.views.count)
            },
            media,
            card: readCard(t),
            quote: null
        };

        if (leg.is_quote_status || t.quoted_status_result) {
            const qr = t.quoted_status_result && t.quoted_status_result.result;
            const q = depth < 2 && qr ? parsePost(qr, depth + 1) : null;
            const link = leg.quoted_status_permalink || {};
            post.quote = q || { unavailable: true, id: String(leg.quoted_status_id_str || ''), url: String(link.expanded || '') };
            // The quote's link at the end of the text: the quote is shown instead.
            for (const s of [link.expanded, link.url]) if (s) text = text.split(s).join('');
        }
        post.text = text.replace(/[ \t]+\n/g, '\n').trim();
        return post;
    }

    function put(key, rec) {
        const old = records.get(key);
        if (old) {
            // Seen again: newer counts; keep the place in the log, and a quote the newer copy lacks.
            const oq = old.post.quote, nq = rec.post.quote;
            if (oq && !oq.unavailable && (!nq || nq.unavailable)) rec.post.quote = oq;
            old.post = rec.post;
            if (rec.by) old.by = rec.by;
            return;
        }
        rec.key = key;
        rec.got = Date.now();
        records.set(key, rec);
        if (records.size > MAX_RECORDS) records.delete(records.keys().next().value);
    }

    function take(raw, op) {
        const t = unwrap(raw);
        if (!t) return;
        const rs = t.legacy.retweeted_status_result && t.legacy.retweeted_status_result.result;
        if (rs) {
            const post = parsePost(rs, 0);
            if (!post) return;
            put('rt:' + String(t.rest_id || t.legacy.id_str), {
                kind: 'repost', by: userOf(t), at: Date.parse(t.legacy.created_at || '') || 0, post, op
            });
            return;
        }
        const post = parsePost(t, 0);
        if (post) put(post.id, { kind: 'post', post, op });
    }

    // Finds post objects anywhere in a response, in document order (= timeline order).
    // A found post isn't descended into: its repost / quote are read by take().
    function walk(o, op, depth) {
        if (!o || typeof o !== 'object' || depth > 60) return;
        if (Array.isArray(o)) { for (let i = 0; i < o.length; i++) walk(o[i], op, depth + 1); return; }
        if (o.promotedMetadata || (typeof o.entryId === 'string' && o.entryId.startsWith('promoted-'))) return; // ads
        const tn = o.__typename;
        if (tn === 'Tweet' || tn === 'TweetWithVisibilityResults' ||
            (!tn && o.rest_id && o.legacy && typeof o.legacy.full_text === 'string')) { take(o, op); return; }
        if (tn === 'TweetTombstone' || tn === 'TweetUnavailable') return;
        for (const k in o) {
            const v = o[k];
            if (v && typeof v === 'object') walk(v, op, depth + 1);
        }
    }

    function ingest(body, url) {
        if (!S.on || !body) return;
        let obj = body;
        if (typeof body === 'string') {
            if (body.length < 200 || body.indexOf('"legacy"') === -1) return;
            try { if (window.__xfwHub && window.__xfwHub.isHandled(body, 'log')) return; } catch (_) {}
            // The leading space is on purpose: xrev's feed filter (and counterfeed) wrap JSON.parse
            // and act on texts that start with "{". This copy is ours; they must not count it twice.
            try { obj = JSON.parse(' ' + body); } catch (_) { return; }
        }
        try {
            stats.responses++;
            const before = records.size;
            walk(obj, opFromUrl(url), 0);
            if (records.size !== before) refreshSoon();
        } catch (e) {
            stats.errors++;
            stats.lastError = String((e && e.message) || e);
        }
    }

    // xrev's popup window sends what it captures to the main tab's log.
    const isPopup = ['xrev_side', 'qb_side'].includes(window.name);
    function forwardTarget() {
        if (!isPopup) return null;
        try {
            const o = window.opener;
            if (o && !o.closed && o.__xlog && typeof o.__xlog.ingest === 'function') return o.__xlog;
        } catch (_) {}
        return null;
    }
    function deliver(body, url) {
        const remote = forwardTarget();
        if (remote) {
            try { remote.ingest(typeof body === 'string' ? body : JSON.stringify(body), url); return; } catch (_) {}
        }
        ingest(body, url);
    }

    // =========================================================================
    // 4. HOOKS: read the responses X asked for. No request of our own goes to X's API.
    // =========================================================================
    function hookWindow(win) {
        try {
            if (!win || win.__xlogHooked) return;
            win.__xlogHooked = true;
        } catch (_) { return; }
        try {
            const P = win.XMLHttpRequest.prototype, realOpen = P.open;
            P.open = function (method, url) {
                try {
                    const u = String(url && url.href ? url.href : url);
                    if (API_RE.test(u)) {
                        this.addEventListener('load', function () {
                            if (!S.on) return;
                            let body;
                            try {
                                const rt = this.responseType;
                                if (rt === '' || rt === 'text') body = this.responseText;
                                else if (rt === 'json') body = this.response;
                                else return;
                            } catch (_) { return; }
                            setTimeout(() => deliver(body, u), 0); // after X has handled it
                        });
                    }
                } catch (_) {}
                return realOpen.apply(this, arguments);
            };
        } catch (e) { stats.errors++; stats.lastError = 'XHR hook: ' + e; }
        try {
            const realFetch = win.fetch;
            if (typeof realFetch === 'function') {
                win.fetch = function (input) {
                    const p = realFetch.apply(this, arguments);
                    try {
                        if (S.on) {
                            const u = String(typeof input === 'string' ? input : (input && (input.url || input.href)) || '');
                            if (API_RE.test(u)) {
                                p.then(r => { r.clone().text().then(t => deliver(t, u), () => {}); }, () => {});
                            }
                        }
                    } catch (_) {}
                    return p;
                };
            }
        } catch (e) { stats.errors++; stats.lastError = 'fetch hook: ' + e; }
    }
    hookWindow(window);

    // xrev's split panel: an iframe whose page xrev writes in itself, where userscripts don't run.
    // Its window is hooked on the iframe's load, which a capture listener here sees before
    // xrev's own load listener on the iframe writes X's page in (document.open keeps the window).
    const FRAME_SEL = 'iframe[name="xrev_side_frame"], iframe[name="qb_side_frame"]';
    document.addEventListener('load', e => {
        const f = e.target;
        if (f && f.tagName === 'IFRAME' && f.matches(FRAME_SEL)) { try { hookWindow(f.contentWindow); } catch (_) {} }
    }, true);

    // =========================================================================
    // 5. "SEEN ON SCREEN": posts whose card was at least partly in view
    // =========================================================================
    function articleId(a) {
        const time = a.querySelector('a[href*="/status/"] time'); // a quote's time isn't inside a link
        const link = time && time.closest('a');
        const m = link && /\/status\/(\d+)/.exec(link.getAttribute('href') || '');
        return m ? m[1] : '';
    }
    function docs() {
        const out = [document];
        try {
            for (const f of document.querySelectorAll(FRAME_SEL)) {
                hookWindow(f.contentWindow); // in case its load came before this script
                if (f.contentDocument) out.push(f.contentDocument);
            }
        } catch (_) {}
        return out;
    }
    function scanSeen() {
        if (!S.on) return;
        let added = false;
        for (const doc of docs()) {
            try {
                if (!doc || doc.hidden || !doc.defaultView) continue;
                const h = doc.defaultView.innerHeight;
                for (const a of doc.querySelectorAll('article')) {
                    const r = a.getBoundingClientRect();
                    if (!r.height || r.bottom < 40 || r.top > h - 40) continue;
                    const id = articleId(a);
                    if (id && !seenIds.has(id)) { seenIds.add(id); added = true; }
                }
            } catch (_) {}
        }
        if (added && S.scope === 'seen') refreshSoon();
    }
    setInterval(scanSeen, 500);
    let scanQueued = false;
    window.addEventListener('scroll', () => {
        if (scanQueued) return;
        scanQueued = true;
        setTimeout(() => { scanQueued = false; scanSeen(); }, 150);
    }, { capture: true, passive: true });

    // =========================================================================
    // 6. WHAT GETS EXPORTED, AND AS WHAT
    // =========================================================================
    function visible() {
        const out = [], shown = new Set();
        for (const r of records.values()) {
            if (S.scope === 'seen' && !seenIds.has(r.post.id)) continue;
            if (S.scope === 'filtered' && !tagOf(r)) continue;
            if (r.kind === 'repost') {
                if (S.reposts === 'skip') continue;
                if (S.reposts === 'original') {
                    if (shown.has(r.post.id)) continue;
                    shown.add(r.post.id);
                    out.push({ ...r, kind: 'post' });
                    continue;
                }
            } else if (S.reposts === 'original') {
                if (shown.has(r.post.id)) continue;
                shown.add(r.post.id);
            }
            out.push(r);
        }
        const when = r => (r.kind === 'repost' && r.at) || r.post.created || 0;
        if (S.order === 'newest') out.sort((a, b) => when(b) - when(a));
        else if (S.order === 'oldest') out.sort((a, b) => when(a) - when(b));
        return out;
    }

    const pad = n => String(n).padStart(2, '0');
    function fmtDate(ms) {
        if (!ms) return '';
        const d = new Date(ms);
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
    }
    const fmtNum = n => Number(n).toLocaleString('en-US');
    const fmtDur = ms => { const s = Math.round(ms / 1000); return `${Math.floor(s / 60)}:${pad(s % 60)}`; };
    function metricParts(m) {
        const parts = [];
        if (S.f_replies && m.replies != null) parts.push(['replies', m.replies]);
        if (S.f_reposts && m.reposts != null) parts.push(['reposts', m.reposts]);
        if (S.f_quotes && m.quotes != null) parts.push(['quotes', m.quotes]);
        if (S.f_likes && m.likes != null) parts.push(['likes', m.likes]);
        if (S.f_views && m.views != null) parts.push(['views', m.views]);
        if (S.f_bookmarks && m.bookmarks != null) parts.push(['bookmarks', m.bookmarks]);
        return parts;
    }
    const who = (u, md) => !u ? 'unknown account' : md ? `**${u.name}** @${u.handle}` : `${u.name} (@${u.handle})`;
    function pollLine(card) {
        const total = card.poll.reduce((s, o) => s + o.votes, 0);
        return 'poll' + (card.final ? ' (final)' : '') + ': ' +
            card.poll.map(o => `${o.label} ${total ? Math.round(o.votes * 100 / total) : 0}%`).join(' · ') +
            ` · ${fmtNum(total)} votes`;
    }

    // ---- text / Markdown: a quote is the same block with "> " in front of each line ----
    function postLines(p, md, depth) {
        if (p.unavailable) return [`[quoted post unavailable]${p.url ? ' ' + p.url : ''}`];
        const lines = [];
        const head = [];
        if (S.f_account) head.push(who(p.user, md));
        if (S.f_date && p.created) head.push(fmtDate(p.created));
        if (head.length) lines.push(head.join(' · '));
        if (S.f_replyTo && p.replyTo && depth === 0) lines.push(`↪ replying to @${p.replyTo.handle || '?'}`);
        if (p.text) lines.push(...p.text.split('\n'));
        if (S.f_media) {
            for (const m of p.media) {
                if (m.type === 'photo') lines.push(`[photo] ${sized(m.img, S.imgSize)}`);
                else lines.push(`[${m.type === 'animated_gif' ? 'gif' : 'video'}${m.ms ? ' ' + fmtDur(m.ms) : ''}] ${m.video || m.img}`);
            }
        }
        if (S.f_card && p.card) {
            if (p.card.poll) lines.push(pollLine(p.card));
            else lines.push(`[link] ${p.card.title}${p.card.domain ? ' (' + p.card.domain + ')' : ''}`);
        }
        if (p.quote && S.quotes === 'nested') {
            lines.push('');
            for (const l of postLines(p.quote, md, depth + 1)) lines.push(l ? '> ' + l : '>');
        }
        const parts = metricParts(p.metrics);
        if (parts.length) lines.push(parts.map(([k, v]) => `${k} ${fmtNum(v)}`).join(' · '));
        if (S.f_link) lines.push(p.url);
        return lines;
    }
    function recordText(r, md) {
        const lines = [];
        const t = S.f_filtered ? tagOf(r) : null;
        if (t) lines.push(tagLine(t));
        if (r.kind === 'repost') {
            lines.push(`🔁 ${who(r.by, md)} reposted${S.f_date && r.at ? ' · ' + fmtDate(r.at) : ''}`);
        }
        lines.push(...postLines(r.post, md, 0));
        // Markdown joins plain lines into one paragraph; two spaces at the end keep the breaks.
        return md ? lines.map(l => (l && l !== '>' ? l + '  ' : l)).join('\n') : lines.join('\n');
    }
    function buildText(list, md) {
        const body = list.map(r => recordText(r, md)).join('\n\n---\n\n');
        if (!md) return body;
        return `# X log\n\n${list.length} posts · saved ${fmtDate(Date.now())} · from ${location.href}\n\n---\n\n${body}\n`;
    }

    // ---- HTML ----
    const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
    const linkify = s => esc(s).replace(/https?:\/\/[^\s<]+[^\s<.,;:!?)\]'"]/g, u => `<a href="${u}">${u}</a>`);
    function postHtml(p, depth, img) {
        if (p.unavailable) {
            return `<div class="na">Quoted post unavailable${p.url ? ` · <a href="${esc(p.url)}">${esc(p.url)}</a>` : ''}</div>`;
        }
        let h = '';
        const head = [];
        if (S.f_account && p.user) head.push(`<b>${esc(p.user.name)}</b> <span class="h">@${esc(p.user.handle)}</span>`);
        if (S.f_date && p.created) head.push(`<span class="d">${esc(fmtDate(p.created))}</span>`);
        if (head.length) h += `<div class="head">${head.join(' · ')}</div>`;
        if (S.f_replyTo && p.replyTo && depth === 0) h += `<div class="re">Replying to @${esc(p.replyTo.handle || '?')}</div>`;
        if (p.text) h += `<div class="tx" lang="${esc(p.lang)}">${linkify(p.text)}</div>`;
        if (S.f_media && p.media.length) {
            h += `<div class="media n${Math.min(p.media.length, 4)}">` + p.media.map(m => {
                const src = img(sized(m.img, S.imgSize));
                if (m.type === 'photo') {
                    return `<a href="${esc(sized(m.img, 'orig'))}"><img src="${esc(src)}" alt="${esc(m.alt)}" loading="lazy"></a>`;
                }
                const label = (m.type === 'animated_gif' ? 'GIF' : 'Video') + (m.ms ? ' ' + fmtDur(m.ms) : '');
                return `<a class="vid" href="${esc(m.video || p.url)}"><img src="${esc(src)}" alt="" loading="lazy"><span>▶ ${esc(label)}</span></a>`;
            }).join('') + '</div>';
        }
        if (S.f_card && p.card) {
            h += p.card.poll ? `<div class="card">${esc(pollLine(p.card))}</div>`
                : `<div class="card">🔗 ${esc(p.card.title)}${p.card.domain ? ` <span class="h">${esc(p.card.domain)}</span>` : ''}</div>`;
        }
        if (p.quote && S.quotes === 'nested') h += `<blockquote>${postHtml(p.quote, depth + 1, img)}</blockquote>`;
        const parts = metricParts(p.metrics);
        if (parts.length) h += `<div class="m">${parts.map(([k, v]) => `<span>${esc(k)} <b>${esc(fmtNum(v))}</b></span>`).join('')}</div>`;
        if (S.f_link) h += `<div class="l"><a href="${esc(p.url)}">${esc(p.url)}</a></div>`;
        return h;
    }
    function buildHtml(list, img) {
        const items = list.map(r => {
            const rt = r.kind === 'repost'
                ? `<div class="rt">🔁 ${r.by ? `<b>${esc(r.by.name)}</b> <span class="h">@${esc(r.by.handle)}</span>` : 'someone'} reposted${S.f_date && r.at ? ' · ' + esc(fmtDate(r.at)) : ''}</div>` : '';
            const t = S.f_filtered ? tagOf(r) : null;
            const flt = t ? `<div class="flt">${esc(tagLine(t))}</div>` : '';
            return `<article>${flt}${rt}${postHtml(r.post, 0, img)}</article>`;
        }).join('\n');
        return `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>X log ${esc(fmtDate(Date.now()))}</title>
<style>
:root{--bg:#fff;--fg:#0f1419;--mut:#536471;--line:#e6ecf0;--card:#f7f9f9;--acc:#1d9bf0}
@media (prefers-color-scheme:dark){:root{--bg:#000;--fg:#e7e9ea;--mut:#8b98a5;--line:#2f3336;--card:#16181c;--acc:#1d9bf0}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:640px;margin:0 auto;padding:16px}
header{color:var(--mut);font-size:13px;padding:8px 0 16px;border-bottom:1px solid var(--line)}
article{padding:14px 0;border-bottom:1px solid var(--line)}
a{color:var(--acc);text-decoration:none;overflow-wrap:anywhere}
.head{margin-bottom:2px}.h,.d,.re,.rt,.l,.m{color:var(--mut)}
.rt,.re{font-size:13px;margin-bottom:4px}.l{font-size:12px;margin-top:6px}
.tx{white-space:pre-wrap;overflow-wrap:anywhere}
.media{display:grid;gap:4px;margin-top:8px;grid-template-columns:1fr 1fr}.media.n1{grid-template-columns:1fr}
.media a{display:block;position:relative}
.media img{display:block;width:100%;max-height:520px;object-fit:cover;border-radius:12px;border:1px solid var(--line);background:var(--card)}
.media.n1 img{object-fit:contain}
.vid span{position:absolute;left:8px;bottom:8px;background:rgba(0,0,0,.7);color:#fff;font-size:12px;padding:2px 6px;border-radius:4px}
.card,.na{margin-top:8px;padding:8px 10px;border:1px solid var(--line);border-radius:12px;background:var(--card);font-size:14px}
.na{color:var(--mut)}
blockquote{margin:10px 0 0;padding:10px 12px;border:1px solid var(--line);border-radius:14px}
.m{display:flex;flex-wrap:wrap;gap:4px 14px;font-size:13px;margin-top:8px}.m b{color:var(--fg);font-weight:600}
.flt{font-size:12px;font-weight:600;color:#f4212e;margin-bottom:4px}
</style></head><body><main>
<header>X log · ${list.length} posts · saved ${esc(fmtDate(Date.now()))} · from ${esc(location.href)}</header>
${items}
</main></body></html>
`;
    }

    // ---- images inside the HTML file (only when asked, only at save time) ----
    // pbs.twimg.com is X's public image server (Cloudflare): no login cookies are sent (credentials
    // 'omit'), it allows the request from x.com (CORS), and pictures already seen come from the
    // browser cache. Two at a time with a pause; three 429s in a row stop it and the rest stay links.
    const sleep = ms => new Promise(r => setTimeout(r, ms));
    const blobToData = b => new Promise((res, rej) => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.onerror = rej; fr.readAsDataURL(b); });
    async function embedImages(urls, progress) {
        const map = new Map();
        let next = 0, done = 0, limited = 0, stopped = false;
        async function worker() {
            while (next < urls.length && !stopped) {
                const u = urls[next++];
                try {
                    let r = await fetch(u, { credentials: 'omit', mode: 'cors' });
                    if (r.status === 429) {
                        if (++limited >= 3) { stopped = true; break; }
                        await sleep(5000);
                        r = await fetch(u, { credentials: 'omit', mode: 'cors' });
                    }
                    if (r.ok) { map.set(u, await blobToData(await r.blob())); limited = 0; }
                } catch (_) {}
                progress(++done, urls.length);
                await sleep(150);
            }
        }
        await Promise.all([worker(), worker()]);
        return { map, stopped };
    }

    // ---- files and clipboard ----
    function stamp() {
        const d = new Date();
        return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}_${pad(d.getHours())}${pad(d.getMinutes())}`;
    }
    function download(name, text, type) {
        const url = URL.createObjectURL(new Blob([text], { type }));
        const a = document.createElement('a');
        a.href = url;
        a.download = name;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 60000);
    }
    async function copyText(text) {
        try { await navigator.clipboard.writeText(text); return true; } catch (_) {}
        try {
            const ta = document.createElement('textarea');
            ta.value = text;
            ta.style.cssText = 'position:fixed;left:-9999px;top:0';
            document.body.appendChild(ta);
            ta.select();
            const ok = document.execCommand('copy');
            ta.remove();
            return ok;
        } catch (_) { return false; }
    }

    // =========================================================================
    // 7. BUTTON AND MENU (shadow DOM, so X's CSS can't reach it)
    // =========================================================================
    let ui = null;
    let refreshTimer = 0;
    function refreshSoon() {
        if (refreshTimer) return;
        refreshTimer = setTimeout(() => { refreshTimer = 0; refresh(); }, 400);
    }

    const CSS = `
:host{all:initial}
*{box-sizing:border-box;font-family:system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
.wrap{position:fixed;z-index:2147483000;display:flex;flex-direction:column;gap:6px}
.wrap.tr{top:10px;right:10px;align-items:flex-end}.wrap.tl{top:10px;left:10px;align-items:flex-start}
.wrap.bl{bottom:10px;left:10px;align-items:flex-start;flex-direction:column-reverse}
.wrap.br{bottom:16px;right:14px;align-items:flex-end;flex-direction:column-reverse}
.wrap.fw{bottom:64px;right:14px;align-items:flex-end;z-index:2147483500}
.wrap.fw>.pill{display:none}
.pill{display:flex;align-items:center;background:#1a1a1a;border:2px solid #333;border-radius:8px;color:#fff;font-size:16px;user-select:none}
.pill.off{opacity:.6}
.dot{padding:8px 4px 8px 10px;cursor:pointer;line-height:1}
.dot i{display:inline-block;width:10px;height:10px;border-radius:50%;background:#00ba7c;box-shadow:0 0 6px #00ba7c}
.pill.off .dot i{background:#71767b;box-shadow:none}
.count{padding:8px 12px 8px 6px;cursor:pointer}
.menu{width:310px;max-height:calc(100vh - 70px);overflow:auto;background:#16181c;color:#e7e9ea;border:1px solid #333;border-radius:10px;padding:10px 12px;font-size:13px;box-shadow:0 8px 28px rgba(0,0,0,.5)}
.menu[hidden]{display:none}
.row{display:flex;align-items:center;justify-content:space-between;gap:8px;margin:6px 0}
h4{margin:12px 0 4px;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:#8b98a5;font-weight:600}
.title{font-weight:700;font-size:14px}
.sw{position:relative;width:38px;height:22px;border-radius:11px;background:#3e4144;cursor:pointer;border:0;flex:none}
.sw::after{content:"";position:absolute;top:3px;left:3px;width:16px;height:16px;border-radius:50%;background:#fff;transition:left .15s}
.sw.on{background:#00ba7c}.sw.on::after{left:19px}
.grid{display:grid;grid-template-columns:1fr 1fr;gap:2px 8px}
label{display:flex;align-items:center;gap:6px;cursor:pointer;padding:2px 0}
input[type=checkbox],input[type=radio]{margin:0;accent-color:#1d9bf0}
select{background:#202327;color:#e7e9ea;border:1px solid #3e4144;border-radius:6px;padding:3px 4px;font-size:12px;max-width:180px}
.btns{display:grid;grid-template-columns:repeat(3,1fr);gap:6px;margin-top:10px}
button.b{background:#202327;color:#e7e9ea;border:1px solid #3e4144;border-radius:6px;padding:6px 4px;font-size:12px;cursor:pointer}
button.b:hover{background:#2c3035}
button.b.danger{color:#f4212e}
.muted{color:#8b98a5;font-size:12px}
.warn{color:#ffd400;font-size:12px;margin-top:6px}
`;

    function buildUi() {
        if (ui || !document.body) return;
        const host = document.createElement('div');
        host.id = 'xlog-host';
        const root = host.attachShadow({ mode: 'open' });
        root.innerHTML = `<style>${CSS}</style>
<div class="wrap">
  <div class="pill" title="">
    <span class="dot" title="Logging on / off"><i></i></span>
    <span class="count" title="Open the log menu">📋 0</span>
  </div>
  <div class="menu" hidden>
    <div class="row"><span class="title">Post logger <span class="muted">v${VERSION}</span></span><button class="sw" data-k="on" title="Logging on / off"></button></div>
    <div class="muted stat"></div>
    <div class="warn v2" hidden>Grabber v2 is also running: turn it off in Tampermonkey.</div>

    <h4>Which posts</h4>
    <label><input type="radio" name="scope" value="loaded"> Everything X loaded</label>
    <label><input type="radio" name="scope" value="seen"> Only posts that were on screen</label>
    <label><input type="radio" name="scope" value="filtered"> Only posts a filter caught (Feed Firewall, xrev)</label>
    <div class="row"><span>Order</span><select data-k="order">
      <option value="captured">As they came in</option><option value="newest">Newest first</option><option value="oldest">Oldest first</option></select></div>

    <h4>Post details</h4>
    <div class="grid">
      <label><input type="checkbox" data-k="f_account"> Account</label>
      <label><input type="checkbox" data-k="f_date"> Date</label>
      <label><input type="checkbox" data-k="f_replies"> Replies</label>
      <label><input type="checkbox" data-k="f_reposts"> Reposts</label>
      <label><input type="checkbox" data-k="f_quotes"> Quotes</label>
      <label><input type="checkbox" data-k="f_likes"> Likes</label>
      <label><input type="checkbox" data-k="f_views"> Views</label>
      <label><input type="checkbox" data-k="f_bookmarks"> Bookmarks</label>
      <label><input type="checkbox" data-k="f_replyTo"> Replying to</label>
      <label><input type="checkbox" data-k="f_link"> Post link</label>
      <label><input type="checkbox" data-k="f_media"> Images / video</label>
      <label><input type="checkbox" data-k="f_card"> Link cards, polls</label>
      <label title="Which filter caught it, what it did and why"><input type="checkbox" data-k="f_filtered"> Caught by</label>
    </div>

    <h4>Reposts and quotes</h4>
    <div class="row"><span>Reposts</span><select data-k="reposts">
      <option value="nested">"Reposted by" + the post</option><option value="original">The post only</option><option value="skip">Leave out</option></select></div>
    <div class="row"><span>Quoted posts</span><select data-k="quotes">
      <option value="nested">Nested in the post</option><option value="skip">Leave out</option></select></div>

    <h4>Images in the HTML file</h4>
    <div class="row"><select data-k="htmlImages">
      <option value="links">Linked (load when opened)</option><option value="embed">Saved into the file</option></select>
      <select data-k="imgSize"><option value="small">small</option><option value="medium">medium</option><option value="large">large</option><option value="orig">original</option></select></div>

    <div class="btns">
      <button class="b" data-act="copy" title="Copy as text (like v2, with the details above)">Copy</button>
      <button class="b" data-act="md">Save .md</button>
      <button class="b" data-act="html">Save .html</button>
      <button class="b" data-act="json">Save .json</button>
      <button class="b" data-act="txt">Save .txt</button>
      <button class="b danger" data-act="clear" title="Empty the log (a reload does too)">Clear</button>
    </div>
    <div class="row" style="margin-top:10px"><span class="muted">Button location</span><select data-k="pos">
      <option value="fw">Unified bar / Feed Firewall (⛨)</option><option value="br">bottom right</option><option value="tr">top right</option><option value="tl">top left</option><option value="bl">bottom left</option></select></div>
    <div class="muted msg"></div>
  </div>
</div>`;
        document.body.appendChild(host);
        const $ = s => root.querySelector(s);
        ui = { host, root, $, wrap: $('.wrap'), pill: $('.pill'), count: $('.count'), menu: $('.menu'), stat: $('.stat'), msg: $('.msg'), v2: $('.v2') };

        $('.dot').addEventListener('click', () => save({ on: !S.on }));
        ui.count.addEventListener('click', () => { ui.menu.hidden = !ui.menu.hidden; refresh(); });
        // Close on a click outside (X's page), not on clicks inside the menu.
        let closedAt = 0;
        document.addEventListener('mousedown', e => { if (ui && !ui.menu.hidden && !e.composedPath().includes(host)) { ui.menu.hidden = true; closedAt = Date.now(); } }, true);
        document.addEventListener('xfw:close-xlog', () => { if (ui && !ui.menu.hidden) ui.menu.hidden = true; });
        document.addEventListener('xfw:xrev-settings-opened', () => { if (ui && !ui.menu.hidden) ui.menu.hidden = true; });
        document.addEventListener('xfw:toggle-xlog', e => {
            if (!ui) return;
            if (ui.menu.hidden && Date.now() - closedAt < 250) return;
            const nextOpen = ui.menu.hidden;
            ui.menu.hidden = !nextOpen;
            if (nextOpen) {
                try { document.dispatchEvent(new Event('xfw:close-xrev-settings')); } catch (_) {}
            }
            if (nextOpen && S.pos === 'fw' && e && e.detail) {
                try {
                    const r = typeof e.detail === 'string' ? JSON.parse(e.detail) : e.detail;
                    const menuW = 310;
                    const rightHalf = (r.left + r.right) / 2 > innerWidth / 2;
                    const lowerHalf = (r.top + r.bottom) / 2 > innerHeight / 2;
                    const maxRight = Math.max(8, innerWidth - menuW - 8);
                    ui.wrap.style.left = rightHalf ? 'auto' : Math.min(maxRight, Math.max(8, Math.round(r.left))) + 'px';
                    ui.wrap.style.right = rightHalf ? Math.min(maxRight, Math.max(8, Math.round(innerWidth - r.right))) + 'px' : 'auto';
                    ui.wrap.style.top = lowerHalf ? 'auto' : Math.max(8, Math.round(r.bottom + 8)) + 'px';
                    ui.wrap.style.bottom = lowerHalf ? Math.max(8, Math.round(innerHeight - r.top + 8)) + 'px' : 'auto';
                    ui.menu.style.maxHeight = (lowerHalf ? Math.max(180, Math.round(r.top - 16)) : Math.max(180, Math.round(innerHeight - r.bottom - 16))) + 'px';
                } catch (_) {}
            } else if (ui.menu) {
                ui.menu.style.maxHeight = '';
            }
            refresh();
        });

        $('.sw').addEventListener('click', () => save({ on: !S.on }));
        for (const r of root.querySelectorAll('input[name=scope]')) r.addEventListener('change', () => save({ scope: r.value }));
        for (const c of root.querySelectorAll('input[type=checkbox][data-k]')) c.addEventListener('change', () => save({ [c.dataset.k]: c.checked }));
        for (const s of root.querySelectorAll('select[data-k]')) s.addEventListener('change', () => save({ [s.dataset.k]: s.value }));
        for (const b of root.querySelectorAll('button[data-act]')) b.addEventListener('click', () => act(b.dataset.act, b));
        refresh();
    }

    function say(text) { if (ui) ui.msg.textContent = text; }

    let busy = false;
    async function act(what, btn) {
        if (busy) return;
        const list = visible();
        if (what === 'clear') {
            if (btn.dataset.armed !== '1') {
                btn.dataset.armed = '1';
                btn.textContent = 'Sure?';
                setTimeout(() => { btn.dataset.armed = ''; btn.textContent = 'Clear'; }, 2500);
                return;
            }
            records.clear();
            seenIds.clear();
            btn.dataset.armed = '';
            btn.textContent = 'Clear';
            say('Log cleared.');
            refresh();
            return;
        }
        if (!list.length) { say('Nothing to save yet.'); return; }
        const name = 'x-log_' + stamp();
        if (what === 'copy') {
            const ok = await copyText(buildText(list, false));
            say(ok ? `Copied ${list.length} posts.` : 'The browser refused the clipboard.');
            if (ok) { ui.count.textContent = '✅ ' + list.length; setTimeout(() => { ui.count.textContent = ''; refresh(); }, 2000); }
        } else if (what === 'txt') {
            download(name + '.txt', buildText(list, false), 'text/plain;charset=utf-8');
            say(`Saved ${list.length} posts.`);
        } else if (what === 'md') {
            download(name + '.md', buildText(list, true), 'text/markdown;charset=utf-8');
            say(`Saved ${list.length} posts.`);
        } else if (what === 'json') {
            const data = { app: 'Twitter Tweet Grabber (in Feed Firewall)', version: VERSION, saved: new Date().toISOString(), from: location.href, settings: S, posts: list.map(r => (tagOf(r) ? { ...r, filtered: tagOf(r) } : r)) };
            download(name + '.json', JSON.stringify(data, null, 2), 'application/json');
            say(`Saved ${list.length} posts.`);
        } else if (what === 'html') {
            let img = u => u;
            if (S.htmlImages === 'embed' && S.f_media) {
                const urls = new Set();
                const collect = p => {
                    if (!p || p.unavailable) return;
                    for (const m of p.media) urls.add(sized(m.img, S.imgSize));
                    if (S.quotes === 'nested') collect(p.quote);
                };
                for (const r of list) collect(r.post);
                busy = true;
                btn.disabled = true;
                try {
                    const { map, stopped } = await embedImages([...urls], (d, n) => say(`Saving images ${d}/${n}…`));
                    img = u => map.get(u) || u;
                    say(stopped ? `X's image server said "too many requests": ${map.size}/${urls.size} saved, the rest linked.`
                        : `Saved ${list.length} posts, ${map.size}/${urls.size} images in the file.`);
                } finally { busy = false; btn.disabled = false; }
            } else say(`Saved ${list.length} posts.`);
            download(name + '.html', buildHtml(list, img), 'text/html;charset=utf-8');
        }
    }

    function refresh() {
        if (!ui) return;
        const n = visible().length;
        const pos = ['fw', 'br', 'tr', 'tl', 'bl'].includes(S.pos) ? S.pos : 'fw';
        ui.wrap.className = 'wrap ' + pos;
        if (pos !== 'fw') ui.wrap.style.cssText = '';
        try {
            document.documentElement.setAttribute('data-xfw-grabber-count', String(n));
            document.documentElement.setAttribute('data-xfw-grabber-on', S.on ? '1' : '0');
            document.documentElement.setAttribute('data-xfw-grabber-pos', pos);
        } catch (_) {}
        ui.pill.classList.toggle('off', !S.on);
        if (!ui.count.textContent.startsWith('✅')) ui.count.textContent = '📋 ' + n;
        ui.pill.title = (S.on ? 'Logging' : 'Logging is off') + ` · ${n} posts in the log`;
        if (ui.menu.hidden) return;
        const $ = ui.$;
        $('.sw').classList.toggle('on', S.on);
        for (const r of ui.root.querySelectorAll('input[name=scope]')) r.checked = r.value === S.scope;
        for (const c of ui.root.querySelectorAll('input[type=checkbox][data-k]')) c.checked = !!S[c.dataset.k];
        for (const s of ui.root.querySelectorAll('select[data-k]')) s.value = S[s.dataset.k];
        const reposts = [...records.values()].filter(r => r.kind === 'repost').length;
        const caught = [...records.values()].filter(r => tagOf(r)).length;
        ui.stat.textContent = `${S.on ? 'On' : 'Off: nothing new is logged'} · ${n} shown · ${records.size} captured (${reposts} reposts) · ${caught} caught by a filter · ${seenIds.size} seen on screen` +
            (stats.errors ? ` · ${stats.errors} errors (${stats.lastError})` : '');
        ui.v2.hidden = !document.getElementById('tweet-grab-btn');
    }

    // In xrev's popup, everything goes to the main tab's log: no button there.
    const startUi = () => { if (!forwardTarget()) buildUi(); };
    if (document.body) startUi();
    else document.addEventListener('DOMContentLoaded', startUi);

    // Console: xlog.records, xlog.visible(), xlog.text(), xlog.markdown(), xlog.html()
    window.__xlog = {
        version: VERSION, bundled: true, ingest, tag, tags, records, seenIds, stats, visible, settings: () => S,
        text: () => buildText(visible(), false), markdown: () => buildText(visible(), true), html: () => buildHtml(visible(), u => u)
    };
    window.xlog = window.__xlog;
})();

})();
