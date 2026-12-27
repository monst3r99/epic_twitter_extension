// Deterministic rules. They run before the AI judge: anything they settle costs nothing
// and can't be a model mistake. Return a verdict, or null to let the judge decide.

import { normHandle } from '../shared/util.js';

const rule = (action, label, extra = {}) => ({ action, reasons: [{ kind: 'rule', label, ...extra }], src: 'rule' });
const XPOSED_DAYS = 7;
const ACTIONS = ['hide', 'blur', 'stamp', 'blur_stamp', 'collapse', 'label'];
const SKIP_LANGS = /^(und|zxx|art|q[a-z]{2})$/i;

/** Whose video a re-upload is, as a short phrase for the stamp ("re-upload of @someone's video"). */
function reuploadLabel(post) {
  const src = [...(post.media || []), ...(post.quote?.media || [])].map((m) => m && m.stolenFrom).find(Boolean);
  if (src && /^[A-Za-z0-9_]{1,30}$/.test(src) && !/^\d+$/.test(src)) return `re-upload of @${src}'s video`;
  return 're-uploaded video from another account';
}

function keywordMatcher(list) {
  const out = [];
  for (const raw of list || []) {
    const k = String(raw).trim();
    if (!k || k.startsWith('//')) continue;
    const m = /^\/(.+)\/([a-z]*)$/.exec(k);
    if (m) {
      try {
        const flags = m[2].replace(/[gy]/g, '');
        out.push({ label: k, re: new RegExp(m[1], flags.includes('i') ? flags : flags + 'i') });
      } catch {
        /* ignore bad regex */
      }
    } else {
      const esc = k.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\s+/g, '\\s+');
      out.push({ label: k, re: new RegExp(/^[\p{L}\p{N} ]+$/u.test(k) ? `(^|[^\\p{L}\\p{N}])${esc}($|[^\\p{L}\\p{N}])` : esc, 'iu') });
    }
  }
  return out;
}

let kwCacheKey = null;
let kwCache = [];
let baitCacheKey = null;
let baitCache = [];

function matchList(list, hay, which) {
  const key = JSON.stringify(list || []);
  let compiled;
  if (which === 'bait') {
    if (key !== baitCacheKey) {
      baitCacheKey = key;
      baitCache = keywordMatcher(list);
    }
    compiled = baitCache;
  } else {
    if (key !== kwCacheKey) {
      kwCacheKey = key;
      kwCache = keywordMatcher(list);
    }
    compiled = kwCache;
  }
  if (!compiled.length || !hay) return null;
  for (const k of compiled) if (k.re.test(hay)) return k.label;
  return null;
}

function keywordHit(list, post) {
  const hay = [post.text, post.quote?.text, post.card?.title, post.author?.name, ...(post.media || []).map((m) => m.alt)]
    .filter(Boolean)
    .join('\n');
  return matchList(list, hay, 'kw');
}

const inList = (list, h) => (list || []).some((x) => normHandle(x) === h);
const ageDays = (t) => (Date.now() - t) / 864e5;
const letterCount = (s) => String(s || '').replace(/https?:\/\/\S+|[@#$][\p{L}\p{N}_]+/gu, '').replace(/[^\p{L}]/gu, '').length;

/**
 * @param {object} post   from the page interceptor
 * @param {object} s      settings
 * @param {object} [intel] account intel for the author (country etc.)
 */
export function applyRules(post, s, intel) {
  const r = s.rules || {};
  const a = post.author || {};
  const h = normHandle(a.handle);
  const repH = normHandle(post.repost?.by?.handle);
  const quoteH = normHandle(post.quote?.author?.handle);
  const dropAct = ACTIONS.includes(r.action) ? r.action : 'hide';
  const act = (key) => (ACTIONS.includes(r.actions?.[key]) ? r.actions[key] : dropAct);

  if ((h && inList(r.allow, h)) || (repH && inList(r.allow, repH))) return rule('show', `@${a.handle || post.repost?.by?.handle} is on your allowlist`);
  if (h && inList(r.block, h)) return rule(act('block'), `@${a.handle} is on your blocklist`);
  if (repH && inList(r.block, repH)) return rule(act('block'), `reposted by blocked @${post.repost.by.handle}`);
  if (quoteH && inList(r.block, quoteH)) return rule(act('block'), `quotes blocked @${post.quote.author.handle}`);
  if (r.hidePromoted && post.promoted) return rule(act('promoted'), 'promoted post (ad)', { ad: true });

  // If muted words are explicitly set to override followed accounts, run before protectFollowing; otherwise respect protectFollowing.
  if (r.keywordsOnFollowed) {
    const kw = keywordHit(r.keywords, post);
    if (kw) return rule(act('keyword'), `muted keyword: ${kw}`);
  }

  if (r.protectFollowing && (a.youFollow || post.repost?.by?.youFollow)) {
    return rule('show', `you follow @${a.youFollow ? a.handle : post.repost.by.handle}`);
  }

  if (!r.keywordsOnFollowed) {
    const kw = keywordHit(r.keywords, post);
    if (kw) return rule(act('keyword'), `muted keyword: ${kw}`);
  }

  if (r.hideAffiliates && a.affiliate) {
    const org = String(a.affiliate).trim();
    const only = (r.affiliateOrgs || []).map((x) => String(x).trim().replace(/^@/, '').toLowerCase()).filter(Boolean);
    if (!only.length || only.includes(org.replace(/^@/, '').toLowerCase())) return rule(act('affiliate'), `affiliated with ${org}`);
  }
  if (r.hideOrgAccounts && String(a.verifiedType || '').toLowerCase() === 'business') return rule(act('org'), 'organization account (gold check)');

  if (r.hideSensitive && (post.sensitive || post.quote?.sensitive)) return rule(act('sensitive'), 'X marks this media as sensitive');

  if (r.hideStolenVideos && post.stolenMedia && a.blue && !a.verifiedType && !a.affiliate && !a.youFollow)
    return rule(act('stolen'), reuploadLabel(post), { rule: 'stolen' });
  if (r.hideReposts && post.repost) return rule(act('repost'), 'repost');
  if (r.hideVideos && (post.media || []).some((m) => m.type === 'video' || m.type === 'gif')) return rule(act('video'), 'video post');
  if (r.hideSocialInjected && post.socialContext) return rule(act('social'), `suggested (${post.socialContext})`);

  if (r.hideBaitPhrases) {
    const bp = matchList(r.baitPhrases, post.text, 'bait');
    if (bp) return rule(act('bait'), `bait phrase: "${bp}"`);
  }

  if (r.hideRatio && post.counts) {
    const replies = Number(post.counts.replies) || 0;
    const likes = Number(post.counts.likes) || 0;
    const minRep = Math.max(1, Number(r.ratioMinReplies) || 50);
    const factor = Math.max(0.1, Number(r.ratioFactor) || 2);
    if (replies >= minRep && replies > factor * likes) {
      return rule(act('ratio'), `ratioed (${replies} replies vs ${likes} likes)`);
    }
  }

  if (r.allowedLangs && String(r.allowedLangs).trim() && post.lang && !SKIP_LANGS.test(post.lang) && letterCount(post.text) >= 15) {
    const allowed = new Set(String(r.allowedLangs).toLowerCase().split(/[\s,]+/).filter(Boolean));
    if (allowed.size && !allowed.has(String(post.lang).toLowerCase())) {
      return rule(act('lang'), `language: ${post.lang}`);
    }
  }

  if (r.minAccountAgeDays > 0 && a.createdAt && ageDays(a.createdAt) < r.minAccountAgeDays)
    return rule(act('young'), `account younger than ${r.minAccountAgeDays} days`);
  if (r.minFollowers > 0 && a.followers != null && a.followers < r.minFollowers)
    return rule(act('followers'), `fewer than ${r.minFollowers} followers`);
  if (r.blueReplyFarm && post.ctx === 'reply' && a.blue && !a.verifiedType && (a.followers ?? 0) < (r.blueReplyMaxFollowers || 0))
    return rule(act('blueReply'), `paid-check reply from a small account (< ${r.blueReplyMaxFollowers} followers)`);

  if (intel && r.hideXposed !== false && s.intel?.useXposed !== false && Date.now() - (intel.xposedHid || 0) < XPOSED_DAYS * 864e5)
    return rule('hide', `X-Posed hides @${a.handle}${intel.country ? ` (${intel.country})` : ''}`, { rule: 'xposed' });

  if (intel && !intel.error) {
    const country = String(intel.country || '').toLowerCase();
    if (country && (r.countries || []).some((c) => String(c).trim().toLowerCase() === country))
      return rule(act('country'), `account based in ${intel.country}`);
    if (r.hideVpnFlagged && intel.accurate === false) return rule(act('vpn'), 'X flags this account location as possibly inaccurate (VPN/proxy)');
    if (r.maxUsernameChanges > 0 && Number.isFinite(intel.usernameChanges) && intel.usernameChanges >= r.maxUsernameChanges)
      return rule(act('renames'), `changed username ${intel.usernameChanges} times`);
  }
  return null;
}

/** Read stored account data (country etc.) while judging: from X-Posed, our own lookups, or for the country rules. */
export const needsIntel = (s) =>
  !!(s.intel && (s.intel.enabled || s.intel.useXposed !== false)) ||
  !!((s.rules?.countries || []).length || s.rules?.hideVpnFlagged || (s.rules?.maxUsernameChanges || 0) > 0);

/** Send lookups to X ourselves: only when you turned that on. X-Posed's data never needs a request. */
export const wantsLookups = (s) => !!(s.intel && s.intel.enabled);
