import type { Severity } from '../record/parse';
import type { Thread } from '../threads';
import { approved, prKey } from './data';
import type { Dataset, FixCount, PrRow, RoundRow } from './data';
import { finishedPrs, isPosted, knowsPlaces } from './metrics';
import { estimate, MIN_PRS } from './stats';
import type { Estimate, Part } from './stats';
import type { Metric } from './metrics';

const sum = <T>(items: T[], value: (item: T) => number) => items.reduce((s, i) => s + value(i), 0);

export interface FixRow { name: string; estimate: Estimate; posted: number; fixed: number; dismissed: number; untouched: number; standsOut: boolean }

/**
 * The share of posted findings that got fixed, per severity, finder or category, over the merged PRs among `rounds`.
 * By finder and category it counts blockers and warnings only, since notes are rarely meant to be fixed. A finder stands
 * out when even the top of its 95% range is below the share over all finders, on enough PRs.
 */
export function fixRateBy(rounds: RoundRow[], data: Dataset, by: 'severity' | 'finder' | 'category'): { all: Estimate; rows: FixRow[] } {
  const merged = finishedPrs(rounds, data).filter(p => p.pr.state === 'MERGED' && p.pr.fixes);
  const counted = (c: FixCount) => by === 'severity' || c.severity === 'blocker' || c.severity === 'warning';
  const counts = merged.flatMap(({ pr }) => pr.fixes!.filter(c => counted(c) && c.posted > 0).map(c => ({ key: prKey({ repo: pr.repo, pr: pr.number }), c })));
  const parts = (list: typeof counts): Part[] => list.map(({ key, c }) => ({ pr: key, num: c.fixed, den: c.posted }));
  const all = estimate(parts(counts), merged.length);
  const rows = [...Map.groupBy(counts, ({ c }) => c[by] ?? 'not recorded')].map(([name, list]) => {
    const e = estimate(parts(list), merged.length);
    return {
      name, estimate: e, posted: sum(list, x => x.c.posted), fixed: sum(list, x => x.c.fixed), dismissed: sum(list, x => x.c.dismissed),
      untouched: sum(list, x => x.c.untouched), standsOut: by === 'finder' && all.value !== null && e.high !== null && e.high < all.value && e.prs >= MIN_PRS,
    };
  });
  return { all, rows: rows.sort((a, b) => b.posted - a.posted) };
}

/** The findings the filters left out, per reason, newest records only since older ones do not list them. */
export function leftOut(rounds: RoundRow[]): { reason: string; severity: Severity | null; findings: number; rounds: number }[] {
  const items = rounds.flatMap(r => r.findings.filter(f => f.list === 'unposted').map(f => ({ r, f })));
  const groups = Map.groupBy(items, ({ f }) => `${f.unpostedReason ?? 'not recorded'}|${f.severity ?? ''}`);
  return [...groups].map(([key, list]) => {
    const [reason, severity] = key.split('|') as [string, string];
    return { reason, severity: (severity || null) as Severity | null, findings: list.length, rounds: new Set(list.map(x => x.r.reviewId)).size };
  }).sort((a, b) => b.findings - a.findings);
}

/** How many warnings had each trigger score (0 to 10), posted and left out, from the rounds that rated them. */
export function triggerScores(rounds: RoundRow[]): { score: number; posted: number; leftOut: number }[] {
  const rated = rounds.flatMap(r => r.findings.filter(f => f.triggerScore !== null && !f.relisted));
  return Array.from({ length: 11 }, (_, score) => ({
    score,
    posted: rated.filter(f => f.triggerScore === score && isPosted(f)).length,
    leftOut: rated.filter(f => f.triggerScore === score && f.list === 'unposted').length,
  }));
}

/** How many finished PRs took each number of rounds, the last bucket holding `cap` and more. */
export function roundCounts(rounds: RoundRow[], data: Dataset, cap = 6): { rounds: number; prs: number }[] {
  const counts = finishedPrs(rounds, data).map(p => Math.min(p.rounds.length, cap));
  return Array.from({ length: cap }, (_, i) => ({ rounds: i + 1, prs: counts.filter(c => c === i + 1).length }));
}

/** What one round added. Null counts come from a record that cannot say where its findings sit. */
export interface RoundAdded { round: RoundRow; fresh: number | null; late: number | null; repeats: number | null; heldBack: number }

export function added(round: RoundRow): RoundAdded {
  const posted = round.findings.filter(isPosted);
  const known = knowsPlaces(round);
  const count = (keep: (f: RoundRow['findings'][number]) => boolean) => known ? posted.filter(keep).length : null;
  return {
    round,
    fresh: count(f => f.origin === 'new' || (f.origin === null && round.originsProven === false && (round.round ?? 1) === 1)),
    late: round.originsProven ? count(f => f.origin === 'reviewed') : null,
    repeats: known ? round.findings.filter(f => f.relisted || (isPosted(f) && f.origin === 'earlier')).length : null,
    heldBack: round.findings.filter(f => f.list === 'unposted' && (f.unpostedReason === 'reviewed_code' || f.unpostedReason === 'listed_earlier')).length,
  };
}

/** The PRs among `rounds` with the most rounds, each with what every round added. */
export function longestLoops(rounds: RoundRow[], data: Dataset, n = 10): { pr: PrRow; rounds: RoundAdded[] }[] {
  return finishedPrs(rounds, data).concat(openPrs(rounds, data)).sort((a, b) => b.rounds.length - a.rounds.length || b.pr.number - a.pr.number)
    .slice(0, n).map(({ pr, rounds: own }) => ({ pr, rounds: own.map(added) }));
}

/** The open PRs among `rounds`, which `finishedPrs` leaves out, each with its rounds so far. */
function openPrs(rounds: RoundRow[], data: Dataset): { pr: PrRow; rounds: RoundRow[] }[] {
  const prs = new Map(data.prs.map(p => [prKey({ repo: p.repo, pr: p.number }), p]));
  return [...Map.groupBy(rounds, prKey)].flatMap(([key, own]) => {
    const pr = prs.get(key);
    return pr?.state === 'OPEN' ? [{ pr, rounds: own.toSorted((a, b) => a.at.localeCompare(b.at)) }] : [];
  });
}

export interface CostRow { name: string; cost: number; perRound: number; calls: number; failed: number; input: number; cacheRead: number; share: number }

/** Cost and calls per stage or per model, over the rounds whose record lists them. */
export function costBy(rounds: RoundRow[], by: 'perStage' | 'perModel'): { rounds: number; prs: number; rows: CostRow[] } {
  const listed = rounds.filter(r => r[by] !== null);
  const parts = listed.flatMap(r => Object.entries(r[by]!).map(([name, u]) => ({ name, u })));
  const total = sum(parts, p => p.u.cost ?? 0);
  const rows = [...Map.groupBy(parts, p => p.name)].map(([name, list]) => {
    const cost = sum(list, p => p.u.cost ?? 0);
    return {
      name, cost, perRound: listed.length ? cost / listed.length : 0, calls: sum(list, p => p.u.calls ?? 0), failed: sum(list, p => p.u.failedCalls ?? 0),
      input: sum(list, p => p.u.inputTokens ?? 0), cacheRead: sum(list, p => p.u.cacheReadTokens ?? 0), share: total ? cost / total : 0,
    };
  });
  return { rounds: listed.length, prs: new Set(listed.map(prKey)).size, rows: rows.sort((a, b) => b.cost - a.cost) };
}

/** The 50th and 90th percentile of the known values, with how many there were. */
export function percentiles(values: (number | null)[]): { p50: number | null; p90: number | null; n: number } {
  const known = values.filter((v): v is number => v !== null).sort((a, b) => a - b);
  const at = (q: number) => known.length ? known[Math.min(known.length - 1, Math.floor(q * known.length))]! : null;
  return { p50: at(0.5), p90: at(0.9), n: known.length };
}

export type PrEnding = 'approved' | 'held' | 'incomplete' | 'not approved';

/** How each finished PR's last round ended: approved, ready but held, incomplete, or not approved. */
export function prEndings(rounds: RoundRow[], data: Dataset): Record<PrEnding, number> {
  const all = Map.groupBy(data.rounds, prKey);
  const endings: Record<PrEnding, number> = { approved: 0, held: 0, incomplete: 0, 'not approved': 0 };
  for (const { pr } of finishedPrs(rounds, data)) {
    const last = all.get(prKey({ repo: pr.repo, pr: pr.number }))!.toSorted((a, b) => a.at.localeCompare(b.at)).at(-1)!;
    endings[last.incomplete ? 'incomplete' : approved(last) ? 'approved' : last.outcome === 'READY' ? 'held' : 'not approved']++;
  }
  return endings;
}

/** Approvals and change requests GitHub now shows as dismissed, out of those given. */
export function dismissed(rounds: RoundRow[]): { verdict: string; rounds: number; of: number }[] {
  return [
    { verdict: 'APPROVE', given: rounds.filter(approved) },
    { verdict: 'REQUEST_CHANGES', given: rounds.filter(r => r.verdict === 'REQUEST_CHANGES') },
  ].map(({ verdict, given }) => ({ verdict, rounds: given.filter(r => r.reviewState === 'DISMISSED').length, of: given.length }));
}

export type ThreadEnding = 'fixed' | 'agreed' | 'withdrawn' | 'resolved without a reply' | 'outdated' | 'open';

const threadEnding = (t: Thread): ThreadEnding =>
  t.decision === 'Fixed' ? 'fixed' : t.decision === 'Agreed' ? 'agreed' : t.decision === 'Withdrawn' ? 'withdrawn'
    : t.resolved ? 'resolved without a reply' : t.outdated ? 'outdated' : 'open';

/** The threads Manki opened on the PRs among `rounds`, per severity and how they ended. */
export function threadEndings(rounds: RoundRow[], data: Dataset): { severity: string; ending: ThreadEnding; threads: number }[] {
  const keys = new Set(rounds.map(prKey));
  const threads = data.prs.filter(p => keys.has(prKey({ repo: p.repo, pr: p.number }))).flatMap(p => p.threads);
  return [...Map.groupBy(threads, t => `${t.severity ?? 'unknown'}|${threadEnding(t)}`)].map(([key, list]) => {
    const [severity, ending] = key.split('|') as [string, ThreadEnding];
    return { severity, ending, threads: list.length };
  });
}

/** The Monday that starts the week of an ISO time. */
const weekStart = (at: string) => {
  const d = new Date(`${at.slice(0, 10)}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7));
  return d.toISOString().slice(0, 10);
};

/**
 * A metric per week, each with its range and sample size. A metric over rounds groups rounds by their own week, and a
 * metric over PRs groups each PR's rounds by the week of its first round, so a PR counts once.
 */
export function weekly(rounds: RoundRow[], data: Dataset, metric: Pick<Metric, 'over' | 'parts'>): { week: string; estimate: Estimate }[] {
  const first = new Map<string, string>();
  for (const r of rounds) if (!first.has(prKey(r)) || r.at < first.get(prKey(r))!) first.set(prKey(r), r.at);
  const week = (r: RoundRow) => weekStart(metric.over === 'PRs' ? first.get(prKey(r))! : r.at);
  return [...Map.groupBy(rounds, week)].sort(([a], [b]) => a.localeCompare(b)).map(([week, list]) => {
    const p = metric.parts(list, data);
    return { week, estimate: estimate(p.parts, p.total) };
  });
}
