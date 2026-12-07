import type { Finding, Round, Severity } from '../record/parse';
import type { Thread } from '../threads';

export type FindingRow = Omit<Finding, 'title' | 'file' | 'line'>;
export type RoundRow = Omit<Round, 'findings'> & { findings: FindingRow[] };

export interface FixCount { severity: Severity | null; finder: string | null; category: string | null; posted: number; fixed: number; dismissed: number; untouched: number }

export interface PrRow {
  repo: string;
  number: number;
  title: string | null;
  author: string | null;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  draft: boolean;
  createdAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  threads: Thread[];
  fixes: FixCount[] | null;
}

export interface Dataset { rounds: RoundRow[]; prs: PrRow[] }

export interface Filter {
  repos?: string[];
  from?: string;
  to?: string;
  versions?: string[];
  classes?: string[];
  incomplete?: boolean;
  trivial?: boolean;
  drafts?: boolean;
  forced?: boolean;
  /** Counts only the findings and fix counts of this finder. Round-level metrics such as cost are not affected. */
  finder?: string;
}

/**
 * Whether the round approved the PR on GitHub. A held approval keeps the approve verdict in the record but is posted as a
 * comment, and a dismissed approval was given before it was dismissed.
 */
export const approved = (r: Pick<RoundRow, 'verdict' | 'reviewState'>): boolean => r.verdict === 'APPROVE' && r.reviewState !== 'COMMENTED';

export const prKey = (r: { repo: string; pr: number }): string => `${r.repo}#${r.pr}`;

/** Compares two versions such as 7.7.5 and 7.10.0 by number. */
export function byVersion(a: string, b: string): number {
  const [x, y] = [a, b].map(v => v.split('.').map(Number));
  return (x![0]! - y![0]!) || (x![1]! - y![1]!) || (x![2]! - y![2]!);
}

/** The rounds a view counts. By default incomplete, trivial, draft and forced rounds are left out. */
export function selectRounds(rounds: RoundRow[], f: Filter): RoundRow[] {
  return rounds.filter(r =>
    (!f.repos?.length || f.repos.includes(r.repo)) && (!f.from || r.at >= f.from) && (!f.to || r.at < f.to)
    && (!f.versions?.length || (r.version !== null && f.versions.includes(r.version)))
    && (!f.classes?.length || (r.reviewClass !== null && f.classes.includes(r.reviewClass)))
    && (f.incomplete || !r.incomplete) && (f.trivial || r.group !== 'trivial') && (f.drafts || !r.draft) && (f.forced || !r.forced));
}

/** Keeps only the findings and fix counts of `finder`, for a view filtered by finder. */
export function byFinder(data: Dataset, finder: string | undefined): Dataset {
  if (!finder) return data;
  return {
    rounds: data.rounds.map(r => ({ ...r, findings: r.findings.filter(f => f.finders.includes(finder)) })),
    prs: data.prs.map(p => ({ ...p, fixes: p.fixes && p.fixes.filter(c => c.finder === finder) })),
  };
}
