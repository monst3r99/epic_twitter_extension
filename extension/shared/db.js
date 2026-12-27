// IndexedDB storage, shared by the service worker and the settings page
// (both live on the extension's origin, so they see the same database).
//
//  posts     every post the judge saw: text, author, verdict, scores, your labels  (the personal archive)
//  scores    probability cache: "<tweetId>|<question hash>" -> p
//  accounts  account intel (country, device, username changes) by lowercase handle
//  days      per-day counters: seen, filtered, tokens, cost

import { dayKey } from './util.js';

const DB_NAME = 'feed-firewall';
const DB_VERSION = 1;
let dbp = null;

export function openDb() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('posts')) {
        const st = db.createObjectStore('posts', { keyPath: 'id' });
        st.createIndex('seenAt', 'seenAt');
      }
      if (!db.objectStoreNames.contains('scores')) db.createObjectStore('scores', { keyPath: 'k' });
      if (!db.objectStoreNames.contains('accounts')) db.createObjectStore('accounts', { keyPath: 'handle' });
      if (!db.objectStoreNames.contains('days')) db.createObjectStore('days', { keyPath: 'day' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => {
        db.close();
        dbp = null;
      };
      resolve(db);
    };
    req.onerror = () => {
      dbp = null;
      reject(req.error);
    };
  });
  return dbp;
}

const txDone = (tx) =>
  new Promise((res, rej) => {
    tx.oncomplete = () => res();
    tx.onerror = () => rej(tx.error);
    tx.onabort = () => rej(tx.error);
  });
const reqP = (r) =>
  new Promise((res, rej) => {
    r.onsuccess = () => res(r.result);
    r.onerror = () => rej(r.error);
  });

// ---------- score cache ----------

export async function getScores(keys) {
  const out = new Map();
  if (!keys.length) return out;
  const db = await openDb();
  const st = db.transaction('scores').objectStore('scores');
  await Promise.all(
    keys.map((k) =>
      reqP(st.get(k)).then((v) => {
        if (v && typeof v.p === 'number') out.set(k, v.p);
      }),
    ),
  );
  return out;
}

export async function putScores(rows) {
  if (!rows.length) return;
  const db = await openDb();
  const tx = db.transaction('scores', 'readwrite');
  const st = tx.objectStore('scores');
  for (const r of rows) st.put(r);
  await txDone(tx);
}

// ---------- accounts ----------

export async function getAccounts(handles) {
  const out = new Map();
  const list = [...new Set(handles.filter(Boolean))];
  if (!list.length) return out;
  const db = await openDb();
  const st = db.transaction('accounts').objectStore('accounts');
  await Promise.all(list.map((h) => reqP(st.get(h)).then((v) => v && out.set(h, v))));
  return out;
}

/** How many accounts we know a country for, optionally only from one source ('xposed' | 'lookup'). */
export async function countAccounts(source = null) {
  const db = await openDb();
  const all = await reqP(db.transaction('accounts').objectStore('accounts').getAll());
  return all.filter((r) => r && r.country && (!source || (r.source || 'lookup') === source)).length;
}

export async function getAccount(handle) {
  const db = await openDb();
  return reqP(db.transaction('accounts').objectStore('accounts').get(handle));
}

export async function putAccount(rec) {
  const db = await openDb();
  const tx = db.transaction('accounts', 'readwrite');
  tx.objectStore('accounts').put(rec);
  await txDone(tx);
}

// ---------- posts (write-behind so a busy feed doesn't open hundreds of transactions) ----------

const postQ = new Map();
let postTimer = 0;

/** Queue an update; fn(existingRecordOrNull) returns the new record. */
export function updatePost(id, fn) {
  const list = postQ.get(id);
  if (list) list.push(fn);
  else postQ.set(id, [fn]);
  if (!postTimer) postTimer = setTimeout(() => flushPosts().catch((e) => console.warn('[firewall] archive write failed', e)), 700);
}

export async function flushPosts() {
  postTimer = 0;
  if (!postQ.size) return;
  const batch = [...postQ];
  postQ.clear();
  const db = await openDb();
  const tx = db.transaction('posts', 'readwrite');
  const st = tx.objectStore('posts');
  for (const [id, fns] of batch) {
    const r = st.get(id);
    r.onsuccess = () => {
      let rec = r.result || null;
      for (const fn of fns) {
        try {
          rec = fn(rec) || rec;
        } catch (e) {
          console.warn('[firewall] archive update failed', e);
        }
      }
      if (rec) st.put(rec);
    };
  }
  await txDone(tx);
}

export async function getPost(id) {
  const db = await openDb();
  return reqP(db.transaction('posts').objectStore('posts').get(id));
}

/** Newest first. filter(rec) -> boolean. */
export async function recentPosts({ limit = 100, offset = 0, filter = null } = {}) {
  await flushPosts();
  const db = await openDb();
  const idx = db.transaction('posts').objectStore('posts').index('seenAt');
  const out = [];
  let skipped = 0;
  await new Promise((resolve, reject) => {
    const cur = idx.openCursor(null, 'prev');
    cur.onerror = () => reject(cur.error);
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c || out.length >= limit) return resolve();
      const rec = c.value;
      if (!filter || filter(rec)) {
        if (skipped < offset) skipped++;
        else out.push(rec);
      }
      c.continue();
    };
  });
  return out;
}

export async function allPosts() {
  await flushPosts();
  const db = await openDb();
  return reqP(db.transaction('posts').objectStore('posts').getAll());
}

/** Blocked/filtered posts that the user never unblocked or clicked upon. */
export async function untouchedBlockedPosts() {
  const all = await allPosts();
  return all.filter((r) => {
    const act = r?.verdict?.action || 'show';
    if (act === 'show') return false;
    if (r.unblocked || r.clicked || r.label === 'fp') return false;
    return true;
  });
}

export async function allScoresForIds(ids) {
  const idSet = new Set(ids.map(String));
  if (!idSet.size) return [];
  const db = await openDb();
  const all = await reqP(db.transaction('scores').objectStore('scores').getAll());
  return all.filter((row) => row && typeof row.k === 'string' && idSet.has(row.k.split('|')[0]));
}

export async function putPostsRaw(rows) {
  if (!Array.isArray(rows) || !rows.length) return 0;
  await flushPosts();
  const db = await openDb();
  const tx = db.transaction('posts', 'readwrite');
  const st = tx.objectStore('posts');
  let n = 0;
  for (const r of rows) {
    if (!r || typeof r.id !== 'string' || !/^\d{1,25}$/.test(r.id)) continue;
    st.put(r);
    n++;
  }
  await txDone(tx);
  return n;
}

export async function countPosts() {
  const db = await openDb();
  return reqP(db.transaction('posts').objectStore('posts').count());
}

export async function setLabel(id, label) {
  updatePost(id, (rec) => (rec ? { ...rec, label: label || null, labeledAt: Date.now() } : rec));
  await flushPosts();
}

export async function clearArchive() {
  const db = await openDb();
  const tx = db.transaction(['posts', 'scores', 'days'], 'readwrite');
  tx.objectStore('posts').clear();
  tx.objectStore('scores').clear();
  tx.objectStore('days').clear();
  await txDone(tx);
}

/** Drop unlabeled posts and cached scores older than `days`. */
export async function prune(days) {
  const cutoff = Date.now() - days * 864e5;
  const db = await openDb();
  const tx = db.transaction(['posts', 'scores'], 'readwrite');
  const posts = tx.objectStore('posts');
  const range = IDBKeyRange.upperBound(cutoff);
  posts.index('seenAt').openCursor(range).onsuccess = (e) => {
    const c = e.target.result;
    if (!c) return;
    if (!c.value.label) c.delete();
    c.continue();
  };
  tx.objectStore('scores').openCursor().onsuccess = (e) => {
    const c = e.target.result;
    if (!c) return;
    if ((c.value.at || 0) < cutoff) c.delete();
    c.continue();
  };
  await txDone(tx);
}

// ---------- daily counters ----------

const dayQ = {};
let dayTimer = 0;

export function bump(delta, t = Date.now()) {
  const day = dayKey(t);
  const d = dayQ[day] || (dayQ[day] = {});
  for (const [k, v] of Object.entries(delta)) if (Number.isFinite(v)) d[k] = (d[k] || 0) + v;
  if (!dayTimer) dayTimer = setTimeout(() => flushDays().catch(() => {}), 1000);
}

export async function flushDays() {
  dayTimer = 0;
  const entries = Object.entries(dayQ);
  if (!entries.length) return;
  for (const [k] of entries) delete dayQ[k];
  const db = await openDb();
  const tx = db.transaction('days', 'readwrite');
  const st = tx.objectStore('days');
  for (const [day, delta] of entries) {
    const r = st.get(day);
    r.onsuccess = () => {
      const rec = r.result || { day };
      for (const [k, v] of Object.entries(delta)) rec[k] = (rec[k] || 0) + v;
      st.put(rec);
    };
  }
  await txDone(tx);
}

/** Last n days (oldest first), including counts not yet flushed. */
export async function getDays(n = 14) {
  const db = await openDb();
  const st = db.transaction('days').objectStore('days');
  const keys = [];
  for (let i = n - 1; i >= 0; i--) keys.push(dayKey(Date.now() - i * 864e5));
  const recs = await Promise.all(keys.map((day) => reqP(st.get(day))));
  return keys.map((day, idx) => {
    const rec = { ...(recs[idx] || { day }) };
    const pending = dayQ[day] || {};
    for (const [k, v] of Object.entries(pending)) rec[k] = (rec[k] || 0) + v;
    return rec;
  });
}

export async function today() {
  const [d] = await getDays(1);
  return d;
}
