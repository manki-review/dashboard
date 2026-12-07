import { byVersion, selectRounds } from '../../metrics/data';
import type { RoundRow } from '../../metrics/data';
import type { Metric } from '../../metrics/metrics';
import { compare, estimate, MIN_PRS } from '../../metrics/stats';
import type { Comparison, Estimate } from '../../metrics/stats';
import { spark, strip } from '../charts';
import { judge, metric, periods, pinOf, repoConfig, rounds, shortName, verdictBadge, versionsOf, viewRepos } from '../common';
import type { Ctx } from '../common';
import { h } from '../dom';
import { filters } from '../filters';
import { change, day, plural, value } from '../format';

/** The metrics of the overview, the ones that say whether reviews got better or worse. */
export const HEADLINE = ['rounds_per_pr', 'warnings', 'blockers', 'fix_rate', 'minutes', 'cost_round'];
const UNIT_WORDS: Record<string, string> = { rounds_per_pr: 'per PR', warnings: 'per round', blockers: 'per round', fix_rate: 'fixed', minutes: 'per round', cost_round: 'per round' };

function sampleLine(label: string, e: Estimate, m: Metric): HTMLElement {
  const text = m.over === 'PRs' ? `${e.prs} of ${plural(e.total, 'PR')}` : `${e.used < e.total ? `${e.used} of ` : ''}${plural(e.total, 'round')} on ${plural(e.prs, 'PR')}`;
  return h('div', {}, h('b', {}, label), ` ${text}`);
}

function cell(ctx: Ctx, m: Metric, c: Comparison, versions: { label: string; value: number | null; strong: boolean; title: string }[], prsHref: string): HTMLElement {
  const now = c.after.value;
  return h('div', { class: 'cell' },
    h('div', { class: 'c-label' }, m.label),
    h('div', { class: 'c-top' },
      h('div', { class: 'big' },
        h('span', { class: `v${now === null ? ' unknown' : ''}` }, value(m.unit, now)),
        now === null ? null : h('span', { class: 'u' }, m.unit === 'minutes' ? 'per round' : UNIT_WORDS[m.id] ?? ''),
        c.before.value === null ? null : h('span', { class: 'was' }, 'from ', h('b', {}, value(m.unit, c.before.value)))),
      verdictBadge(m, c)),
    h('div', { class: 'c-range' }, c.change === null ? 'No change can be worked out, one side is unknown.'
      : `Change ${change(m.unit, c.change)}${c.low === null ? '' : `, range ${change(m.unit, c.low)} to ${change(m.unit, c.high)}`}`),
    h('div', { class: 'c-foot' },
      h('div', { class: 'c-n' }, h('a', { href: prsHref, 'data-nav': true }, sampleLine('Now', c.after, m)), sampleLine('Before', c.before, m)),
      spark(versions.map(v => ({ label: v.label, value: v.value, strong: v.strong, title: v.title })))));
}

function tallyText(results: { kind: string }[]): string {
  const n = (kind: string) => results.filter(r => r.kind === kind).length;
  const parts = [n('good') && `${n('good')} better`, n('bad') && `${n('bad')} worse`, n('flat') && `${n('flat')} changed`, n('unsure') && `${n('unsure')} with too little data`].filter(Boolean) as string[];
  return parts.join(', ').replace(/, ([^,]*)$/, ' and $1');
}

function column(ctx: Ctx, name: string, p: ReturnType<typeof periods>): HTMLElement {
  const config = repoConfig(name)!;
  const [owner, repo] = name.split('/') as [string, string];
  const status = ctx.loaded.status.repos.find(r => r.name === name);
  const unreadable = ctx.loaded.unreadable.has(name);
  const head = h('div', { class: 'name' }, h('h2', {}, h('a', { href: `https://github.com/${name}`, rel: 'noopener' }, repo)),
    config.unreleased ? h('span', { class: 'unrel' }, 'Versions include unreleased changes') : null);

  if (unreadable) {
    return h('div', { class: 'col' },
      h('div', { class: 'field unreadable' }, h('div', { class: 'owner' }, `${owner} /`), head,
        h('div', { class: 'err' }, status?.lastError ? `The last read failed: ${status.lastError}.` : 'This repository has not been read yet.',
          ' Nothing is shown for it, so no number on this page counts it as zero.')),
      ...HEADLINE.map(id => h('div', { class: 'cell' }, h('div', { class: 'c-label' }, metric(id).label), h('div', { class: 'big' }, h('span', { class: 'v unknown' }, 'Unknown')))),
      h('div', { class: 'c-end' }, 'Its numbers come back with the next successful read.'));
  }

  const all = ctx.loaded.data.rounds.filter(r => r.repo === name);
  const inView = rounds(ctx, { repos: [name], from: undefined, to: undefined });
  const [cur, prev] = [rounds(ctx, { repos: [name], from: p.current[0], to: p.current[1] }), rounds(ctx, { repos: [name], from: p.previous[0], to: p.previous[1] })];
  const last = all.at(-1);
  const newest = ctx.loaded.status.releases.at(-1);
  const update = config.unreleased ? 'Reviews itself with the PR under review'
    : !last?.version || !newest ? 'No round yet'
      : byVersion(last.version, newest.version) >= 0 ? `On the newest release since ${day(newest.at)}`
        : `No round yet on ${newest.version}, out since ${day(newest.at)}`;

  const days: { day: string; rounds: number; current: boolean }[] = [];
  for (let t = Date.parse(p.previous[0]); t < Date.parse(p.current[1]); t += 86_400_000) {
    const d = new Date(t).toISOString().slice(0, 10);
    days.push({ day: d, rounds: 0, current: t >= Date.parse(p.current[0]) });
  }
  for (const r of [...prev, ...cur]) {
    const d = days.find(x => x.day === r.at.slice(0, 10));
    if (d) d.rounds++;
  }

  const versions = versionsOf(inView).filter(v => v.rounds >= 5).slice(-10);
  const results = HEADLINE.map(id => {
    const m = metric(id);
    const [a, b] = [m.parts(prev, ctx.data), m.parts(cur, ctx.data)];
    const c = compare(a.parts, a.total, b.parts, b.total);
    const trend = versions.map(v => {
      const sel = selectRounds(inView, { versions: [v.version], incomplete: true, trivial: true, drafts: true, forced: true });
      const parts = m.parts(sel, ctx.data);
      const e = estimate(parts.parts, parts.total, false);
      return { label: v.version, value: e.value, strong: e.prs >= MIN_PRS, title: `${v.version}: ${value(m.unit, e.value)}, ${plural(e.prs, 'PR')}` };
    });
    return { m, c, trend, kind: judge(m, c).kind };
  });
  const prsHref = ctx.href({ page: 'prs', filter: { ...ctx.view.filter, repos: [name], from: p.current[0], to: p.current[1] } });

  return h('div', { class: 'col', 'data-repo': name },
    h('div', { class: 'field' },
      h('div', { class: 'owner' }, `${owner} /`), head,
      h('dl', { class: 'facts' },
        h('dt', {}, 'Pinned'), h('dd', { class: 'mono' }, pinOf(ctx, name) ?? 'unknown'),
        h('dt', {}, 'Last ran'), h('dd', {}, h('span', { class: 'mono' }, last?.version ?? 'unknown'), `, ${plural(all.length, 'round')} on ${plural(new Set(all.map(r => r.pr)).size, 'PR')} in all`),
        h('dt', {}, 'Update'), h('dd', {}, update)),
      h('div', { class: 'stats' },
        h('div', { class: 'counts' }, h('div', {}, h('b', {}, cur.length), h('span', {}, 'rounds')), h('div', {}, h('b', {}, new Set(cur.map(r => r.pr)).size), h('span', {}, 'PRs'))),
        h('div', { class: 'strip' }, strip(days), h('div', { class: 'cap' }, h('span', {}, 'Per day, the period before'), h('span', {}, 'this period')))),
      h('div', { class: 'tally' }, h('b', {}, 'This period: '), `${tallyText(results)}.`)),
    ...results.map(({ m, c, trend }) => cell(ctx, m, c, trend, prsHref)),
    h('div', { class: 'c-end' },
      h('a', { class: 'btn', href: ctx.href({ page: 'compare', filter: { ...ctx.view.filter, repos: [name] } }), 'data-nav': true }, 'Compare versions'),
      h('a', { href: prsHref, 'data-nav': true }, `The ${plural(new Set(cur.map(r => r.pr)).size, 'PR')} of this period`)));
}

export function renderOverview(ctx: Ctx): Node {
  const p = periods(ctx);
  const names = viewRepos(ctx);
  const newest = ctx.loaded.status.releases.at(-1);
  const range = `${day(p.current[0])} to ${day(p.current[1])}`;
  const cols = names.map(name => column(ctx, name, p));
  cols[0]?.classList.add('active');
  const switcher = h('div', { class: 'switcher', role: 'group', 'aria-label': 'Repository' }, names.map((name, i) =>
    h('button', {
      'aria-pressed': String(i === 0),
      onclick: (e: Event) => {
        cols.forEach((c, j) => c.classList.toggle('active', j === i));
        switcher.querySelectorAll('button').forEach((b, j) => b.setAttribute('aria-pressed', String(j === i)));
        (e.currentTarget as HTMLElement).blur();
      },
    }, shortName(name))));
  const rail = h('div', { class: 'rail' },
    h('div', { class: 'rail-head' },
      h('div', {}, h('b', {}, range), `against ${day(p.previous[0])} to ${day(p.previous[1])}`),
      h('div', { class: 'legend' }, h('span', {}, '● Version with 10+ PRs'), h('span', {}, '○ Version with fewer'), h('span', {}, 'Lines show versions with 5+ rounds.'))),
    ...HEADLINE.map(id => h('div', {}, h('div', { class: 'm-label' }, metric(id).label), h('div', { class: 'm-dec' }, metric(id).decides))),
    h('div', { class: 'rail-foot' }, 'A change is named only with 10 or more PRs on each side and a 95% range that leaves out no change.'));
  return h('div', {},
    filters(ctx, `How each repository did in the last ${ctx.view.days} days`,
      `${range} against the ${ctx.view.days} days before.${newest ? ` Newest release ${newest.version}, ${day(newest.at)}.` : ''} Incomplete, trivial, draft and forced rounds are left out unless picked.`, { period: 'days' }),
    h('div', { class: 'wrap' }, switcher, h('div', { class: 'board', style: `--n:${names.length}` }, rail, ...cols)));
}
