// The settings page: choosing the judge, its model and effort, the backup model, what it sees, and trying it out.

import { EFFORTS, activeFilters, filterOn, backupChoices, mainJudge, JUDGE_NAMES } from '../shared/settings.js';
import { compactNum, estimateTokens } from '../shared/util.js';
import * as db from '../shared/db.js';
import { MODEL_CATALOGS, OPENAI_ENDPOINT_PRESETS, modelInfo, modelLine, modelNote } from '../shared/models.js';
import { BRIDGE_NEEDED, verLess } from '../background/autostart.js';
import { describePost } from '../shared/describe.js';
import { batchSizeFor } from '../background/backends.js';
import { $, $$, AUTO_ORDER, PROVIDERS, S, bindFields, bindInput, btn, busy, effortLabel, el, getPath, money, pct, saveNow, scheduleSave, send, setPath, syncInput } from './core.js';
import { bridgeInfo, bridgeOnline, loadBridgeStatus, maybeLoadBridgeStatus, nativeInfo, renderSetupBanner } from './bridge.js';
import { renderChecklist } from './options.js';

// ------------------------------------------------------------ segmented effort controls

export const segOptions = {}; // path -> [{ id, label, hint, warn }]

export function renderSeg(path, options) {
  const group = $(`[data-effort-group="${path}"]`);
  if (!group) return;
  // Same choices as last time: only sync the selection, so a status refresh doesn't rebuild (and flicker) the control.
  const sig = JSON.stringify(options);
  if (group.dataset.sig === sig && group.childElementCount) {
    for (const inp of $$('input', group)) syncInput(inp);
    updateHint(path);
    return;
  }
  group.dataset.sig = sig;
  segOptions[path] = options;
  group.textContent = '';
  for (const o of options) {
    const lab = el('label', 'seg-opt' + (o.warn ? ' warn' : ''));
    lab.title = o.hint || '';
    const inp = document.createElement('input');
    inp.type = 'radio';
    inp.name = `seg:${path}`;
    inp.value = o.id;
    inp.dataset.path = path;
    lab.append(inp, el('span', '', o.label));
    group.append(lab);
    syncInput(inp);
    bindInput(inp);
  }
  updateHint(path);
}

export function updateHint(path) {
  const h = $(`[data-hint-for="${path}"]`);
  if (!h) return;
  const cur = String(getPath(S, path) ?? '');
  const o = (segOptions[path] || []).find((x) => x.id === cur);
  h.textContent = o ? `${o.label}: ${o.hint || ''}` : '';
}

export function claudeEffortOptions() {
  const def = bridgeInfo?.providers?.claude?.defaultEffort;
  return EFFORTS.claude.map((o) => (o.id === '' && def ? { ...o, hint: `${o.hint} Currently: ${def}.` } : o));
}

function codexModelEntry() {
  const info = bridgeInfo?.providers?.codex;
  const list = Array.isArray(info?.modelInfo) ? info.modelInfo : [];
  const id = S.bridge?.codexModel || info?.defaults?.model || '';
  return { entry: list.find((m) => m && m.id === id) || null, id, defaults: info?.defaults || null };
}

function codexEffortOptions() {
  const { entry } = codexModelEntry();
  let opts;
  if (entry && Array.isArray(entry.efforts) && entry.efforts.length) {
    opts = entry.efforts.map((e) => {
      const slow = /^(ultra|persistent)$/.test(e.id);
      return {
        id: e.id,
        label: effortLabel(e.id),
        hint: `${e.description || ''}${e.id === entry.defaultEffort ? ` (${entry.label}'s default)` : ''}${slow ? ' Not useful for a feed filter: very slow.' : ''}`.trim(),
        warn: slow,
      };
    });
  } else {
    opts = EFFORTS.codexFallback.slice();
  }
  const cur = S.bridge?.codexEffort || 'low';
  if (!opts.some((o) => o.id === cur)) {
    opts.push({ id: cur, label: effortLabel(cur), hint: entry ? `Not supported by ${entry.label}: Codex may reject it. Pick another level.` : 'Your earlier setting.', warn: true });
  }
  return opts;
}

export function renderCodexControls() {
  renderSeg('bridge.codexEffort', codexEffortOptions());
  const { entry, defaults } = codexModelEntry();
  const fast = $('#codexFast');
  const note = $('#codexFastNote');
  if (fast && note) {
    if (entry && entry.fast) {
      fast.disabled = false;
      note.textContent = `(${entry.fast}; uses more of your plan)`;
    } else if (entry) {
      fast.disabled = !S.bridge?.codexFast;
      note.textContent = `(not offered for ${entry.label})`;
    } else {
      fast.disabled = false;
      note.textContent = '(priority speed tier, if your model offers it; uses more of your plan)';
    }
  }
  const d = $('#codexDefaults');
  if (d) {
    if (defaults && (defaults.model || defaults.effort)) {
      d.textContent = `Your Codex default (~/.codex/config.toml): ${defaults.model || 'built-in model'}${defaults.effort ? ` at ${defaults.effort} effort` : ''}${defaults.tier && defaults.tier !== 'default' ? `, ${defaults.tier} tier` : ''}. Feed Firewall always sends the effort chosen above, so a slow default doesn't slow your feed.`;
    } else d.textContent = '';
  }
}

export function renderSampling() {
  const on = !!S?.sampling?.useTemperature;
  const wrap = $('#tempSliderWrap');
  if (wrap) {
    wrap.classList.toggle('off', !on);
    for (const inp of $$('input', wrap)) inp.disabled = !on;
  }
}

export function renderAllSegs() {
  renderSeg('bridge.claudeEffort', claudeEffortOptions());
  renderCodexControls();
  renderSeg('anthropic.effort', EFFORTS.anthropic);
  renderSeg('openai.reasoningEffort', EFFORTS.openai);
  renderSampling();
}

// ------------------------------------------------------------ judge choice

export function showBackend() {
  for (const card of $$('[data-backend]')) card.hidden = card.dataset.backend !== S.backend;
  for (const card of $$('[data-hide-backend]')) card.hidden = card.dataset.hideBackend === S.backend;
  if (S.backend === 'bridge') maybeLoadBridgeStatus();
  else renderSetupBanner();
  refreshSummaries();
}

export function autoPick() {
  const provs = bridgeInfo?.providers || {};
  return AUTO_ORDER.find((k) => provs[k]?.installed && provs[k]?.loggedIn) || null;
}

export function needsKey() {
  switch (S.backend) {
    case 'bridge':
      if (bridgeOnline === true && !autoPick()) return 'Log in to Claude, ChatGPT or Gemini (Judge tab)';
      if (bridgeOnline === false && !(nativeInfo?.ok && S.bridge?.autoStart !== false)) return 'Start the Subscription Bridge (or set up auto-start)';
      return false;
    case 'jev':
      return !S.jev.apiKey && 'Add your Jev API key';
    case 'cfjev':
      return (!S.cfjev.accountId || !S.cfjev.apiToken) && 'Add your Cloudflare account ID and token';
    case 'anthropic':
      return !S.anthropic.apiKey && 'Add your Anthropic API key';
    case 'openai': {
      const local = /^http:\/\/(localhost|127\.0\.0\.1)/.test(S.openai.baseUrl || '');
      return (!S.openai.model && 'Pick a model') || (!S.openai.apiKey && !local && 'Add your API key');
    }
    default:
      return false;
  }
}

/** 'ok' | 'warn' | 'bad' | 'off' */
function judgeHealth() {
  if (S.backend === 'none') return 'ok';
  if (S.backend === 'bridge') {
    if (bridgeOnline === true) return autoPick() ? 'ok' : 'bad';
    if (bridgeOnline === false) return nativeInfo?.ok && S.bridge?.autoStart !== false ? 'warn' : 'bad';
    return 'warn';
  }
  return needsKey() ? 'bad' : 'ok';
}

export function judgeSummary() {
  const b = S.bridge || {};
  switch (S.backend) {
    case 'bridge': {
      const p = b.provider || 'auto';
      const k = p === 'auto' ? autoPick() : p;
      if (!k) return 'Subscription Bridge · Auto';
      const model = k === 'claude' ? b.claudeModel || 'haiku' : k === 'codex' ? b.codexModel || 'account default model' : k === 'agy' ? b.agyModel : b.geminiModel;
      const eff = k === 'claude' ? b.claudeEffort : k === 'codex' ? b.codexEffort || 'low' : '';
      return `${PROVIDERS[k].name} subscription${p === 'auto' ? ' (auto)' : ''} · ${model}${eff ? ` · ${eff} effort` : ''}${k === 'codex' && b.codexFast ? ' · fast' : ''}`;
    }
    case 'jev':
      return `Jev · ${S.jev.model || 'jev-latest'}`;
    case 'cfjev':
      return `Jev via Cloudflare · ${S.cfjev.model || 'typesafe/jev'}`;
    case 'anthropic':
      return `Claude API · ${S.anthropic.model} · ${S.anthropic.effort || 'low'} effort`;
    case 'openai': {
      let host = '';
      try {
        host = new URL(S.openai.baseUrl).host;
      } catch {}
      return `${host || 'OpenAI-compatible'} · ${S.openai.model || 'no model'}${S.openai.reasoningEffort ? ` · ${S.openai.reasoningEffort} effort` : ''}`;
    }
    default:
      return 'Rules only (no AI)';
  }
}

function renderHeader() {
  const h = $('#headStatus');
  if (!h || !S) return;
  const health = filterOn(S) ? judgeHealth() : 'off';
  h.querySelector('.bdot').className = `bdot ${health === 'off' ? '' : health}`;
  h.querySelector('.hs-text').textContent = `${filterOn(S) ? '' : 'Off · '}${judgeSummary()}`;
  h.title = needsKey() || 'Which judge is active: click to open the Judge tab';
  const badge = $('#judgeBadge');
  badge.hidden = S.backend === 'none' || health === 'ok' || health === 'off';
  badge.classList.toggle('warn', health === 'warn');
  const n = (S.filters || []).filter((f) => f && f.enabled && String(f.question || '').trim()).length;
  $('#filterCount').textContent = n ? String(n) : '';
}

function renderChoiceStates() {
  const set = (k, text, cls) => {
    const n = $(`[data-state="${k}"]`);
    if (n) {
      n.textContent = text;
      n.className = `choice-state ${cls || ''}`;
    }
  };
  set(
    'bridge',
    bridgeOnline === true ? (autoPick() ? '● running' : '● not logged in') : bridgeOnline === false ? (nativeInfo?.ok ? '● starts by itself' : '● not running') : '',
    bridgeOnline === true ? (autoPick() ? 'ok' : 'bad') : nativeInfo?.ok ? 'ok' : 'warn',
  );
  set('jev', S.jev.apiKey ? '● key set' : 'needs a key', S.jev.apiKey ? 'ok' : 'warn');
  set('cfjev', S.cfjev.accountId && S.cfjev.apiToken ? '● token set' : 'needs a token', S.cfjev.accountId && S.cfjev.apiToken ? 'ok' : 'warn');
  set('anthropic', S.anthropic.apiKey ? '● key set' : 'needs a key', S.anthropic.apiKey ? 'ok' : 'warn');
  const oaLocal = /^http:\/\/(localhost|127\.0\.0\.1)/.test(S.openai.baseUrl || '');
  set('openai', S.openai.apiKey || oaLocal ? '● ready' : 'needs a key', S.openai.apiKey || oaLocal ? 'ok' : 'warn');
  set('none', '', '');
}

export function refreshSummaries() {
  if (!S) return;
  renderHeader();
  renderChoiceStates();
  if (!$('[data-panel="overview"]').hidden) renderChecklist();
}

// ------------------------------------------------------------ the backup model

const SUB_CATALOG = { claude: 'bridge.claude', codex: 'bridge.codex', agy: 'bridge.agy', gemini: 'bridge.gemini' };
const catalogOf = (judge) => SUB_CATALOG[judge] || judge;
const trimUrl = (u) => String(u || '').replace(/\/+$/, '');
const isLocal = (u) => /^http:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(String(u || ''));
const hostOf = (u) => {
  try {
    return new URL(u).host;
  } catch {
    return '';
  }
};
/** The backup's own API address: '' = the one set for the OpenAI-compatible judge. */
const backupBase = () => trimUrl(S.backup?.baseUrl) || trimUrl(S.openai.baseUrl);
const ownBase = () => !!trimUrl(S.backup?.baseUrl) && trimUrl(S.backup.baseUrl) !== trimUrl(S.openai.baseUrl);

/** Which boxes the picked backup still needs: [{ label, path, secret }]. */
function backupKeyFields() {
  switch (S.backup?.judge) {
    case 'jev':
      return [{ label: 'Jev API key', path: 'jev.apiKey', secret: true }];
    case 'cfjev':
      return [{ label: 'Cloudflare account ID', path: 'cfjev.accountId' }, { label: 'Cloudflare API token', path: 'cfjev.apiToken', secret: true }];
    case 'anthropic':
      return [{ label: 'Claude API key', path: 'anthropic.apiKey', secret: true }];
    case 'openai':
      return isLocal(backupBase()) ? [] : [{ label: `API key for ${hostOf(backupBase())}`, path: ownBase() ? 'backup.apiKey' : 'openai.apiKey', secret: true }];
    default:
      return [];
  }
}

export function renderBackup() {
  const sel = $('#backupModel');
  const b = S.backup;
  const cur = b.judge === 'auto' ? 'auto' : JSON.stringify([b.judge, b.model, b.judge === 'openai' ? backupBase() : '']);
  const provs = bridgeInfo?.providers || {};
  const groups = [];
  const add = (label, judge, items, base = '') => {
    const seen = new Set();
    const own = customListFor(catalogOf(judge)).filter((x) => x && x.id);
    const more = judge in SUB_CATALOG ? (discoveredModels[catalogOf(judge)] || []).map((id) => ({ id, label: id })) : [];
    const list = [...(base && base !== trimUrl(S.openai.baseUrl) ? [] : own), ...items, ...more].filter((x) => !seen.has(x.id) && seen.add(x.id));
    groups.push({ label, items: list.map((x) => ({ text: modelLine(x), value: JSON.stringify([judge, x.id, base]) })) });
  };
  for (const [k, p] of Object.entries(PROVIDERS)) {
    if (k === 'gemini' && !provs.gemini?.installed && b.judge !== 'gemini') continue; // Google serves it to company accounts only
    const state = !bridgeInfo ? '' : provs[k]?.loggedIn ? '' : provs[k]?.installed ? ' (not logged in)' : ' (not installed)';
    add(`${p.name} subscription${state}`, k, MODEL_CATALOGS[SUB_CATALOG[k]].flatMap((g) => g.items));
  }
  const need = (has) => (has ? '' : ' (needs a key)');
  add(`Claude API${need(S.anthropic.apiKey)}`, 'anthropic', MODEL_CATALOGS.anthropic.flatMap((g) => g.items));
  add(`Jev API${need(S.jev.apiKey)}`, 'jev', MODEL_CATALOGS.jev.flatMap((g) => g.items));
  add(`Jev via Cloudflare${need(S.cfjev.apiToken)}`, 'cfjev', MODEL_CATALOGS.cfjev.flatMap((g) => g.items));
  const main = trimUrl(S.openai.baseUrl);
  if (!MODEL_CATALOGS.openai.some((g) => g.base === main)) add(`Your API (${hostOf(main) || 'no address'})`, 'openai', S.openai.model ? [{ id: S.openai.model, label: S.openai.model }] : [], main);
  for (const g of MODEL_CATALOGS.openai) {
    const has = g.base === main ? S.openai.apiKey : trimUrl(b.baseUrl) === g.base && b.apiKey;
    add(`${g.group} API${need(has)}`, 'openai', g.items, g.base);
  }
  const all = groups.flatMap((g) => g.items);
  const lost = cur !== 'auto' && !all.some((x) => x.value === cur);
  const sig = JSON.stringify([groups, cur]);
  if (sel.dataset.sig !== sig) {
    sel.dataset.sig = sig;
    sel.textContent = '';
    sel.append(new Option('Automatic: the quickest subscription that is free to use', 'auto'));
    if (lost) sel.append(new Option(`${JUDGE_NAMES[b.judge] || b.judge}: ${b.model || 'default model'}`, cur));
    for (const g of groups) {
      if (!g.items.length) continue;
      const og = document.createElement('optgroup');
      og.label = g.label;
      for (const x of g.items) og.append(new Option(x.text, x.value));
      sel.append(og);
    }
  }
  sel.value = cur;

  const note = $('#backupNote');
  if (b.judge === 'auto') {
    const names = backupChoices(S).map((x) => JUDGE_NAMES[mainJudge(x)]);
    note.textContent = names.length ? `Tries ${names.join(', then ')}, each on its quickest model at low effort. Never uses a paid API key.` : 'No other subscription is allowed: pick a model, or let "Auto" use more of them above.';
  } else {
    const same = b.judge === mainJudge(S) && b.judge in SUB_CATALOG;
    note.textContent = `${same ? `Same subscription as the main judge: when that is at its limit, this one probably is too. ` : ''}${modelNote(catalogOf(b.judge), modelInfo(catalogOf(b.judge), b.model, backupBase()))}${b.judge in SUB_CATALOG ? '' : ' Costs API money while it runs.'}`;
  }

  // The key it needs, right here (the same one as in that judge's own settings).
  const box = $('#backupKeys');
  const fields = backupKeyFields();
  const ksig = JSON.stringify(fields);
  box.hidden = !fields.length;
  if (box.dataset.sig !== ksig) {
    box.dataset.sig = ksig;
    box.textContent = '';
    for (const f of fields) {
      const w = el('div', 'field');
      const inp = document.createElement('input');
      inp.type = f.secret ? 'password' : 'text';
      inp.autocomplete = 'off';
      inp.spellcheck = false;
      inp.dataset.path = f.path;
      inp.addEventListener('change', () => {
        bindFields(); // the same setting may also stand in that judge's own card
        renderBackup();
      });
      w.append(el('label', '', f.label), inp);
      box.append(w);
      bindInput(inp);
    }
  }
  for (const inp of $$('input', box)) syncInput(inp);
}

$('#backupModel').addEventListener('change', (e) => {
  if (e.target.value === 'auto') S.backup = { ...S.backup, judge: 'auto', model: '' };
  else {
    const [judge, model, base] = JSON.parse(e.target.value);
    S.backup = { ...S.backup, judge, model };
    if (judge === 'openai' && base !== backupBase()) Object.assign(S.backup, { baseUrl: base === trimUrl(S.openai.baseUrl) ? '' : base, apiKey: '' }); // a key belongs to one provider
  }
  $('#backupMsgTry').hidden = true;
  renderBackup();
  scheduleSave();
});

$('#tryBackup').addEventListener('click', (e) =>
  busy(e.currentTarget, async () => {
    const m = $('#backupMsgTry');
    m.hidden = false;
    m.className = 'msg';
    m.textContent = 'Sending it one sample post…';
    await saveNow();
    const r = await send({ t: 'testBackup' }).catch((err) => ({ ok: false, error: err.message }));
    m.className = `msg ${r?.ok ? 'good' : 'bad'}`;
    m.textContent = r?.ok ? `Works: ${r.model} answered in ${(r.ms / 1000).toFixed(1)} s.${r.skipped?.length ? ` Skipped: ${r.skipped.join(' · ')}` : ''}` : `No answer. ${r?.error || ''}`;
  }),
);

// ------------------------------------------------------------ model selects

export const discoveredModels = {}; // catalogKey -> [modelId, ...]

function customListFor(cat) {
  const map = S.customModels && typeof S.customModels === 'object' ? S.customModels : {};
  return Array.isArray(map[cat]) ? map[cat] : [];
}

export function updateRemoveBtn(sel) {
  const cat = sel.dataset.catalog;
  const wrap = sel.closest('.field, .model-pick');
  if (!cat || !wrap) return;
  const delBtn = wrap.querySelector('.m-del');
  if (!delBtn) return;
  const cur = sel.value;
  delBtn.hidden = !customListFor(cat).some((x) => x && x.id === cur);
  renderModelNote(sel);
}

/** Price and time of the picked model, under its list. */
function renderModelNote(sel) {
  const cat = sel.dataset.catalog;
  const n = sel.closest('.field, .model-pick')?.querySelector('.m-note');
  if (n) n.textContent = modelNote(cat, modelInfo(cat, sel.value, S.openai?.baseUrl));
}

function fillModelSelect(sel) {
  const cat = sel.dataset.catalog;
  const path = sel.dataset.path;
  if (!cat || !path) return;
  const current = String(getPath(S, path) ?? '');
  const builtinGroups = MODEL_CATALOGS[cat] || [];
  const custom = customListFor(cat);
  const seen = new Set();

  sel.textContent = '';

  // 1. User's saved custom models at the very top
  if (custom.length) {
    const og = document.createElement('optgroup');
    og.label = 'My added models';
    for (const item of custom) {
      if (!item || typeof item.id !== 'string' || seen.has(item.id)) continue;
      seen.add(item.id);
      og.append(new Option(item.label && item.label !== item.id ? `${item.label} (${item.id})` : item.id, item.id));
    }
    if (og.children.length) sel.append(og);
  }

  // 2. Models discovered from the user's installed CLI (e.g. ~/.codex/models_cache.json or `agy models`)
  const builtinIds = new Set(builtinGroups.flatMap((g) => g.items.map((x) => x.id)));
  const extraDisc = (discoveredModels[cat] || []).filter((id) => !seen.has(id) && !builtinIds.has(id));
  if (extraDisc.length) {
    const og = document.createElement('optgroup');
    og.label = 'Discovered from your local CLI';
    const info = cat === 'bridge.codex' ? bridgeInfo?.providers?.codex?.modelInfo || [] : [];
    for (const id of extraDisc) {
      seen.add(id);
      const m = info.find((x) => x.id === id);
      og.append(new Option(m && m.label && m.label !== id ? `${m.label} (${id})` : id, id));
    }
    sel.append(og);
  }

  // 3. Built-in website & code-editor model groups (for OpenAI-compatible, put matching endpoint group first)
  let groups = builtinGroups;
  if (cat === 'openai' && S.openai?.baseUrl) {
    const base = String(S.openai.baseUrl).replace(/\/+$/, '');
    const matching = builtinGroups.filter((g) => g.base && base.startsWith(g.base));
    const rest = builtinGroups.filter((g) => !matching.includes(g));
    groups = [...matching, ...rest];
  }

  for (const g of groups) {
    const og = document.createElement('optgroup');
    og.label = g.group;
    for (const item of g.items) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      og.append(new Option(modelLine(item), item.id));
    }
    if (og.children.length) sel.append(og);
  }

  // 4. Preserve any pre-existing model ID that isn't in the catalog yet
  if (!seen.has(current) && (current !== '' || sel.options.length === 0)) {
    const og = document.createElement('optgroup');
    og.label = 'Your current choice';
    og.append(new Option(current || '(default)', current));
    sel.prepend(og);
  }

  sel.value = current;
  updateRemoveBtn(sel);
}

export function fillAllModelSelects() {
  for (const sel of $$('select[data-catalog]')) fillModelSelect(sel);
}

export function enhanceModelSelects() {
  for (const sel of $$('select[data-catalog]')) {
    if (sel.closest('.model-pick')) continue;
    const cat = sel.dataset.catalog;
    const path = sel.dataset.path;
    const field = sel.closest('.field');
    const wrap = el('div', 'model-pick');
    const addBtn = btn('+ Custom model', 'ghost tiny m-add', null, 'Add a custom model ID to this dropdown');
    const delBtn = btn('Remove', 'danger ghost tiny m-del', null, 'Remove this custom-added model from the dropdown');
    delBtn.hidden = true;

    const form = el('div', 'model-add-form');
    form.hidden = true;
    const idIn = document.createElement('input');
    idIn.type = 'text';
    idIn.placeholder = 'Model ID (e.g. gpt-6.4-sol, claude-haiku-5-6, llama3.3)';
    idIn.spellcheck = false;
    const lblIn = document.createElement('input');
    lblIn.type = 'text';
    lblIn.placeholder = 'Display label (optional)';
    const saveBtn = btn('Add & select', 'primary tiny');
    const cancelBtn = btn('Cancel', 'ghost tiny');
    form.append(idIn, lblIn, saveBtn, cancelBtn);

    const lbl = field?.querySelector(':scope > label');
    sel.replaceWith(wrap);
    if (lbl) {
      const head = el('div', 'field-head');
      const acts = el('div', 'model-acts');
      acts.append(delBtn, addBtn);
      lbl.replaceWith(head);
      head.append(lbl, acts);
      wrap.append(sel, form, el('p', 'muted small m-note'));
    } else {
      const row = el('div', 'model-row');
      row.append(sel, addBtn, delBtn);
      wrap.append(row, form, el('p', 'muted small m-note'));
    }

    addBtn.addEventListener('click', () => {
      form.hidden = !form.hidden;
      if (!form.hidden) idIn.focus();
    });
    cancelBtn.addEventListener('click', () => {
      form.hidden = true;
      idIn.value = '';
      lblIn.value = '';
    });
    const commitAdd = () => {
      const id = idIn.value.trim();
      if (!id) {
        idIn.focus();
        return;
      }
      const label = lblIn.value.trim() || id;
      const curList = customListFor(cat).filter((x) => x && x.id !== id);
      S.customModels = { ...(S.customModels || {}), [cat]: [{ id, label }, ...curList] };
      setPath(S, path, id);
      idIn.value = '';
      lblIn.value = '';
      form.hidden = true;
      fillAllModelSelects();
      if (path === 'bridge.codexModel') renderCodexControls();
      scheduleSave();
    };
    saveBtn.addEventListener('click', commitAdd);
    for (const inp of [idIn, lblIn]) {
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          commitAdd();
        } else if (e.key === 'Escape') {
          cancelBtn.click();
        }
      });
    }
    delBtn.addEventListener('click', () => {
      const targetId = sel.value;
      const nextList = customListFor(cat).filter((x) => x && x.id !== targetId);
      S.customModels = { ...(S.customModels || {}), [cat]: nextList };
      // Fall back to first built-in option
      const firstBuiltin = MODEL_CATALOGS[cat]?.[0]?.items?.[0]?.id ?? '';
      setPath(S, path, firstBuiltin);
      fillAllModelSelects();
      if (path === 'bridge.codexModel') renderCodexControls();
      scheduleSave();
    });
  }
}

export function initOpenaiPreset() {
  const presetSel = $('#openaiPreset');
  if (!presetSel || presetSel.dataset.bound) return;
  presetSel.dataset.bound = '1';
  presetSel.textContent = '';
  for (const p of OPENAI_ENDPOINT_PRESETS) presetSel.append(new Option(p.label, p.url));
  presetSel.append(new Option('Custom Base URL…', '__custom__'));
  syncOpenaiPreset();
  presetSel.addEventListener('change', () => {
    if (presetSel.value === '__custom__') {
      $('#openaiBase')?.focus();
      return;
    }
    const hit = OPENAI_ENDPOINT_PRESETS.find((p) => p.url === presetSel.value);
    if (!hit) return;
    S.openai.baseUrl = hit.url;
    if (hit.defaultModel) S.openai.model = hit.defaultModel;
    bindFields();
    fillAllModelSelects();
    checkPermission();
    scheduleSave();
  });
}

export function syncOpenaiPreset() {
  const presetSel = $('#openaiPreset');
  if (!presetSel) return;
  const cur = String(S.openai?.baseUrl || '').replace(/\/+$/, '');
  const hit = OPENAI_ENDPOINT_PRESETS.find((p) => p.url.replace(/\/+$/, '') === cur);
  presetSel.value = hit ? hit.url : '__custom__';
}

export async function checkPermission() {
  const note = $('#permNote');
  note.textContent = '';
  let origin;
  try {
    origin = new URL(S.openai.baseUrl).origin;
  } catch {
    return;
  }
  const pattern = `${origin}/*`;
  if (await chrome.permissions.contains({ origins: [pattern] })) return;
  note.textContent = `The extension needs permission to call ${origin}. `;
  note.append(
    btn(`Allow ${origin}`, '', async () => {
      const ok = await chrome.permissions.request({ origins: [pattern] });
      note.textContent = ok ? `Allowed ${origin}.` : 'Permission was not granted.';
    }),
  );
}

// ------------------------------------------------------------ what the judge sees

const SAMPLE_POST = {
  id: '1',
  text: 'NO WAY he actually did this in the middle of the mall 😭😭 wait for the end #viral',
  author: { handle: 'clipfarm_daily', name: 'Clip Farm 🔥', followers: 48200, createdAt: Date.parse('2024-03-01'), blue: true, bio: 'Daily viral clips. DM for promo.' },
  media: [{ type: 'video', secs: 41 }],
  quote: { author: { handle: 'mallcam' }, text: 'Security footage from Saturday, anyone know this guy?', media: [{ type: 'photo' }] },
  counts: { views: 1840000, likes: 22100, reposts: 3100, quotes: 410, replies: 950, bookmarks: 1200 },
};
let xposedCount = null;

export async function renderJudgeSees() {
  const ctx = S.context || {};
  const country = ctx.includeCountry !== false && (S.intel?.useXposed !== false || S.intel?.enabled) ? { country: 'Portugal' } : null;
  const preview = describePost(SAMPLE_POST, ctx, country);
  $('#seesPreview').textContent = preview;
  const tok = estimateTokens(preview);
  const nOn = (S.filters || []).filter((f) => f.enabled).length;
  $('#seesTokens').textContent = `≈ ${tok} tokens`;
  $('#seesTokenNote').textContent =
    `About ${tok} tokens for this post, estimated the way GPT-style tokenizers count. ` +
    (S.backend === 'bridge'
      ? `On the Subscription Bridge a batch of ${batchSizeFor(S)} posts with your ${nOn} filter question${nOn === 1 ? '' : 's'} is roughly ${compactNum(150 + tok * batchSizeFor(S) + nOn * 60)} tokens.`
      : `Each judge call also carries your ${nOn} filter question${nOn === 1 ? '' : 's'}.`);
  for (const c of $$('#countKinds input')) c.disabled = !ctx.includeCounts;
  renderPictures(tok);
  const src = [];
  if (S.intel?.useXposed !== false) src.push('the X-Posed extension (no extra requests)');
  if (S.intel?.enabled) src.push('your own lookups');
  $('#countrySourceHint').textContent =
    ctx.includeCountry === false
      ? ''
      : src.length
        ? `From ${src.join(' and ')}, once that account has been seen. Set the source on the Rules tab.`
        : 'No source is on, so nothing is sent: turn on X-Posed reading on the Rules tab.';
  if (xposedCount == null) {
    xposedCount = -1;
    try {
      xposedCount = await db.countAccounts('xposed');
    } catch {}
  }
  $('#xposedHint').textContent =
    S.intel?.useXposed === false
      ? ''
      : xposedCount > 0
        ? `${xposedCount} account${xposedCount === 1 ? '' : 's'} known from X-Posed so far.`
        : 'Nothing read from X-Posed yet. Install it, or browse X with it on, and countries collect here as it shows them.';
}


/** Pictures: options only while it's on, what this judge can do with them, and what it has cost so far. */
async function renderPictures(textTok = 0) {
  const c = S.context || {};
  const on = !!c.images;
  $('#picOpts').hidden = !on;
  $('#picOpts').classList.toggle('off', !on);
  for (const i of $$('#picOpts input, #picOpts select')) i.disabled = !on;
  const side = Number(c.imgSide) || 512;
  const per = Math.round((side * Math.round(side * 0.5625)) / 750); // a 16:9 picture
  const who = {
    bridge: `Subscription Bridge: the Claude and ChatGPT logins see them; Gemini and Antigravity judge from the text.${bridgeInfo && verLess(bridgeInfo.version, BRIDGE_NEEDED) ? ' Your bridge is an older version: restart it on the Judge tab first.' : ''}`,
    jev: 'Jev: sent with each post.',
    anthropic: c.imgVia === 'link' ? 'Claude API: Anthropic downloads each picture itself.' : 'Claude API: shrunk here and sent.',
    openai: c.imgVia === 'link' ? 'OpenAI-style API: their servers download each picture (vision models only).' : 'OpenAI-style API: shrunk here and sent (vision models only).',
    cfjev: "Cloudflare Jev can't take pictures: it judges from the text.",
  }[S.backend] || '';
  let stats = '';
  try {
    const st = await send({ t: 'pictureStats' });
    if (st && st.downloads + st.reused > 0) {
      stats = ` Since the browser started: ${st.downloads} picture${st.downloads === 1 ? '' : 's'} downloaded (${Math.round(st.downloadedBytes / 1024)} KB), ${st.reused} reused from memory, ${Math.round(st.sentBytes / 1024)} KB sent to the judge.`;
    }
  } catch {}
  $('#picNote').textContent = on
    ? `About ${per} tokens per picture at this size, on top of ≈ ${textTok} for the post's text. ${who} Each picture is downloaded once in a small size, shrunk here and remembered, so reposts and re-checks don't fetch it again.${stats}`
    : 'Off: the judge only reads the words about attachments (if that switch is on).';
}

// ------------------------------------------------------------ judge check / try a post

function showResult(pre, r) {
  pre.hidden = false;
  if (!r) {
    pre.textContent = 'No answer from the service worker.';
    return;
  }
  const lines = [];
  if (r.error) lines.push(`Error: ${r.error}`);
  if (r.scores) {
    const names = Object.fromEntries(activeFilters(S).map((f) => [f.id, f]));
    for (const [id, p] of Object.entries(r.scores)) {
      const f = names[id];
      lines.push(`${(f ? f.name : id).padEnd(24)} ${pct(p).padStart(4)}${f && p >= f.threshold ? `  -> ${f.action}` : ''}`);
    }
    lines.push('', `Decision: ${r.verdict.action}${r.reason ? `  (${r.reason})` : ''}`);
    lines.push(`Model: ${r.model} · ${r.ms} ms · ${r.usage.input} input / ${r.usage.output} output tokens`);
  }
  if (r.text) lines.push('', 'What the judge saw:', r.text);
  pre.textContent = lines.join('\n');
}

$('#tryRun').addEventListener('click', (e) =>
  busy(e.currentTarget, async () => {
    const hint = $('#checkHint');
    if (hint) hint.textContent = S.backend === 'bridge' && !bridgeOnline ? 'Starting the bridge first if needed…' : '';
    const r = await send({
      t: 'testJudge',
      post: {
        handle: $('#tryHandle').value.replace(/^@/, ''),
        followers: Number($('#tryFollowers').value) || null,
        text: $('#tryText').value,
        media: $('#tryVideo').checked ? [{ type: 'video', secs: 30 }] : [],
      },
    });
    if (hint) hint.textContent = '';
    showResult($('#tryOut'), r);
    if (S.backend === 'bridge') loadBridgeStatus(false);
  }),
);
