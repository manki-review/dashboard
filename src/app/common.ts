import { REPOS } from '../config';
import { byFinder, byVersion, prKey, selectRounds } from '../metrics/data';
import type { Dataset, Filter, RoundRow } from '../metrics/data';
import { METRICS } from '../metrics/metrics';
import type { Metric } from '../metrics/metrics';
import type { Comparison } from '../metrics/stats';
import { h, s } from './dom';
import type { Loaded } from './load';
import { viewHref } from './state';
import type { View } from './state';

/** What every page gets: the view, the loaded data with the finder filter applied, and links that keep the filters. */
export interface Ctx {
  view: View;
  loaded: Loaded;
  data: Dataset;
  now: string;
  href: (patch: Partial<View>) => string;
  link: (patch: Partial<View>, ...children: (Node | string)[]) => HTMLElement;
  go: (href: string) => void;
}

export function makeCtx(view: View, loaded: Loaded, go: (href: string) => void): Ctx {
  const href = (patch: Partial<View>) => viewHref({ ...view, ...patch, ...(patch.page !== undefined && patch.page !== 'pr' && { pr: null }) });
  return {
    view, loaded, now: loaded.status.at, go, href,
    data: byFinder(loaded.data, view.filter.finder),
    link: (patch, ...children) => h('a', { href: href(patch), 'data-nav': true }, ...children),
  };
}

export const metric = (id: string): Metric => METRICS.find(m => m.id === id)!;

export const repoConfig = (name: string) => REPOS.find(r => r.name === name);
export const shortName = (name: string): string => name.split('/')[1] ?? name;

/** The repositories a view shows, in config order. */
export function viewRepos(ctx: Ctx): string[] {
  const picked = ctx.view.filter.repos ?? [];
  return REPOS.map(r => r.name).filter(name => picked.length === 0 || picked.includes(name));
}

/** The rounds of a view, with its filter and an optional override such as one repository or a period. */
export function rounds(ctx: Ctx, over: Partial<Filter> = {}): RoundRow[] {
  return selectRounds(ctx.data.rounds, { ...ctx.view.filter, ...over });
}

/** The current and previous period of the overview: the view's explicit range, or the last `days` before now. */
export function periods(ctx: Ctx): { current: [string, string]; previous: [string, string] } {
  const f = ctx.view.filter;
  const to = f.to ?? ctx.now;
  const from = f.from ?? new Date(Date.parse(to) - ctx.view.days * 86_400_000).toISOString();
  const span = Date.parse(to) - Date.parse(from);
  return { current: [from, to], previous: [new Date(Date.parse(from) - span).toISOString(), from] };
}

/** The versions of a repository's rounds, oldest first, with their number of rounds. */
export function versionsOf(rows: RoundRow[]): { version: string; rounds: number }[] {
  const counts = new Map<string, number>();
  for (const r of rows) if (r.version) counts.set(r.version, (counts.get(r.version) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => byVersion(a, b)).map(([version, n]) => ({ version, rounds: n }));
}

/** The versions a comparison side names: one version, or every version of a minor series such as 7.8. */
export function sideVersions(side: string, all: string[]): string[] {
  return side.split('.').length === 3 ? [side] : all.filter(v => v.startsWith(`${side}.`));
}

export const sideLabel = (side: string): string => side.split('.').length === 3 ? side : `${side}.x`;

export type Kind = 'good' | 'bad' | 'flat' | 'unsure';

/** How to read a comparison: better or worse by the metric's own direction, a change with no better side, or too little data. */
export function judge(m: Metric, c: Pick<Comparison, 'conclusion'>): { kind: Kind; word: string; arrow: 'up' | 'down' | null } {
  if (c.conclusion === 'too little data') return { kind: 'unsure', word: 'Too little data', arrow: null };
  const arrow = c.conclusion === 'higher' ? 'up' : 'down';
  if (m.better === 'neither') return { kind: 'flat', word: c.conclusion === 'higher' ? 'Higher' : 'Lower', arrow };
  const good = m.better === c.conclusion;
  return { kind: good ? 'good' : 'bad', word: `${c.conclusion === 'higher' ? 'Higher' : 'Lower'}, ${good ? 'better' : 'worse'}`, arrow };
}

export function arrowIcon(dir: 'up' | 'down' | null): SVGElement {
  if (dir === null) return s('svg', { viewBox: '0 0 12 12', 'aria-hidden': 'true' }, s('circle', { cx: 6, cy: 6, r: 4.5, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.5, 'stroke-dasharray': '2 2' }));
  const d = dir === 'up' ? 'M6 10V2M2.5 5.5L6 2l3.5 3.5' : 'M6 2v8M2.5 6.5L6 10l3.5-3.5';
  return s('svg', { viewBox: '0 0 12 12', 'aria-hidden': 'true' }, s('path', { d, fill: 'none', stroke: 'currentColor', 'stroke-width': 1.8, 'stroke-linecap': 'round', 'stroke-linejoin': 'round' }));
}

export function verdictBadge(m: Metric, c: Pick<Comparison, 'conclusion'>): HTMLElement {
  const v = judge(m, c);
  return h('span', { class: `verdict ${v.kind}` }, arrowIcon(v.arrow), v.word);
}

/** The default left-out rounds, in words, for a chart's caption. */
export function leftOutNote(f: Filter): string {
  const out = [!f.incomplete && 'incomplete', !f.trivial && 'trivial', !f.drafts && 'draft', !f.forced && 'forced'].filter(Boolean) as string[];
  if (out.length === 0) return 'Every round is counted.';
  return `${out.join(', ').replace(/, ([^,]*)$/, ' and $1')} rounds are left out${out.length === 4 ? ' by default' : ''}.`.replace(/^./, c => c.toUpperCase());
}

export const githubPr = (repo: string, number: number): string => `https://github.com/${repo}/pull/${number}`;

export function externalLink(url: string, ...children: (Node | string)[]): HTMLElement {
  return h('a', { href: url, rel: 'noopener noreferrer', target: '_blank' }, ...children);
}

/** The newest version pinned by a repository, or how it picks its version. */
export function pinOf(ctx: Ctx, repo: string): string | null {
  const pins = ctx.loaded.status.pins.filter(p => p.repo === repo && p.ref);
  const ref = pins.at(-1)?.ref ?? null;
  return ref === './' ? 'Own code of each PR' : ref;
}

/** A section with its heading and the one line on what it shows and leaves out. */
export function section(title: string, caption: string, ...body: (Node | null)[]): HTMLElement {
  return h('section', { class: 'block' }, h('div', { class: 'sec-head' }, h('h2', {}, title)), h('p', { class: 'caption' }, caption), ...body);
}

/** The PRs behind a set of rounds, for links from an aggregate to the PR list. */
export const prCount = (list: RoundRow[]): number => new Set(list.map(prKey)).size;
