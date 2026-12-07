import { AUTHOR, SEVERITIES } from './record/parse';
import type { Severity } from './record/parse';
import { obj, oneOf } from './record/read';
import { extractReplyRecords, threadSeverity } from './vendor/manki';

export interface ThreadComment {
  author: string | null;
  body: string;
}

const ENDINGS = ['Fixed', 'Agreed', 'Withdrawn'] as const;

/** How a review thread Manki opened ended. */
export interface Thread {
  severity: Severity | null;
  resolved: boolean;
  outdated: boolean;
  /** What Manki's last settling reply decided, or null when it wrote none. */
  decision: (typeof ENDINGS)[number] | null;
}

/** Returns the thread when Manki opened it, else undefined. */
export function mankiThread(first: ThreadComment | undefined, later: ThreadComment[], resolved: boolean, outdated: boolean): Thread | undefined {
  if (first?.author !== AUTHOR) return undefined;
  const decisions = later.filter(c => c.author === AUTHOR).flatMap(c => extractReplyRecords(c.body)).flatMap(text => {
    try {
      return oneOf(obj(obj(JSON.parse(text)).decision).outcome, ENDINGS) ?? [];
    } catch {
      return [];
    }
  });
  return { severity: oneOf(threadSeverity(first.body), SEVERITIES), resolved, outdated, decision: decisions.at(-1) ?? null };
}
