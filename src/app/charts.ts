import type { Metric } from '../metrics/metrics';
import { h, s } from './dom';
import { day, value } from './format';

export type Marker = 'circle' | 'square' | 'triangle';

/** How each series differs from the others besides its colour: a dash pattern and a marker shape. */
export const SERIES_STYLES: { cls: string; dash: string; marker: Marker }[] = [
  { cls: 's1', dash: '', marker: 'circle' },
  { cls: 's2', dash: 'dash1', marker: 'square' },
  { cls: 's3', dash: 'dash2', marker: 'triangle' },
];

function marker(shape: Marker, x: number, y: number, r: number, attrs: Record<string, string>): SVGElement {
  if (shape === 'square') return s('rect', { x: x - r, y: y - r, width: 2 * r, height: 2 * r, ...attrs });
  if (shape === 'triangle') return s('path', { d: `M${x},${y - r * 1.2}L${x + r * 1.1},${y + r * 0.8}L${x - r * 1.1},${y + r * 0.8}Z`, ...attrs });
  return s('circle', { cx: x, cy: y, r, ...attrs });
}

/** A legend entry that shows a series' marker and dash, so it reads without colour. */
export function legendItem(index: number, label: string): HTMLElement {
  const style = SERIES_STYLES[index % SERIES_STYLES.length]!;
  return h('span', {},
    s('svg', { width: 26, height: 12, class: 'chart', 'aria-hidden': 'true' },
      s('path', { d: 'M1,6H25', class: `line ${style.cls} ${style.dash}` }),
      marker(style.marker, 13, 6, 3.5, { class: style.cls })),
    label);
}

export interface Point { value: number | null; low?: number | null; high?: number | null; strong?: boolean; title?: string }

/** A small line of a metric per version: filled dots for versions with enough PRs, hollow ones for the rest. */
export function spark(points: (Point & { label: string })[], width = 112, height = 30): HTMLElement {
  const known = points.filter(p => p.value !== null);
  if (known.length < 2) return h('div', { class: 'spark' }, h('span', { class: 'none' }, 'Too few versions'));
  const values = known.map(p => p.value!);
  let [lo, hi] = [Math.min(...values), Math.max(...values)];
  if (hi === lo) [lo, hi] = [lo - 1, hi + 1];
  const x = (i: number) => 3 + (i * (width - 6)) / (known.length - 1);
  const y = (v: number) => 3 + (1 - (v - lo) / (hi - lo)) * (height - 6);
  const svg = s('svg', { width, height, viewBox: `0 0 ${width} ${height}`, role: 'img' },
    s('title', {}, known.map(p => p.title ?? `${p.label}: ${p.value}`).join(', ')),
    s('path', { class: 'spark-line', d: known.map((p, i) => `${i ? 'L' : 'M'}${x(i)},${y(p.value!)}`).join('') }),
    known.map((p, i) => s('circle', { cx: x(i), cy: y(p.value!), r: p.strong ? 2.6 : 2.2, class: p.strong ? 'spark-dot' : 'spark-hollow' })));
  return h('div', { class: 'spark' }, svg, h('div', { class: 'ends' }, h('span', {}, known[0]!.label), h('span', {}, known.at(-1)!.label)));
}

/** Rounds per day as a strip of bars, the earlier period fainter. */
export function strip(days: { day: string; rounds: number; current: boolean }[]): SVGElement {
  const max = Math.max(1, ...days.map(d => d.rounds));
  const w = 100 / days.length;
  return s('svg', { viewBox: '0 0 100 26', preserveAspectRatio: 'none', role: 'img' },
    s('title', {}, days.map(d => `${day(d.day)}: ${d.rounds}`).join(', ')),
    days.map((d, i) => s('rect', {
      x: i * w + w * 0.12, width: w * 0.76, y: 26 - Math.max(d.rounds ? 1.5 : 0.6, (d.rounds / max) * 26), height: Math.max(d.rounds ? 1.5 : 0.6, (d.rounds / max) * 26),
      fill: '#fff', 'fill-opacity': d.current ? 0.95 : 0.4,
    })));
}

export interface Series { name: string; points: (Point & { at: string })[] }

/**
 * A metric over time, one line per series with its 95% range as whiskers. Weak points (too few PRs) are hollow.
 * Releases are dotted vertical lines. Each line ends in its name, so no legend is needed.
 */
export function timeChart(series: Series[], opts: { unit: Metric['unit']; releases?: { at: string; label: string }[]; height?: number; zero?: boolean }): SVGElement {
  const W = 860, H = opts.height ?? 230, L = 52, R = 130, T = 22, B = 26;
  const all = series.flatMap(x => x.points);
  const times = all.map(p => Date.parse(p.at));
  if (all.length === 0) return s('svg', { viewBox: `0 0 ${W} 40`, class: 'chart' }, s('text', { x: 0, y: 24 }, 'No rounds in this view.'));
  const [t0, t1] = [Math.min(...times), Math.max(...times) + 1];
  const values = all.flatMap(p => [p.value, p.low, p.high]).filter((v): v is number => v !== null && v !== undefined);
  let [lo, hi] = [opts.zero === false ? Math.min(...values) : 0, Math.max(...values, opts.unit === 'share' ? 0.0001 : 1)];
  if (opts.unit === 'share') hi = Math.min(1, hi * 1.1);
  if (hi === lo) hi = lo + 1;
  const x = (at: string) => L + ((Date.parse(at) - t0) / (t1 - t0)) * (W - L - R);
  const y = (v: number) => T + (1 - (v - lo) / (hi - lo)) * (H - T - B);
  const ticks = [0, 0.25, 0.5, 0.75, 1].map(f => lo + f * (hi - lo));
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' },
    s('defs', {}, s('pattern', { id: 'hatch', width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
      s('rect', { width: 2, height: 4, class: 's3', fill: 'currentColor' }))),
    ticks.map(v => [s('line', { x1: L, x2: W - R, y1: y(v), y2: y(v), class: 'tick' }), s('text', { x: L - 6, y: y(v) + 4, 'text-anchor': 'end' }, value(opts.unit, v))]),
    s('line', { x1: L, x2: W - R, y1: H - B, y2: H - B, class: 'axis-line' }));
  const weeks: string[] = [];
  for (let t = t0; t <= t1; t += 7 * 86_400_000) weeks.push(new Date(t).toISOString());
  for (const at of weeks.filter((_, i) => weeks.length < 10 || i % 2 === 0)) svg.append(s('text', { x: x(at), y: H - 8, 'text-anchor': 'middle' }, day(at)));
  // Every release gets a line, and a label only where it does not run into the label before it, minor releases first.
  const shown = (opts.releases ?? []).filter(r => Date.parse(r.at) >= t0 && Date.parse(r.at) <= t1);
  const labelled: number[] = [];
  for (const r of [...shown.filter(r => r.label.endsWith('.0')), ...shown.filter(r => !r.label.endsWith('.0'))]) {
    if (labelled.every(at => Math.abs(at - x(r.at)) > 44)) labelled.push(x(r.at));
    else continue;
    svg.append(s('text', { x: x(r.at) + 2, y: T - 10, class: 'release-label' }, r.label));
  }
  for (const r of shown) svg.append(s('line', { x1: x(r.at), x2: x(r.at), y1: T - 8, y2: H - B, class: 'release' }, s('title', {}, `${r.label}, ${day(r.at)}`)));
  const ends: { y: number; el: SVGElement }[] = [];
  series.forEach((line, i) => {
    const style = SERIES_STYLES[i % SERIES_STYLES.length]!;
    const known = line.points.filter(p => p.value !== null);
    for (const p of known) if (p.low !== null && p.low !== undefined && p.high !== null && p.high !== undefined) {
      svg.append(s('line', { x1: x(p.at), x2: x(p.at), y1: y(p.low), y2: y(p.high), class: `whisker ${style.cls}` }));
    }
    if (known.length > 1) svg.append(s('path', { d: known.map((p, j) => `${j ? 'L' : 'M'}${x(p.at)},${y(p.value!)}`).join(''), class: `line ${style.cls} ${style.dash}` }));
    for (const p of known) {
      const m = marker(style.marker, x(p.at), y(p.value!), 3.6, { class: `${style.cls}${p.strong === false ? ' hollow' : ''}`, 'stroke-width': '1.5' });
      m.append(s('title', {}, p.title ?? `${day(p.at)}: ${value(opts.unit, p.value)}`));
      svg.append(m);
    }
    const last = known.at(-1);
    if (last) ends.push({ y: y(last.value!) + 4, el: s('text', { x: W - R + 8, class: `end-label ${style.cls}`, stroke: 'none' }, line.name) });
  });
  // End labels keep 14 units apart so two lines that end close together stay readable.
  ends.sort((a, b) => a.y - b.y).forEach((end, i) => {
    if (i > 0) end.y = Math.max(end.y, ends[i - 1]!.y + 14);
    end.el.setAttribute('y', String(end.y));
    svg.append(end.el);
  });
  return svg;
}

/** Bars per bucket for two series side by side: the first solid, the second hatched, each labelled in the legend. */
export function histogram(buckets: { label: string; a: number; b: number }[], names: [string, string]): HTMLElement {
  const W = 860, H = 180, L = 36, T = 10, B = 24;
  const max = Math.max(1, ...buckets.flatMap(b => [b.a, b.b]));
  const bw = (W - L) / buckets.length;
  const y = (v: number) => T + (1 - v / max) * (H - T - B);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' },
    s('defs', {}, s('pattern', { id: 'hatch', width: 4, height: 4, patternUnits: 'userSpaceOnUse', patternTransform: 'rotate(45)' },
      s('rect', { width: 2, height: 4, class: 's3' }))),
    [0, 0.5, 1].map(f => [s('line', { x1: L, x2: W, y1: y(f * max), y2: y(f * max), class: 'tick' }), s('text', { x: L - 6, y: y(f * max) + 4, 'text-anchor': 'end' }, Math.round(f * max))]),
    buckets.map((b, i) => [
      s('rect', { x: L + i * bw + bw * 0.12, y: y(b.a), width: bw * 0.36, height: H - B - y(b.a), class: 'posted' }, s('title', {}, `${b.label}: ${b.a} ${names[0]}`)),
      s('rect', { x: L + i * bw + bw * 0.52, y: y(b.b), width: bw * 0.36, height: H - B - y(b.b), class: 'left' }, s('title', {}, `${b.label}: ${b.b} ${names[1]}`)),
      s('text', { x: L + i * bw + bw / 2, y: H - 6, 'text-anchor': 'middle' }, b.label),
    ]));
  const key = (cls: string, label: string) => h('span', {}, s('svg', { width: 14, height: 12, class: 'chart', 'aria-hidden': 'true' }, s('rect', { x: 1, y: 1, width: 12, height: 10, class: cls })), label);
  return h('div', {}, h('div', { class: 'legend-row' }, key('posted', names[0]), key('left', names[1])), svg);
}

/** A horizontal bar for a share, with an optional mark such as the share over all rows. */
export function hbar(share: number | null, opts: { bad?: boolean; mark?: number | null } = {}): HTMLElement {
  const pct = (v: number) => `${Math.max(0, Math.min(1, v)) * 100}%`;
  return h('div', { class: 'hbar' },
    share === null ? null : h('i', { class: opts.bad ? 'bad' : '', style: `width:${pct(share)}` }),
    opts.mark === null || opts.mark === undefined ? null : h('b', { style: `left:${pct(opts.mark)}`, title: 'Over all rows' }));
}
