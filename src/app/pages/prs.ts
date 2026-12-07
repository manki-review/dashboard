import { prKey } from '../../metrics/data';
import { readable, table } from '../blocks';
import { externalLink, githubPr, leftOutNote, rounds, shortName } from '../common';
import type { Ctx } from '../common';
import { h } from '../dom';
import { filters } from '../filters';
import { day, plural, value } from '../format';

/** The PRs behind any aggregate: every PR with a round in the view, newest round first. */
export function renderPrs(ctx: Ctx): Node {
  const list = rounds(ctx);
  const prs = new Map(ctx.data.prs.map(p => [prKey({ repo: p.repo, pr: p.number }), p]));
  const groups = [...Map.groupBy(list, prKey)].map(([key, own]) => ({ key, own, pr: prs.get(key), last: own.at(-1)! }))
    .sort((a, b) => b.last.at.localeCompare(a.last.at));
  const f = ctx.view.filter;
  const span = f.from || f.to ? ` from ${f.from ? day(f.from) : 'the start'} to ${f.to ? day(f.to) : 'now'}` : '';
  return h('div', {},
    filters(ctx, 'PRs', `${plural(groups.length, 'PR')} with ${plural(list.length, 'round')} in this view${span}, on ${readable(ctx).map(shortName).join(', ')}. ${leftOutNote(f)}`),
    h('div', { class: 'wrap' }, h('section', { class: 'block' },
      groups.length === 0 ? h('div', { class: 'empty' }, 'No PR has a round in this view.')
        : table(['PR', 'Title', 'State', 'Rounds', 'Versions', 'Last outcome', 'Cost', ''], groups.map(({ own, pr, last }) => [
          ctx.link({ page: 'pr', pr: { repo: last.repo, number: last.pr } }, `${shortName(last.repo)}#${last.pr}`),
          pr?.title ?? '', pr?.state.toLowerCase() ?? 'unknown', own.length, [...new Set(own.map(r => r.version ?? '?'))].join(', '),
          last.outcome?.toLowerCase().replaceAll('_', ' ') ?? 'unknown',
          own.some(r => r.usage.cost === null) ? 'unknown' : value('usd', own.reduce((n, r) => n + r.usage.cost!, 0)),
          externalLink(githubPr(last.repo, last.pr), 'GitHub'),
        ]), [3, 6]))));
}
