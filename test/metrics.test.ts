import { describe, expect, test } from 'vitest';
import type { Dataset, FindingRow, PrRow, RoundRow } from '../src/metrics/data';
import { byVersion, selectRounds } from '../src/metrics/data';
import { METRICS } from '../src/metrics/metrics';
import { compare, estimate } from '../src/metrics/stats';

const usage = { cost: 2, calls: 10, failedCalls: 1, totalTokens: 110, inputTokens: 100, outputTokens: 10, cacheReadTokens: 60, cacheWriteTokens: 0, durationMs: 1, unpricedCalls: 0 };
const round = (over: Partial<RoundRow> = {}): RoundRow => ({
  reviewId: 1, repo: 'o/r', pr: 1, round: 1, at: '2026-11-20T10:00:00.000Z', version: '7.7.5', outcome: 'READY', verdict: 'APPROVE', reviewState: 'APPROVED', trigger: null,
  draft: false, incomplete: false, forced: false, reviewClass: 'behavior', group: 'pair', held: 'no', diffLines: 1, files: 1, originsProven: true, queuedMs: 60_000,
  wallClockMs: 120_000, retries: 0, usage, perStage: null, perModel: null, cut: false, textWithheld: false, findings: [], ...over,
});
const finding = (over: Partial<FindingRow> = {}): FindingRow => ({
  list: 'posted', severity: 'warning', category: null, finders: [], place: 'thread', unpostedReason: null, origin: 'new', relisted: false, raisedIn: null, checkStatus: null,
  triggerScore: null, overallScore: null, threadId: null, ...over,
});
const pr = (number: number, over: Partial<PrRow> = {}): PrRow => ({
  repo: 'o/r', number, title: null, author: null, state: 'MERGED', draft: false, createdAt: '', mergedAt: '', closedAt: '', threads: [], fixes: null, ...over,
});
function value(id: string, rounds: RoundRow[], prs: PrRow[] = [pr(1), pr(2), pr(3)]) {
  const data: Dataset = { rounds, prs };
  const { parts, total } = METRICS.find(m => m.id === id)!.parts(selectRounds(rounds, {}), data);
  const e = estimate(parts, total);
  return { value: e.value, used: e.used, total: e.total };
}

describe('counting', () => {
  test('a round from before places were recorded is unknown, even with no findings', () => {
    expect(value('warnings', [round({ version: '7.4.0' }), round({ pr: 2, findings: [finding(), finding()] })])).toEqual({ value: 2, used: 1, total: 2 });
  });

  test('a finding under an earlier thread, kept in the record only, listed again or left out is not posted', () => {
    const findings = [finding(), finding({ place: 'body' }), finding({ place: 'earlier_thread' }), finding({ place: 'record' }), finding({ relisted: true }), finding({ list: 'unposted' })];
    expect(value('warnings', [round({ findings })]).value).toBe(2);
  });

  test('an unknown cost is left out, not zero', () => {
    expect(value('cost_round', [round(), round({ pr: 2, usage: { ...usage, cost: null } })])).toEqual({ value: 2, used: 1, total: 2 });
  });

  test('shares weigh rounds by their size', () => {
    expect(value('cache', [round(), round({ pr: 2, usage: { ...usage, inputTokens: 300, cacheReadTokens: 0 } })]).value).toBe(0.15);
  });

  test('late findings need a follow-up round that can prove origins', () => {
    const late = [finding({ origin: 'reviewed' })];
    const rounds = [round({ findings: late }), round({ round: 2, findings: late }), round({ round: 3, originsProven: false, findings: late })];
    expect(value('late', rounds)).toEqual({ value: 1, used: 1, total: 2 });
  });
});

describe('PRs', () => {
  test('a dismissed approval still counts, a held one does not, and a PR without one is left out', () => {
    const block = { outcome: 'ADDRESS_FIRST', verdict: 'REQUEST_CHANGES', reviewState: 'DISMISSED' } as const;
    const held = { reviewState: 'COMMENTED', held: 'warnings' } as const;
    const rounds = [
      round(block), round({ at: '2026-11-21T00:00:00.000Z', ...held }), round({ at: '2026-11-22T00:00:00.000Z', reviewState: 'DISMISSED' }),
      round({ pr: 2, ...block }), round({ pr: 2, at: '2026-11-21T00:00:00.000Z', ...held }),
    ];
    expect(value('rounds_to_approval', rounds)).toMatchObject({ value: 3, used: 1, total: 2 });
    expect(value('held', rounds)).toMatchObject({ value: 2 / 3 });
  });

  test('open PRs are left out', () => {
    expect(value('rounds_per_pr', [round(), round({ pr: 2 }), round({ pr: 2 })], [pr(1), pr(2, { state: 'OPEN' })])).toEqual({ value: 1, used: 1, total: 2 });
  });

  test('a PR reviewed by two versions counts for neither alone', () => {
    const rounds = [round(), round({ version: '7.8.0' }), round({ pr: 2 })];
    const parts = METRICS.find(m => m.id === 'rounds_per_pr')!.parts(selectRounds(rounds, { versions: ['7.7.5'] }), { rounds, prs: [pr(1), pr(2)] });
    expect(parts.parts).toEqual([{ pr: 'o/r#2', num: 1, den: 1 }]);
  });

  test('the fix rate is fixed over posted on merged PRs', () => {
    const fixes = [{ severity: 'warning' as const, finder: null, category: null, posted: 4, fixed: 3, dismissed: 1, untouched: 0 }, { severity: 'note' as const, finder: null, category: null, posted: 9, fixed: 0, dismissed: 0, untouched: 9 }];
    expect(value('fix_rate', [round(), round({ pr: 2 })], [pr(1, { fixes }), pr(2, { state: 'CLOSED', fixes })])).toEqual({ value: 0.75, used: 1, total: 1 });
  });
});

test('incomplete, trivial, draft and forced rounds are left out unless asked for', () => {
  const rounds = [round(), round({ incomplete: true }), round({ group: 'trivial' }), round({ draft: true }), round({ forced: true })];
  expect(selectRounds(rounds, {})).toHaveLength(1);
  expect(selectRounds(rounds, { incomplete: true, trivial: true, drafts: true, forced: true })).toHaveLength(5);
});

describe('ranges', () => {
  const parts = (n: number, v: (i: number) => number) => Array.from({ length: n }, (_, i) => ({ pr: String(i), num: v(i), den: 1 }));

  test('the range comes from PRs, so many rounds of one PR do not narrow it', () => {
    const wide = [...Array.from({ length: 50 }, () => ({ pr: 'a', num: 2, den: 1 })), ...Array.from({ length: 50 }, () => ({ pr: 'b', num: 0, den: 1 }))];
    expect(estimate(wide, 100)).toMatchObject({ value: 1, low: 0, high: 2, prs: 2, used: 100 });
  });

  test('is the same on every run', () => {
    expect(estimate(parts(30, i => i % 5), 30)).toEqual(estimate(parts(30, i => i % 5), 30));
  });

  test.each([
    ['a clear rise', parts(30, i => i % 2), parts(30, i => 3 + (i % 2)), 'higher'],
    ['a clear fall', parts(30, i => 3 + (i % 2)), parts(30, i => i % 2), 'lower'],
    ['no change', parts(30, i => i % 5), parts(30, i => (i + 1) % 5), 'too little data'],
    ['few PRs', parts(30, i => i % 2), parts(9, () => 9), 'too little data'],
    ['nothing after', parts(30, i => i % 2), [], 'too little data'],
  ])('%s', (_, a, b, conclusion) => {
    expect(compare(a, a.length, b, b.length).conclusion).toBe(conclusion);
  });
});

test('versions compare by number', () => {
  expect(['7.10.0', '7.7.5', '7.8.0'].sort(byVersion)).toEqual(['7.7.5', '7.8.0', '7.10.0']);
});
