import type { Dataset, FixCount, PrRow, RoundRow } from './metrics/data';
import type { UsagePart } from './record/parse';
import type { Thread } from './threads';

/** The fields of a stage's or model's usage a data file keeps, in the order of its arrays. */
export const USAGE_FIELDS = ['cost', 'calls', 'failedCalls', 'inputTokens', 'outputTokens', 'cacheReadTokens', 'durationMs'] as const;

type UsageTuple = (number | null)[];
/** A round as a data file holds it: its usage per stage and per model as arrays in `USAGE_FIELDS` order. */
export type FileRound = Omit<RoundRow, 'perStage' | 'perModel'> & { perStage: Record<string, UsageTuple> | null; perModel: Record<string, UsageTuple> | null };
export type FilePr = Omit<PrRow, 'draft' | 'threads' | 'fixes'> & { draft: number; threads: Thread[] | null; fixes: FixCount[] | null };

/** One repository's data for one week: its rounds, and the PRs created that week. */
export interface WeekFile { rounds: FileRound[]; prs: FilePr[] }

/** What the page reads first: how each repository's last read went and which week files exist. */
export interface Status {
  at: string;
  repos: {
    name: string;
    unreleased: boolean;
    lastOk: string | null;
    lastTry: string | null;
    lastError: string | null;
    /** Week start (a Monday) to the time its data last changed, which is also the version in its URL. */
    weeks: Record<string, string>;
  }[];
  /** Other reads, such as the release list, with how their last read went. */
  sources: { name: string; lastOk: string | null; lastTry: string | null; lastError: string | null }[];
  releases: { version: string; at: string }[];
  pins: { repo: string; at: string; ref: string }[];
}

function usage(tuple: UsageTuple): UsagePart {
  const part = Object.fromEntries(USAGE_FIELDS.map((field, i) => [field, tuple[i] ?? null]));
  return { totalTokens: null, cacheWriteTokens: null, unpricedCalls: null, ...part } as UsagePart;
}

const usages = (parts: Record<string, UsageTuple> | null) => parts && Object.fromEntries(Object.entries(parts).map(([name, t]) => [name, usage(t)]));

/** Turns week files into the dataset the metrics read. */
export function toDataset(weeks: WeekFile[]): Dataset {
  return {
    rounds: weeks.flatMap(w => w.rounds).map(r => ({ ...r, perStage: usages(r.perStage), perModel: usages(r.perModel) }))
      .sort((a, b) => a.at.localeCompare(b.at)),
    prs: weeks.flatMap(w => w.prs).map(p => ({ ...p, draft: p.draft === 1, threads: p.threads ?? [] })),
  };
}

/** The Monday that starts the week of `day` (YYYY-MM-DD). */
export function weekOf(day: string): string {
  const date = new Date(`${day.slice(0, 10)}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7));
  return date.toISOString().slice(0, 10);
}
