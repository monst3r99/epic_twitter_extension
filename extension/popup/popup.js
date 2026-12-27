// Feed Firewall toolbar popup: quick status, switches, caught-post destination, and filters.

import { getSettings, saveSettings, invalidateSettings, SETTINGS_KEY, allOn, applyLinkedActions, cardsPanelOn, filterOn, moduleOn, switchPatch } from '../shared/settings.js';
import { compactNum } from '../shared/util.js';
import * as db from '../shared/db.js';

const $ = (sel) => document.querySelector(sel);
const $$ = (sel) => [...document.querySelectorAll(sel)];
const send = (msg) => chrome.runtime.sendMessage(msg);
const money = (x) => (x >= 1 ? `$${x.toFixed(2)}` : x >= 0.01 ? `$${x.toFixed(3)}` : x > 0 ? `$${x.toFixed(4)}` : '$0');

const PROV_NAME = { claude: 'Claude', codex: 'ChatGPT', agy: 'Antigravity', gemini: 'Gemini' };
const AUTO_ORDER = ['claude', 'codex', 'agy', 'gemini'];
const FILTER_ACTIONS = [
  ['hide', 'Hide'],
  ['collapse', 'Collapse'],
  ['stamp', 'SLOP stamp'],
  ['blur_stamp', 'Blur + stamp'],
  ['blur', 'Blur'],
  ['label', 'Label'],
];

let S = null;
let bridgeInfo = null;
let bridgeChecked = false;
let nativeInfo = null;
let swStatus = null;

async function openSettings(tab = '') {
  const url = chrome.runtime.getURL(`options/options.html${tab ? '#' + tab : ''}`);
  if (chrome.tabs?.create) {
    try {
      await chrome.tabs.create({ url });
      if (!chrome._shim) window.close();
      return;
    } catch {}
  }
  chrome.runtime.openOptionsPage?.();
  if (!chrome._shim) window.close();
}

function autoPick() {
  const provs = bridgeInfo?.providers || {};
  return AUTO_ORDER.find((k) => provs[k]?.installed && provs[k]?.loggedIn) || null;
}

function judgeLabel() {
  const b = S.bridge || {};
  switch (S.backend) {
    case 'bridge': {
      const p = b.provider || 'auto';
      const k = p === 'auto' ? autoPick() : p;
      if (!k) return 'Subscription Bridge';
      const model = k === 'claude' ? b.claudeModel || 'haiku' : k === 'codex' ? b.codexModel || 'default' : k === 'agy' ? b.agyModel : b.geminiModel;
      return `${PROV_NAME[k] || k} · ${model}`;
    }
    case 'jev':
      return `Jev · ${S.jev?.model || 'jev-latest'}`;
    case 'cfjev':
      return 'Cloudflare Jev';
    case 'anthropic':
      return `Claude API · ${S.anthropic?.model || ''}`;
    case 'openai':
      return `OpenAI API · ${S.openai?.model || ''}`;
    default:
      return 'Rules only (no AI)';
  }
}

function renderJudge() {
  const dot = $('#jDot');
  const title = $('#jTitle');
  const sub = $('#jSub');
  const act = $('#jAct');
  title.textContent = judgeLabel();
  act.hidden = true;
  act.onclick = null;
  sub.className = 'sc-sub';

  if (!filterOn(S)) {
    dot.className = 'dot';
    sub.textContent = allOn(S) ? 'The judge is off' : 'Everything is off';
    return;
  }
  if (S.backend === 'none') {
    dot.className = 'dot ok';
    sub.textContent = 'Only free rules active';
    return;
  }
  if (S.backend === 'bridge') {
    if (!bridgeChecked) {
      dot.className = 'dot warn';
      sub.textContent = 'Checking local bridge…';
      return;
    }
    if (bridgeInfo) {
      const pick = autoPick();
      if (!pick) {
        dot.className = 'dot bad';
        sub.textContent = 'Bridge running · log in to a subscription';
        sub.classList.add('bad');
        act.hidden = false;
        act.textContent = 'Log in';
        act.onclick = () => openSettings('judge');
      } else if (swStatus?.warn) {
        dot.className = 'dot warn';
        sub.textContent = swStatus.msg || 'Using backup subscription';
        sub.classList.add('warn');
      } else {
        dot.className = 'dot ok';
        sub.textContent = (swStatus?.ok && swStatus.msg) || 'Bridge running';
      }
      return;
    }
    if (nativeInfo?.ok && S.bridge?.autoStart !== false) {
      dot.className = 'dot warn';
      sub.textContent = 'Bridge idle (starts automatically on X)';
      act.hidden = false;
      act.textContent = 'Start';
      act.onclick = async () => {
        act.disabled = true;
        act.textContent = 'Starting…';
        await send({ t: 'bridgeStart' }).catch(() => null);
        act.disabled = false;
        await checkBridge();
      };
    } else {
      dot.className = 'dot bad';
      sub.textContent = 'Bridge offline · needs one-time setup';
      sub.classList.add('bad');
      act.hidden = false;
      act.textContent = 'Set up';
      act.onclick = () => openSettings('judge');
    }
    return;
  }

  const missingKey =
    (S.backend === 'jev' && !S.jev?.apiKey) ||
    (S.backend === 'cfjev' && (!S.cfjev?.accountId || !S.cfjev?.apiToken)) ||
    (S.backend === 'anthropic' && !S.anthropic?.apiKey) ||
    (S.backend === 'openai' && !S.openai?.apiKey && !/^http:\/\/(localhost|127\.0\.0\.1)/.test(S.openai?.baseUrl || ''));
  if (missingKey) {
    dot.className = 'dot bad';
    sub.textContent = 'API key needed in Judge settings';
    sub.classList.add('bad');
    act.hidden = false;
    act.textContent = 'Add key';
    act.onclick = () => openSettings('judge');
  } else {
    dot.className = swStatus && !swStatus.ok ? 'dot bad' : 'dot ok';
    sub.textContent = swStatus?.msg || 'Ready';
    if (swStatus && !swStatus.ok) sub.classList.add('bad');
  }
}

function renderKeepMode() {
  const sel = $('#keepMode');
  if (!sel || !S) return;
  sel.value = S.keepInFeed ? 'both' : cardsPanelOn(S) ? 'cards' : 'log';
}

function renderFilters() {
  const sec = $('#filtersSec');
  sec.hidden = S.backend === 'none';
  if (S.backend === 'none') return;
  const list = $('#filterList');
  list.textContent = '';
  const filters = Array.isArray(S.filters) ? S.filters : [];
  const nOn = filters.filter((f) => f && f.enabled).length;
  $('#filCount').textContent = `(${nOn} on)`;
  const linked = !!S.ui?.linkActions || filters.length < 2;
  const all = $('#allAct');
  all.textContent = '';
  for (const [val, txt] of [...FILTER_ACTIONS, ...(filters.length > 1 ? [['each', 'Different per filter']] : [])]) all.append(new Option(txt, val));
  all.value = linked ? filters[0]?.action || 'hide' : 'each';
  all.className = `act-${all.value}`;

  for (let i = 0; i < filters.length; i++) {
    const f = filters[i];
    if (!f) continue;
    const row = document.createElement('div');
    row.className = 'frow' + (f.enabled ? '' : ' off');
    const lab = document.createElement('label');
    lab.className = 'fsw';
    const cb = document.createElement('input');
    cb.type = 'checkbox';
    cb.checked = !!f.enabled;
    const name = document.createElement('span');
    name.className = 'fname';
    name.textContent = f.name || f.id;
    lab.append(cb, name);

    const sel = document.createElement('select');
    sel.className = `act-${f.action || 'hide'}`;
    sel.disabled = !f.enabled;
    sel.hidden = linked;
    sel.setAttribute('aria-label', `Action for ${f.name || f.id}`);
    for (const [val, txt] of FILTER_ACTIONS) sel.append(new Option(txt, val));
    sel.value = f.action || 'hide';

    cb.addEventListener('change', async () => {
      S.filters[i] = { ...S.filters[i], enabled: cb.checked };
      S = await saveSettings(S);
      renderFilters();
    });
    sel.addEventListener('change', async () => {
      S.filters[i] = { ...S.filters[i], action: sel.value };
      S = await saveSettings(S);
      renderFilters();
    });

    row.append(lab, sel);
    list.append(row);
  }
}

async function renderStats() {
  try {
    const t = (await db.today()) || {};
    const seen = t.seen || 0;
    const caught = (t.hidden || 0) + (t.collapsed || 0) + (t.labelled || 0);
    $('#stSeen').textContent = compactNum(seen);
    $('#stCaught').textContent = compactNum(caught);
    $('#stPct').textContent = seen ? `Caught (${Math.round((caught / seen) * 100)}%)` : 'Caught today';
    $('#stTok').textContent = compactNum(t.tokensIn || 0);
    $('#stCost').textContent = t.cost > 0 ? `Tokens (${money(t.cost)})` : 'Tokens today';
  } catch {}
}

async function checkBridge() {
  if (S.backend !== 'bridge') return;
  try {
    const [st, nat] = await Promise.all([
      send({ t: 'bridgeStatus', refresh: false }).catch(() => null),
      send({ t: 'autostartInfo' }).catch(() => null),
    ]);
    bridgeInfo = st && st.ok ? st : null;
    nativeInfo = nat || null;
  } finally {
    bridgeChecked = true;
    renderJudge();
  }
}

function renderAll() {
  renderSwitches();
  $('#showChip').checked = S.ui?.showChip !== false;
  renderKeepMode();
  renderJudge();
  renderFilters();
}

let xState = null; // which add-ons run in the X tab
function renderSwitches() {
  for (const cb of $$('[data-switch]')) {
    const k = cb.dataset.switch;
    cb.checked = k === 'all' ? allOn(S) : k === 'judge' ? filterOn(S) : moduleOn(S, k);
  }
  $('#allTxt').textContent = allOn(S) ? 'All on' : 'All off';
  const runs = (k) => ['bundled', 'twice'].includes(xState?.[k]);
  const needReload = xState && (runs('xrev') !== moduleOn(S, 'xrev') || (!runs('grabber') && moduleOn(S, 'grabber')));
  $('#reloadRow').hidden = !needReload;
}
for (const cb of $$('[data-switch]')) {
  cb.addEventListener('change', async () => {
    S = await saveSettings({ ...S, ...switchPatch(S, cb.dataset.switch, cb.checked) });
    renderAll();
  });
}
$('#reloadX').addEventListener('click', async () => {
  await send({ t: 'reloadX' });
  xState = null;
  renderSwitches();
});

$('#keepMode')?.addEventListener('change', async (e) => {
  const val = e.target.value;
  S.keepInFeed = val === 'both';
  S.board = { ...(S.board || {}), on: val === 'cards', min: false };
  S = await saveSettings(S);
  renderKeepMode();
});

$('#allAct').addEventListener('change', async (e) => {
  Object.assign(S, applyLinkedActions(S, e.target.value));
  S = await saveSettings(S);
  renderFilters();
});

$('#showChip').addEventListener('change', async (e) => {
  S.ui = { ...(S.ui || {}), showChip: e.target.checked };
  S = await saveSettings(S);
});

$('#openSettings').addEventListener('click', () => openSettings(''));
for (const b of $$('[data-open]')) {
  b.addEventListener('click', () => openSettings(b.dataset.open));
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[SETTINGS_KEY]) return;
  invalidateSettings();
  getSettings().then((next) => {
    S = structuredClone(next);
    renderAll();
  });
});

async function init() {
  const ver = chrome.runtime.getManifest?.().version;
  if (ver) $('#ver').textContent = `v${ver}`;
  S = structuredClone(await getSettings());
  if (S.agreed === false) {
    chrome.runtime.openOptionsPage(); // the first-start screen
    window.close();
    return;
  }
  renderAll();
  renderStats();
  send({ t: 'status' })
    .then((r) => {
      if (r?.status) {
        swStatus = r.status;
        renderJudge();
      }
    })
    .catch(() => {});
  send({ t: 'moduleStatus' })
    .then((r) => {
      xState = r?.state || null;
      renderSwitches();
    })
    .catch(() => {});
  if (S.backend === 'bridge') checkBridge();
}

init();
