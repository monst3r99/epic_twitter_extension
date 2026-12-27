// Pictures for the judge: one small download per picture, shrunk on this computer, remembered.
// Download format: WebP by default (X's image server makes it; about a third smaller than JPEG at the
// same size). Sent format: JPEG by default (every judge takes it); WebP is smaller, PNG is lossless.
// Judges bill pictures by their pixel size, not their bytes, so the format changes upload size, not tokens.
//
// Why not reuse the copy X already downloaded? X's image server answers "Vary: Origin", and the
// browser keeps the extension's downloads apart from x.com's, so that copy can't be read from here.
// The cheapest honest route is one small version per picture (about 15-60 KB), shrunk locally to
// the size the judge gets, and kept in memory so reposts and re-judging never fetch it again.

import { textOnly } from '../shared/settings.js';

const SOURCES = ['360x360', 'small', 'medium'];
const FETCH_FORMATS = ['webp', 'jpg', 'png'];
const OUT_FORMATS = ['jpeg', 'webp', 'png'];
const MAX_KEEP = 160; // shrunk pictures kept in memory (each ~10-40 KB as text)
const kept = new Map(); // key -> Promise<thumb|null>
export const pictureStats = { downloads: 0, downloadedBytes: 0, reused: 0, sentBytes: 0 };

/** Picture settings with defaults filled in. */
export function imageOpts(s) {
  const c = s?.context || {};
  return {
    on: !!c.images && !textOnly(s),
    frames: c.frames !== false,
    perPost: Math.max(1, Math.min(4, Number(c.imgPerPost) || 2)),
    side: Math.max(128, Math.min(1536, Number(c.imgSide) || 512)),
    quality: Math.max(30, Math.min(95, Number(c.imgQuality) || 70)),
    source: SOURCES.includes(c.imgSource) ? c.imgSource : 'small',
    via: c.imgVia === 'link' ? 'link' : 'local',
    fetchFmt: FETCH_FORMATS.includes(c.imgFetchFormat) ? c.imgFetchFormat : 'webp',
    outFmt: OUT_FORMATS.includes(c.imgFormat) ? c.imgFormat : 'jpeg',
    quote: c.includeQuote !== false,
  };
}

/** The pictures to show the judge for a post: its own photos (and video preview frames), then the quoted post's. */
export function pictureUrls(post, o) {
  const out = [];
  const add = (list) => {
    for (const m of list || []) {
      if (out.length >= o.perPost) return;
      if (!m || !m.url || !/^https:\/\/pbs\.twimg\.com\//.test(m.url)) continue;
      if (m.type !== 'photo' && !o.frames) continue; // video / GIF: X's preview still (its first frame or chosen cover)
      const u = new URL(m.url);
      u.searchParams.set('format', o.fetchFmt);
      u.searchParams.set('name', o.source);
      out.push({ url: u.href, plain: m.url, kind: m.type === 'photo' ? 'image' : 'video frame' });
    }
  };
  add(post?.media);
  if (o.quote) add(post?.quote?.media);
  return out;
}

function toBase64(buf) {
  const bytes = new Uint8Array(buf);
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function download(url, plain) {
  const get = async (u) => {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 8000);
    try {
      const r = await fetch(u, { signal: ctl.signal, credentials: 'omit', cache: 'force-cache' });
      return r.ok ? await r.blob() : null;
    } finally {
      clearTimeout(t);
    }
  };
  // Some video stills don't offer every size: fall back to the plain address.
  const blob = (await get(url).catch(() => null)) || (plain && plain !== url ? await get(plain).catch(() => null) : null);
  if (blob) {
    pictureStats.downloads++;
    pictureStats.downloadedBytes += blob.size;
  }
  return blob;
}

/** Shrink to at most `side` px on the longest edge (JPEG, WebP or PNG). Falls back to the original bytes if this browser can't. */
async function shrink(blob, side, quality, fmt = 'jpeg') {
  try {
    const bmp = await createImageBitmap(blob);
    const k = Math.min(1, side / Math.max(bmp.width, bmp.height));
    const w = Math.max(1, Math.round(bmp.width * k));
    const h = Math.max(1, Math.round(bmp.height * k));
    const canvas = new OffscreenCanvas(w, h);
    const g = canvas.getContext('2d');
    if (fmt === 'jpeg') {
      g.fillStyle = '#fff'; // JPEG has no transparency
      g.fillRect(0, 0, w, h);
    }
    g.drawImage(bmp, 0, 0, w, h);
    bmp.close?.();
    const out = await canvas.convertToBlob({ type: `image/${fmt}`, quality: quality / 100 });
    return { b64: toBase64(await out.arrayBuffer()), w, h, bytes: out.size, mime: out.type || `image/${fmt}` };
  } catch {
    const mime = /^image\/(jpeg|png|webp|gif)$/.test(blob.type) ? blob.type : 'image/jpeg';
    return { b64: toBase64(await blob.arrayBuffer()), w: 0, h: 0, bytes: blob.size, mime };
  }
}

/** Shrunk pictures for a post: [{ url, kind, mime, b64, w, h, bytes }]. Never throws. */
export async function thumbsFor(post, s) {
  const o = imageOpts(s);
  if (!o.on) return [];
  const got = await Promise.all(pictureUrls(post, o).map(async (p) => {
    const key = `${p.url}|${o.side}|${o.quality}|${o.outFmt}`;
    let job = kept.get(key);
    if (job) {
      pictureStats.reused++;
      kept.delete(key); // move to the newest end
    } else {
      job = download(p.url, p.plain).then((blob) => (blob ? shrink(blob, o.side, o.quality, o.outFmt) : null));
      job.catch(() => null);
    }
    kept.set(key, job);
    while (kept.size > MAX_KEEP) kept.delete(kept.keys().next().value);
    const t = await job.catch(() => null);
    if (!t) {
      kept.delete(key);
      return null;
    }
    pictureStats.sentBytes += t.bytes;
    return { url: p.url, kind: p.kind, ...t };
  }));
  return got.filter(Boolean);
}

/** Rough input tokens for a picture (Claude-style w*h/750; unknown size counts as a 512 px square). */
export function pictureTokens(t) {
  const w = t?.w || 512;
  const h = t?.h || 512;
  return Math.max(85, Math.round((w * h) / 750));
}

/** For judges that fetch pictures themselves (link mode): just the addresses. */
export function pictureLinks(post, s) {
  const o = imageOpts(s);
  return o.on ? pictureUrls(post, o).map((p) => p.url) : [];
}

