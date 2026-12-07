import { weekly } from '../metrics/breakdowns';
import type { Metric } from '../metrics/metrics';
import { MIN_PRS } from '../metrics/stats';
import { timeChart } from './charts';
import { leftOutNote, metric, rounds, section, shortName, viewRepos } from './common';
import type { Ctx } from './common';
import { h } from './dom';
import { day, sample, value } from './format';

/** The repositories of a view that could be read. */
export const readable = (ctx: Ctx): string[] => viewRepos(ctx).filter(n => !ctx.loaded.unreadable.has(n));

/** A metric per week, one line per repository, with its 95% range and the releases marked. */
export function weeklyChart(ctx: Ctx, m: Metric, height = 220): SVGElement {
  return timeChart(readable(ctx).map(name => ({
    name: shortName(name),
    points: weekly(rounds(ctx, { repos: [name] }), ctx.data, m).map(({ week, estimate: e }) => ({
      at: `${week}T00:00:00Z`, value: e.value, low: e.low, high: e.high, strong: e.prs >= MIN_PRS,
      title: `${shortName(name)}, week of ${day(week)}: ${value(m.unit, e.value)}, ${sample(e, m.over)}`,
    })),
  })), { unit: m.unit, releases: ctx.loaded.status.releases.map(r => ({ at: r.at, label: r.version })), height });
}

/** A section with a metric's weekly chart and its caption. */
export function weeklySection(ctx: Ctx, id: string, title?: string): HTMLElement {
  const m = metric(id);
  return section(title ?? `${m.label} per week`,
    `${m.decides} One line per repository, with its 95% range. A hollow mark has fewer than ${MIN_PRS} PRs. Dotted lines are releases. ${leftOutNote(ctx.view.filter)}`,
    weeklyChart(ctx, m));
}

/** A table with a header row. Cells are text or nodes. */
export function table(head: string[], rows: (Node | string | number | null)[][], numeric: number[] = []): HTMLElement {
  return h('div', { class: 'scroll' }, h('table', { class: 'data' },
    h('thead', {}, h('tr', {}, head.map((t, i) => h('th', { class: numeric.includes(i) ? 'num' : null }, t)))),
    h('tbody', {}, rows.map(r => h('tr', {}, r.map((c, i) => h('td', { class: numeric.includes(i) ? 'num' : null }, c ?? '')))))));
}
