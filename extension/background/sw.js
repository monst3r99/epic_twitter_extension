// Service worker: owns the API keys, the judge pipeline and the archive.
// Tabs talk to it over a long-lived port ("xfw"); the settings page uses one-off messages.

import { pictureStats } from './thumbs.js';
import { getSettings, invalidateSettings, pageConfig, patchSettings, SETTINGS_KEY, activeFilters, filterOn, switchPatch, backupRuns, backupChoices, mainJudge, JUDGE_NAMES, applyLinkedActions } from '../shared/settings.js';
import { decide } from '../shared/decide.js';
import { describePost } from '../shared/describe.js';
import * as db from '../shared/db.js';
import { Pipeline } from './pipeline.js';
import { scoreMany, costOf, JudgeError } from './backends.js';
import { dayKey, normHandle } from '../shared/util.js';
import { ensureBridge, renewBridge, autostartInfo, stopBridge, bridgeBaseOf, pingBridge } from './autostart.js';

const pipeline = new Pipeline();
let moduleState = null; // { xrev, grabber, at }: 'bundled' | 'userscript' | 'twice' | 'off', as last seen in an X tab
globalThis.__xfwPipeline = pipeline; // for the test page and debugging
const ports = new Set();

// ---------- bridge auto-start ----------
// While the extension is enabled, filtering is on and the Subscription Bridge judge is selected,
// start the bridge as soon as it's likely to be needed (browser start, an X tab opening, switching to it),
// so the first timeline batch doesn't wait for it.
let warmTimer = 0;
function warmBridge(reason, delay = 0) {
  clearTimeout(warmTimer);
  warmTimer = setTimeout(async () => {
    try {
      const s = await getSettings();
      const r = await ensureBridge(s, { reason });
      if (r.already && (await renewBridge(s, r.bridge))) pipeline.setStatus({ ok: true, msg: 'Subscription Bridge restarted (new version)' });
      if (r.ok && r.started) pipeline.setStatus({ ok: true, msg: 'Subscription Bridge started automatically' });
      else if (!r.ok && !r.skipped && r.error) pipeline.setStatus({ ok: false, msg: r.error.slice(0, 240), kind: 'network' });
    } catch (e) {
      console.warn('[firewall] auto-start', e);
    }
  }, delay);
}

function broadcast(msg) {
  for (const p of ports) {
    try {
      p.postMessage(msg);
    } catch {}
  }
}
pipeline.statusListeners.add((status) => broadcast({ t: 'status', status }));

chrome.runtime.onConnect.addListener((port) => {
  if (port.name !== 'xfw' || port.sender?.id !== chrome.runtime.id) return;
  ports.add(port);
  port.onDisconnect.addListener(() => {
    ports.delete(port);
    pipeline.forgetPort(port);
  });
  port.onMessage.addListener((m) => {
    onPortMessage(port, m).catch((e) => console.warn('[firewall]', e));
  });
  getSettings().then(async (s) => {
    try {
      port.postMessage({ t: 'config', cfg: pageConfig(s) });
      port.postMessage({ t: 'status', status: pipeline.status });
      const { addonStoragePending } = await chrome.storage.local.get('addonStoragePending');
      if (addonStoragePending && typeof addonStoragePending === 'object') {
        port.postMessage({ t: 'restoreAddonStorage', addonStorage: addonStoragePending });
        await chrome.storage.local.remove('addonStoragePending');
      }
    } catch {}
  });
  warmBridge('x-tab', 200);
});

async function onPortMessage(port, m) {
  if (!m || typeof m !== 'object') return;
  switch (m.t) {
    case 'judge': {
      const send = (verdicts, done) => {
        try {
          port.postMessage({ t: 'verdicts', rid: m.rid, verdicts, done });
        } catch {}
      };
      return pipeline.judge(port, m, send);
    }
    case 'stripped': {
      // Count each post once per day, however often X reloads the timeline it's in.
      const ids = (Array.isArray(m.ids) ? m.ids : []).map(String).filter((id) => /^\d{1,25}$/.test(id));
      const s = await getSettings();
      if (!s.archive?.enabled) return db.bump({ stripped: ids.length });
      const day = dayKey(Date.now());
      for (const id of ids) {
        db.updatePost(id, (rec) => {
          if (rec && rec.strippedDay !== day) {
            rec.strippedDay = day;
            db.bump({ stripped: 1 });
          }
          return rec;
        });
      }
      return;
    }
    case 'feedback':
      return feedback(m);
    case 'setSwitch': // from the ⛨ window on X: 'all' | 'judge' | 'xrev' | 'grabber'
      if ((await getSettings()).agreed === false) return void chrome.runtime.openOptionsPage();
      await patchSettings(switchPatch(await getSettings(), m.key, !!m.value));
      return;
    case 'chipPos': {
      const x = Number(m.pos?.x);
      const y = Number(m.pos?.y);
      if (!(x >= 0 && x <= 1 && y >= 0 && y <= 1)) return;
      const s = await getSettings();
      await patchSettings({ ui: { ...s.ui, chip: { x, y } } });
      return;
    }
    case 'uiPatch': {
      if (!m.patch || typeof m.patch !== 'object') return;
      const s = await getSettings();
      const nextUi = { ...s.ui };
      if (Number.isFinite(+m.patch.panelWidth)) nextUi.panelWidth = Math.max(280, Math.min(1400, Math.round(+m.patch.panelWidth)));
      if (Number.isFinite(+m.patch.panelHeight)) nextUi.panelHeight = +m.patch.panelHeight <= 0 ? 0 : Math.max(200, Math.min(2000, Math.round(+m.patch.panelHeight)));
      if (m.patch.panel === null) nextUi.panel = null;
      else if (m.patch.panel && Number.isFinite(+m.patch.panel.x) && Number.isFinite(+m.patch.panel.y))
        nextUi.panel = { x: Math.max(0, Math.min(1, +m.patch.panel.x)), y: Math.max(0, Math.min(1, +m.patch.panel.y)) };
      if (typeof m.patch.chipMini === 'boolean') nextUi.chipMini = m.patch.chipMini;
      if (typeof m.patch.showChip === 'boolean') nextUi.showChip = m.patch.showChip;
      if (['auto', 'float'].includes(m.patch.dockMode)) nextUi.dockMode = m.patch.dockMode;
      if (typeof m.patch.showPostFlag === 'boolean') nextUi.showPostFlag = m.patch.showPostFlag;
      if (Number.isFinite(m.patch.caughtTint)) nextUi.caughtTint = Math.max(0, Math.min(40, Math.round(m.patch.caughtTint)));
      if (typeof m.patch.caughtGlow === 'boolean') nextUi.caughtGlow = m.patch.caughtGlow;
      if (Number.isFinite(+m.patch.feedWidth)) nextUi.feedWidth = +m.patch.feedWidth <= 0 ? 0 : Math.max(420, Math.min(1900, Math.round(+m.patch.feedWidth)));
      await patchSettings({ ui: nextUi });
      return;
    }
    case 'setKeep': {
      const s = await getSettings();
      const patch = {};
      if (typeof m.keepInFeed === 'boolean') patch.keepInFeed = m.keepInFeed;
      if (['stamp', 'blur_stamp', 'blur', 'label'].includes(m.keepStyle)) patch.keepStyle = m.keepStyle;
      if (m.board && typeof m.board === 'object') patch.board = { ...s.board, ...m.board };
      if (Object.keys(patch).length) await patchSettings(patch);
      return;
    }
    case 'openTab': {
      const id = String(m.id || '');
      if (!/^\d{1,25}$/.test(id)) return;
      const h = /^[A-Za-z0-9_]{1,15}$/.test(m.handle || '') ? m.handle : 'i/web';
      await chrome.tabs?.create?.({ url: `https://x.com/${h}/status/${id}`, active: false });
      return;
    }
    case 'syncAddonStorage': {
      if (!m.addonStorage || typeof m.addonStorage !== 'object') return;
      const { addonStorage = {} } = await chrome.storage.local.get('addonStorage');
      const next = {
        xrev: m.addonStorage.xrev && typeof m.addonStorage.xrev === 'object' ? m.addonStorage.xrev : addonStorage.xrev || {},
        grabber: m.addonStorage.grabber && typeof m.addonStorage.grabber === 'object' ? m.addonStorage.grabber : addonStorage.grabber || null,
        updatedAt: Date.now(),
      };
      await chrome.storage.local.set({ addonStorage: next });
      return;
    }
    case 'migrateXrevRules': {
      // One-time import of any active rules the user had in xrev's counterfeed into unified Free Rules.
      if (!m.cf || typeof m.cf !== 'object') return;
      const s = await getSettings();
      const r = structuredClone(s.rules);
      const cf = m.cf;
      const addLines = (arr, txt) => {
        const cur = new Set((arr || []).map((x) => String(x).trim().toLowerCase()));
        const out = [...(arr || [])];
        for (const raw of String(txt || '').split(/\r?\n/)) {
          const v = raw.trim();
          if (v && !v.startsWith('//') && !cur.has(v.toLowerCase())) {
            cur.add(v.toLowerCase());
            out.push(v);
          }
        }
        return out;
      };
      if (cf.spare) r.allow = addLines(r.allow, cf.spare);
      if (cf.rules?.accounts?.mode && cf.rules.accounts.mode !== 'off' && cf.rules.accounts.list) r.block = addLines(r.block, cf.rules.accounts.list);
      if (cf.rules?.words?.mode && cf.rules.words.mode !== 'off' && cf.rules.words.list) r.keywords = addLines(r.keywords, cf.rules.words.list);
      if (cf.rules?.ads?.mode === 'drop') r.hidePromoted = true;
      if (cf.rules?.modules?.mode) r.hideModules = cf.rules.modules.mode !== 'off';
      if (cf.rules?.reposts?.mode === 'drop') r.hideReposts = true;
      if (cf.rules?.social?.mode === 'drop') r.hideSocialInjected = true;
      if (cf.rules?.bait?.mode === 'drop') {
        r.hideBaitPhrases = true;
        if (cf.rules.bait.list) r.baitPhrases = addLines([], cf.rules.bait.list);
      }
      if (cf.rules?.ratio?.mode === 'drop') {
        r.hideRatio = true;
        if (Number(cf.rules.ratio.factor) > 0) r.ratioFactor = Number(cf.rules.ratio.factor);
        if (Number(cf.rules.ratio.min) > 0) r.ratioMinReplies = Number(cf.rules.ratio.min);
      }
      if (cf.rules?.lang?.mode === 'drop' && cf.rules.lang.allow) r.allowedLangs = String(cf.rules.lang.allow);
      await patchSettings({ rules: r });
      return;
    }
    case 'postAction': {
      const id = String(m.id || '');
      if (!/^\d{1,25}$/.test(id)) return;
      const kind = m.kind === 'unblocked' ? 'unblocked' : m.kind === 'clicked' ? 'clicked' : null;
      if (!kind) return;
      db.updatePost(id, (rec) => (rec ? { ...rec, [kind]: true, [`${kind}At`]: Date.now() } : rec));
      return;
    }
    case 'openOptions':
      if (!/^[a-z]{1,20}$/.test(m.tab || '') || !chrome.tabs?.create) return chrome.runtime.openOptionsPage();
      await chrome.tabs.create({ url: chrome.runtime.getURL(`options/options.html#${m.tab}`) });
      return;
    case 'allowAccount': {
      // "Never filter this account", on a caught post.
      const h = String(m.handle || '').replace(/^@/, '');
      if (!/^[A-Za-z0-9_]{1,15}$/.test(h)) return;
      const s = await getSettings();
      const other = (x) => normHandle(x) !== normHandle(h);
      await patchSettings({ rules: { ...s.rules, allow: [...(s.rules.allow || []).filter(other), h], block: (s.rules.block || []).filter(other) } });
      return;
    }
    case 'setFilter': {
      // From the ⛨ window on X: switch a filter on or off, or change what it does.
      const ACTS = ['hide', 'collapse', 'stamp', 'blur_stamp', 'blur', 'label'];
      const s = await getSettings();
      const filters = (s.filters || []).map((f) => {
        if (!f || f.id !== m.id) return f;
        const n = { ...f };
        if (typeof m.patch?.enabled === 'boolean') n.enabled = m.patch.enabled;
        if (ACTS.includes(m.patch?.action)) n.action = m.patch.action;
        return n;
      });
      await patchSettings({ filters });
      return;
    }
    case 'limitAnswer':
      return limitAnswer(m);
    case 'modules':
      // From an X tab: which add-on copies are running there.
      moduleState = { xrev: String(m.xrev || ''), grabber: String(m.grabber || ''), at: Number(m.at) || Date.now() };
      return;
    case 'setAllActions': {
      // From the ⛨ window on X: one action for every filter, or restore per-filter actions when unlinked.
      const ACTS = ['hide', 'collapse', 'stamp', 'blur_stamp', 'blur', 'label'];
      const s = await getSettings();
      if (m.link === false) {
        await patchSettings(applyLinkedActions(s, 'each'));
      } else if (ACTS.includes(m.action)) {
        await patchSettings(applyLinkedActions(s, m.action));
      }
      return;
    }
    case 'intel':
      return pipeline.onIntel(m.data);
    case 'startBridge': {
      // From the ⛨ panel on X: start (or reconnect to) the bridge now.
      const s = await getSettings();
      pipeline.setStatus({ ok: true, msg: 'Starting the Subscription Bridge…' });
      const r = await ensureBridge(s, { force: true, reason: 'panel' });
      pipeline.setStatus(r.ok ? { ok: true, msg: r.started ? 'Subscription Bridge started' : 'Subscription Bridge is running' } : { ok: false, msg: (r.error || 'Could not start the bridge').slice(0, 240), kind: 'network' });
      return;
    }
  }
}

/** You told it a verdict was wrong (fp: shouldn't have been filtered, fn: should have been). */
async function feedback(m) {
  const id = String(m.id || '');
  if (!/^\d{1,25}$/.test(id)) return;
  const label = ['fp', 'fn', 'ok'].includes(m.label) ? m.label : null;
  const existing = await db.getPost(id);
  if (!existing && m.post && typeof m.post === 'object') {
    db.updatePost(id, () => ({
      id,
      text: String(m.post.text || '').slice(0, 4000),
      author: { handle: String(m.post.handle || ''), name: String(m.post.name || '') },
      url: m.post.handle ? `https://x.com/${m.post.handle}/status/${id}` : null,
      seenAt: Date.now(),
      verdict: null,
    }));
  }
  await db.setLabel(id, label);
  db.bump({ [label === 'fp' ? 'labelFp' : label === 'fn' ? 'labelFn' : 'labelOk']: 1 });
  const s = await getSettings();
  if (s.learning?.autoUpdate) await reloadLearningSnapshot();
}

/** Build a compact local calibration list from the user's Slop / Not slop / Correct labels in IndexedDB. */
async function reloadLearningSnapshot() {
  const s = await getSettings();
  const cap = Math.max(2, Math.min(20, Number(s.learning?.maxExamples) || 10));
  const half = Math.ceil(cap / 2);
  const labelled = await db.recentPosts({ limit: 400, filter: (r) => !!r.label && typeof r.text === 'string' && r.text.trim().length > 0 });
  const slop = [];
  const keep = [];
  for (const r of labelled) {
    const isSlop = r.label === 'fn' ? true : r.label === 'fp' ? false : r.label === 'ok' ? (r.verdict?.action || 'show') !== 'show' : null;
    if (isSlop === null) continue;
    const item = {
      id: r.id,
      slop: isSlop,
      handle: r.author?.handle || '',
      text: String(r.text || '').replace(/\s+/g, ' ').trim().slice(0, 180),
    };
    if (isSlop && slop.length < half) slop.push(item);
    else if (!isSlop && keep.length < half) keep.push(item);
    if (slop.length >= half && keep.length >= half) break;
  }
  const snapshot = [...slop, ...keep].slice(0, cap);
  const updatedAt = Date.now();
  await patchSettings({ learning: { ...s.learning, snapshot, updatedAt } });
  return { ok: true, count: snapshot.length, slop: slop.length, keep: keep.length, updatedAt };
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[SETTINGS_KEY]) return;
  invalidateSettings();
  getSettings().then((s) => broadcast({ t: 'config', cfg: pageConfig(s) }));
  // Switched to the bridge judge, turned filtering back on, or turned auto-start on: bring the bridge up.
  const o = changes[SETTINGS_KEY].oldValue || {};
  const n = changes[SETTINGS_KEY].newValue || {};
  const became = (o.backend !== 'bridge' && n.backend === 'bridge') || (!filterOn(o) && filterOn(n)) || (o.bridge?.autoStart === false && n.bridge?.autoStart !== false);
  if (became && n.backend === 'bridge') warmBridge('settings', 300);
  // Another judge, or the backup switched on: don't sit out the pause that was for the old one.
  const differs = (k) => JSON.stringify(o[k] ?? null) !== JSON.stringify(n[k] ?? null);
  if (differs('backend') || (n.backend && differs(n.backend)) || (differs('backup') && backupRuns(n))) pipeline.resume();
});

chrome.action.onClicked.addListener(() => chrome.runtime.openOptionsPage());

chrome.runtime.onInstalled.addListener((info) => {
  if (info.reason === 'install') chrome.runtime.openOptionsPage();
  warmBridge('installed', 1000);
});

chrome.runtime.onStartup?.addListener(() => warmBridge('browser-start', 1500));

// ---------- messages from the settings page ----------

chrome.runtime.onMessage.addListener((m, sender, sendResponse) => {
  if (sender.id !== chrome.runtime.id || !m || typeof m !== 'object') return false;
  const handlers = {
    status: async () => ({ status: pipeline.status, today: await db.today() }),
    bridgeStatus: async () => bridgeStatus(!!m.refresh),
    bridgeLogin: async () => bridgeLogin(String(m.provider || '')),
    bridgeStop: async () => stopBridge(await getSettings()),
    bridgePing: async () => {
      const s = await getSettings();
      const p = await pingBridge(bridgeBaseOf(s));
      return p ? { running: true, ...p } : { running: false, ok: false };
    },
    // Start the bridge now (settings page "Start" button): ignores the auto-start switch.
    bridgeStart: async () => {
      const s = await getSettings();
      const r = await ensureBridge({ ...s, backend: 'bridge' }, { force: true, reason: 'settings' });
      if (r.ok) pipeline.setStatus({ ok: true, msg: r.started ? 'Subscription Bridge started' : 'Subscription Bridge is running' });
      return r;
    },
    autostartInfo: async () => autostartInfo(await getSettings()),
    // Ask a running bridge to allow this extension to start it (writes the native host registration).
    autostartSetup: async () => bridgePost('/autostart/install', { ids: [chrome.runtime.id] }),
    autostartRemove: async () => bridgePost('/autostart/uninstall', {}),
    extensionInfo: async () => ({ id: chrome.runtime.id, version: chrome.runtime.getManifest?.().version || '' }),
    exportBackup: async () => exportBackup({ includeKeys: !!m.includeKeys, includeBlocked: m.includeBlocked !== false }),
    importBackup: async () => importBackup(m.bundle),
    reloadLearning: async () => reloadLearningSnapshot(),
    clearLearning: async () => {
      const s = await getSettings();
      await patchSettings({ learning: { ...s.learning, snapshot: [], updatedAt: Date.now() } });
      return { ok: true, count: 0 };
    },
    testJudge: () => testJudge(m.post),
    testBackup: () => testBackup(),
    // Reload the open X tabs, so xrev and the post logger start or stop.
    reloadX: async () => {
      const tabs = await chrome.tabs.query({ url: ['https://x.com/*', 'https://twitter.com/*'] });
      for (const t of tabs) chrome.tabs.reload(t.id);
      return { ok: true, tabs: tabs.length };
    },
    pictureStats: async () => ({ ...pictureStats }),
    moduleStatus: async () => ({ state: moduleState }),
    limitAnswer: () => limitAnswer(m),
    lastLimit: async () => ({ limit: pipeline.lastLimit || null, status: pipeline.status }),
    replay: () => replay(Math.min(500, Math.max(1, Number(m.limit) || 100))),
    prune: async () => {
      const s = await getSettings();
      await db.prune(s.archive?.retentionDays || 180);
      return { ok: true };
    },
  };
  const h = handlers[m.t];
  if (!h) return false;
  Promise.resolve()
    .then(h)
    .then(sendResponse, (e) => sendResponse({ error: String((e && e.message) || e) }));
  return true;
});

/** Your answer to "Claude hit its usage limit": run the backup model or stay paused, for this limit or always. */
async function limitAnswer(m) {
  if (typeof m.run !== 'boolean') return { ok: false };
  const s = await getSettings();
  const lim = pipeline.lastLimit || {};
  const until = Number(lim.until) > Date.now() ? Number(lim.until) : Date.now() + 15 * 60000;
  const backup = { ...s.backup, answer: { until, run: m.run } };
  if (m.remember || (!m.run && s.backup?.on)) backup.on = m.run;
  await patchSettings({ backup });
  const name = JUDGE_NAMES[lim.provider] || 'The main judge';
  const at = new Date(until).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  if (!m.run) {
    pipeline.pausedUntil = Math.max(pipeline.pausedUntil, Math.min(until, Date.now() + 10 * 60000));
    pipeline.setStatus({ ok: false, kind: 'rate', msg: `${name} is at its usage limit: judging stays paused until about ${at} (your choice).`, limit: null });
  } else {
    pipeline.resume();
    pipeline.setStatus({ ok: true, warn: true, msg: `${name} is at its usage limit until about ${at}: the backup model judges meanwhile.`, limit: null });
  }
  return { ok: true };
}

async function bridgeBase() {
  const s = await getSettings();
  return String(s.bridge?.baseUrl || 'http://localhost:4310').replace(/\/+$/, '');
}

async function bridgeStatus(refresh) {
  const base = await bridgeBase();
  // A refresh re-checks every CLI login, which can take a while; a plain status is instant when the bridge is up.
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), refresh ? 45000 : 12000);
  try {
    const r = await fetch(`${base}/status${refresh ? '?refresh=1' : ''}`, { signal: ctl.signal, cache: 'no-store' });
    if (!r.ok) return { ok: false, base, error: `Bridge returned HTTP ${r.status}` };
    return { ...(await r.json()), base };
  } catch (e) {
    return { ok: false, base, offline: true, error: ctl.signal.aborted ? `The bridge at ${base} didn't answer in time.` : `The bridge isn't running at ${base}.` };
  } finally {
    clearTimeout(timer);
  }
}

async function bridgeLogin(provider) {
  const base = await bridgeBase();
  const call = async () => {
    const r = await fetch(`${base}/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ provider }),
    });
    return r.json();
  };
  try {
    return await call();
  } catch (e) {
    // Logging in goes through the bridge: start it first if we can.
    const s = await getSettings();
    const st = await ensureBridge({ ...s, backend: 'bridge' }, { force: true, reason: 'login' });
    if (st.ok) {
      try {
        return await call();
      } catch {}
    }
    return { ok: false, code: st.code, error: st.error ? `Couldn't log in: ${st.error}` : `The bridge isn't running at ${base}. Double-click start-bridge.cmd first.` };
  }
}

async function bridgePost(path, body) {
  const base = await bridgeBase();
  try {
    const r = await fetch(`${base}${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body || {}) });
    const j = await r.json().catch(() => ({}));
    return r.ok ? j : { ok: false, error: j.error || `Bridge returned HTTP ${r.status}` };
  } catch (e) {
    return { ok: false, error: `The bridge isn't running at ${base}. Start it first (Start button or start-bridge.cmd).` };
  }
}

async function exportBackup({ includeKeys = false, includeBlocked = true } = {}) {
  const s = structuredClone(await getSettings());
  if (!includeKeys) {
    if (s.jev) s.jev.apiKey = '';
    if (s.cfjev) s.cfjev.apiToken = '';
    if (s.anthropic) s.anthropic.apiKey = '';
    if (s.openai) s.openai.apiKey = '';
    if (s.backup) s.backup.apiKey = '';
    if (s.pangram) s.pangram.apiKey = '';
  }
  let blockedUntouched = [];
  let scores = [];
  if (includeBlocked) {
    blockedUntouched = await db.untouchedBlockedPosts();
    scores = await db.allScoresForIds(blockedUntouched.map((p) => p.id));
  }
  const { addonStorage = null } = await chrome.storage.local.get('addonStorage');
  return {
    format: 'feed-firewall-backup',
    version: chrome.runtime.getManifest?.().version || '1.22',
    exportedAt: new Date().toISOString(),
    includesKeys: !!includeKeys,
    settings: s,
    ...(addonStorage ? { addonStorage } : {}),
    blockedUntouched,
    scores,
  };
}

async function importBackup(bundle) {
  if (!bundle || typeof bundle !== 'object') throw new Error('Invalid backup JSON');
  const incoming = bundle.settings && typeof bundle.settings === 'object' ? bundle.settings : bundle.filters ? bundle : null;
  if (!incoming) throw new Error('Backup JSON has no settings object');

  // Preserve existing local API keys if the imported backup had them blanked out.
  const cur = await getSettings();
  const merged = structuredClone(incoming);
  if (merged.jev && !merged.jev.apiKey && cur.jev?.apiKey) merged.jev.apiKey = cur.jev.apiKey;
  if (merged.cfjev && !merged.cfjev.apiToken && cur.cfjev?.apiToken) merged.cfjev.apiToken = cur.cfjev.apiToken;
  if (merged.anthropic && !merged.anthropic.apiKey && cur.anthropic?.apiKey) merged.anthropic.apiKey = cur.anthropic.apiKey;
  if (merged.openai && !merged.openai.apiKey && cur.openai?.apiKey) merged.openai.apiKey = cur.openai.apiKey;
  if (merged.backup && !merged.backup.apiKey && cur.backup?.apiKey && merged.backup.baseUrl === cur.backup.baseUrl) merged.backup.apiKey = cur.backup.apiKey;
  if (merged.pangram && !merged.pangram.apiKey && cur.pangram?.apiKey) merged.pangram.apiKey = cur.pangram.apiKey;
  merged.schema = Number(incoming.schema) || 2;
  delete merged.agreed; // agreeing is done on this browser, not carried in by a file

  await patchSettings(merged);
  if (bundle.addonStorage && typeof bundle.addonStorage === 'object') {
    await chrome.storage.local.set({ addonStorage: bundle.addonStorage, addonStoragePending: bundle.addonStorage });
    broadcast({ t: 'restoreAddonStorage', addonStorage: bundle.addonStorage });
  }
  const importedPosts = Array.isArray(bundle.blockedUntouched) ? await db.putPostsRaw(bundle.blockedUntouched) : 0;
  let importedScores = 0;
  if (Array.isArray(bundle.scores) && bundle.scores.length) {
    const valid = bundle.scores.filter((r) => r && typeof r.k === 'string' && typeof r.p === 'number');
    if (valid.length) {
      await db.putScores(valid);
      importedScores = valid.length;
    }
  }
  return { ok: true, importedPosts, importedScores };
}

async function testJudge(post) {
  const s = await getSettings();
  const filters = activeFilters(s);
  const p = {
    id: '0',
    text: String(post?.text || ''),
    author: { handle: String(post?.handle || 'someone'), name: String(post?.name || ''), followers: post?.followers ?? null },
    media: Array.isArray(post?.media) ? post.media : [],
    ctx: post?.reply ? 'reply' : 'timeline',
  };
  const text = describePost(p, s.context, null);
  if (!filters.length) return { text, error: 'No filters are switched on.' };
  const t0 = Date.now();
  try {
    const res = await pipeline.ask(s, [{ post: p, text }], filters);
    db.bump({ calls: 1, tokensIn: res.usage.input, tokensOut: res.usage.output, cost: costOf(res.by, res) });
    const scores = res.scoresByPost[p.id] || {};
    if (!Object.keys(scores).length) throw new JudgeError(`${res.model} answered without usable scores`, 'bad');
    return { text, scores, verdict: decide(scores, filters, s, {}), usage: res.usage, model: res.model, reason: res.reason, fellBack: res.fellBack || null, ms: Date.now() - t0 };
  } catch (e) {
    return { text, error: e.message, kind: e.kind };
  }
}

/** "Try it now" next to the backup model: one made-up post, judged by the backup itself. */
async function testBackup() {
  const s = await getSettings();
  const filters = activeFilters(s);
  if (!filters.length) return { ok: false, error: 'No filters are switched on.' };
  const post = { id: '0', text: 'NO WAY he actually did this 😭😭 wait for the end #viral #fyp', author: { handle: 'someone', name: '' }, media: [], ctx: 'timeline' };
  const errors = [];
  for (const b of backupChoices(s)) {
    const t0 = Date.now();
    try {
      const r = await scoreMany(b, [{ post, text: describePost(post, s.context, null) }], filters);
      if (!Object.keys(r.scoresByPost[post.id] || {}).length) throw new JudgeError('no usable scores', 'bad');
      db.bump({ calls: 1, tokensIn: r.usage.input, tokensOut: r.usage.output, cost: costOf(b, r) });
      return { ok: true, model: r.model, judge: mainJudge(b), ms: Date.now() - t0, skipped: errors };
    } catch (e) {
      errors.push(`${JUDGE_NAMES[mainJudge(b)] || 'Backup'}: ${e.message}`);
    }
  }
  return { ok: false, error: errors.join(' · ') || 'No backup to try.' };
}

/** Re-judge recent archived posts with the current filters (cached probabilities are reused). */
async function replay(limit) {
  const s = await getSettings();
  const recs = await db.recentPosts({ limit, filter: (r) => r.verdict && r.verdict.src !== 'rule' && typeof r.text === 'string' });
  const out = [];
  const queue = recs.slice();
  async function worker() {
    while (queue.length) {
      const r = queue.shift();
      const post = {
        id: r.id,
        text: r.text,
        author: { ...(r.author || {}) },
        media: r.media || [],
        card: r.card || null,
        quote: r.quote ? { id: r.quote.id, text: r.quote.text, author: { handle: r.quote.handle } } : null,
        repost: r.repostBy ? { by: { handle: r.repostBy } } : null,
        promoted: !!r.promoted,
        ctx: r.ctx || 'timeline',
        counts: r.counts || null,
      };
      const results = [];
      await pipeline.judge(null, { op: r.op || 'HomeTimeline', posts: [post], replay: true }, (verdicts) => {
        if (verdicts[r.id]) results.push(verdicts[r.id]);
      });
      const after = results[results.length - 1];
      if (after) {
        out.push({
          id: r.id,
          url: r.url,
          handle: r.author?.handle || '',
          text: (r.text || '').slice(0, 200),
          before: r.verdict?.action || 'show',
          after: after.action,
          reasons: after.reasons || [],
          label: r.label || null,
        });
      }
    }
  }
  await Promise.all([worker(), worker(), worker(), worker()]);
  return { judged: out.length, changed: out.filter((x) => x.before !== x.after), all: out };
}

// Housekeeping once a day: drop old unlabeled posts and stale cached scores.
(async () => {
  try {
    const { lastPrune = 0 } = await chrome.storage.local.get('lastPrune');
    if (Date.now() - lastPrune > 864e5) {
      const s = await getSettings();
      await db.prune(s.archive?.retentionDays || 180);
      await chrome.storage.local.set({ lastPrune: Date.now() });
    }
  } catch (e) {
    console.warn('[firewall] prune failed', e);
  }
})();
