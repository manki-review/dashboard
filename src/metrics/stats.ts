/** What one PR adds to a metric: the metric is the sum of `num` over the sum of `den`. */
export interface Part { pr: string; num: number; den: number }

/** A metric's value with how much data it rests on. `total` counts what the view holds, `used` what had the needed field. */
export interface Estimate { value: number | null; low: number | null; high: number | null; prs: number; used: number; total: number }

const RESAMPLES = 2000;
/** Below this many PRs on a side, a comparison says nothing. */
export const MIN_PRS = 10;

/** A small seeded generator, so a range is the same on every load. */
function random(seed: number): () => number {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Adds up the parts of each PR, since the rounds of one PR are alike and count as one draw. */
function byPr(parts: Part[]): { num: number; den: number }[] {
  const prs = new Map<string, { num: number; den: number }>();
  for (const p of parts) {
    const sum = prs.get(p.pr) ?? { num: 0, den: 0 };
    prs.set(p.pr, { num: sum.num + p.num, den: sum.den + p.den });
  }
  return [...prs.values()].filter(p => p.den > 0);
}

function ratio(prs: { num: number; den: number }[]): number | null {
  const den = prs.reduce((s, p) => s + p.den, 0);
  return den > 0 ? prs.reduce((s, p) => s + p.num, 0) / den : null;
}

function resample(prs: { num: number; den: number }[], seed: number): number[] {
  const next = random(seed);
  return Array.from({ length: RESAMPLES }, () => {
    let num = 0, den = 0;
    for (let i = 0; i < prs.length; i++) {
      const p = prs[Math.floor(next() * prs.length)]!;
      num += p.num;
      den += p.den;
    }
    return num / den;
  });
}

function range(values: number[]): [number, number] {
  const sorted = values.toSorted((a, b) => a - b);
  return [sorted[Math.floor(sorted.length * 0.025)]!, sorted[Math.ceil(sorted.length * 0.975) - 1]!];
}

/**
 * Returns the metric over `parts` with its 95% range. `total` is how many items the view holds, used or not.
 * Without `withRange` it skips the resampling, for a small chart that shows no range.
 */
export function estimate(parts: Part[], total: number, withRange = true): Estimate {
  const prs = byPr(parts);
  const value = ratio(prs);
  const used = parts.length;
  if (value === null || prs.length < 2 || !withRange) return { value, low: null, high: null, prs: prs.length, used, total };
  const [low, high] = range(resample(prs, 1));
  return { value, low, high, prs: prs.length, used, total };
}

export type Conclusion = 'higher' | 'lower' | 'too little data';

export interface Comparison { before: Estimate; after: Estimate; change: number | null; low: number | null; high: number | null; conclusion: Conclusion }

/** Compares two sides. A change is named only with enough PRs on both and a range without zero. */
export function compare(before: Part[], beforeTotal: number, after: Part[], afterTotal: number): Comparison {
  const sides = { before: estimate(before, beforeTotal), after: estimate(after, afterTotal) };
  const [a, b] = [byPr(before), byPr(after)];
  if (sides.before.value === null || sides.after.value === null) return { ...sides, change: null, low: null, high: null, conclusion: 'too little data' };
  const change = sides.after.value - sides.before.value;
  if (a.length < 2 || b.length < 2) return { ...sides, change, low: null, high: null, conclusion: 'too little data' };
  const [x, y] = [resample(a, 1), resample(b, 2)];
  const [low, high] = range(x.map((v, i) => y[i]! - v));
  const enough = a.length >= MIN_PRS && b.length >= MIN_PRS;
  return { ...sides, change, low, high, conclusion: !enough || (low <= 0 && high >= 0) ? 'too little data' : change > 0 ? 'higher' : 'lower' };
}
