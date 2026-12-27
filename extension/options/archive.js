// The settings page: judged posts, your labels, and tuning the thresholds with scores already paid for.

import { getSettings, invalidateSettings, activeFilters } from '../shared/settings.js';
import * as db from '../shared/db.js';
import { $, S, btn, busy, el, pct, scheduleSave, send, setS, toast } from './core.js';
import { renderFilters, setAllThresholds } from './filters.js';

// ------------------------------------------------------------ archive

let archiveOffset = 0;
const PAGE = 50;

function archiveFilter() {
  const mode = $('#archiveFilter').value;
  const q = $('#archiveSearch').value.trim().toLowerCase();
  return (r) => {
    const a = r.verdict?.action || 'show';
    if (mode === 'filtered' && a === 'show') return false;
    if (mode === 'shown' && a !== 'show') return false;
    if (mode === 'labelled' && !r.label) return false;
    if (q) {
      const hay = `${r.text || ''} @${r.author?.handle || ''} ${r.author?.name || ''}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  };
}

function postCard(r) {
  const card = el('div', 'post');
  const meta = el('div', 'meta');
  meta.append(el('span', 'who', `@${r.author?.handle || '?'}`));
  if (r.author?.name) meta.append(el('span', '', r.author.name));
  meta.append(el('span', '', new Date(r.lastSeenAt || r.seenAt).toLocaleString()));
  if (r.op) meta.append(el('span', '', r.op));
  if (r.model) meta.append(el('span', '', r.model));
  card.append(meta);
  const extra = [];
  if (r.repostBy) extra.push(`reposted by @${r.repostBy}`);
  if (r.media?.length) extra.push(r.media.map((m) => m.type).join(', '));
  if (r.quote) extra.push(`quoting @${r.quote.handle}`);
  card.append(el('div', 'text', (r.text || '(no text)') + (extra.length ? `\n[${extra.join(' · ')}]` : '')));
  const pills = el('div', 'pills');
  const a = r.verdict?.action || 'show';
  pills.append(el('span', `pill ${a}`, a));
  for (const reason of (r.verdict?.reasons || []).slice(0, 3)) {
    pills.append(el('span', 'pill', typeof reason.p === 'number' ? `${reason.label} ${pct(reason.p)}` : reason.label));
  }
  if (r.label) pills.append(el('span', 'pill lab', { fp: 'you: not slop', fn: 'you: slop', ok: 'you: correct' }[r.label] || r.label));
  card.append(pills);
  const acts = el('div', 'acts');
  const mk = (txt, label) => {
    const b = btn(txt, r.label === label ? 'on' : '', async () => {
      await db.setLabel(r.id, r.label === label ? null : label);
      r.label = r.label === label ? null : label;
      if (S.learning?.autoUpdate) {
        await send({ t: 'reloadLearning' });
        setS(structuredClone(await getSettings()));
        renderLearningStatus();
      }
      card.replaceWith(postCard(r));
    });
    return b;
  };
  acts.append(mk('Slop', 'fn'), mk('Not slop', 'fp'), mk('✓ Correct', 'ok'));
  if (r.url) {
    const open = el('a', '', 'Open ↗');
    open.href = r.url;
    open.target = '_blank';
    open.rel = 'noopener';
    acts.append(open);
  }
  card.append(acts);
  return card;
}

export async function loadArchive(reset) {
  if (reset) {
    archiveOffset = 0;
    $('#archiveList').textContent = '';
  }
  const rows = await db.recentPosts({ limit: PAGE, offset: archiveOffset, filter: archiveFilter() });
  archiveOffset += rows.length;
  for (const r of rows) $('#archiveList').append(postCard(r));
  if (reset && !rows.length) $('#archiveList').append(el('p', 'muted', 'Nothing here yet. Browse X with filtering on and judged posts will show up.'));
  $('#moreArchive').hidden = rows.length < PAGE;
  $('#archiveCount').textContent = `${await db.countPosts()} posts archived`;
}
$('#archiveFilter').addEventListener('change', () => loadArchive(true));
let searchTimer = 0;
$('#archiveSearch').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(() => loadArchive(true), 250);
});
$('#moreArchive').addEventListener('click', () => loadArchive(false));
$('#exportArchive').addEventListener('click', async () => {
  const all = await db.allPosts();
  const blob = new Blob([all.map((r) => JSON.stringify(r)).join('\n') + '\n'], { type: 'application/x-ndjson' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `feed-firewall-archive-${new Date().toISOString().slice(0, 10)}.jsonl`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
});
$('#clearArchive').addEventListener('click', async () => {
  if (!confirm('Delete every archived post, cached score and daily count? Labels are deleted too. This cannot be undone.')) return;
  await db.clearArchive();
  loadArchive(true);
});

// ------------------------------------------------------------ tune

export async function renderSweep() {
  const box = $('#sweep');
  box.textContent = 'Loading…';
  const filters = activeFilters(S);
  const posts = await db.recentPosts({ limit: 5000, filter: (r) => r.scores && r.verdict?.src !== 'rule' });
  box.textContent = '';
  if (!filters.length) return box.append(el('p', 'muted', 'No filters are switched on.'));
  for (const f of filters) {
    const rows = posts.filter((r) => typeof r.scores[f.id] === 'number');
    const wrap = el('div', 'card');
    wrap.append(el('h3', '', `${f.name} · threshold ${f.threshold.toFixed(2)}`));
    if (!rows.length) {
      wrap.append(el('p', 'muted', 'No scores for this filter yet.'));
      box.append(wrap);
      continue;
    }
    const bins = new Array(20).fill(0);
    for (const r of rows) bins[Math.min(19, Math.floor(r.scores[f.id] * 20))]++;
    const hist = el('div', 'hist');
    const maxBin = Math.max(...bins);
    bins.forEach((n, i) => {
      const bar = document.createElement('i');
      bar.style.height = `${(n / maxBin) * 100}%`;
      if (i / 20 >= f.threshold - 1e-9) bar.classList.add('over');
      bar.title = `${(i / 20).toFixed(2)}–${((i + 1) / 20).toFixed(2)}: ${n} posts`;
      hist.append(bar);
    });
    wrap.append(hist, el('div', 'muted small', `${rows.length} scored posts · probability 0 → 1 · red = over the current threshold`));

    // Truth from your labels: fn = should be filtered, fp = should be shown, ok = the verdict at the time was right.
    const truth = (r) => (r.label === 'fn' ? true : r.label === 'fp' ? false : r.label === 'ok' ? r.verdict?.action !== 'show' : null);
    const labelled = rows.filter((r) => truth(r) !== null);
    const table = el('table', 'sweep');
    const head = el('tr');
    for (const h of ['Threshold', 'Would catch', ...(labelled.length ? ['Caught slop', 'Missed slop', 'Wrongly caught'] : []), '']) head.append(el('th', '', h));
    table.append(head);
    const steps = [0.3, 0.4, 0.5, 0.55, 0.6, 0.65, 0.7, 0.75, 0.8, 0.85, 0.9, 0.95];
    if (!steps.some((x) => Math.abs(x - f.threshold) < 1e-9)) steps.push(f.threshold);
    steps.sort((a, b) => a - b);
    for (const t of steps) {
      const isCur = Math.abs(t - f.threshold) < 1e-9;
      const tr = el('tr', isCur ? 'cur' : '');
      const over = rows.filter((r) => r.scores[f.id] >= t).length;
      tr.append(el('td', '', `${Math.round(t * 100)}%`), el('td', '', `${over} (${pct(over / rows.length)})`));
      if (labelled.length) {
        const caught = labelled.filter((r) => truth(r) && r.scores[f.id] >= t).length;
        const missed = labelled.filter((r) => truth(r) && r.scores[f.id] < t).length;
        const wrong = labelled.filter((r) => !truth(r) && r.scores[f.id] >= t).length;
        tr.append(el('td', '', String(caught)), el('td', '', String(missed)), el('td', '', String(wrong)));
      }
      const actTd = el('td');
      if (isCur) {
        actTd.append(el('span', 'muted small', 'Current'));
      } else {
        actTd.append(
          btn('Use', 'ghost tiny', () => {
            if (S.ui?.linkThresholds) {
              setAllThresholds(t);
            } else {
              S.filters = S.filters.map((x) => (x.id === f.id ? { ...x, threshold: t } : x));
              renderFilters();
              scheduleSave();
            }
            toast(`${f.name} threshold set to ${Math.round(t * 100)}%`);
            renderSweep();
          }),
        );
      }
      tr.append(actTd);
      table.append(tr);
    }
    wrap.append(table);
    if (!labelled.length) wrap.append(el('p', 'muted small', 'Label some posts (in the page panel or the Archive tab) to see caught/missed counts here.'));
    box.append(wrap);
  }
}

$('#replayRun').addEventListener('click', (e) =>
  busy(e.currentTarget, async () => {
    const out = $('#replayOut');
    out.textContent = 'Replaying…';
    const r = await send({ t: 'replay', limit: Number($('#replayN').value) || 100 });
    out.textContent = '';
    if (!r || r.error) {
      out.append(el('p', 'muted', `Error: ${r ? r.error : 'no answer'}`));
      return;
    }
    out.append(el('p', '', `Re-judged ${r.judged} posts; ${r.changed.length} would change.`));
    for (const c of r.changed.slice(0, 100)) {
      const card = el('div', 'post');
      card.append(el('div', 'meta', `@${c.handle} · ${c.before} → ${c.after}${c.label ? ` · your label: ${c.label}` : ''}`));
      card.append(el('div', 'text', c.text));
      const pills = el('div', 'pills');
      for (const reason of c.reasons.slice(0, 3)) pills.append(el('span', 'pill', typeof reason.p === 'number' ? `${reason.label} ${pct(reason.p)}` : reason.label));
      card.append(pills);
      out.append(card);
    }
  }),
);

// ------------------------------------------------------------ learning & stamp

export function renderLearningStatus() {
  const elSt = $('#learningStatus');
  if (!elSt) return;
  const snap = Array.isArray(S?.learning?.snapshot) ? S.learning.snapshot : [];
  const clr = $('#clearLearning');
  if (clr) clr.disabled = snap.length === 0;
  if (!snap.length) {
    elSt.textContent = 'No labelled examples loaded yet. Label posts on X or in Archive, then click "Reload from labels now" (or turn Auto-update on).';
    return;
  }
  const nSlop = snap.filter((x) => x.slop).length;
  const nKeep = snap.length - nSlop;
  const when = S.learning.updatedAt ? ` · updated ${new Date(S.learning.updatedAt).toLocaleTimeString()}` : '';
  elSt.textContent = `Active: ${snap.length} local calibration example${snap.length === 1 ? '' : 's'} (${nSlop} slop, ${nKeep} not slop)${when}`;
}

$('#reloadLearning')?.addEventListener('click', (e) =>
  busy(e.currentTarget, async () => {
    const r = await send({ t: 'reloadLearning' });
    invalidateSettings();
    setS(structuredClone(await getSettings()));
    renderLearningStatus();
    if (r && r.count === 0) $('#learningStatus').textContent = 'Reloaded: 0 labelled posts found in your archive yet.';
  }),
);

$('#clearLearning')?.addEventListener('click', async () => {
  await send({ t: 'clearLearning' });
  invalidateSettings();
  setS(structuredClone(await getSettings()));
  renderLearningStatus();
});

export function updateStampPreview() {
  const box = $('#stampPreview');
  const word = $('#stampPreviewWord');
  if (!box || !word) return;
  const ang = Number.isFinite(+S?.ui?.stampAngle) ? +S.ui.stampAngle : -16;
  box.style.transform = `rotate(${ang}deg)`;
  word.textContent = String(S?.ui?.stampText || 'SLOP').trim() || 'SLOP';
  const ov = box.parentElement;
  ov.style.setProperty('--xfw-tint', (S?.ui?.caughtTint ?? 6) / 100);
  ov.style.setProperty('--xfw-glow', S?.ui?.caughtGlow === false ? 0 : 1);
}
