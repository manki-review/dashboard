import type { Metric } from '../metrics/metrics';
import type { Estimate } from '../metrics/stats';

/** Formats a metric's value in its unit. */
export function value(unit: Metric['unit'], v: number | null): string {
  if (v === null) return 'unknown';
  switch (unit) {
    case 'usd': return `$${v >= 100 ? v.toFixed(0) : v.toFixed(2)}`;
    case 'share': return `${(v * 100).toFixed(v < 0.1 && v > 0 ? 1 : 0)}%`;
    case 'minutes': return `${v.toFixed(1)} min`;
    default: return v.toFixed(2);
  }
}

/** Formats a change, in points for a share and in the metric's unit otherwise. */
export function change(unit: Metric['unit'], v: number | null): string {
  if (v === null) return 'unknown';
  const sign = v > 0 ? '+' : v < 0 ? '−' : '±';
  const abs = Math.abs(v);
  if (unit === 'share') return `${sign}${(abs * 100).toFixed(1)} pts`;
  return `${sign}${value(unit, abs)}`;
}

export const plural = (n: number, word: string): string => `${n.toLocaleString('en')} ${word}${n === 1 ? '' : 's'}`;

/** The sample size of an estimate in words, for example "117 rounds on 39 PRs" or "12 PRs". */
export function sample(e: Estimate, over: Metric['over']): string {
  const used = over === 'PRs' ? plural(e.prs, 'PR') : `${plural(e.used, over === 'rounds' ? 'round' : 'finding')} on ${plural(e.prs, 'PR')}`;
  return e.used < e.total && over !== 'PRs' ? `${used}, ${e.total - e.used} without the field` : used;
}

/** A time as "5 min ago", "3 h ago" or a date. */
export function ago(at: string | null, now = Date.now()): string {
  if (!at) return 'never';
  const minutes = Math.round((now - Date.parse(at)) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 48 * 60) return `${Math.round(minutes / 60)} h ago`;
  return day(at);
}

export function day(at: string): string {
  return new Date(at).toLocaleDateString('en', { day: 'numeric', month: 'short', timeZone: 'UTC' });
}
