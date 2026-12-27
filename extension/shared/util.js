// Small helpers shared by the service worker and the settings page.

/** FNV-1a 32-bit hash, base36. Used to key cached scores by question text. */
export function hash(str) {
  let h = 0x811c9dc5;
  const s = String(str);
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(36);
}

export const clamp01 = (x) => (Number.isFinite(x) ? Math.min(1, Math.max(0, x)) : null);

/** Local calendar day, e.g. "2026-12-16". */
export function dayKey(t = Date.now()) {
  const d = new Date(t);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

export function compactNum(n) {
  if (n == null || !Number.isFinite(n)) return '?';
  if (n >= 1e6) return (n / 1e6).toFixed(n >= 1e7 ? 0 : 1).replace(/\.0$/, '') + 'M';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1).replace(/\.0$/, '') + 'K';
  return String(n);
}

export const wordCount = (s) => (String(s || '').match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) || []).length;

/** Lowercase handle without "@". */
export const normHandle = (h) => String(h || '').trim().replace(/^@/, '').toLowerCase();

/** Parse a user list (newline/comma separated) into normalised entries. */
export function parseList(text) {
  return String(text || '')
    .split(/[\n,]+/)
    .map((x) => x.trim())
    .filter(Boolean);
}

/**
 * Approximate token count, close to GPT-style BPE tokenizers (cl100k / o200k) without shipping their
 * multi-megabyte vocabularies. Splits text the way those tokenizers pre-split it (words with their leading
 * space, numbers in runs of up to 3 digits, punctuation, whitespace), then estimates each piece:
 * common short English words are one token, longer words about one per 4 to 5 letters, non-Latin
 * scripts and emoji cost more. Typically within about 10% of the real count for English posts.
 */
export function estimateTokens(text) {
  const s = String(text || '');
  if (!s) return 0;
  let n = 0;
  const re = /'(?:[sdmt]|ll|ve|re)\b| ?\p{L}+| ?\p{N}{1,3}| ?[^\s\p{L}\p{N}]+|\s+/giu;
  for (const m of s.matchAll(re)) {
    const piece = m[0];
    if (/^\s+$/.test(piece)) {
      n += (piece.match(/\n/g) || []).length ? 1 : piece.length > 1 ? 1 : 0;
      continue;
    }
    const core = piece.replace(/^ /, '');
    if (/^'/.test(core)) n += 1;
    else if (/^\p{L}+$/u.test(core)) {
      if (/[\u3040-\u30ff\u3400-\u9fff\uf900-\ufaff\uac00-\ud7af]/.test(core)) n += Math.ceil(core.length * 1.1);
      else if (/^[A-Za-z]+$/.test(core)) n += core.length <= 7 ? 1 : Math.ceil(core.length / 4.5);
      else n += Math.ceil(core.length / 2.6);
    } else if (/^\p{N}+$/u.test(core)) n += 1;
    else {
      let p = 0;
      for (const ch of core) {
        const cp = ch.codePointAt(0);
        p += cp > 0xffff ? 2 : cp > 0x7f ? 1 : 0.55;
      }
      n += Math.max(1, Math.round(p));
    }
  }
  return Math.max(1, Math.round(n));
}
