// The judging pipeline: rules -> score cache -> AI judge -> decision -> archive.
//
// Verdicts stream back to the tab as they're ready: cached and rule verdicts go out at once
// (usually in time for the page script to strip those posts from X's response), the rest follow
// one by one (the page script either still holds the response, or the content script hides the
// post in the DOM).

import { getSettings, activeFilters, judgeId, filterOn, backupRuns, backupChoices, staysPaused, mainJudge, JUDGE_NAMES, presentVerdicts } from '../shared/settings.js';
import { decide } from '../shared/decide.js';
import { describePost } from '../shared/describe.js';
import { normHandle, wordCount, dayKey } from '../shared/util.js';
import * as db from '../shared/db.js';
import { applyRules, needsIntel, wantsLookups } from './rules.js';
import { scoreMany, supportsBatch, batchSizeFor, callsAtOnce, pangram, costOf, JudgeError } from './backends.js';

const MAX_POSTS_PER_REQUEST = 200;
const INTEL_TTL = 30 * 864e5;
const PANGRAM_KEY = 'pangram';
const SLOW_MS = 8000;

/** Small priority queue: newest batch first, then top-to-bottom within a batch. */
class PQueue {
  constructor() {
    this.items = [];
    this.running = 0;
  }
  run(prio, idx, fn, limit) {
    return new Promise((resolve, reject) => {
      this.items.push({ prio, idx, fn, resolve, reject });
      this.items.sort((a, b) => b.prio - a.prio || a.idx - b.idx);
      this.pump(limit);
    });
  }
  pump(limit) {
    while (this.running < Math.max(1, limit || 4) && this.items.length) {
      const it = this.items.shift();
      this.running++;
      Promise.resolve()
        .then(it.fn)
        .then(it.resolve, it.reject)
        .finally(() => {
          this.running--;
          this.pump(limit);
        });
    }
  }
}

const SHOW_OFF = { action: 'show', reasons: [], src: 'off' };

/** Strip a post down to what the archive keeps. */
function archiveFields(p) {
  const a = p.author || {};
  return {
    id: p.id,
    text: p.text || '',
    lang: p.lang || null,
    createdAt: p.createdAt || null,
    url: a.handle ? `https://x.com/${a.handle}/status/${p.id}` : null,
    author: {
      handle: a.handle || '',
      name: a.name || '',
      avatar: typeof a.avatar === 'string' && /^https:\/\/pbs\.twimg\.com\//.test(a.avatar) ? a.avatar : null,
      verifiedType: a.verifiedType || null,
      followers: a.followers ?? null,
      createdAt: a.createdAt ?? null,
      blue: !!a.blue,
      youFollow: !!a.youFollow,
    },
    media: (p.media || []).map((m) => ({ type: m.type, url: m.url || null, secs: m.secs || null, ...(m.stolenFrom ? { stolenFrom: m.stolenFrom } : {}) })),
    card: p.card || null,
    quote: p.quote
      ? {
          id: p.quote.id,
          handle: p.quote.author?.handle || '',
          name: p.quote.author?.name || '',
          text: p.quote.text || '',
          media: (p.quote.media || []).slice(0, 4).map((m) => ({ type: m.type, url: m.url || null })),
        }
      : null,
    repostBy: p.repost?.by?.handle || null,
    promoted: !!p.promoted,
    ctx: p.ctx || null,
    counts: p.counts || null,
  };
}

export class Pipeline {
  constructor() {
    this.queue = new PQueue();
    this.inflight = new Map();
    this.prio = 0;
    this.pausedUntil = 0;
    this.status = { ok: true, msg: 'Ready', at: Date.now() };
    this.statusListeners = new Set();
    this.down = null; // why the main judge can't be asked now (see mainDown)
    this.resting = new Map(); // a backup that couldn't answer -> when to try it again
    this.lastLimit = null; // { provider, until }: the last usage limit hit
    this.recent = new Map(); // tweetId -> { post, port }
    this.intelAsked = new Map(); // handle -> time we asked the tab to look it up
    this.ruleLate = new Map(); // tweetId -> rule verdict that arrived after judging started (account intel)
    this.times = []; // how long the last answers took, for the status line
  }

  setStatus(st) {
    const changed = st.ok !== this.status.ok || st.msg !== this.status.msg || !!st.warn !== !!this.status.warn || JSON.stringify(st.limit || null) !== JSON.stringify(this.status.limit || null);
    this.status = { ...st, at: Date.now() };
    if (changed) for (const fn of this.statusListeners) fn(this.status);
  }

  remember(post, port) {
    this.recent.set(post.id, { post, port });
    if (this.recent.size > 3000) {
      const drop = this.recent.size - 2500;
      let i = 0;
      for (const k of this.recent.keys()) {
        if (i++ >= drop) break;
        this.recent.delete(k);
      }
    }
  }

  forgetPort(port) {
    for (const [k, v] of this.recent) if (v.port === port) this.recent.delete(k);
  }

  /** Handle a judge request from a tab. `send(verdicts, done)` posts back to it. */
  async judge(port, msg, send) {
    const s = await getSettings();
    const posts = (Array.isArray(msg.posts) ? msg.posts : [])
      .filter((p) => p && typeof p.id === 'string' && /^\d{1,25}$/.test(p.id))
      .slice(0, MAX_POSTS_PER_REQUEST);
    if (!posts.length) return send({}, true);

    const replay = !!msg.replay;
    const emit = (map, done) => send(replay ? map : presentVerdicts(map, s, msg.op, msg.path), done);
    if (!replay && (!filterOn(s) || !s.scopes?.[msg.op])) {
      return send(Object.fromEntries(posts.map((p) => [p.id, SHOW_OFF])), true);
    }

    const filters = activeFilters(s);
    const pangramOn = !!(s.pangram.enabled && s.pangram.apiKey);
    const wantIntel = needsIntel(s) && !replay;
    const intel = wantIntel ? await db.getAccounts(posts.map((p) => normHandle(p.author?.handle))) : new Map();

    const first = {};
    const todo = [];
    for (const p of posts) {
      if (port) this.remember(p, port);
      const v = applyRules(p, s, intel.get(normHandle(p.author?.handle)));
      if (v) first[p.id] = v;
      else if (!filters.length && !pangramOn) first[p.id] = { action: 'show', reasons: [], src: 'nofilters' };
      else todo.push(p);
    }

    // Probability cache: a post only costs tokens the first time a given question is asked about it.
    const keys = [];
    for (const p of todo) {
      for (const f of filters) keys.push(`${p.id}|${f.qhash}`);
      if (pangramOn) keys.push(`${p.id}|${PANGRAM_KEY}`);
    }
    const cached = keys.length ? await db.getScores(keys) : new Map();
    const jobs = [];
    for (const p of todo) {
      const scores = {};
      const missing = [];
      for (const f of filters) {
        const v = cached.get(`${p.id}|${f.qhash}`);
        if (v == null) missing.push(f);
        else scores[f.id] = v;
      }
      const aiCached = cached.get(`${p.id}|${PANGRAM_KEY}`);
      const needPangram = pangramOn && aiCached == null && wordCount(p.text) >= (s.pangram.minWords || 0);
      if (!missing.length && !needPangram) {
        first[p.id] = { ...decide(scores, filters, s, { ai: aiCached ?? null }), scores, src: 'cache' };
      } else {
        jobs.push({ p, scores, missing, needPangram, ai: aiCached ?? null });
      }
    }

    emit(first, jobs.length === 0);
    if (!replay) this.archive(posts, first, msg.op, s);
    if (wantIntel && port && wantsLookups(s)) this.askIntel(port, posts, intel, s);
    if (!jobs.length) return;

    const prio = ++this.prio;
    const cur = this.current(s); // the backup, while the main judge is at its limit
    if (supportsBatch(cur)) {
      const size = batchSizeFor(cur);
      const chunks = [];
      for (let i = 0; i < jobs.length; i += size) chunks.push(jobs.slice(i, i + size));
      await Promise.all(
        chunks.map((chunk, ci) =>
          this.queue
            .run(prio, ci, () => this.judgeBatch(chunk, filters, s, intel), callsAtOnce(cur))
            .then((verdictMap) => {
              const out = {};
              const postsDone = [];
              for (const job of chunk) {
                const v = this.ruleLate.get(job.p.id) || verdictMap[job.p.id];
                if (!v) continue;
                out[job.p.id] = v;
                postsDone.push(job.p);
              }
              if (Object.keys(out).length) {
                emit(out, false);
                if (!replay) this.archive(postsDone, out, msg.op, s);
              }
            })
            .catch((err) => {
              const ev = this.errorVerdict(err);
              const out = {};
              for (const job of chunk) out[job.p.id] = ev;
              emit(out, false);
            }),
        ),
      );
      emit({}, true);
      return;
    }

    await Promise.all(
      jobs.map((job, i) =>
        this.run(job, filters, s, prio, i, intel.get(normHandle(job.p.author?.handle)))
          .then((judged) => {
            // An account lookup may have settled this post by rule while the judge was busy: the rule wins.
            const v = this.ruleLate.get(job.p.id) || judged;
            emit({ [job.p.id]: v }, false);
            if (!replay) this.archive([job.p], { [job.p.id]: v }, msg.op, s);
          })
          .catch((err) => emit({ [job.p.id]: this.errorVerdict(err) }, false)),
      ),
    );
    emit({}, true);
  }

  // ---------- main judge and backup ----------

  /** Why the main judge can't be asked now, or null: { from, limited, until, msg }. */
  mainDown(s) {
    const d = this.down;
    return d && d.id === judgeId(s) && d.until > Date.now() ? d : null;
  }

  /** The backup's settings that can be tried now, best first (one that just failed rests a while). */
  backups(s, d) {
    return backupChoices(s, d?.from).filter((b) => !(this.resting.get(judgeId(b)) > Date.now()));
  }

  /** Settings of the judge that will answer now. */
  current(s) {
    const d = backupRuns(s) ? this.mainDown(s) : null;
    return (d && this.backups(s, d)[0]) || s;
  }

  /** Ask the main judge; at its limit or without an answer, the backup model does it (when switched on). */
  async ask(s, jobs, filters) {
    const back = backupRuns(s);
    let d = back ? this.mainDown(s) : null;
    if (!d) {
      try {
        return { ...(await scoreMany(s, jobs, filters)), by: s };
      } catch (e) {
        d = this.noteDown(s, e);
        if (!back) {
          if (e.limit && staysPaused(s)) e.limit.mode = 'off'; // you already answered the notice
          throw e;
        }
      }
    }
    let last = null;
    for (const b of this.backups(s, d)) {
      const to = mainJudge(b);
      try {
        const r = await scoreMany(b, jobs, filters);
        return { ...r, by: b, fellBack: { from: d.from, to, limited: d.limited, until: d.limited ? d.until : null, reason: d.msg } };
      } catch (e) {
        last = e;
        if (!['refusal', 'bad'].includes(e.kind)) this.resting.set(judgeId(b), Math.max(Date.now() + 60000, e.limit?.until || 0));
      }
    }
    const from = JUDGE_NAMES[d.from] || 'The main judge';
    const err = new JudgeError(`${from} ${d.limited ? 'is at its usage limit' : `didn't answer (${d.msg})`} and the backup model can't step in${last ? `: ${last.message}` : ' yet'}`, d.limited ? 'rate' : 'server', 60000);
    if (d.limited) this.lastLimit = { provider: d.from, until: d.until };
    throw err;
  }

  /** Remember that the main judge can't answer: at its limit until it resets, otherwise for a minute. */
  noteDown(s, e) {
    const limited = e.kind === 'rate';
    const until = e.limit?.until || Date.now() + Math.max(limited ? 30000 : 60000, e.retryAfterMs || 0);
    const d = { id: judgeId(s), from: e.limit?.provider || mainJudge(s), limited, until, msg: String(e.message || e).slice(0, 160) };
    if (!['refusal', 'bad'].includes(e.kind)) this.down = d; // (those are about one batch: ask again next time)
    return d;
  }

  /** Another judge or backup was picked: go on at once. */
  resume() {
    this.resting.clear();
    this.pausedUntil = 0;
  }

  /** Status line after an answer: who judged, and why it was the backup. */
  answered(r, ms) {
    const fb = r.fellBack;
    // The middle one of the last five: one slow answer doesn't make it look slow.
    if (this.times.model !== r.model) this.times = Object.assign([], { model: r.model });
    this.times = Object.assign([...this.times, ms].slice(-5), { model: r.model });
    const typical = [...this.times].sort((a, b) => a - b)[Math.floor(this.times.length / 2)];
    const slow = this.times.length >= 3 && typical > SLOW_MS;
    if (!fb)
      return this.setStatus({ ok: true, warn: slow, msg: `${r.model} answers in about ${(typical / 1000).toFixed(1)} s${slow ? ': slow, a lighter model or lower effort helps (Settings › AI Judge)' : ''}` });
    const from = JUDGE_NAMES[fb.from] || 'The main judge';
    const until = fb.until ? ` until about ${new Date(fb.until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';
    if (fb.limited) this.lastLimit = { provider: fb.from, until: fb.until };
    this.setStatus({
      ok: true,
      warn: true,
      msg: `${fb.limited ? `${from} is at its usage limit${until}` : `${from} didn't answer`}: backup model ${r.model} · ${ms} ms`,
      limit: fb.limited ? { provider: fb.from, until: fb.until, to: fb.to, model: r.model, mode: 'switched' } : null,
    });
  }

  async judgeBatch(chunk, filters, s, intelMap) {
    const needJudge = chunk.filter((j) => j.missing.length > 0);
    let batchRes = null;
    let model = judgeId(s);

    if (needJudge.length) {
      if (Date.now() < this.pausedUntil) throw new JudgeError('judge paused after a rate limit', 'rate');
      const today = await db.today();
      if (s.dailyTokenBudget > 0 && (today.tokensIn || 0) >= s.dailyTokenBudget)
        throw new JudgeError('daily token budget reached (raise it or set 0 in settings)', 'budget');

      const fMap = new Map();
      for (const j of needJudge) for (const f of j.missing) fMap.set(f.id, f);
      const unionFilters = [...fMap.values()];
      const prepared = needJudge.map((j) => ({
        post: j.p,
        text: describePost(j.p, s.context, intelMap.get(normHandle(j.p.author?.handle))),
        missing: j.missing,
      }));

      const t0 = Date.now();
      batchRes = await this.ask(s, prepared, unionFilters);
      const ms = Date.now() - t0;
      model = batchRes.model || model;

      const now = Date.now();
      const scoreRows = [];
      for (const j of needJudge) {
        const got = batchRes.scoresByPost[j.p.id] || {};
        for (const f of j.missing) {
          if (typeof got[f.id] === 'number') {
            j.scores[f.id] = got[f.id];
            scoreRows.push({ k: `${j.p.id}|${f.qhash}`, p: got[f.id], at: now });
          }
        }
      }
      if (scoreRows.length) db.putScores(scoreRows).catch(() => {});
      db.bump({ calls: 1, tokensIn: batchRes.usage.input, tokensOut: batchRes.usage.output, cost: costOf(batchRes.by, batchRes), ms });
      this.answered(batchRes, ms);
    }

    const out = {};
    for (const job of chunk) {
      let ai = job.ai;
      let aiLabel = '';
      if (job.needPangram) {
        try {
          const r = await pangram(s, job.p.text);
          ai = r.p;
          aiLabel = r.label;
          db.putScores([{ k: `${job.p.id}|${PANGRAM_KEY}`, p: r.p, at: Date.now() }]).catch(() => {});
          db.bump({ pangramCalls: 1 });
        } catch (e) {
          db.bump({ errors: 1 });
          if (!job.missing.length) throw e;
        }
      }
      const v = decide(job.scores, filters, s, { ai, aiLabel });
      out[job.p.id] = { ...v, scores: job.scores, reason: '', model, src: 'judge' };
    }
    return out;
  }

  run(job, filters, s, prio, idx, intel) {
    const key = `${job.p.id}|${job.missing.map((f) => f.qhash).join(',')}|${job.needPangram ? 'pg' : ''}`;
    const existing = this.inflight.get(key);
    if (existing) return existing;
    const pr = this.queue
      .run(prio, idx, () => this.judgeOne(job, filters, s, intel), callsAtOnce(s))
      .finally(() => this.inflight.delete(key));
    this.inflight.set(key, pr);
    return pr;
  }

  async judgeOne(job, filters, s, intel) {
    const { p } = job;
    const scores = { ...job.scores };
    let ai = job.ai;
    let aiLabel = '';
    let reason = '';
    let model = judgeId(s);

    if (job.missing.length) {
      if (Date.now() < this.pausedUntil) throw new JudgeError('judge paused after a rate limit', 'rate');
      const today = await db.today();
      if (s.dailyTokenBudget > 0 && (today.tokensIn || 0) >= s.dailyTokenBudget)
        throw new JudgeError('daily token budget reached (raise it in settings)', 'budget');

      const text = describePost(p, s.context, intel);
      const t0 = Date.now();
      const res = await this.ask(s, [{ post: p, text }], job.missing);
      const ms = Date.now() - t0;
      const got = res.scoresByPost[p.id] || {};
      Object.assign(scores, got);
      reason = res.reason || '';
      model = res.model || model;
      const now = Date.now();
      db.putScores(
        job.missing
          .filter((f) => typeof got[f.id] === 'number')
          .map((f) => ({ k: `${p.id}|${f.qhash}`, p: got[f.id], at: now })),
      ).catch(() => {});
      db.bump({ calls: 1, tokensIn: res.usage.input, tokensOut: res.usage.output, cost: costOf(res.by, res), ms });
      this.answered(res, ms);
    }

    if (job.needPangram) {
      try {
        const r = await pangram(s, p.text);
        ai = r.p;
        aiLabel = r.label;
        db.putScores([{ k: `${p.id}|${PANGRAM_KEY}`, p: r.p, at: Date.now() }]).catch(() => {});
        db.bump({ pangramCalls: 1 });
      } catch (e) {
        db.bump({ errors: 1 });
        if (!job.missing.length) throw e;
      }
    }

    const v = decide(scores, filters, s, { ai, aiLabel });
    return { ...v, scores, reason, model, src: 'judge' };
  }

  errorVerdict(err) {
    const e = err instanceof JudgeError ? err : new JudgeError(String((err && err.message) || err), 'bad');
    if (e.kind === 'rate') this.pausedUntil = Math.max(this.pausedUntil, Date.now() + (e.retryAfterMs || 30000));
    if (e.kind !== 'refusal') {
      db.bump({ errors: 1 });
      const hint = e.kind === 'auth' ? e.message : `Judge error: ${e.message}`;
      if (e.limit) this.lastLimit = { provider: e.limit.provider, until: e.limit.until };
      this.setStatus({ ok: false, msg: hint.slice(0, 240), kind: e.kind, limit: e.limit || null });
    }
    return { action: 'show', reasons: [{ kind: 'error', label: e.message.slice(0, 160) }], src: 'error', error: e.kind };
  }

  /** Write posts and verdicts into the personal archive, and count them for today's stats. */
  archive(posts, verdicts, op, s) {
    if (!s.archive?.enabled) return;
    const now = Date.now();
    const day = dayKey(now);
    for (const p of posts) {
      const v = verdicts[p.id];
      db.updatePost(p.id, (rec) => {
        const r = rec || { ...archiveFields(p), seenAt: now, seenCount: 0, op };
        if (!rec || r.lastSeenDay !== day) {
          r.lastSeenDay = day;
          r.seenCount = (r.seenCount || 0) + 1;
          db.bump({ seen: 1 });
        }
        r.lastSeenAt = now;
        if (v) {
          const prev = r.verdict?.action;
          r.verdict = { action: v.action, reasons: (v.reasons || []).slice(0, 8), src: v.src || null };
          if (v.scores) r.scores = { ...(r.scores || {}), ...v.scores };
          if (v.reason) r.reason = v.reason;
          if (v.model) r.model = v.model;
          r.judgedAt = now;
          if (v.action !== 'show' && (prev !== v.action || r.filteredDay !== day)) {
            r.filteredDay = day;
            db.bump({ [v.action === 'hide' ? 'hidden' : v.action === 'collapse' ? 'collapsed' : 'labelled']: 1, [v.src === 'rule' ? 'byRule' : 'byJudge']: 1 });
          }
        }
        return r;
      });
    }
  }

  // ---------- account intel ----------

  askIntel(port, posts, intel, s) {
    const now = Date.now();
    const want = [];
    for (const p of posts) {
      const h = normHandle(p.author?.handle);
      if (!h || p.author?.youFollow) continue;
      const known = intel.get(h);
      if (known && now - (known.fetchedAt || 0) < INTEL_TTL) continue;
      const asked = this.intelAsked.get(h);
      if (asked && now - asked < 3600e3) continue;
      this.intelAsked.set(h, now);
      want.push(p.author.handle);
      if (want.length >= 25) break;
    }
    if (want.length) {
      try {
        port.postMessage({ t: 'lookup', handles: want, perMinute: s.intel?.perMinute || 20 });
      } catch {}
    }
  }

  /** A tab looked up an account: store it, and re-check that author's recent posts against the country rules. */
  async onIntel(data) {
    if (!data || typeof data.handle !== 'string') return;
    const handle = normHandle(data.handle);
    if (!/^[a-z0-9_]{1,15}$/.test(handle)) return;
    const fromXposed = data.source === 'xposed';
    let rec;
    if (fromXposed) {
      if ((await getSettings()).intel?.useXposed === false) return;
      // X-Posed only tells us the country (or region) it shows: keep anything our own lookups knew.
      // And whether its own filters hide this account.
      const prev = await db.getAccount(handle).catch(() => null);
      const country = (typeof data.country === 'string' ? data.country.trim().slice(0, 60) : '') || prev?.country || '';
      const hid = data.hidden === true ? Date.now() : data.hidden === false ? 0 : prev?.xposedHid || 0;
      if (!country && !hid && !prev?.xposedHid) return;
      const sameHid = !!hid === !!prev?.xposedHid;
      if (prev && (prev.country || '') === country && sameHid && Date.now() - (prev.seenAt || prev.fetchedAt || 0) < 864e5) return;
      rec = { ...(prev && !prev.error ? prev : {}), handle, country: country || null, xposedHid: hid, source: prev?.source === 'lookup' ? 'lookup' : 'xposed', seenAt: Date.now(), fetchedAt: prev?.fetchedAt || Date.now() };
      delete rec.error;
    } else {
      rec = {
        handle,
        country: typeof data.country === 'string' ? data.country.slice(0, 60) : null,
        accurate: data.accurate !== false,
        device: typeof data.device === 'string' ? data.device.slice(0, 60) : null,
        usernameChanges: Number.isFinite(data.usernameChanges) ? data.usernameChanges : null,
        error: data.error ? String(data.error).slice(0, 60) : null,
        source: 'lookup',
        fetchedAt: Date.now(),
        xposedHid: (await db.getAccount(handle).catch(() => null))?.xposedHid || 0,
      };
    }
    await db.putAccount(rec);
    if (rec.error) return;
    const s = await getSettings();
    for (const { post, port } of this.recent.values()) {
      if (normHandle(post.author?.handle) !== handle) continue;
      const v = applyRules(post, s, rec);
      // (posts of an account X-Posed just hid are hidden on the page already: that rule is for its next ones)
      if (v && v.action !== 'show' && v.reasons[0]?.rule !== 'xposed') {
        this.ruleLate.set(post.id, v);
        if (this.ruleLate.size > 2000) this.ruleLate.delete(this.ruleLate.keys().next().value);
        try {
          port.postMessage({ t: 'verdicts', rid: null, verdicts: presentVerdicts({ [post.id]: v }, s), done: false });
        } catch {}
        this.archive([post], { [post.id]: v }, null, s);
      }
    }
  }
}
