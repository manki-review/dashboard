import { longestLoops, roundCounts } from '../../metrics/breakdowns';
import type { RoundAdded } from '../../metrics/breakdowns';
import { readable, table, weeklySection } from '../blocks';
import { hbar } from '../charts';
import { githubPr, externalLink, leftOutNote, rounds, section, shortName } from '../common';
import type { Ctx } from '../common';
import { h } from '../dom';
import { filters } from '../filters';
import { plural, value } from '../format';

function chip(a: RoundAdded): HTMLElement {
  const parts = a.fresh === null ? ['unknown'] : [
    `${a.fresh} new`, a.late ? `${a.late} late` : null, a.repeats ? `${a.repeats} repeated` : null, a.heldBack ? `${a.heldBack} held back` : null,
  ].filter(Boolean) as string[];
  const ready = a.round.outcome === 'READY';
  return h('span', {
    class: `chip${ready ? ' ready' : ''}${a.fresh === null ? ' unknown' : ''}`,
    title: `Round ${a.round.round ?? '?'}, ${a.round.version ?? 'unknown version'}, ${a.round.outcome ?? 'no outcome'}`,
  }, h('b', {}, `R${a.round.round ?? '?'}`), [...parts, ready ? 'ready' : null].filter(Boolean).join(', '));
}

export function renderLoops(ctx: Ctx): Node {
  const list = rounds(ctx);
  return h('div', {},
    filters(ctx, 'Review loops', `How many rounds a PR takes, and what each extra round added, on ${readable(ctx).map(shortName).join(', ')}.`),
    h('div', { class: 'wrap' },
      weeklySection(ctx, 'rounds_per_pr'),
      weeklySection(ctx, 'one_round'),
      section('Rounds per PR', `Finished PRs by how many rounds they took, the last row holding 6 and more. Open PRs are left out, since they may get more rounds. ${leftOutNote(ctx.view.filter)}`,
        h('div', { class: 'grid2' }, readable(ctx).map(name => {
          const counts = roundCounts(rounds(ctx, { repos: [name] }), ctx.data);
          const total = counts.reduce((n, c) => n + c.prs, 0);
          return h('div', {}, h('h3', {}, shortName(name)), h('p', { class: 'caption' }, plural(total, 'finished PR')),
            table(['Rounds', 'PRs', 'Share', ''], counts.map(c => [c.rounds === 6 ? '6+' : c.rounds, c.prs, value('share', total ? c.prs / total : null), hbar(total ? c.prs / total : null)]), [1, 2]));
        }))),
      section('The longest loops', 'The PRs with the most rounds in this view, open ones included. For each round: findings new to the PR, late ones on code an earlier round had already read, repeats of earlier findings, and repeats the filters held back. A round whose record cannot say where findings sit shows unknown.',
        table(['PR', 'Title', 'State', 'Rounds', 'What each round added'], longestLoops(list, ctx.data, 12).map(({ pr, rounds: added }) => [
          ctx.link({ page: 'pr', pr: { repo: pr.repo, number: pr.number } }, `${shortName(pr.repo)}#${pr.number}`),
          pr.title ?? '', pr.state.toLowerCase(), added.length,
          h('div', { class: 'chips' }, added.map(chip), externalLink(githubPr(pr.repo, pr.number), 'GitHub')),
        ]), [3]))));
}
