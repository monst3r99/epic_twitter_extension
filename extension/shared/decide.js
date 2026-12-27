// Turn per-filter probabilities into one action. Thresholds are applied here,
// at decision time, so changing a threshold never needs a new model call:
// the cache stores probabilities, not verdicts.

const RANK = { show: 0, label: 1, stamp: 2, blur: 3, blur_stamp: 4, collapse: 5, hide: 6 };

export function strongest(a, b) {
  return (RANK[b] ?? 0) > (RANK[a] ?? 0) ? b : a;
}

/**
 * @param {Record<string, number>} scores  filterId -> P(yes)
 * @param {Array} filters                  from activeFilters()
 * @param {object} s                       settings
 * @param {{ai?: number|null, aiLabel?: string}} extra  Pangram result, if any
 */
export function decide(scores, filters, s, extra = {}) {
  let action = 'show';
  const reasons = [];
  const band = Math.max(0, Math.min(0.35, Number(s?.softBand) || 0));
  for (const f of filters) {
    const p = scores[f.id];
    if (typeof p !== 'number') continue;
    if (p >= f.threshold) {
      action = strongest(action, f.action);
      reasons.push({ kind: 'ai', id: f.id, label: f.name, p });
    } else if (band > 0 && f.action === 'hide' && p >= Math.max(0.05, f.threshold - band)) {
      action = strongest(action, 'collapse');
      reasons.push({ kind: 'ai', id: f.id, label: `${f.name} (near miss)`, p, nearMiss: true });
    }
  }
  if (typeof extra.ai === 'number' && s?.pangram && s.pangram.enabled && extra.ai >= s.pangram.threshold) {
    action = strongest(action, s.pangram.action || 'hide');
    reasons.push({ kind: 'pangram', label: 'AI-written text' + (extra.aiLabel ? ` (${extra.aiLabel})` : ''), p: extra.ai });
  }
  reasons.sort((a, b) => (b.p ?? 0) - (a.p ?? 0));
  return { action, reasons };
}
