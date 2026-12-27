// Feed Firewall settings page. Reads/writes settings in chrome.storage.local and reads the archive straight from
// IndexedDB (same extension origin as the service worker). This file starts it: switches, tabs, overview, and On X modes.

import { getSettings, invalidateSettings, SCOPES, SETTINGS_KEY, aiRemovesPosts, allOn, cardsPanelOn, filterOn, moduleOn, switchPatch } from '../shared/settings.js';
import { compactNum } from '../shared/util.js';
import * as db from '../shared/db.js';
import { $, $$, S, bindFields, btn, busy, el, hooks, money, pct, saveNow, saving, scheduleSave, send, setS, toast } from './core.js';
import { autoPick, checkPermission, enhanceModelSelects, fillAllModelSelects, initOpenaiPreset, judgeSummary, needsKey, refreshSummaries, renderAllSegs, renderBackup, renderCodexControls, renderJudgeSees, renderSampling, segOptions, showBackend, syncOpenaiPreset, updateHint, updateRemoveBtn } from './judge.js';
import { autoStartReady, bridgeInfo, bridgeOnline, flashSetupBanner, lastStatus, launchedByText, loadAutostart, loadBridgeStatus, nativeInfo, needsSetup, renderBridgeAll, renderLimits, startBridgeNow, statusAt, updateProviderView } from './bridge.js';
import { renderActNote, renderFilters, renderRuleActs, renderRulesScopeSummary, renderScopes, syncFilterView } from './filters.js';
import { loadArchive, renderLearningStatus, renderSweep, updateStampPreview } from './archive.js';
import { buildSearchIndex } from './search.js';

// ------------------------------------------------------------ the four switches

let xState = null; // what runs in the X tab: { xrev, grabber } as 'bundled' | 'twice' | 'userscript' | 'off'
const switchOn = (key) => (key === 'all' ? allOn(S) : key === 'judge' ? filterOn(S) : moduleOn(S, key));
function renderSwitches() {
  for (const cb of $$('[data-switch]')) {
    cb.checked = switchOn(cb.dataset.switch);
    if (cb.dataset.bound) continue;
    cb.dataset.bound = '1';
    cb.addEventListener('change', async () => {
      Object.assign(S, switchPatch(S, cb.dataset.switch, cb.checked));
      renderSwitches();
      refreshSummaries();
      await saveNow();
      renderAddons();
    });
  }
  const runs = (k) => ['bundled', 'twice'].includes(xState?.[k]);
  // Live pause handles Post logger when already loaded; reload is only needed if xrev changed or Post logger wasn't loaded.
  const late = xState
    ? [
        ['xrev', 'xrev', runs('xrev') !== moduleOn(S, 'xrev')],
        ['grabber', 'the post logger', !runs('grabber') && moduleOn(S, 'grabber')],
      ].filter(([, , diff]) => diff)
    : [];
  $('#reloadBar').hidden = !late.length;
  $('#reloadText').textContent = late.length ? `Reload X to switch ${late.map(([k, name]) => `${name} ${moduleOn(S, k) ? 'on' : 'off'}`).join(' and ')}.` : '';
}
$('#reloadX').addEventListener('click', (e) =>
  busy(e.currentTarget, async () => {
    await saveNow();
    const r = await send({ t: 'reloadX' });
    toast(r?.tabs ? `Reloaded ${r.tabs} X tab${r.tabs === 1 ? '' : 's'}` : 'No X tab is open');
    xState = null;
    renderSwitches();
    setTimeout(renderAddons, 6000);
  }),
);

// ------------------------------------------------------------ caught-post destination & hold status

export function renderKeep() {
  if (!S) return;
  const cur = S.keepInFeed ? 'both' : cardsPanelOn(S) ? 'cards' : 'log';
  for (const r of $$('input[name="keepMode"]')) r.checked = r.value === cur;
  if ($('#cardsOptsBox')) $('#cardsOptsBox').hidden = cur !== 'cards';
  if ($('#previewOptsBox')) $('#previewOptsBox').hidden = cur !== 'both';
  const note = $('#holdModeNote');
  if (note) {
    if (S.keepInFeed) {
      note.textContent = 'Preview mode is active: new posts show right away and are marked in place when the judge answers.';
    } else if (!Number(S.holdMs)) {
      note.textContent = 'Set to never: new posts show right away and are hidden or marked once the judge answers.';
    } else if (aiRemovesPosts(S)) {
      note.textContent = 'Active: posts are held up to this limit before X renders them so caught posts vanish before appearing.';
    } else {
      note.textContent = 'Currently bypassed: none of your active AI filters remove posts from the feed (all mark in place), so new posts show immediately.';
    }
  }
  renderActNote();
}

for (const r of $$('input[name="keepMode"]')) {
  r.addEventListener('change', () => {
    if (!r.checked) return;
    const val = r.value;
    S.keepInFeed = val === 'both';
    S.board = { ...(S.board || {}), on: val === 'cards', min: false };
    renderKeep();
    scheduleSave();
  });
}

let baseTimer = 0;
function onFieldChange(path, input) {
  if (path === 'backend') showBackend();
  if (path.startsWith('context.') || path.startsWith('intel.') || path === 'backend') renderJudgeSees();
  if (path.startsWith('sampling.')) renderSampling();
  if (path === 'ui.filterView') syncFilterView();
  if (path === 'dailyTokenBudget') renderTokenMeter();
  if (path.startsWith('rules.')) {
    renderRuleActs();
    renderRulesScopeSummary();
  }
  if (path.startsWith('board.') || path === 'keepInFeed' || path === 'keepStyle' || path === 'holdMs') renderKeep();
  if (path === 'openai.baseUrl') {
    syncOpenaiPreset();
    fillAllModelSelects();
    checkPermission();
  }
  if (input.dataset.catalog) updateRemoveBtn(input);
  if (path === 'backup.on') {
    S.backup.answer = null; // the switch overrules what you answered in the notice
    renderLimits();
  }
  if (/^(bridge\.provider|backend|openai\.|bridge\.neverUse)/.test(path)) renderBackup();
  if (path === 'bridge.codexModel') renderCodexControls();
  if (path === 'bridge.provider') updateProviderView();
  if (path === 'bridge.autoStart') renderBridgeAll();
  if (path === 'bridge.baseUrl') {
    clearTimeout(baseTimer);
    baseTimer = setTimeout(() => loadBridgeStatus(true), 900);
  }
  if (['ui.stampAngle', 'ui.stampText', 'ui.caughtTint', 'ui.caughtGlow'].includes(path)) updateStampPreview();
  if (path === 'pangram.enabled') updatePangramTag();
  if (segOptions[path]) updateHint(path);
  refreshSummaries();
}

function updatePangramTag() {
  const tag = $('#pangramStateTag');
  if (tag && S) {
    tag.textContent = S.pangram?.enabled ? 'On' : 'Off';
    tag.className = 'tag' + (S.pangram?.enabled ? ' good' : '');
  }
}

// ------------------------------------------------------------ tabs & sub-tabs

export function setArchiveSub(sub) {
  const isTune = sub === 'tune';
  $('#archSubPosts').hidden = isTune;
  $('#archSubTune').hidden = !isTune;
  for (const r of $$('input[name="archSub"]')) r.checked = r.value === (isTune ? 'tune' : 'posts');
  if (isTune) renderSweep();
  else loadArchive(true);
}
for (const r of $$('input[name="archSub"]')) {
  r.addEventListener('change', () => {
    if (r.checked) setArchiveSub(r.value);
  });
}

export function showTab(rawName, toTop = false) {
  let name = rawName;
  let scrollTarget = null;
  if (name === 'where') {
    name = 'filters';
    scrollTarget = '#scopesCard';
  } else if (name === 'addons') {
    name = 'onpage';
    scrollTarget = '#addonsCard';
  } else if (name === 'tune') {
    name = 'archive';
  }
  if (toTop) window.scrollTo({ top: 0 });
  for (const t of $$('.tabs button')) t.setAttribute('aria-selected', String(t.dataset.tab === name));
  for (const p of $$('[data-panel]')) p.hidden = p.dataset.panel !== name;
  history.replaceState(null, '', `#${rawName === 'tune' ? 'tune' : name}`);
  if (name === 'overview') renderOverview();
  if (name === 'judge') {
    if (S.backend === 'bridge') loadBridgeStatus(false);
    renderJudgeSees();
    renderSampling();
  }
  if (name === 'filters') renderActNote();
  if (name === 'rules') renderRulesScopeSummary();
  if (name === 'archive') setArchiveSub(rawName === 'tune' ? 'tune' : $('input[name="archSub"]:checked')?.value || 'posts');
  if (name === 'onpage') {
    renderKeep();
    renderAddons();
  }
  if (scrollTarget) requestAnimationFrame(() => $(scrollTarget)?.scrollIntoView({ behavior: 'smooth', block: 'start' }));
}
for (const t of $$('.tabs button')) {
  t.addEventListener('click', () => {
    showTab(t.dataset.tab);
    window.scrollTo({ top: 0 });
  });
}

let resetChipTimer = 0;
$('#resetChip').addEventListener('click', (e) => {
  const b = e.currentTarget;
  S.ui = { ...S.ui, chip: null, panel: null, panelHeight: 0, panelWidth: 380, chipMini: false, showChip: true };
  bindFields();
  scheduleSave();
  b.textContent = 'Reset ✓';
  clearTimeout(resetChipTimer);
  resetChipTimer = setTimeout(() => {
    b.textContent = 'Reset dock & window position';
  }, 1500);
});

for (const b of $$('.hold-preset')) {
  b.addEventListener('click', () => {
    S.holdMs = Number(b.dataset.ms) || 3000;
    bindFields();
    renderKeep();
    scheduleSave();
    toast(`Pre-render hold set to ${(S.holdMs / 1000).toFixed(1)} s`);
  });
}

// ------------------------------------------------------------ overview

export function renderChecklist() {
  const ul = $('#checklist');
  if (!ul || !S) return;
  ul.textContent = '';
  const item = (state, title, detail, actions = []) => {
    const li = el('li');
    const icon = el('span', `ck-icon ${state}`, state === 'ok' ? '✓' : state === 'bad' ? '!' : state === 'warn' ? '!' : '–');
    const body = el('div', 'ck-body');
    body.append(el('span', 'ck-title', title));
    if (detail) body.append(el('span', 'ck-detail', detail));
    li.append(icon, body, ...actions);
    ul.append(li);
  };

  item(
    filterOn(S) ? 'ok' : 'off',
    filterOn(S) ? 'The judge is on' : allOn(S) ? 'The judge is off' : 'Everything is off',
    filterOn(S) ? 'Posts on X are judged and filtered as they load.' : 'Nothing is filtered until you switch it back on.',
    filterOn(S)
      ? []
      : [
          btn('Turn on', 'primary', () => {
            Object.assign(S, switchPatch(S, allOn(S) ? 'judge' : 'all', true));
            bindFields();
            scheduleSave();
          }),
        ],
  );

  const judgeTitle = `Judge: ${judgeSummary()}`;
  if (S.backend === 'bridge') {
    if (bridgeOnline === true) {
      const pick = autoPick();
      item(pick ? 'ok' : 'bad', judgeTitle, pick ? `Bridge running, ${launchedByText(bridgeInfo.launchedBy)}.` : 'The bridge is running, but no subscription is logged in.', pick ? [] : [btn('Log in…', 'primary', () => showTab('judge', true))]);
    } else if (bridgeOnline === false && needsSetup()) {
      item('bad', judgeTitle, "The bridge isn't running, and Feed Firewall isn't allowed to start it until you do the one-time step at the top of this page.", [btn('Show me', 'primary', flashSetupBanner)]);
    } else if (bridgeOnline === false) {
      const auto = autoStartReady();
      item(auto ? 'warn' : 'bad', judgeTitle, auto ? "The bridge isn't running; it starts by itself when X needs it." : "The bridge isn't running and won't start by itself.", [
        btn('Start now', 'primary', (e) => startBridgeNow(e.currentTarget)),
        ...(auto ? [] : [btn('Settings', '', () => showTab('judge', true))]),
      ]);
    } else {
      item('warn', judgeTitle, 'Checking the bridge…');
    }
    if (nativeInfo && !needsSetup()) {
      if (nativeInfo.ok) {
        item(S.bridge?.autoStart === false ? 'off' : 'ok', S.bridge?.autoStart === false ? 'Auto-start is switched off' : 'Auto-start is on', S.bridge?.autoStart === false ? 'Start the bridge yourself, or switch auto-start back on (Judge tab).' : 'The bridge starts silently whenever Feed Firewall needs it.');
      } else {
        item('warn', "Auto-start isn't set up", nativeInfo.error || '', [btn('Set up', '', () => showTab('judge', true))]);
      }
    }
  } else if (S.backend === 'none') {
    item('ok', 'Judge: rules only', 'No AI calls; only the free rules filter posts.', [btn('Choose an AI judge', '', () => showTab('judge', true))]);
  } else {
    const need = needsKey();
    item(need ? 'bad' : 'ok', judgeTitle, need ? `${need} to start filtering with the AI judge. Rules already work without one.` : 'Ready.', need ? [btn('Open the Judge tab', 'primary', () => showTab('judge', true))] : []);
  }

  const on = (S.filters || []).filter((f) => f && f.enabled && String(f.question || '').trim());
  if (S.backend !== 'none') {
    item(on.length ? 'ok' : 'warn', on.length ? `${on.length} filter${on.length === 1 ? '' : 's'} on` : 'No AI filters are on', on.length ? on.map((f) => f.name || f.id).join(' · ') : 'Only the free rules will filter posts.', [btn('Edit filters', '', () => showTab('filters', true))]);
  }

  const ops = Object.keys(SCOPES).filter((k) => S.scopes?.[k]);
  item(ops.length ? 'ok' : 'warn', `Filtering ${ops.length} of ${Object.keys(SCOPES).length} timelines`, ops.length ? ops.map((k) => SCOPES[k]).join(' · ') : 'Nothing is in scope.', [btn('Change', '', () => showTab('where'))]);
}

$('#refreshChecklist')?.addEventListener('click', (e) =>
  busy(e.currentTarget, async () => {
    if (S.backend === 'bridge') await loadBridgeStatus(true);
    else await loadAutostart();
    renderOverview();
  }),
);

/** Today's input tokens against the daily budget. */
async function renderTokenMeter() {
  const box = $('#tokenMeter');
  if (!box) return;
  const t = (await db.getDays(1).catch(() => []))[0] || {};
  const used = t.tokensIn || 0;
  const budget = Number(S.dailyTokenBudget) || 0;
  box.textContent = '';
  const head = el('div', 'tm-head');
  head.append(el('b', '', `${compactNum(used)} input tokens today`), el('span', 'muted', budget > 0 ? `of ${compactNum(budget)} (${pct(Math.min(1, used / budget))})` : 'no daily limit'));
  box.append(head);
  if (budget > 0) {
    const bar = el('div', 'tm-bar');
    const fill = el('i');
    const share = Math.min(1, used / budget);
    fill.style.width = `${share * 100}%`;
    bar.classList.toggle('warn', share >= 0.8);
    bar.append(fill);
    box.append(bar);
  }
  box.append(
    el(
      'p',
      'muted small',
      "Counted from what each judge reports. The Subscription Bridge reports no counts, so for it this is estimated the way GPT-style tokenizers count (the posts and questions sent; the CLI's own built-in instructions are not included). When the budget is reached the judge pauses until tomorrow.",
    ),
  );
}

async function renderOverview() {
  renderChecklist();
  renderTokenMeter();
  if (S.backend === 'bridge' && bridgeOnline === null) loadBridgeStatus(false);
  const days = await db.getDays(14);
  const t = days[days.length - 1] || {};
  // Include hidden, collapsed, and stamped/blurred/labelled catches in the daily caught total.
  const caught = (t.hidden || 0) + (t.collapsed || 0) + (t.labelled || 0);
  const box = $('#todayStats');
  box.textContent = '';
  const stat = (v, k) => {
    const s = el('div', 'stat');
    s.append(el('div', 'v', v), el('div', 'k', k));
    box.append(s);
  };
  stat(compactNum(t.seen || 0), 'posts judged today');
  stat(`${compactNum(caught)}${t.seen ? ` · ${pct(caught / t.seen)}` : ''}`, 'caught today');
  stat(compactNum(t.stripped || 0), 'removed before X drew them');
  stat(`${compactNum(t.byRule || 0)} / ${compactNum(t.byJudge || 0)}`, 'by rules / by judge');
  stat(compactNum(t.tokensIn || 0), S.dailyTokenBudget > 0 ? `input tokens today of ${compactNum(S.dailyTokenBudget)} (${pct(Math.min(1, (t.tokensIn || 0) / S.dailyTokenBudget))})` : 'input tokens today');
  stat(money(t.cost || 0), 'estimated cost today');
  const month = days.reduce((a, d) => a + (d.cost || 0), 0);
  stat(money(month), 'cost, last 14 days');
  stat(t.calls ? `${Math.round((t.ms || 0) / t.calls)} ms` : '-', 'average judge time');

  const chart = $('#dayChart');
  chart.textContent = '';
  const max = Math.max(1, ...days.map((d) => d.seen || 0));
  for (const d of days) {
    const col = el('div', 'col');
    const bar = el('div', 'bar');
    bar.style.height = `${((d.seen || 0) / max) * 100}%`;
    const f = (d.hidden || 0) + (d.collapsed || 0) + (d.labelled || 0);
    const inner = document.createElement('i');
    inner.style.height = d.seen ? `${Math.min(100, (f / d.seen) * 100)}%` : '0';
    bar.append(inner);
    bar.title = `${d.day}: ${d.seen || 0} judged, ${f} caught`;
    col.append(bar, el('div', 'lbl', d.day.slice(5)));
    chart.append(col);
  }
  try {
    const st = await send({ t: 'status' });
    $('#statusLine').textContent = st && st.status ? `Judge status: ${st.status.msg}` : '';
    $('#statusLine').classList.toggle('warn-text', !!st?.status?.warn);
  } catch {
    $('#statusLine').textContent = '';
  }
  renderBridgeLog();
}

async function renderBridgeLog(force = false) {
  const pre = $('#bridgeLog');
  if (!pre) return;
  try {
    const st = !force && bridgeOnline === false && Date.now() - statusAt < 15000 ? lastStatus : await send({ t: 'bridgeStatus', refresh: false });
    if (!st || !st.ok) {
      pre.textContent = `The bridge isn't running${S.backend === 'bridge' ? (needsSetup() ? ': do the one-time step at the top of the page.' : autoStartReady() ? '; it starts by itself when X needs it.' : '.') : '.'}`;
      return;
    }
    const list = Array.isArray(st.recentBatches) ? st.recentBatches.slice().reverse() : [];
    if (!list.length) {
      pre.textContent = `Bridge v${st.version || ''} online on port ${st.port} (${launchedByText(st.launchedBy)}): no batches judged in this run yet. Scroll x.com or click "Run test post" on the AI Judge tab.`;
      return;
    }
    pre.textContent = list
      .slice(0, 20)
      .map((b) =>
        b.ok
          ? `[${b.at}] #${b.batch || '?'} · ${b.model} · ${b.posts} posts · ${b.slop} look like slop · ${b.ms} ms`
          : `[${b.at}] ERROR (${b.model}, ${b.posts} posts): ${b.error || 'failed'}`,
      )
      .join('\n');
  } catch (e) {
    pre.textContent = `Could not query bridge: ${e.message}`;
  }
}

$('#refreshOverviewLog')?.addEventListener('click', (e) => busy(e.currentTarget, () => renderBridgeLog(true)));

$('#exportBackupBtn')?.addEventListener('click', async () => {
  const msg = $('#backupMsg');
  const includeKeys = !!$('#expIncludeKeys')?.checked;
  const includeBlocked = $('#expIncludeBlocked')?.checked !== false;
  try {
    const bundle = await send({ t: 'exportBackup', includeKeys, includeBlocked });
    if (!bundle || bundle.error) throw new Error(bundle?.error || 'Export failed');
    const blob = new Blob([JSON.stringify(bundle, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `feed-firewall-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
    if (msg) {
      msg.hidden = false;
      msg.textContent = `Exported all settings + ${(bundle.blockedUntouched || []).length} untouched blocked posts (${includeKeys ? 'with API keys' : 'API keys omitted'}).`;
    }
  } catch (e) {
    if (msg) {
      msg.hidden = false;
      msg.textContent = `Export failed: ${e.message}`;
    }
  }
});

$('#importBackupBtn')?.addEventListener('click', () => $('#importBackupFile')?.click());
$('#importBackupFile')?.addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  const msg = $('#backupMsg');
  try {
    const bundle = JSON.parse(await file.text());
    const r = await send({ t: 'importBackup', bundle });
    if (!r || r.error) throw new Error(r?.error || 'Import failed');
    invalidateSettings();
    setS(structuredClone(await getSettings()));
    rerenderAll();
    if (msg) {
      msg.hidden = false;
      msg.textContent = `Imported all settings + ${r.importedPosts || 0} untouched blocked posts (${r.importedScores || 0} cached scores).`;
    }
  } catch (err) {
    if (msg) {
      msg.hidden = false;
      msg.textContent = `Import failed: ${err.message}`;
    }
  }
});

// ------------------------------------------------------------ start

function measureHeader() {
  const h = $('.top')?.offsetHeight || 58;
  document.documentElement.style.setProperty('--top-h', `${h}px`);
}
addEventListener('resize', measureHeader, { passive: true });

function rerenderAll() {
  renderJudgeSees();
  renderSampling();
  renderRuleActs();
  syncOpenaiPreset();
  fillAllModelSelects();
  bindFields();
  fillAllModelSelects();
  renderAllSegs();
  updateStampPreview();
  updatePangramTag();
  renderLearningStatus();
  renderFilters();
  renderScopes();
  renderKeep();
  showBackend();
}

/** Add-ons: what runs in your X tab (the bundled copies, or still the Tampermonkey ones). */
async function renderAddons() {
  let st = null;
  try {
    st = (await send({ t: 'moduleStatus' }))?.state || null;
  } catch {}
  xState = st;
  renderSwitches();
  const words = {
    bundled: ['Running', 'ok'],
    twice: ['Running twice', 'warn'],
    userscript: ['Tampermonkey copy', 'warn'],
    off: ['Off', 'off'],
  };
  const dup = [];
  for (const [key, label] of [['xrev', 'xrev'], ['grabber', 'Tweet Grabber']]) {
    const want = moduleOn(S, key);
    const seen = st?.[key] || '';
    const [text, cls] = !st ? (want ? ['On (open X to check)', 'ok'] : ['Off', 'off']) : words[seen] || ['Unknown', 'off'];
    const pill = $(key === 'xrev' ? '#xrevState' : '#grabberState');
    pill.textContent = text;
    pill.className = `pill-state ${cls}`;
    if (seen === 'twice' || seen === 'userscript') dup.push(label);
  }
  const box = $('#addonsDup');
  box.hidden = !dup.length;
  box.textContent = dup.length
    ? `${dup.join(' and ')} ${dup.length > 1 ? 'are' : 'is'} also running from Tampermonkey. Turn ${dup.length > 1 ? 'those userscripts' : 'that userscript'} off in Tampermonkey (Feed Firewall includes ${dup.length > 1 ? 'them' : 'it'} now) and reload X, or two copies will both hook X's data and show two buttons.`
    : '';
  $('#addonsBadge').hidden = !dup.length;
}

/** The first-start screen: nothing is read or filtered before the person agrees. */
function showWelcome() {
  $('#welcome').hidden = S.agreed !== false;
  if (S.agreed === false) $('#wAgree').focus();
}
$('#wAgree').addEventListener('click', (e) =>
  busy(e.currentTarget, async () => {
    S.agreed = true;
    await saveNow();
    showWelcome();
    rerenderAll();
    renderSwitches();
    refreshSummaries();
    showTab('judge', true);
    toast('Feed Firewall is on. Pick an AI judge here, or keep Rules only. Then reload X.', 7000);
  }),
);
$('#wLater').addEventListener('click', () => {
  $('#wNote').hidden = false;
  window.close();
});

async function init() {
  const ver = chrome.runtime.getManifest?.().version;
  if (ver && $('#extVer')) $('#extVer').textContent = `v${ver}`;
  if ($('#extId')) $('#extId').textContent = chrome.runtime.id || '?';
  setS(structuredClone(await getSettings()));
  enhanceModelSelects();
  initOpenaiPreset();
  fillAllModelSelects();
  bindFields();
  fillAllModelSelects();
  renderAllSegs();
  updateStampPreview();
  updatePangramTag();
  renderLearningStatus();
  showBackend();
  renderFilters();
  renderScopes();
  renderJudgeSees();
  renderSampling();
  renderRuleActs();
  renderKeep();
  checkPermission();
  updateProviderView();
  measureHeader();
  buildSearchIndex();
  if (S.backend !== 'bridge') loadAutostart();
  const tab = location.hash.slice(1);
  const validTabs = ['overview', 'judge', 'filters', 'rules', 'onpage', 'archive', 'where', 'addons', 'tune'];
  showTab(validTabs.includes(tab) ? tab : needsKey() && S.backend !== 'bridge' ? 'judge' : 'overview');
  renderAddons();
  showWelcome();
}

chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== 'local' || !changes[SETTINGS_KEY] || saving) return;
  invalidateSettings();
  getSettings().then((s) => {
    setS(structuredClone(s));
    rerenderAll();
    refreshSummaries();
    showWelcome();
  });
});

Object.assign(hooks, {
  saved() {
    renderKeep();
    refreshSummaries();
  },
  fieldChanged: onFieldChange,
  fieldsBound() {
    for (const path of Object.keys(segOptions)) updateHint(path);
    renderSwitches();
    renderBackup();
    syncFilterView();
  },
});
init();
