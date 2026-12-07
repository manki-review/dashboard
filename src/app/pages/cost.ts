import { costBy, percentiles } from '../../metrics/breakdowns';
import { readable, table, weeklySection } from '../blocks';
import { hbar } from '../charts';
import { leftOutNote, metric, prCount, rounds, section, shortName } from '../common';
import type { Ctx } from '../common';
import { h } from '../dom';
import { filters } from '../filters';
import { plural, value } from '../format';
import { estimate } from '../../metrics/stats';

const usd = (v: number) => value('usd', v);
const tokens = (v: number) => v >= 1e9 ? `${(v / 1e9).toFixed(1)}B` : v >= 1e6 ? `${(v / 1e6).toFixed(1)}M` : `${Math.round(v / 1e3)}k`;

function byTable(ctx: Ctx, by: 'perStage' | 'perModel'): HTMLElement {
  return h('div', { class: 'grid2' }, readable(ctx).map(name => {
    const { rounds: n, prs, rows } = costBy(rounds(ctx, { repos: [name] }), by);
    return h('div', {}, h('h3', {}, shortName(name)),
      h('p', { class: 'caption' }, `${plural(n, 'round')} on ${plural(prs, 'PR')} list their cost ${by === 'perStage' ? 'by stage' : 'by model'}.`),
      rows.length === 0 ? h('div', { class: 'empty' }, 'No round in this view lists it.')
        : table([by === 'perStage' ? 'Stage' : 'Model', 'Per round', 'Share', '', 'Calls', 'Failed', 'Input from cache'],
          rows.slice(0, 14).map(r => [r.name, usd(r.perRound), value('share', r.share), hbar(r.share), r.calls, r.failed, r.input ? value('share', r.cacheRead / r.input) : 'unknown']), [1, 2, 4, 5, 6]));
  }));
}

export function renderCost(ctx: Ctx): Node {
  const perPr = metric('cost_pr');
  return h('div', {},
    filters(ctx, 'Cost and speed', 'What a review costs at public prices, and how long an author waits.'),
    h('div', { class: 'wrap' },
      weeklySection(ctx, 'cost_round'),
      section('Totals per repository', `Cost per PR counts finished PRs whose every round has a cost. Rounds before 6.1 and part of 6.1 have none. Tokens count input with the cache, as Manki records it. ${leftOutNote(ctx.view.filter)}`,
        table(['Repository', 'Rounds', 'Cost', 'Per round', 'Per PR', 'Input tokens', 'From cache', 'Output tokens'], readable(ctx).map(name => {
          const list = rounds(ctx, { repos: [name] });
          const costed = list.filter(r => r.usage.cost !== null);
          const pr = perPr.parts(list, ctx.data);
          const e = estimate(pr.parts, pr.total, false);
          const input = list.reduce((n, r) => n + (r.usage.inputTokens ?? 0), 0);
          const cached = list.reduce((n, r) => n + (r.usage.cacheReadTokens ?? 0), 0);
          const cost = costed.reduce((n, r) => n + r.usage.cost!, 0);
          return [shortName(name), `${costed.length} of ${list.length}`, usd(cost), costed.length ? usd(cost / costed.length) : 'unknown',
            e.value === null ? 'unknown' : `${usd(e.value)} (${plural(e.prs, 'PR')})`, tokens(input), input ? value('share', cached / input) : 'unknown',
            tokens(list.reduce((n, r) => n + (r.usage.outputTokens ?? 0), 0))];
        }), [1, 2, 3, 4, 5, 6, 7])),
      section('Cost by stage', 'The cost of each pipeline stage per round that lists stages, and its share of their cost.', byTable(ctx, 'perStage')),
      section('Cost by model', 'The cost of each model per round that lists models, with its calls, failed calls and share of input read from the cache.', byTable(ctx, 'perModel')),
      weeklySection(ctx, 'minutes'),
      section('Waiting', `Minutes from the push to a finished review, and minutes a round waited for a runner, from the rounds that record them. Runner waits are recorded from 7.4 on. ${leftOutNote(ctx.view.filter)}`,
        table(['Repository', 'Review, median', 'Review, 9 in 10 under', 'Rounds', 'Runner wait, median', 'Runner wait, 9 in 10 under', 'Rounds'], readable(ctx).map(name => {
          const list = rounds(ctx, { repos: [name] });
          const wall = percentiles(list.map(r => r.wallClockMs === null ? null : r.wallClockMs / 60_000));
          const queue = percentiles(list.map(r => r.queuedMs === null ? null : r.queuedMs / 60_000));
          return [shortName(name), value('minutes', wall.p50), value('minutes', wall.p90), wall.n, value('minutes', queue.p50), value('minutes', queue.p90), queue.n];
        }), [1, 2, 3, 4, 5, 6])),
      section('Retries and failures', 'Model calls that failed, and finder retries, per repository.',
        table(['Repository', 'Calls', 'Failed', 'Share failed', 'Finder retries', 'Rounds with a retry', 'PRs'], readable(ctx).map(name => {
          const list = rounds(ctx, { repos: [name] });
          const calls = list.reduce((n, r) => n + (r.usage.calls ?? 0), 0);
          const failed = list.reduce((n, r) => n + (r.usage.failedCalls ?? 0), 0);
          return [shortName(name), calls, failed, calls ? value('share', failed / calls) : 'unknown', list.reduce((n, r) => n + (r.retries ?? 0), 0),
            list.filter(r => (r.retries ?? 0) > 0).length, prCount(list)];
        }), [1, 2, 3, 4, 5, 6])),
      weeklySection(ctx, 'failed')));
}
