import type { Dataset, FindingRow, FixCount, PrRow, RoundRow } from './metrics/data';
import { finderGroup } from './record/finder';
import { SEVERITIES } from './record/parse';
import { list, num, obj, oneOf, str } from './record/read';

function fixCounts(line: string | null): FixCount[] | null {
  if (!line) return null;
  return list(obj(JSON.parse(line)).counts).map(value => {
    const c = obj(value);
    const name = str(c.specialist);
    return {
      severity: oneOf(c.severity, SEVERITIES), finder: name && finderGroup(name), category: str(c.category, 40),
      posted: num(c.posted) ?? 0, fixed: num(c.fixed) ?? 0, dismissed: num(c.dismissed) ?? 0, untouched: num(c.untouched) ?? 0,
    };
  });
}

/** Reads everything the metrics use. For the command line and tests, not for a visitor's request. */
export async function loadDataset(db: D1Database): Promise<Dataset> {
  const [rounds, findings, prs] = await db.batch<Record<string, string | number | null>>([
    db.prepare('SELECT review_id, facts FROM round ORDER BY at'),
    db.prepare('SELECT review_id, facts FROM finding ORDER BY review_id, idx'),
    db.prepare('SELECT pr.*, fix_rate.line FROM pr LEFT JOIN fix_rate ON fix_rate.repo = pr.repo AND fix_rate.pr = pr.number'),
  ]);
  const byRound = Map.groupBy(findings!.results, f => f.review_id);
  return {
    rounds: rounds!.results.map(r => ({
      ...JSON.parse(r.facts as string) as RoundRow, reviewId: r.review_id as number,
      findings: (byRound.get(r.review_id!) ?? []).map(f => JSON.parse(f.facts as string) as FindingRow),
    })),
    prs: prs!.results.map(p => ({
      repo: p.repo, number: p.number, title: p.title, author: p.author, state: p.state, draft: p.draft === 1, createdAt: p.created_at,
      mergedAt: p.merged_at, closedAt: p.closed_at, threads: JSON.parse(p.threads as string ?? '[]'), fixes: fixCounts(p.line as string | null),
    }) as PrRow),
  };
}
