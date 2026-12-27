// Auto-start for the local Subscription Bridge.
//
// The browser can launch a registered "native messaging host" for an extension. Feed Firewall's host
// (bridge/native-host.cmd, registered by enable-autostart.cmd or by the bridge itself the first time it
// sees the extension) starts the bridge silently. So while the extension is enabled, filtering is on and
// the Subscription Bridge judge is selected, the bridge comes up by itself when it's needed.

import { filterOn } from '../shared/settings.js';

export const NATIVE_HOST = 'com.feedfirewall.bridge';

/** The oldest bridge this version works with. */
export const BRIDGE_NEEDED = '0.10.0';
export const verLess = (a, b) => {
  const x = String(a || '0').split('.').map(Number);
  const y = String(b).split('.').map(Number);
  for (let i = 0; i < 3; i++) if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) < (y[i] || 0);
  return false;
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const trimSlash = (u) => String(u || '').replace(/\/+$/, '');

let inflight = null;
let lastFail = { at: 0, result: null };
const FAIL_COOLDOWN_MS = 20000;

export const bridgeBaseOf = (s) => trimSlash(s?.bridge?.baseUrl || 'http://localhost:4310');

/** Only a bridge on this computer can be started from here. */
export function isLocalBase(base) {
  try {
    const u = new URL(base);
    return u.protocol === 'http:' && /^(localhost|127\.0\.0\.1|\[::1\])$/.test(u.hostname);
  } catch {
    return false;
  }
}

/** Is a bridge answering at `base`? (any HTTP answer from an older bridge without /ping counts too) */
export async function pingBridge(base, timeoutMs = 1500) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const r = await fetch(`${trimSlash(base)}/ping`, { signal: ctl.signal, cache: 'no-store' });
    if (r.ok) {
      try {
        return { ok: true, ...(await r.json()) };
      } catch {
        return { ok: true };
      }
    }
    if (r.status === 404) return { ok: true, legacy: true };
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(t);
  }
}

/** Turn the browser's native-messaging errors into something a person can act on. */
export function explainNativeError(message) {
  const m = String(message || '');
  if (/not found|not registered|Specified native messaging host/i.test(m) && !/forbidden/i.test(m)) {
    return {
      code: 'not_installed',
      error: "The bridge isn't running, and auto-start is not set up yet: double-click enable-autostart.cmd in the Feed Firewall folder once (Settings shows where).",
    };
  }
  if (/forbidden/i.test(m)) {
    return {
      code: 'forbidden',
      error: "The bridge isn't running, and auto-start is set up for a different copy of the extension: double-click enable-autostart.cmd in the folder you loaded Feed Firewall from.",
    };
  }
  if (/exited|crash|failed to start/i.test(m)) {
    return { code: 'host_failed', error: `The auto-start helper failed (${m}). Check that bridge\\native-host.cmd exists, or run start-bridge.cmd to see errors.` };
  }
  if (/unavailable|not a function|nativeMessaging/i.test(m)) {
    return { code: 'unavailable', error: 'This browser does not allow the extension to start programs (native messaging is unavailable).' };
  }
  return { code: 'error', error: m || 'Unknown auto-start error' };
}

/** One request to the native host. Resolves to its reply, or { ok:false, code, error }. */
export function nativeCall(msg, timeoutMs = 20000) {
  return new Promise((resolve) => {
    const send = globalThis.chrome?.runtime?.sendNativeMessage;
    if (typeof send !== 'function') return resolve({ ok: false, ...explainNativeError('native messaging unavailable') });
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      resolve(v);
    };
    const timer = setTimeout(() => finish({ ok: false, code: 'timeout', error: 'The auto-start helper did not answer in time.' }), timeoutMs);
    try {
      chrome.runtime.sendNativeMessage(NATIVE_HOST, msg, (resp) => {
        const err = chrome.runtime.lastError;
        if (err) return finish({ ok: false, ...explainNativeError(err.message) });
        finish(resp && typeof resp === 'object' ? resp : { ok: false, code: 'error', error: 'Empty reply from the auto-start helper' });
      });
    } catch (e) {
      finish({ ok: false, ...explainNativeError(e && e.message) });
    }
  });
}

/** Can the browser start the bridge for us? Doesn't start anything. */
export async function autostartInfo(s) {
  const base = bridgeBaseOf(s);
  const r = await nativeCall({ cmd: 'ping', port: portOf(base) }, 10000);
  return { ...r, available: !!r.ok, base, extensionId: globalThis.chrome?.runtime?.id || null };
}

function portOf(base) {
  try {
    return Number(new URL(base).port) || 80;
  } catch {
    return 4310;
  }
}

/**
 * Make sure the bridge is running, starting it through the native host if needed.
 * Skipped unless the bridge judge is selected, filtering is on and auto-start is allowed (or `force`).
 * Resolves to { ok, running, started?, already?, skipped?, code?, error? }.
 */
export async function ensureBridge(s, { force = false, reason = '' } = {}) {
  if (!s || s.backend !== 'bridge') return { ok: false, skipped: 'backend' };
  if (!force && !filterOn(s)) return { ok: false, skipped: 'paused' };
  if (!force && s.bridge?.autoStart === false) return { ok: false, skipped: 'autostart-off' };
  const base = bridgeBaseOf(s);
  const up = await pingBridge(base);
  if (up) return { ok: true, running: true, already: true, bridge: up };
  if (!isLocalBase(base)) return { ok: false, code: 'remote', error: `The bridge URL (${base}) isn't on this computer, so it can't be started from here.` };
  if (!force && lastFail.result && Date.now() - lastFail.at < FAIL_COOLDOWN_MS) return lastFail.result;
  if (inflight) return inflight;

  inflight = (async () => {
    const idleMinutes = Math.max(0, Math.min(1440, Number(s.bridge?.idleStopMin) || 0));
    const r = await nativeCall({ cmd: 'start', port: portOf(base), idleMinutes, reason }, 25000);
    if (!r || !r.ok) {
      const res = { ok: false, running: false, code: r?.code || 'error', error: r?.error || 'Could not start the bridge' };
      lastFail = { at: Date.now(), result: res };
      return res;
    }
    // The host waits for the bridge itself, but double-check from here (it may answer on another interface).
    for (let i = 0; i < 20; i++) {
      const p = await pingBridge(base, 800);
      if (p) {
        lastFail = { at: 0, result: null };
        return { ok: true, running: true, started: !!r.started, bridge: p };
      }
      await sleep(400);
    }
    const res = { ok: false, running: false, code: 'no_answer', error: r.error || 'The bridge was started but is not answering yet. Try again in a few seconds.' };
    lastFail = { at: Date.now(), result: res };
    return res;
  })();
  try {
    return await inflight;
  } finally {
    inflight = null;
  }
}

/** A bridge the extension itself started, left over from before an update: restart it, once. */
let renewed = false;
export async function renewBridge(s, up) {
  if (renewed || !up || up.fake || up.launchedBy !== 'extension' || !verLess(up.version, BRIDGE_NEEDED) || s.bridge?.autoStart === false) return false;
  renewed = true;
  if (!(await autostartInfo(s)).ok) return false; // couldn't be started again from here
  await stopBridge(s);
  for (let i = 0; i < 15 && (await pingBridge(bridgeBaseOf(s), 500)); i++) await sleep(300);
  return !!(await ensureBridge(s, { force: true, reason: 'update' })).ok;
}

/** Stop the bridge (directly over HTTP; the native host is only a fallback). */
export async function stopBridge(s) {
  const base = bridgeBaseOf(s);
  try {
    const r = await fetch(`${base}/shutdown`, { method: 'POST' });
    return await r.json();
  } catch {
    const r = await nativeCall({ cmd: 'stop', port: portOf(base) }, 10000);
    return r && r.ok ? { ok: true, message: r.stopped ? 'Bridge stopped.' : 'Bridge was not running.' } : { ok: false, error: `Bridge was not running at ${base}.` };
  }
}
