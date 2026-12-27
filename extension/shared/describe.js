// Builds the plain-text description of a post that the judge sees ("state" for Jev,
// the user message for chat models). Keep it compact: you pay per input token.

import { compactNum } from './util.js';

const MAX_TEXT = 2000;
const oneLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();

function mediaLine(media) {
  if (!Array.isArray(media) || !media.length) return '';
  const counts = {};
  const alts = [];
  let secs = 0;
  let stolen = false;
  for (const m of media) {
    const t = m.type === 'photo' ? 'image' : m.type || 'media';
    counts[t] = (counts[t] || 0) + 1;
    if (m.secs) secs = Math.max(secs, m.secs);
    if (m.alt) alts.push(oneLine(m.alt).slice(0, 200));
    if (m.stolenFrom) stolen = true;
  }
  const parts = Object.entries(counts).map(([t, n]) => `${n} ${t}${n > 1 ? 's' : ''}`);
  let line = parts.join(', ');
  if (secs) line += ` (longest ${Math.floor(secs / 60)}:${String(secs % 60).padStart(2, '0')})`;
  if (stolen) line += ' [re-uploaded from another account]';
  if (alts.length) line += `; alt text: "${alts.join('" / "')}"`;
  return line;
}

function joined(ts) {
  if (!ts) return '';
  const d = new Date(ts);
  if (Number.isNaN(d.getTime())) return '';
  return `joined ${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

/**
 * @param {object} p        post from the page interceptor
 * @param {object} ctx      settings.context
 * @param {object} [intel]  account intel (country etc.) if known
 * @param {string[]} [imageKeys] placeholders for attached images (Jev assets)
 */
export function describePost(p, ctx = {}, intel = null, imageKeys = []) {
  const lines = [];
  const a = p.author || {};
  const named = ctx.includeHandle !== false;
  const at = (h) => (named && h ? `@${h}` : 'another account');
  const who = !named ? 'an account' : a.name ? `${oneLine(a.name)} (@${a.handle})` : `@${a.handle || 'unknown'}`;
  const meta = [];
  if (ctx.includeChecks !== false) {
    // Which check mark, by colour: it says different things (paid / organization / government).
    const vt = String(a.verifiedType || '').toLowerCase();
    if (vt === 'business') meta.push('gold check (verified organization)');
    else if (vt === 'government') meta.push('grey check (government or official account)');
    else if (vt) meta.push(`${vt} check`);
    else if (a.blue) meta.push('blue check (paid)');
  }
  if (ctx.includeAccountMeta !== false) {
    if (a.followers != null) meta.push(`${compactNum(a.followers)} followers`);
    const j = joined(a.createdAt);
    if (j) meta.push(j);
    if (a.youFollow) meta.push('the reader follows them');
    if (a.parody) meta.push('labelled parody/commentary');
    if (a.affiliate) meta.push(`affiliated with ${oneLine(a.affiliate)}`);
    if (intel && !intel.error && intel.usernameChanges) meta.push(`changed username ${intel.usernameChanges} times`);
  }
  if (ctx.includeCountry !== false && intel && !intel.error && intel.country) {
    meta.push(`based in ${oneLine(intel.country).slice(0, 60)}${intel.accurate === false ? ' (location flagged as possibly inaccurate)' : ''}`);
  }
  lines.push(`Author: ${who}${meta.length ? ' · ' + meta.join(' · ') : ''}`);
  if (ctx.includeBio !== false && a.bio) lines.push(`Author bio: ${oneLine(a.bio).slice(0, 200)}`);

  // What kind of post it is. "Original" is said out loud so a judge working from metadata alone knows it.
  const isReply = p.ctx === 'reply' || p.isReply;
  if (ctx.includeType !== false) {
    if (p.repost && p.repost.by) lines.push(`Shown because ${at(p.repost.by.handle)} reposted it.`);
    if (isReply) lines.push(`This is a reply${p.replyTo ? ` to ${at(p.replyTo)}` : ''}.`);
    if (p.quote && ctx.includeQuote === false) lines.push('This post quotes another post.');
    if (!isReply && !p.quote && !(p.repost && p.repost.by)) lines.push('This is an original post (not a reply, quote or repost).');
  }
  if (p.promoted) lines.push('This is a paid promoted post (an ad).');

  if (ctx.includeText !== false) {
    const text = String(p.text || '').trim();
    lines.push(`Post: ${text ? text.slice(0, MAX_TEXT) : '(no text)'}`);
  } else {
    lines.push('Post: (the text is not shared; judge from the details given)');
  }
  if (ctx.includeMedia !== false) {
    const ml = mediaLine(p.media);
    if (ml) lines.push(`Attached: ${ml}${p.sensitive ? ' [X marks this media as sensitive]' : ''}`);
    if (imageKeys.length) lines.push(`Images: ${imageKeys.join(' ')}`);
  }
  if (ctx.includeCard !== false && p.card && (p.card.title || p.card.domain)) {
    lines.push(`Link preview: ${[p.card.title && `"${oneLine(p.card.title)}"`, p.card.domain && `(${p.card.domain})`].filter(Boolean).join(' ')}`);
  }
  if (p.quote && ctx.includeQuote !== false) {
    const qa = p.quote.author ? at(p.quote.author.handle) : 'someone';
    lines.push(`Quoting ${qa}: ${ctx.includeText === false ? '(text not shared)' : oneLine(p.quote.text).slice(0, 600) || '(no text)'}`);
    const qm = ctx.includeMedia !== false ? mediaLine(p.quote.media) : '';
    if (qm) lines.push(`Quoted post attachments: ${qm}`);
  }
  if (ctx.includeCounts && p.counts) {
    const c = p.counts;
    const k = ctx.counts || {};
    const bits = [];
    for (const [key, word] of [
      ['views', 'views'],
      ['likes', 'likes'],
      ['reposts', 'reposts'],
      ['quotes', 'quotes'],
      ['replies', 'replies'],
      ['bookmarks', 'bookmarks'],
    ]) {
      if (c[key] != null && k[key] !== false) bits.push(`${compactNum(c[key])} ${word}`);
    }
    if (bits.length) lines.push(`Engagement: ${bits.join(', ')}`);
  }
  return lines.join('\n');
}
