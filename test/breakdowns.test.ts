import { describe, expect, test } from 'vitest';
import { added, costBy, dismissed, fixRateBy, leftOut, longestLoops, percentiles, prEndings, roundCounts, threadEndings, triggerScores, weekly } from '../src/metrics/breakdowns';
import type { Dataset, FindingRow, FixCount, PrRow, RoundRow } from '../src/metrics/data';
import { byFinder } from '../src/metrics/data';
import { METRICS } from '../src/metrics/metrics';

const usage = { cost: 2, calls: 10, failedCalls: 1, totalTokens: 110, inputTokens: 100, outputTokens: 10, cacheReadTokens: 60, cacheWriteTokens: 0, durationMs: 1, unpricedCalls: 0 };
const round = (over: Partial<RoundRow> = {}): RoundRow => ({
  reviewId: 1, repo: 'o/r', pr: 1, round: 1, at: '2026-11-20T10:00:00.000Z', version: '7.7.5', outcome: 'READY', verdict: 'APPROVE', reviewState: 'APPROVED', trigger: null,
  draft: false, incomplete: false, forced: false, reviewClass: 'behavior', group: 'pair', held: 'no', diffLines: 1, files: 1, originsProven: true, queuedMs: 60_000,
  wallClockMs: 120_000, retries: 0, usage, perStage: null, perModel: null, cut: false, textWithheld: false, findings: [], ...over,
});
const finding = (over: Partial<FindingRow> = {}): FindingRow => ({
  list: 'posted', severity: 'warning', category: null, finders: ['GPT 6'], place: 'thread', unpostedReason: null, origin: 'new', relisted: false, raisedIn: null,
  checkStatus: null, triggerScore: null, overallScore: null, threadId: null, ...over,
});
const pr = (number: number, over: Partial<PrRow> = {}): PrRow => ({
  repo: 'o/r', number, title: null, author: null, state: 'MERGED', draft: false, createdAt: '', mergedAt: '', closedAt: '', threads: [], fixes: null, ...over,
});
const fix = (over: Partial<FixCount>): FixCount => ({ severity: 'warning', finder: 'GPT 6', category: 'correctness', posted: 1, fixed: 1, dismissed: 0, untouched: 0, ...over });

describe('noise', () => {
  test('fix rates by finder count blockers and warnings, and a finder whose fixes stay below the rest stands out', () => {
    const prs = Array.from({ length: 24 }, (_, i) => pr(i + 1, { fixes: [
      fix({ finder: 'Claude Opus', fixed: 1 }),
      fix({ finder: 'GPT 6', posted: 2, fixed: 0, untouched: 2 }),
      fix({ severity: 'note', finder: 'GPT 6', posted: 5, fixed: 0 }),
    ] }));
    const rounds = prs.map(p => round({ pr: p.number, reviewId: p.number }));
    const { all, rows } = fixRateBy(rounds, { rounds, prs }, 'finder');
    expect(all.value).toBeCloseTo(1 / 3);
    expect(rows.map(r => [r.name, r.posted, r.fixed, r.standsOut])).toEqual([['GPT 6', 48, 0, true], ['Claude Opus', 24, 24, false]]);
    const bySeverity = fixRateBy(rounds, { rounds, prs }, 'severity').rows;
    expect(bySeverity.map(r => [r.name, r.posted])).toEqual([['note', 120], ['warning', 72]]);
  });

  test('open PRs and PRs without a fix-rate line are left out of fix rates', () => {
    const prs = [pr(1, { fixes: [fix({})] }), pr(2, { state: 'OPEN', fixes: [fix({ fixed: 0 })] }), pr(3)];
    const rounds = prs.map(p => round({ pr: p.number }));
    expect(fixRateBy(rounds, { rounds, prs }, 'severity').all).toMatchObject({ value: 1, prs: 1, total: 1 });
  });

  test('left-out findings are counted per reason and severity, and trigger scores per score', () => {
    const rounds = [
      round({ findings: [finding({ list: 'unposted', unpostedReason: 'rare_trigger', triggerScore: 2 }), finding({ triggerScore: 7 }), finding({ list: 'unposted', severity: 'note', unpostedReason: null })] }),
      round({ reviewId: 2, findings: [finding({ list: 'unposted', unpostedReason: 'rare_trigger', triggerScore: 2 })] }),
    ];
    expect(leftOut(rounds)).toEqual([
      { reason: 'rare_trigger', severity: 'warning', findings: 2, rounds: 2 },
      { reason: 'not recorded', severity: 'note', findings: 1, rounds: 1 },
    ]);
    const scores = triggerScores(rounds);
    expect(scores[2]).toEqual({ score: 2, posted: 0, leftOut: 2 });
    expect(scores[7]).toEqual({ score: 7, posted: 1, leftOut: 0 });
  });

  test('a finder filter keeps only that finder\'s findings and fix counts', () => {
    const data: Dataset = { rounds: [round({ findings: [finding(), finding({ finders: ['Claude Opus'] })] })], prs: [pr(1, { fixes: [fix({}), fix({ finder: 'Claude Opus' })] })] };
    const only = byFinder(data, 'Claude Opus');
    expect(only.rounds[0]!.findings).toHaveLength(1);
    expect(only.prs[0]!.fixes).toEqual([fix({ finder: 'Claude Opus' })]);
    expect(byFinder(data, undefined)).toBe(data);
  });
});

describe('loops', () => {
  const rounds = [
    round({ reviewId: 1, findings: [finding(), finding()] }),
    round({ reviewId: 2, round: 2, at: '2026-11-21T00:00:00.000Z', findings: [finding({ origin: 'reviewed' }), finding({ relisted: true }), finding({ list: 'unposted', unpostedReason: 'reviewed_code' })] }),
    round({ reviewId: 3, pr: 2 }),
    round({ reviewId: 4, pr: 3, version: '7.4.0', findings: [finding()] }),
  ];
  const data: Dataset = { rounds, prs: [pr(1), pr(2), pr(3, { state: 'OPEN' })] };

  test('counts PRs by their number of rounds, finished PRs only', () => {
    expect(roundCounts(rounds, data, 3)).toEqual([{ rounds: 1, prs: 1 }, { rounds: 2, prs: 1 }, { rounds: 3, prs: 0 }]);
  });

  test('says what each round added, and unknown where the record cannot tell', () => {
    const [first, second] = longestLoops(rounds, data, 1)[0]!.rounds;
    expect([first!.fresh, first!.late, first!.repeats]).toEqual([2, 0, 0]);
    expect([second!.fresh, second!.late, second!.repeats, second!.heldBack]).toEqual([0, 1, 1, 1]);
    expect(added(rounds[3]!)).toMatchObject({ fresh: null, repeats: null });
  });

  test('the longest loops include open PRs', () => {
    expect(longestLoops(rounds, data, 3).map(l => l.pr.number)).toEqual([1, 3, 2]);
  });
});

describe('cost and speed', () => {
  test('cost per stage over the rounds that list stages', () => {
    const part = (cost: number) => ({ ...usage, cost, calls: 2, failedCalls: 1 });
    const rounds = [round({ perStage: { judge: part(3), reviewer: part(1) } }), round({ reviewId: 2, perStage: { judge: part(1) } }), round({ reviewId: 3 })];
    const { rounds: n, rows } = costBy(rounds, 'perStage');
    expect(n).toBe(2);
    expect(rows.map(r => [r.name, r.cost, r.perRound, r.calls, r.failed, r.share])).toEqual([['judge', 4, 2, 4, 2, 0.8], ['reviewer', 1, 0.5, 2, 1, 0.2]]);
  });

  test('percentiles leave unknown values out', () => {
    expect(percentiles([4, null, 1, 3, 2, null])).toEqual({ p50: 3, p90: 4, n: 4 });
    expect(percentiles([null])).toEqual({ p50: null, p90: null, n: 0 });
  });

  test('a metric over PRs counts each PR in the week of its first round', () => {
    const rounds = [round(), round({ reviewId: 2, at: '2026-11-24T00:00:00.000Z' })];
    const perPr = METRICS.find(m => m.id === 'rounds_per_pr')!;
    expect(weekly(rounds, { rounds, prs: [pr(1)] }, perPr).map(w => [w.week, w.estimate.value])).toEqual([['2026-11-16', 2]]);
  });

  test('a metric per week', () => {
    const rounds = [round(), round({ reviewId: 2, pr: 2, at: '2026-11-24T00:00:00.000Z', usage: { ...usage, cost: 4 } })];
    const cost = METRICS.find(m => m.id === 'cost_round')!;
    expect(weekly(rounds, { rounds, prs: [] }, cost).map(w => [w.week, w.estimate.value])).toEqual([['2026-11-16', 2], ['2026-11-23', 4]]);
  });
});

describe('outcome quality', () => {
  test('a PR ends by its last round, which may be incomplete', () => {
    const rounds = [
      round({ pr: 1 }),
      round({ pr: 2, reviewState: 'COMMENTED', held: 'conflict' }),
      round({ pr: 3, outcome: 'ADDRESS_FIRST', verdict: 'REQUEST_CHANGES' }),
      round({ pr: 4 }), round({ pr: 4, at: '2026-11-21T00:00:00.000Z', incomplete: true, outcome: 'INCOMPLETE' }),
    ];
    const data: Dataset = { rounds, prs: [1, 2, 3, 4].map(n => pr(n)) };
    expect(prEndings(rounds, data)).toEqual({ approved: 1, held: 1, incomplete: 1, 'not approved': 1 });
  });

  test('dismissed verdicts and thread endings', () => {
    const rounds = [
      round({ reviewState: 'DISMISSED' }), round({ pr: 2 }), round({ pr: 4, reviewState: 'COMMENTED', held: 'warnings' }),
      round({ pr: 3, verdict: 'REQUEST_CHANGES', reviewState: 'CHANGES_REQUESTED' }),
    ];
    expect(dismissed(rounds)).toEqual([{ verdict: 'APPROVE', rounds: 1, of: 2 }, { verdict: 'REQUEST_CHANGES', rounds: 0, of: 1 }]);
    const threads = [
      { severity: 'warning' as const, resolved: true, outdated: false, decision: 'Fixed' as const },
      { severity: 'warning' as const, resolved: true, outdated: false, decision: null },
      { severity: 'blocker' as const, resolved: false, outdated: true, decision: null },
    ];
    const endings = threadEndings(rounds, { rounds, prs: [pr(1, { threads }), pr(9, { threads })] });
    expect(endings).toEqual([
      { severity: 'warning', ending: 'fixed', threads: 1 },
      { severity: 'warning', ending: 'resolved without a reply', threads: 1 },
      { severity: 'blocker', ending: 'outdated', threads: 1 },
    ]);
  });
});
