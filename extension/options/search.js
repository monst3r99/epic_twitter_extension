// The settings page: Find a setting.

import { $, $$, S, el, toast } from './core.js';
import { setArchiveSub, showTab } from './options.js';

// ------------------------------------------------------------ find a setting

let searchIndex = [];
let searchSel = 0;
// Case-, accent- and hyphen-insensitive, so "autostart" finds "Auto-start".
const normSearch = (s) =>
  String(s || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[-_·]/g, '');

export function buildSearchIndex() {
  searchIndex = [];
  for (const panel of $$('[data-panel]')) {
    const tab = panel.dataset.panel;
    const tabBtn = $(`.tabs button[data-tab="${tab}"]`);
    const tabLabel = tabBtn ? tabBtn.childNodes[0].textContent.trim() : tab;
    for (const node of panel.querySelectorAll('.field, .switch, .radio-row, .card > h3, .card-head > h3, .card .row > h3, .prov-head h4, details > summary, .choice, [data-search-label]')) {
      if (node.closest('template') || node.closest('.fcard')) continue;
      if (node.matches('.switch') && node.closest('.field')) continue;
      let text = node.dataset.searchLabel
        ? node.dataset.searchLabel
        : node.matches('.field')
          ? node.querySelector(':scope > label, :scope > .field-head > label')?.textContent || ''
          : node.matches('.choice')
            ? node.querySelector('.choice-title')?.textContent || ''
            : node.textContent;
      text = text.replace(/\s+/g, ' ').trim();
      if (!text || text.length < 3) continue;
      const card = node.closest('.prov-card, .card');
      const ctx = (card?.querySelector('.prov-head h4, .card-head h3, :scope > h3, .row > h3')?.textContent || '').trim();
      const backendCard = node.closest('[data-backend]');
      const extra = node.matches('.choice') ? node.querySelector('.choice-desc')?.textContent || '' : '';
      const kw = [node.dataset.keywords, ...[...node.querySelectorAll('[data-keywords]')].map((k) => k.dataset.keywords)].filter(Boolean).join(' ');
      const effortish = /effort/i.test(text) ? 'thinking reasoning' : '';
      searchIndex.push({
        tab,
        tabLabel,
        text: text.slice(0, 110),
        ctx: ctx && ctx !== text ? ctx : '',
        node,
        backend: backendCard?.dataset.backend || null,
        hay: normSearch(`${text} ${ctx} ${extra} ${kw} ${effortish} ${tabLabel} ${node.querySelector('[data-path]')?.dataset.path || ''}`),
      });
    }
  }
}

function runSearch() {
  const box = $('#searchResults');
  const q = $('#settingsSearch').value.trim();
  box.textContent = '';
  if (q.length < 2) {
    box.hidden = true;
    return;
  }
  const words = q.split(/\s+/).map(normSearch).filter(Boolean);
  const hits = searchIndex.filter((x) => words.every((w) => x.hay.includes(w))).slice(0, 12);
  searchSel = 0;
  if (!hits.length) {
    box.append(el('div', 'sr-empty', 'No setting matches that.'));
  }
  hits.forEach((h, i) => {
    const b = el('button', 'sr' + (i === 0 ? ' sel' : ''));
    b.type = 'button';
    const judgeName = h.backend ? $(`.choice[data-choice="${h.backend}"] .choice-title`)?.textContent : '';
    b.append(el('span', 'sr-where', [h.tabLabel, h.ctx, judgeName && judgeName !== h.ctx ? `${judgeName} judge` : ''].filter(Boolean).join(' › ')), el('span', 'sr-text', h.text));
    b.addEventListener('mousedown', (e) => e.preventDefault());
    b.addEventListener('click', () => goToSetting(h));
    box.append(b);
  });
  box.hidden = false;
  box._hits = hits;
}

function goToSetting(h) {
  $('#searchResults').hidden = true;
  $('#settingsSearch').value = '';
  showTab(h.tab);
  if (h.node.closest('#archSubTune')) setArchiveSub('tune');
  else if (h.node.closest('#archSubPosts')) setArchiveSub('posts');
  let target = h.node;
  // A setting that belongs to a judge that isn't selected: point at that judge's card instead.
  if (h.backend && h.backend !== S.backend) {
    target = $(`.choice[data-choice="${h.backend}"]`) || target;
    toast(`That setting belongs to the ${$(`.choice[data-choice="${h.backend}"] .choice-title`)?.textContent || h.backend} judge: choose it first`, 3500);
  } else {
    for (let d = h.node.closest('details'); d; d = d.parentElement.closest('details')) d.open = true;
    if (h.node.closest('#picOpts') && $('#picOpts').hidden) target = $('#judgePictures');
  }
  requestAnimationFrame(() => {
    target.scrollIntoView({ behavior: 'smooth', block: 'center' });
    target.classList.remove('flash');
    void target.offsetWidth;
    target.classList.add('flash');
    setTimeout(() => target.classList.remove('flash'), 1900);
    const focusable = target.matches('input, select, textarea') ? target : target.querySelector('input:not([type="radio"]), select, textarea');
    if (focusable && !(h.backend && h.backend !== S.backend)) focusable.focus({ preventScroll: true });
  });
}

$('#settingsSearch').addEventListener('input', runSearch);
$('#settingsSearch').addEventListener('focus', runSearch);
$('#settingsSearch').addEventListener('blur', () => setTimeout(() => ($('#searchResults').hidden = true), 120));
$('#settingsSearch').addEventListener('keydown', (e) => {
  const box = $('#searchResults');
  const items = $$('.sr', box);
  if (e.key === 'Escape') {
    e.target.value = '';
    box.hidden = true;
    e.target.blur();
    return;
  }
  if (!items.length) return;
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    e.preventDefault();
    searchSel = (searchSel + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
    items.forEach((x, i) => x.classList.toggle('sel', i === searchSel));
    items[searchSel].scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter') {
    e.preventDefault();
    const h = box._hits?.[searchSel];
    if (h) goToSetting(h);
  }
});
document.addEventListener('keydown', (e) => {
  if (e.key !== '/' || e.ctrlKey || e.metaKey || e.altKey) return;
  const a = document.activeElement;
  if (a && (a.matches('input, textarea, select') || a.isContentEditable)) return;
  e.preventDefault();
  $('#settingsSearch').focus();
});
