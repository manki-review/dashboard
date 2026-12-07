import { fixRateBy, leftOut, triggerScores } from '../../metrics/breakdowns';
import { MIN_PRS } from '../../metrics/stats';
import { UNPOSTED_REASONS } from '../../vendor/labels';
import { readable, table, weeklySection } from '../blocks';
import { hbar, histogram } from '../charts';
import { leftOutNote, rounds, section, shortName } from '../common';
import type { Ctx } from '../common';
import { h } from '../dom';
import { filters } from '../filters';
import { plural, value } from '../format';

const pct = (v: number | null) => value('share', v);

function fixTable(ctx: Ctx, by: 'severity' | 'finder' | 'category'): HTMLElement {
  const { all, rows } = fixRateBy(rounds(ctx), ctx.data, by);
  if (rows.length === 0) return h('div', { class: 'empty' }, 'No merged PR in this view has a fix-rate line yet.');
  return h('div', {},
    h('p', { class: 'caption' }, `Over all rows: ${pct(all.value)} fixed, on ${plural(all.prs, 'merged PR')}. The upright line on each bar marks that share.`),
    table([by === 'severity' ? 'Severity' : by === 'finder' ? 'Finder' : 'Category', 'Fixed', '', 'Range', 'Posted', 'Fixed', 'Dismissed', 'Untouched', 'PRs'],
      rows.map(r => [
        h('span', {}, r.name, r.standsOut ? h('span', { class: 'flag' }, ' Few fixed') : null),
        pct(r.estimate.value), hbar(r.estimate.value, { bad: r.standsOut, mark: all.value }),
        r.estimate.low === null ? 'no range' : `${pct(r.estimate.low)} to ${pct(r.estimate.high)}`,
        r.posted, r.fixed, r.dismissed, r.untouched, r.estimate.prs,
      ]), [1, 4, 5, 6, 7, 8]));
}

export function renderNoise(ctx: Ctx): Node {
  const list = rounds(ctx);
  const reasons = leftOut(list);
  const scores = triggerScores(list);
  const rated = scores.reduce((n, s) => n + s.posted + s.leftOut, 0);
  const label = (reason: string) => (UNPOSTED_REASONS as Record<string, string>)[reason] ?? (reason === 'not recorded' ? 'no reason in the record' : reason.replaceAll('_', ' '));
  return h('div', {},
    filters(ctx, 'Noise', `What Manki posts and whether it gets fixed, on ${readable(ctx).map(shortName).join(', ')}.`),
    h('div', { class: 'wrap' },
      weeklySection(ctx, 'warnings'),
      weeklySection(ctx, 'notes'),
      section('Fixed by severity', `The share of posted findings that got fixed, from the fix-rate lines of merged PRs in review memory. Open and closed PRs have no line yet. ${leftOutNote(ctx.view.filter)}`, fixTable(ctx, 'severity')),
      section('Fixed by finder', `Blockers and warnings only. A finder is marked "Few fixed" when even the top of its 95% range is below the share over all finders, on ${MIN_PRS} or more PRs. A finding several finders reported counts for each.`, fixTable(ctx, 'finder')),
      section('Fixed by category', 'Blockers and warnings only, by the category the finder gave.', fixTable(ctx, 'category')),
      section('Left out by the filters', `Findings the judge kept that a round did not post, by reason, from the records that list them. Rounds before 7.5.0 list none. ${leftOutNote(ctx.view.filter)}`,
        reasons.length === 0 ? h('div', { class: 'empty' }, 'No round in this view lists a left-out finding.')
          : table(['Reason', 'Severity', 'Findings', 'Rounds'], reasons.map(r => [label(r.reason), r.severity ?? 'unknown', r.findings, r.rounds]), [2, 3])),
      section('Trigger scores of warnings', `How easily each warning's trigger happens, rated 0 to 10 from 7.8.0 on, for ${plural(rated, 'rated warning')}. A warning rated below the repository's cut-off is left out as a rare trigger. Repeats of an earlier round are not counted.`,
        rated === 0 ? h('div', { class: 'empty' }, 'No warning in this view has a trigger score.') : histogram(scores.map(s => ({ label: String(s.score), a: s.posted, b: s.leftOut })), ['posted', 'left out']))));
}
