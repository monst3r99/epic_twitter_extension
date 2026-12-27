// The settings page: your filters, the Don't show me box, filter files, free rules and timelines.

import { BAIT_PHRASE_DEFAULTS, DEFAULTS, FILTER_PRESETS, SCOPES, applyLinkedActions, cardsPanelOn, newFilterId } from '../shared/settings.js';
import { quickAdd } from '../shared/quickadd.js';
import { $, $$, S, bindFields, el, scheduleSave, toast } from './core.js';
import { showTab } from './options.js';

// ------------------------------------------------------------ filters

const ACTION_CLASS = { hide: 'act-hide', collapse: 'act-collapse', blur: 'act-mark', stamp: 'act-mark', blur_stamp: 'act-mark', label: 'act-label' };
// Which filters have their question open (remembered on this computer only).
const openFilters = new Set(JSON.parse(localStorage.getItem('ff.openFilters') || '[]'));
const saveOpenFilters = () => localStorage.setItem('ff.openFilters', JSON.stringify([...openFilters].slice(-200)));

/** Grow a text box to fit what's in it (no inner scrollbar). */
function autosize(ta) {
  if (!ta || !ta.isConnected) return;
  ta.style.height = 'auto';
  ta.style.height = `${Math.max(96, ta.scrollHeight + 2)}px`;
}

export function syncFilterView() {
  const list = $('#filterList');
  if (!list || !S) return;
  const isList = S.ui?.filterView === 'list';
  list.classList.toggle('list', isList);
  list.classList.toggle('grid', !isList);
}

export function renderActNote() {
  const box = $('#actNote');
  if (!box || !S) return;
  if (!S.keepInFeed && !cardsPanelOn(S)) {
    box.hidden = true;
    box.textContent = '';
    return;
  }
  box.hidden = false;
  box.textContent = '';
  const msg = S.keepInFeed
    ? 'Preview mode is active (On X tab): Hide and Collapse posts stay visible in the feed with a stamp or blur while keeping your saved actions below intact.'
    : `Cards panel is active (On X tab): ${S.board?.take === 'removed' ? 'Hide & Collapse' : 'all caught'} posts move to the right-hand Cards panel.`;
  box.append(el('span', '', msg), el('span', 'grow'));
  const jump = el('button', 'ghost tiny', 'Change on On X');
  jump.type = 'button';
  jump.addEventListener('click', () => showTab('onpage', true));
  box.append(jump);
}

export function renderFilters() {
  syncFilterView();
  renderLinkBar();
  renderActBar();
  renderActNote();
  const list = $('#filterList');
  list.textContent = '';
  if (!S.filters.length) list.append(el('p', 'muted', "No filters yet. Say above what you don't want to see, or click + Custom filter."));
  S.filters.forEach((f, i) => {
    const node = $('#filterTpl').content.firstElementChild.cloneNode(true);
    const q = (c) => node.querySelector(c);
    const thrText = (v) => `${Math.round(Number(v) * 100)}%`;
    const isOpen = () => openFilters.has(f.id);
    const setOpen = (open) => {
      if (open) openFilters.add(f.id);
      else openFilters.delete(f.id);
      saveOpenFilters();
      q('.fc-body').hidden = !open;
      node.classList.toggle('open', open);
      if (open) requestAnimationFrame(() => autosize(q('.f-question')));
      q('.f-more').setAttribute('aria-expanded', String(open));
      q('.f-more').title = open ? 'Fold the question away' : 'Edit the question and what happens to a match';
    };
    const paintTag = () => {
      q('.f-action').className = `f-action act ${ACTION_CLASS[S.filters[i].action] || 'act-hide'}`;
      q('.f-name').title = S.filters[i].question || '';
    };
    q('.f-enabled').checked = !!f.enabled;
    q('.f-name').value = f.name || '';
    q('.f-action').value = f.action || 'hide';
    q('.f-question').value = f.question || '';
    q('.f-threshold').value = f.threshold ?? 0.6;
    q('.f-thr-out').textContent = thrText(f.threshold ?? 0.6);
    node.classList.toggle('off', !f.enabled);
    node.classList.toggle('empty-q', !String(f.question || '').trim());
    node.dataset.filterId = f.id;
    paintTag();
    setOpen(isOpen());
    const upd = (k, v) => {
      S.filters[i] = { ...S.filters[i], [k]: v };
      node.classList.toggle('off', !S.filters[i].enabled);
      node.classList.toggle('empty-q', !String(S.filters[i].question || '').trim());
      paintTag();
      scheduleSave();
    };
    q('.f-more').addEventListener('click', () => setOpen(!isOpen()));
    q('.f-enabled').addEventListener('change', (e) => upd('enabled', e.target.checked));
    q('.f-name').addEventListener('input', (e) => upd('name', e.target.value));
    q('.f-action').addEventListener('change', (e) => {
      if (S.ui?.linkActions) {
        Object.assign(S, applyLinkedActions(S, e.target.value));
        renderFilters();
        scheduleSave();
        return;
      }
      upd('action', e.target.value);
      renderActBar();
    });
    q('.f-question').addEventListener('input', (e) => {
      autosize(e.target);
      upd('question', e.target.value);
    });
    q('.f-threshold').addEventListener('input', (e) => {
      if (S.ui?.linkThresholds) return setAllThresholds(Number(e.target.value));
      q('.f-thr-out').textContent = thrText(e.target.value);
      upd('threshold', Number(e.target.value));
    });
    q('.f-dup').addEventListener('click', () => {
      const copy = { ...structuredClone(S.filters[i]), id: newFilterId(), name: `${S.filters[i].name || 'Filter'} (copy)` };
      S.filters.splice(i + 1, 0, copy);
      openFilters.add(copy.id);
      saveOpenFilters();
      renderFilters();
      scheduleSave();
      toast('Filter duplicated');
    });
    q('.f-delete').addEventListener('click', () => {
      if (!confirm(`Delete the filter "${f.name || f.id}"?`)) return;
      S.filters.splice(i, 1);
      openFilters.delete(f.id);
      saveOpenFilters();
      renderFilters();
      scheduleSave();
    });
    list.append(node);
  });
}

$('#addFilter')?.addEventListener('click', () => {
  const first = S.filters[0];
  const f = {
    id: newFilterId(),
    name: 'Custom filter',
    enabled: true,
    threshold: S.ui?.linkThresholds ? (first?.threshold ?? 0.7) : 0.7,
    action: S.ui?.linkActions ? first?.action || 'hide' : 'hide',
    question: '',
  };
  S.filters.unshift(f);
  openFilters.add(f.id);
  saveOpenFilters();
  renderFilters();
  scheduleSave();
  requestAnimationFrame(() => {
    $('#filterList .fcard .f-name')?.select();
  });
});

$('#expandFilters')?.addEventListener('click', () => {
  for (const f of S.filters) openFilters.add(f.id);
  saveOpenFilters();
  renderFilters();
});

$('#collapseFilters')?.addEventListener('click', () => {
  openFilters.clear();
  saveOpenFilters();
  renderFilters();
});

/** "Same sensitivity for all filters": every slider (and the one in the toolbar) moves together. */
export function setAllThresholds(v, save = true) {
  const val = Math.max(0.05, Math.min(0.99, Math.round(Number(v) * 100) / 100));
  S.filters = S.filters.map((f) => ({ ...f, threshold: val }));
  for (const card of $$('#filterList .fcard')) {
    card.querySelector('.f-threshold').value = val;
    card.querySelector('.f-thr-out').textContent = `${Math.round(val * 100)}%`;
  }
  $('#allThr').value = val;
  $('#allThrOut').textContent = `${Math.round(val * 100)}%`;
  if (save) scheduleSave();
}
function renderLinkBar() {
  const on = !!S.ui?.linkThresholds;
  $('#linkThresholds').checked = on;
  $('#allThrRow').hidden = !on;
  $('#filterList').classList.toggle('same-thr', on);
  if (on) {
    const v = S.filters[0]?.threshold ?? 0.7;
    $('#allThr').value = v;
    $('#allThrOut').textContent = `${Math.round(v * 100)}%`;
  }
}
$('#linkThresholds').addEventListener('change', (e) => {
  S.ui = { ...S.ui, linkThresholds: e.target.checked };
  if (e.target.checked && S.filters.length) {
    const vals = S.filters.map((f) => Number(f.threshold) || 0.7).sort((a, b) => a - b);
    setAllThresholds(vals[Math.floor(vals.length / 2)], false);
  }
  renderLinkBar();
  scheduleSave();
});
$('#allThr').addEventListener('input', (e) => setAllThresholds(e.target.value));

function renderActBar() {
  const on = !!S.ui?.linkActions;
  const sel = $('#allAct');
  sel.value = on ? S.filters[0]?.action || 'hide' : 'each';
  sel.className = `act ${ACTION_CLASS[sel.value] || ''}`;
  $('#filterList').classList.toggle('same-act', on);
}
$('#allAct').addEventListener('change', (e) => {
  Object.assign(S, applyLinkedActions(S, e.target.value));
  renderFilters();
  scheduleSave();
});

/** "Don't show me…": says what Add will do while you type, then does it. */
function quickHint() {
  const q = quickAdd($('#quickText').value);
  $('#quickHint').textContent = !q
    ? 'In your own words. Things X marks itself (videos, reposts, ads, shelves, ratio), an @account or a "quoted word" become free rules; the rest goes to the AI judge.'
    : q.kind === 'filter'
      ? 'Adds a filter for the AI judge. You can edit its question below.'
      : `Free rule, no AI needed: ${q.kind === 'rule' ? q.label : q.kind === 'block' ? `always catch @${q.handle}` : `mute the word "${q.word}"`}.`;
}
$('#quickText').addEventListener('input', quickHint);
$('#quickForm').addEventListener('submit', (e) => {
  e.preventDefault();
  const q = quickAdd($('#quickText').value);
  if (!q) return;
  const add = (list, v) => [...(list || []).filter((x) => String(x).toLowerCase().replace(/^@/, '') !== v.toLowerCase()), v];
  if (q.kind === 'rule') S.rules = { ...S.rules, [q.key]: true };
  else if (q.kind === 'block') S.rules = { ...S.rules, block: add(S.rules.block, q.handle), allow: (S.rules.allow || []).filter((x) => String(x).toLowerCase().replace(/^@/, '') !== q.handle.toLowerCase()) };
  else if (q.kind === 'word') S.rules = { ...S.rules, keywords: add(S.rules.keywords, q.word) };
  else {
    const first = S.filters[0];
    const f = { id: newFilterId(), name: q.name, enabled: true, threshold: S.ui?.linkThresholds ? (first?.threshold ?? 0.7) : 0.7, action: S.ui?.linkActions ? first?.action || 'hide' : 'hide', question: q.question };
    S.filters.unshift(f);
    openFilters.add(f.id);
    saveOpenFilters();
    renderFilters();
  }
  bindFields();
  renderRuleActs();
  scheduleSave();
  $('#quickText').value = '';
  quickHint();
  toast(q.kind === 'filter' ? `Filter "${q.name}" added` : 'Added to Free Rules');
});
quickHint();

$('#resetFilters').addEventListener('click', () => {
  if (!confirm('Replace your filters with the starter set?')) return;
  S.filters = structuredClone(FILTER_PRESETS);
  if (S.ui?.linkActions) Object.assign(S, applyLinkedActions(S, $('#allAct').value));
  renderFilters();
  scheduleSave();
});

/** Rule action dropdowns & conditional sub-rows. */
export function renderRuleActs() {
  const names = { hide: 'Hide', collapse: 'Collapse', stamp: 'SLOP stamp', blur_stamp: 'Blur + stamp', blur: 'Blur', label: 'Label' };
  const def = names[S.rules?.action] || 'Hide';
  for (const sel of $$('select.rule-act')) {
    sel.options[0].textContent = `Default (${def})`;
    sel.classList.toggle('custom', !!sel.value);
  }
  if ($('#affiliateOrgsRow')) $('#affiliateOrgsRow').hidden = !S.rules?.hideAffiliates;
  if ($('#baitPhrasesRow')) $('#baitPhrasesRow').hidden = !S.rules?.hideBaitPhrases;
  const kwRow = $('#kwOnFollowedRow');
  if (kwRow) {
    const prot = !!S.rules?.protectFollowing;
    kwRow.classList.toggle('off', !prot);
    const inp = kwRow.querySelector('input');
    if (inp) inp.disabled = !prot;
  }
}
for (const sel of $$('select.rule-act')) sel.addEventListener('change', renderRuleActs);

$('#resetBaitPhrases')?.addEventListener('click', () => {
  S.rules = { ...S.rules, baitPhrases: [...BAIT_PHRASE_DEFAULTS] };
  bindFields();
  scheduleSave();
  toast('Restored default engagement-bait phrases');
});

// ------------------------------------------------------------ filter files

$('#exportFiltersBtn').addEventListener('click', () => {
  const data = { kind: 'feed-firewall-filters', version: 1, exportedAt: new Date().toISOString(), filters: S.filters };
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `feed-firewall-filters-${new Date().toISOString().slice(0, 10)}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  toast(`Exported ${S.filters.length} filter${S.filters.length === 1 ? '' : 's'}`);
});
$('#importFiltersBtn').addEventListener('click', () => $('#importFiltersFile').click());
$('#importFiltersFile').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  let list;
  try {
    const j = JSON.parse(await file.text());
    list = Array.isArray(j) ? j : Array.isArray(j?.filters) ? j.filters : Array.isArray(j?.settings?.filters) ? j.settings.filters : null;
  } catch {
    list = null;
  }
  if (!list) return toast('That file has no filters in it (expected a filters export or a backup).', 4000);
  const have = new Set(S.filters.map((f) => String(f.question || '').trim().toLowerCase()));
  const ids = new Set(S.filters.map((f) => f.id));
  const ACTIONS = ['hide', 'blur', 'stamp', 'blur_stamp', 'collapse', 'label'];
  let added = 0;
  let skipped = 0;
  for (const raw of list) {
    const question = String(raw?.question || '').trim();
    if (!question || have.has(question.toLowerCase())) {
      skipped++;
      continue;
    }
    let id = String(raw.id || '').replace(/[^A-Za-z0-9_]/g, '_').slice(0, 40) || newFilterId();
    if (ids.has(id)) id = newFilterId();
    ids.add(id);
    have.add(question.toLowerCase());
    const thr = Number(raw.threshold);
    S.filters.push({
      id,
      name: String(raw.name || 'Imported filter').slice(0, 80),
      enabled: raw.enabled !== false,
      threshold: Number.isFinite(thr) ? Math.max(0.05, Math.min(0.99, thr)) : 0.7,
      action: ACTIONS.includes(raw.action) ? raw.action : 'hide',
      question,
    });
    added++;
  }
  renderFilters();
  scheduleSave();
  toast(added ? `Added ${added} filter${added === 1 ? '' : 's'}${skipped ? ` (${skipped} already here)` : ''}` : 'Nothing new: you already have those filters', 3500);
});

// ------------------------------------------------------------ timelines & rules scope notice

export function renderRulesScopeSummary() {
  const sum = $('#rulesScopeSummary');
  const warn = $('#rulesReplyScopeWarn');
  if (!S) return;
  const active = Object.entries(SCOPES)
    .filter(([op]) => S.scopes?.[op])
    .map(([, label]) => label);
  if (sum) {
    sum.textContent = active.length
      ? `${active.length} of ${Object.keys(SCOPES).length} (${active.join(' · ')})`
      : 'None — select at least one timeline so rules and filters can run.';
  }
  if (warn) {
    const needsReplies = !!S.rules?.blueReplyFarm && !S.scopes?.TweetDetail;
    warn.hidden = !needsReplies;
    warn.textContent = needsReplies
      ? '"Replies under a post" is turned off in Active timelines, so reply-specific rules will not run when opening post threads.'
      : '';
  }
}

export function renderScopes() {
  const box = $('#scopeList');
  box.textContent = '';
  for (const [op, label] of Object.entries(SCOPES)) {
    const l = el('label', 'switch');
    const c = document.createElement('input');
    c.type = 'checkbox';
    c.checked = !!S.scopes[op];
    c.addEventListener('change', () => {
      S.scopes = { ...S.scopes, [op]: c.checked };
      renderRulesScopeSummary();
      scheduleSave();
    });
    l.append(c, el('span', '', label));
    box.append(l);
  }
  renderRulesScopeSummary();
}
$('#scopesAll')?.addEventListener('click', () => {
  S.scopes = Object.fromEntries(Object.keys(SCOPES).map((k) => [k, true]));
  renderScopes();
  scheduleSave();
});
$('#scopesDefault')?.addEventListener('click', () => {
  S.scopes = structuredClone(DEFAULTS.scopes);
  renderScopes();
  scheduleSave();
});
