// The settings page: the Subscription Bridge: is it running, starting it, logins, and the one-time setup.

import { backupRuns, JUDGE_NAMES } from '../shared/settings.js';
import { BRIDGE_NEEDED, verLess } from '../background/autostart.js';
import { $, $$, PROVIDERS, S, btn, busy, scheduleSave, send, showMsg, toast } from './core.js';
import { autoPick, claudeEffortOptions, discoveredModels, fillAllModelSelects, refreshSummaries, renderBackup, renderCodexControls, renderSeg } from './judge.js';
import { showTab } from './options.js';

// Installed from a store, the bridge's files aren't on the PC yet.
const HELPER_URL = 'https://github.com/monst3r99/epic_twitter_extension';
const FROM_STORE = !!chrome.runtime.getManifest?.().update_url;

export let bridgeInfo = null; // last /status answer from a running bridge
export let bridgeOnline = null; // true | false | null (unknown yet)
export let nativeInfo = null; // last auto-start (native host) check

// ------------------------------------------------------------ bridge

export function launchedByText(v) {
  return v === 'extension' ? 'started by Feed Firewall (auto-start)' : v === 'login' ? 'started at Windows sign-in' : v === 'setup' ? 'started by enable-autostart.cmd' : 'started by hand';
}

export let lastStatus = null; // last bridgeStatus answer (running or not)
export let statusAt = 0;
let statusBase = null;
let bridgeLoading = null;
let pendingLogin = null; // { key, at } while a login window may be open

export function loadBridgeStatus(refresh = false) {
  if (bridgeLoading && !refresh) return bridgeLoading;
  bridgeLoading = doLoadBridgeStatus(refresh).finally(() => (bridgeLoading = null));
  return bridgeLoading;
}

/** Check the bridge only when the last answer is old or the URL changed; otherwise just redraw. Keeps the page calm on every save. */
export function maybeLoadBridgeStatus() {
  const base = S.bridge?.baseUrl || '';
  if (bridgeOnline === null || base !== statusBase || Date.now() - statusAt > 20000) return loadBridgeStatus(false);
  renderBridgeAll();
  return Promise.resolve();
}

async function doLoadBridgeStatus(refresh) {
  // Only show "checking" when there's nothing better to show: a stopped bridge takes ~2 s to rule out on Windows.
  if (refresh || bridgeOnline === null) {
    const dot = $('#bsDot');
    if (dot) dot.className = 'bdot busy';
    if (refresh && $('#bsTitle')) $('#bsTitle').textContent = 'Checking the bridge…';
  }
  let st = null;
  try {
    st = await send({ t: 'bridgeStatus', refresh });
  } catch (e) {
    st = { ok: false, error: e.message };
  }
  lastStatus = st;
  statusAt = Date.now();
  statusBase = S.bridge?.baseUrl || '';
  bridgeInfo = st && st.ok ? st : null;
  bridgeOnline = !!bridgeInfo;
  if (bridgeInfo?.appRoot) {
    try {
      localStorage.setItem('ff.appRoot', String(bridgeInfo.appRoot));
    } catch {}
  }
  if (bridgeInfo) {
    let newDiscovered = false;
    for (const key of Object.keys(PROVIDERS)) {
      const p = bridgeInfo.providers?.[key] || {};
      if (Array.isArray(p.models) && p.models.length) {
        const catKey = `bridge.${key}`;
        const next = [...new Set(p.models.map(String))];
        if (JSON.stringify(next) !== JSON.stringify(discoveredModels[catKey] || [])) {
          discoveredModels[catKey] = next;
          newDiscovered = true;
        }
      }
    }
    if (newDiscovered) fillAllModelSelects();
    noticeLogin();
  }
  renderSeg('bridge.claudeEffort', claudeEffortOptions());
  renderCodexControls();
  renderBridgeAll();
  await loadAutostart(refresh);
}

/** Redraw everything that depends on the bridge / auto-start state, from what we already know. */
export function renderBridgeAll() {
  renderServerStrip();
  renderLimits();
  renderProviderRows();
  renderAutostart();
  renderSetupBanner();
  updateProviderView();
  refreshSummaries();
}

/** Any usage limit in force now, and which subscriptions "Auto" may pick. */
export function renderLimits() {
  if (!S) return;
  const b = S.bridge || {};
  const lims = bridgeInfo?.limits || {};
  const now = Date.now();
  const lines = Object.entries(lims)
    .filter(([, v]) => v && Number(v.until) > now)
    .map(([k, v]) => {
      const at = new Date(Number(v.since)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const until = new Date(Number(v.until)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      return `${JUDGE_NAMES[k] || k} hit its usage limit at ${at} and is back at about ${until}.`;
    });
  const box = $('#limitNow');
  box.hidden = !lines.length;
  box.textContent = lines.length ? `${lines.join(' ')} ${backupRuns(S) ? 'The backup model judges meanwhile.' : 'Switch on "Run backup model" to go on judging meanwhile.'}` : '';
  // Sync per-subscription "Allow for Auto & backup" checkboxes inside each unified provider card.
  const never = new Set(Array.isArray(b.neverUse) ? b.neverUse : []);
  for (const cb of $$('[data-allow-prov]')) {
    const id = cb.dataset.allowProv;
    cb.checked = !never.has(id);
    cb.closest('.prov-card')?.classList.toggle('never', never.has(id));
    if (!cb.dataset.bound) {
      cb.dataset.bound = '1';
      cb.addEventListener('change', () => {
        const cur = new Set(Array.isArray(S.bridge?.neverUse) ? S.bridge.neverUse : []);
        if (cb.checked) cur.delete(id);
        else cur.add(id);
        S.bridge = { ...S.bridge, neverUse: [...cur] };
        renderLimits();
        renderBackup();
        updateProviderView();
        scheduleSave();
      });
    }
  }
}

export const autoStartReady = () => !!nativeInfo?.ok && S.bridge?.autoStart !== false;

/** The bridge is down and the browser isn't allowed to start it: only a one-time step on the PC fixes that. */
export function needsSetup() {
  return S?.backend === 'bridge' && bridgeOnline === false && !!nativeInfo && !nativeInfo.ok && (nativeInfo.code === 'not_installed' || nativeInfo.code === 'forbidden');
}

function renderServerStrip() {
  const dot = $('#bsDot');
  const title = $('#bsTitle');
  const detail = $('#bsDetail');
  if (!dot) return;
  if (bridgeInfo) {
    const s = bridgeInfo.stats || {};
    dot.className = 'bdot ok';
    title.textContent = `Bridge running${bridgeInfo.fake ? ' (test mode)' : ''}`;
    const bits = [`port ${bridgeInfo.port}`];
    if (bridgeInfo.version) bits.push(`bridge v${bridgeInfo.version}`);
    if (bridgeInfo.launchedBy) bits.push(launchedByText(bridgeInfo.launchedBy));
    bits.push(`${s.batches || 0} batches / ${s.posts || 0} posts judged`);
    if (s.lastModel) bits.push(`last: ${s.lastModel} (${s.lastMs} ms)`);
    if (bridgeInfo.idleExitMinutes) bits.push(`stops after ${bridgeInfo.idleExitMinutes} min idle`);
    detail.textContent = bits.join(' · ');
    $('#startBridge').hidden = true;
    $('#stopBridge').hidden = false;
    const old = !bridgeInfo.fake && verLess(bridgeInfo.version, BRIDGE_NEEDED);
    $('#restartBridge').hidden = !old;
    if (old) {
      dot.className = 'bdot warn';
      title.textContent = 'Bridge running an older version';
      detail.textContent = `Restart it to get the newest version (quicker batches, and Antigravity works). ${detail.textContent}`;
    }
    return;
  }
  $('#startBridge').hidden = false;
  $('#stopBridge').hidden = true;
  $('#restartBridge').hidden = true;
  if (bridgeOnline === null) {
    dot.className = 'bdot busy';
    title.textContent = 'Checking the bridge…';
    detail.textContent = '';
    return;
  }
  if (autoStartReady()) {
    dot.className = 'bdot warn';
    title.textContent = 'Bridge stopped';
    detail.textContent = 'Feed Firewall starts it by itself when X needs it. Click Start to start it now.';
  } else if (needsSetup()) {
    dot.className = 'bdot bad';
    title.textContent = 'Bridge not running';
    detail.textContent = "Feed Firewall isn't allowed to start it yet: do the one-time step at the top of this page.";
  } else {
    dot.className = 'bdot bad';
    title.textContent = 'Bridge not running';
    detail.textContent = nativeInfo?.ok ? 'Auto-start is switched off: click Start, or switch it back on below.' : 'Click Start, or double-click start-bridge.cmd in the Feed Firewall folder.';
  }
  const base = lastStatus?.base;
  if (base && base !== 'http://localhost:4310') detail.textContent += ` (looking at ${base})`;
}

function renderProviderRows() {
  const active = (S.bridge?.provider || 'auto') === 'auto' ? autoPick() : S.bridge.provider;
  for (const [key] of Object.entries(PROVIDERS)) {
    const p = bridgeInfo?.providers?.[key] || {};
    const detailEl = $(`[data-login-detail="${key}"]`);
    const tagEl = $(`[data-active-tag="${key}"]`);
    const loginBtn = $(`[data-login-btn="${key}"]`);
    if (detailEl) {
      detailEl.textContent = !bridgeInfo
        ? bridgeOnline === null
          ? 'Checking…'
          : 'Start bridge to check login'
        : p.detail || (p.installed ? 'Not logged in' : 'CLI not installed');
    }
    if (tagEl) tagEl.hidden = !(bridgeInfo && key === active);
    if (loginBtn) {
      loginBtn.textContent = !bridgeInfo ? 'Log in' : p.loggedIn ? 'Re-login' : p.installed ? 'Log in' : 'Install & log in';
      loginBtn.className = 'tiny' + (bridgeInfo && p.loggedIn ? ' ghost' : ' primary');
      if (!loginBtn.dataset.bound) {
        loginBtn.dataset.bound = '1';
        loginBtn.addEventListener('click', (e) => startLogin(key, e.currentTarget));
      }
    }
  }
}

async function startLogin(key, button) {
  const meta = PROVIDERS[key];
  if (!bridgeInfo && needsSetup()) {
    showMsg(`Logging in to ${meta.long} goes through the bridge, which Feed Firewall can't start yet. Do the one-time step at the top of the page (or double-click start-bridge.cmd), then click Log in again.`, 'bad');
    flashSetupBanner();
    return;
  }
  await busy(button, async () => {
    showMsg(bridgeInfo ? `Opening the ${meta.long} login window…` : `Starting the bridge, then opening the ${meta.long} login window…`);
    let r;
    try {
      r = await send({ t: 'bridgeLogin', provider: key });
    } catch (e) {
      r = { ok: false, error: e.message };
    }
    if (r && r.ok !== false) {
      pendingLogin = { key, at: Date.now() };
      const said = String(r.message || 'A login window opened').trim().replace(/([^.!?])$/, '$1.');
      showMsg(`${said} Finish there; this page notices when you're logged in.`, 'good');
    } else {
      showMsg((r && (r.error || r.message)) || 'Could not open the login window.', 'bad');
      if (r?.code === 'not_installed' || /not set up/i.test(r?.error || '')) flashSetupBanner();
    }
    await loadBridgeStatus(false);
  });
}

/** After a login window was opened, tell the user when the login went through. */
function noticeLogin() {
  if (!pendingLogin || !bridgeInfo) return;
  const p = bridgeInfo.providers?.[pendingLogin.key];
  if (p?.loggedIn) {
    toast(`Logged in to ${PROVIDERS[pendingLogin.key].long}`, 3500);
    showMsg('');
    pendingLogin = null;
  } else if (Date.now() - pendingLogin.at > 15 * 60 * 1000) pendingLogin = null;
}

export function updateProviderView() {
  const p = S.bridge?.provider || 'auto';
  const active = p === 'auto' ? autoPick() : p;
  const provs = bridgeInfo?.providers || {};
  for (const card of $$('.prov-card')) {
    const k = card.dataset.prov;
    card.classList.toggle('active', k === active);
    card.classList.toggle('idle', !(p === 'auto' || p === k)); // its model and effort only matter when it judges
    card.hidden = k === 'gemini' && p !== 'gemini' && !provs.gemini?.installed; // company accounts only
    const d = card.querySelector('[data-dot]');
    if (d) {
      const info = provs[k];
      d.className = `bdot ${!bridgeInfo ? '' : info?.loggedIn ? 'ok' : info?.installed ? 'warn' : 'bad'}`;
      d.title = info ? info.detail || '' : 'Start the bridge to check';
    }
  }
  const hint = $('#providerHint');
  if (hint) {
    hint.textContent =
      p === 'auto'
        ? `Uses the first logged-in allowed subscription in order: Claude → ChatGPT → Antigravity${active ? ` (currently: ${PROVIDERS[active].name})` : ''}.`
        : `Uses ${PROVIDERS[p].long}. What happens at its usage limit: see "Run backup model" below.`;
  }
  renderProviderRows();
}

$('#refreshBridge')?.addEventListener('click', (e) => busy(e.currentTarget, () => loadBridgeStatus(true)));

export async function startBridgeNow(button) {
  if (needsSetup()) {
    // Don't make people wait for a start that can't work: point at the one thing that fixes it, and look again.
    flashSetupBanner();
    setupTick(true);
    return;
  }
  await busy(button, async () => {
    showMsg('Starting the bridge…');
    $('#bsDot').className = 'bdot busy';
    $('#bsTitle').textContent = 'Starting the bridge…';
    $('#bsDetail').textContent = 'This takes a few seconds.';
    let r;
    try {
      r = await send({ t: 'bridgeStart' });
    } catch (e) {
      r = { ok: false, error: e.message };
    }
    if (r && r.ok) {
      showMsg('');
      toast(r.started ? 'Bridge started' : 'Bridge is running');
    } else {
      showMsg(`${(r && r.error) || 'Could not start the bridge.'} You can always double-click start-bridge.cmd in the Feed Firewall folder.`, 'bad');
    }
    await loadBridgeStatus(true);
  });
}

$('#startBridge')?.addEventListener('click', (e) => startBridgeNow(e.currentTarget));
$('#restartBridge')?.addEventListener('click', async (e) => {
  const b = e.currentTarget;
  await busy(b, async () => {
    await send({ t: 'bridgeStop' }).catch(() => null);
    await new Promise((r) => setTimeout(r, 1200));
  });
  await startBridgeNow(b);
});

$('#stopBridge')?.addEventListener('click', (e) =>
  busy(e.currentTarget, async () => {
    const r = await send({ t: 'bridgeStop' });
    toast(r && r.ok === false ? r.error || 'Bridge was not running' : 'Bridge stopped');
    showMsg(autoStartReady() ? 'Stopped. Auto-start brings it back the next time X needs a verdict; switch auto-start off below to keep it stopped.' : '');
    setTimeout(() => loadBridgeStatus(true), 500);
  }),
);

// ------------------------------------------------------------ auto-start

// Each check briefly runs the helper program, so reuse a recent answer unless asked to look again.
let nativeAt = 0;
export async function loadAutostart(force = false) {
  if (force || !nativeInfo || Date.now() - nativeAt > 30000) {
    try {
      nativeInfo = await send({ t: 'autostartInfo' });
    } catch (e) {
      nativeInfo = { ok: false, code: 'error', error: e.message };
    }
    nativeAt = Date.now();
  }
  renderBridgeAll();
}

function renderAutostart() {
  const dot = $('#asDot');
  const text = $('#asText');
  const help = $('#asHelp');
  const acts = $('#asActions');
  if (!dot) return;
  acts.textContent = '';
  help.hidden = true;
  const r = nativeInfo;
  if (!r) {
    dot.className = 'bdot busy';
    text.textContent = 'Checking auto-start…';
    return;
  }
  const off = S.bridge?.autoStart === false;
  if (r.ok) {
    dot.className = `bdot ${off ? '' : 'ok'}`;
    text.textContent = off ? 'Auto-start is set up, but switched off below: start the bridge yourself.' : 'Auto-start is on: Feed Firewall starts the bridge silently whenever it needs it.';
    if (bridgeOnline) {
      acts.append(
        btn('Remove auto-start from this PC', 'ghost tiny', async (e) => {
          if (!confirm('Remove the auto-start helper from Chrome, Brave and Edge on this PC? You can set it up again any time.')) return;
          await busy(e.currentTarget, async () => {
            const x = await send({ t: 'autostartRemove' });
            toast(x && x.ok ? 'Auto-start removed' : (x && x.error) || 'Could not remove auto-start');
            await loadAutostart(true);
          });
        }),
      );
    }
    return;
  }
  dot.className = 'bdot warn';
  const fixable = r.code === 'not_installed' || r.code === 'forbidden';
  text.textContent = r.code === 'not_installed' ? "Auto-start isn't set up yet" : r.code === 'forbidden' ? 'Auto-start is set up for a different copy of the extension' : 'Auto-start is unavailable';
  help.hidden = false;
  if (fixable && bridgeOnline) {
    help.textContent = 'The bridge is running, so it can set this up for you now:';
    acts.append(
      btn('Set up auto-start now', 'primary', async (e) => {
        await busy(e.currentTarget, async () => {
          const x = await send({ t: 'autostartSetup' });
          toast(x && x.ok ? 'Auto-start is set up' : (x && x.error) || 'Could not set up auto-start', 3500);
          await loadAutostart(true);
        });
      }),
    );
  } else if (fixable) {
    help.textContent = 'One-time setup: double-click enable-autostart.cmd in the Feed Firewall folder (see the step at the top of the page).';
    acts.append(btn('Show me', '', flashSetupBanner));
  } else {
    help.textContent = r.error || '';
  }
  if (fixable) acts.append(btn('Check again', 'ghost', (e) => busy(e.currentTarget, () => loadAutostart(true))));
}

// ------------------------------------------------------------ one-time setup banner

function knownAppRoot() {
  try {
    return localStorage.getItem('ff.appRoot') || '';
  } catch {
    return '';
  }
}

function setWait(text, ok = false) {
  const w = $('#sbWait');
  if (!w) return;
  w.classList.toggle('ok', ok);
  $('#sbWaitText').textContent = text;
}

export function renderSetupBanner() {
  const b = $('#setupBanner');
  if (!b) return;
  const show = needsSetup();
  b.hidden = !show;
  if (!show) {
    stopSetupWatch();
    return;
  }
  $('.sb-title', b).textContent =
    nativeInfo.code === 'forbidden'
      ? 'One step left: allow this copy of Feed Firewall to start its helper'
      : 'One step left: let Feed Firewall start its helper';
  if (FROM_STORE) {
    $('#sbHow').textContent = 'The bridge is a small free program for Windows that is not part of the store version. Get it on GitHub (Code › Download ZIP), unpack it somewhere it can stay, then double-click enable-autostart.cmd in that folder and keep this page open. After that the bridge starts automatically.';
    $('#sbShowFolder').textContent = 'Get it on GitHub';
    $('#sbShowFolder').title = HELPER_URL;
    $('#sbOr').hidden = true;
  }
  const root = FROM_STORE ? '' : knownAppRoot();
  $('#sbPathRow').hidden = !root;
  if (root) $('#sbPath').textContent = `${root.replace(/[\\/]+$/, '')}\\enable-autostart.cmd`;
  startSetupWatch();
}

export function flashSetupBanner() {
  const b = $('#setupBanner');
  if (!b || b.hidden) return;
  b.scrollIntoView({ behavior: 'smooth', block: 'center' });
  b.classList.remove('flash');
  void b.offsetWidth;
  b.classList.add('flash');
}

// While the banner shows, look every few seconds (and whenever you come back to this tab) for the setup
// having been done, then start the bridge and carry on: no reload, no extra clicks.
let watchTimer = 0;
let watchBusy = false;
let watchTicks = 0;
function startSetupWatch() {
  if (!watchTimer) watchTimer = setInterval(() => setupTick(false), 3000);
}
function stopSetupWatch() {
  clearInterval(watchTimer);
  watchTimer = 0;
}

async function setupTick(manual) {
  if (watchBusy || (!manual && document.hidden)) return;
  watchBusy = true;
  watchTicks++;
  try {
    if (manual) setWait('Checking…');
    // A bridge started by hand counts too (it sets up auto-start itself). Checking a stopped one is slow, so not every tick.
    const [nat, ping] = await Promise.all([
      send({ t: 'autostartInfo' }).catch((e) => ({ ok: false, code: 'error', error: e.message })),
      manual || watchTicks % 2 === 0 ? send({ t: 'bridgePing' }).catch(() => null) : null,
    ]);
    nativeInfo = nat;
    nativeAt = Date.now();
    if (ping?.running) {
      setWait('Found the bridge, loading…', true);
      await loadBridgeStatus(true);
      toast('The bridge is running', 3000);
      return;
    }
    if (nat?.ok) {
      setWait('Set up! Starting the bridge…', true);
      let r;
      try {
        r = await send({ t: 'bridgeStart' });
      } catch (e) {
        r = { ok: false, error: e.message };
      }
      if (r?.ok) {
        showMsg('');
        toast('All set: the bridge is running and starts by itself from now on', 4500);
      } else showMsg(`Auto-start is set up, but the bridge didn't start: ${r?.error || 'unknown error'}`, 'bad');
      await loadBridgeStatus(true);
      return;
    }
    setWait(manual ? 'Not set up yet: double-click enable-autostart.cmd, then come back here.' : 'Waiting for the setup…');
    renderBridgeAll();
  } finally {
    watchBusy = false;
  }
}

$('#sbCheck')?.addEventListener('click', (e) => busy(e.currentTarget, () => setupTick(true)));

$('#sbCopy')?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#sbPath').textContent);
    toast('Path copied: paste it into File Explorer’s address bar');
  } catch {
    toast('Select the path and copy it by hand');
  }
});

$('#sbShowFolder')?.addEventListener('click', async () => {
  if (FROM_STORE) return void chrome.tabs.create({ url: HELPER_URL });
  const url = `chrome://extensions/?id=${chrome.runtime.id}`;
  try {
    await chrome.tabs.create({ url });
    toast('Click the folder path next to “Source”, go up one folder, then double-click enable-autostart.cmd', 7000);
  } catch {
    toast('Open your browser’s Extensions page → Feed Firewall → Details: the folder is shown next to “Source”', 7000);
  }
});

// Coming back from File Explorer or a login window: look again right away.
let lastReturn = 0;
function onReturn() {
  if (document.hidden || !S || S.backend !== 'bridge' || Date.now() - lastReturn < 1500) return;
  lastReturn = Date.now();
  if (needsSetup()) setupTick(false);
  else if (pendingLogin && bridgeOnline) loadBridgeStatus(true);
  else if (Date.now() - statusAt > 20000) loadBridgeStatus(false);
}
document.addEventListener('visibilitychange', onReturn);
addEventListener('focus', onReturn);

$('#copyExtId')?.addEventListener('click', async () => {
  try {
    await navigator.clipboard.writeText($('#extId').textContent);
    toast('Extension ID copied');
  } catch {
    toast('Select the ID and copy it by hand');
  }
});

for (const b of $$('.reveal')) {
  b.addEventListener('click', () => {
    const input = b.previousElementSibling;
    input.type = input.type === 'password' ? 'text' : 'password';
    b.textContent = input.type === 'password' ? 'Show' : 'Hide';
  });
}

for (const b of $$('[data-goto]')) {
  b.addEventListener('click', () => {
    showTab(b.dataset.goto, true);
    const t = b.dataset.gotoTarget && $(b.dataset.gotoTarget);
    if (t) {
      requestAnimationFrame(() => {
        t.scrollIntoView({ behavior: 'smooth', block: 'start' });
        t.classList.remove('flash');
        void t.offsetWidth;
        t.classList.add('flash');
      });
    }
  });
}
$('#headStatus')?.addEventListener('click', () => showTab('judge', true));
