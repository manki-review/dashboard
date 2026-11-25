import type { Severity } from '../record/parse';
import { byVersion, prKey } from './data';
import type { Dataset, FindingRow, PrRow, RoundRow } from './data';
import type { Part } from './stats';

export interface Metric {
  id: string;
  label: string;
  unit: 'count' | 'share' | 'usd' | 'minutes';
  better: 'lower' | 'higher' | 'neither';
  /** What the metric counts over, for the sample size. */
  over: 'rounds' | 'PRs' | 'findings';
  /** What it decides, shown as the chart's one line. */
  decides: string;
  /** The parts that had the needed field, and how many items there were. */
  parts: (rounds: RoundRow[], data: Dataset) => { parts: Part[]; total: number };
}

/** The release from which every record says where it put each finding. An earlier round with findings is unknown, and one without must not count as zero. */
const PLACES_FROM = '7.5.0';

export const knowsPlaces = (r: RoundRow): boolean => r.version !== null && byVersion(r.version, PLACES_FROM) >= 0;

/** Whether the round itself posted the finding: as a thread or in its body, and not listed again from an earlier round. */
export const isPosted = (f: FindingRow): boolean => f.list === 'posted' && (f.place === 'thread' || f.place === 'body') && !f.relisted;

/** One part per round for which `value` is known. */
function perRound(value: (r: RoundRow) => number | null) {
  return (rounds: RoundRow[]): { parts: Part[]; total: number } => ({
    parts: rounds.flatMap(r => {
      const v = value(r);
      return v === null ? [] : [{ pr: prKey(r), num: v, den: 1 }];
    }),
    total: rounds.length,
  });
}

/** A share over all rounds: the sum of `num` over the sum of `den`, so a round with more calls or tokens weighs more. */
function overRounds(num: (r: RoundRow) => number | null, den: (r: RoundRow) => number | null) {
  return (rounds: RoundRow[]): { parts: Part[]; total: number } => ({
    parts: rounds.flatMap(r => {
      const [n, d] = [num(r), den(r)];
      return n === null || !d ? [] : [{ pr: prKey(r), num: n, den: d }];
    }),
    total: rounds.length,
  });
}

/**
 * The finished PRs among `rounds`, each with all its rounds in the dataset. A PR with rounds of several versions is left
 * out when the view holds only some of its rounds, so no PR counts for a release that reviewed half of it.
 */
export function finishedPrs(rounds: RoundRow[], data: Dataset): { pr: PrRow; rounds: RoundRow[] }[] {
  const group = (list: RoundRow[]) => Map.groupBy(list, prKey);
  const [seen, all] = [group(rounds), group(data.rounds.filter(r => !r.incomplete))];
  const prs = new Map(data.prs.map(p => [prKey({ repo: p.repo, pr: p.number }), p]));
  return [...seen].flatMap(([key, mine]) => {
    const pr = prs.get(key);
    const whole = all.get(key) ?? [];
    const versions = new Set(whole.map(r => r.version));
    if (!pr || pr.state === 'OPEN' || (mine.length < whole.length && versions.size > 1)) return [];
    return [{ pr, rounds: whole.toSorted((a, b) => a.at.localeCompare(b.at)) }];
  });
}

function perPr(value: (rounds: RoundRow[], pr: PrRow) => number | null) {
  return (rounds: RoundRow[], data: Dataset): { parts: Part[]; total: number } => ({
    parts: finishedPrs(rounds, data).flatMap(({ pr, rounds: own }) => {
      const v = value(own, pr);
      return v === null ? [] : [{ pr: prKey({ repo: pr.repo, pr: pr.number }), num: v, den: 1 }];
    }),
    total: new Set(rounds.map(prKey)).size,
  });
}

const posted = (severities: Severity[]) => perRound(r =>
  knowsPlaces(r) ? r.findings.filter(f => isPosted(f) && f.severity !== null && severities.includes(f.severity)).length : null);

/** The share of posted findings that got fixed, over merged PRs with a fix-rate line. */
function fixRate(severities: Severity[]) {
  return (rounds: RoundRow[], data: Dataset): { parts: Part[]; total: number } => {
    const merged = finishedPrs(rounds, data).filter(p => p.pr.state === 'MERGED');
    return {
      parts: merged.flatMap(({ pr }) => {
        const counts = pr.fixes?.filter(c => c.severity !== null && severities.includes(c.severity)) ?? [];
        const den = counts.reduce((s, c) => s + c.posted, 0);
        return den === 0 ? [] : [{ pr: prKey({ repo: pr.repo, pr: pr.number }), num: counts.reduce((s, c) => s + c.fixed, 0), den }];
      }),
      total: merged.length,
    };
  };
}

const divided = (num: number | null, den: number | null): number | null => num === null || !den ? null : num / den;

export const METRICS: Metric[] = [
  { id: 'rounds_per_pr', label: 'Rounds per PR', unit: 'count', better: 'lower', over: 'PRs', decides: 'Whether a release causes review loops. Finished PRs only.',
    parts: perPr(rs => rs.length) },
  { id: 'one_round', label: 'Done in one round', unit: 'share', better: 'higher', over: 'PRs', decides: 'Whether the first review is enough. Finished PRs only.',
    parts: perPr(rs => rs.length === 1 ? 1 : 0) },
  { id: 'rounds_to_approval', label: 'Rounds to first approval', unit: 'count', better: 'lower', over: 'PRs',
    decides: 'How long authors wait. By the verdict in the record, so a dismissed approval still counts. PRs never approved are left out.',
    parts: perPr(rs => {
      const i = rs.findIndex(r => r.outcome === 'READY');
      return i < 0 ? null : i + 1;
    }) },
  { id: 'blockers', label: 'Posted blockers per round', unit: 'count', better: 'neither', over: 'rounds', decides: 'How often a review blocks. Rounds from 7.5.0 on.', parts: posted(['blocker']) },
  { id: 'warnings', label: 'Posted warnings per round', unit: 'count', better: 'lower', over: 'rounds', decides: 'Whether a release is noisier. Rounds from 7.5.0 on.', parts: posted(['warning']) },
  { id: 'notes', label: 'Posted notes per round', unit: 'count', better: 'lower', over: 'rounds', decides: 'How much there is to read. Rounds from 7.5.0 on.', parts: posted(['note']) },
  { id: 'fix_rate', label: 'Blockers and warnings fixed', unit: 'share', better: 'higher', over: 'PRs', decides: 'Whether what Manki posts is worth fixing. Merged PRs only.', parts: fixRate(['blocker', 'warning']) },
  { id: 'late', label: 'Late blockers and warnings per follow-up round', unit: 'count', better: 'lower', over: 'rounds',
    decides: 'Whether an earlier round missed them. Rounds after the first whose record can say which code was already reviewed.',
    parts: (rounds) => {
      const follow = rounds.filter(r => (r.round ?? 1) > 1);
      return {
        parts: follow.filter(r => knowsPlaces(r) && r.originsProven).map(r => ({
          pr: prKey(r), den: 1, num: r.findings.filter(f => isPosted(f) && f.origin === 'reviewed' && (f.severity === 'blocker' || f.severity === 'warning')).length,
        })),
        total: follow.length,
      };
    } },
  { id: 'cost_round', label: 'Cost per round', unit: 'usd', better: 'lower', over: 'rounds', decides: 'What a review costs, at public prices.', parts: perRound(r => r.usage.cost) },
  { id: 'cost_pr', label: 'Cost per PR', unit: 'usd', better: 'lower', over: 'PRs', decides: 'What a change costs to review. PRs with a cost for every round.',
    parts: perPr(rs => rs.some(r => r.usage.cost === null) ? null : rs.reduce((s, r) => s + r.usage.cost!, 0)) },
  { id: 'minutes', label: 'Minutes per round', unit: 'minutes', better: 'lower', over: 'rounds', decides: 'How long an author waits for a review.', parts: perRound(r => divided(r.wallClockMs, 60_000)) },
  { id: 'queue', label: 'Minutes before a round starts', unit: 'minutes', better: 'lower', over: 'rounds', decides: 'Whether the runner is the bottleneck.', parts: perRound(r => divided(r.queuedMs, 60_000)) },
  { id: 'cache', label: 'Input read from cache', unit: 'share', better: 'higher', over: 'rounds', decides: 'Whether prompts are cached well. Input includes the cache.',
    parts: overRounds(r => r.usage.cacheReadTokens, r => r.usage.inputTokens) },
  { id: 'failed', label: 'Failed model calls', unit: 'share', better: 'lower', over: 'rounds', decides: 'Whether a provider is unreliable.',
    parts: overRounds(r => r.usage.failedCalls, r => r.usage.calls) },
  { id: 'ready', label: 'Rounds that ended ready', unit: 'share', better: 'neither', over: 'rounds', decides: 'How often a review finds nothing to block.', parts: perRound(r => r.outcome === null ? null : r.outcome === 'READY' ? 1 : 0) },
  { id: 'held', label: 'Approvals held', unit: 'share', better: 'lower', over: 'rounds', decides: 'How often a ready round still could not approve.',
    parts: (rounds) => perRound(r => r.held === null ? null : r.held === 'no' ? 0 : 1)(rounds.filter(r => r.outcome === 'READY')) },
];
