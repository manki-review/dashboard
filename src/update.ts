import type { Fetch } from './github';
import { fetchPr, fetchUpdated } from './github';
import { ingestPr, recordSuccess } from './ingest';
import { AUTHOR } from './record/parse';

/** How far before `read_until` a listing starts again, since GitHub's search can lag behind an update. */
const OVERLAP_MS = 10 * 60_000;

/** How much one run may do per repository, so it stays inside a Worker's limits on CPU time and subrequests. */
export interface Budget {
  /** Pages of updated PRs to list. */
  pages: number;
  /** PRs to read in full. */
  prs: number;
  /** Review bodies to read and parse. */
  reviews: number;
}

export interface UpdateResult { prs: number; rounds: number; more: boolean }

/**
 * Reads what changed in `repo` since the last read: new or edited reviews of Manki's account, and the state and
 * threads of PRs that already have a round. Goes through PRs from the oldest update on and stops at the budget, so
 * the next run goes on there. `since` is where a repository without any read starts.
 */
export async function updateRepo(db: D1Database, fetch: Fetch, token: string, repo: string, o: { since: string; budget: Budget; now: () => string }): Promise<UpdateResult> {
  const state = await db.prepare('SELECT read_until FROM repo WHERE name = ?').bind(repo).first<{ read_until: string | null }>();
  const from = state?.read_until ? new Date(Date.parse(state.read_until) - OVERLAP_MS).toISOString() : o.since;
  const left = { ...o.budget };
  const result: UpdateResult = { prs: 0, rounds: 0, more: false };
  let readUntil: string | null = null;
  let after: string | null = null;

  list: for (;;) {
    if (left.pages-- === 0) {
      result.more = true;
      break;
    }
    const page = await fetchUpdated(fetch, token, repo, from, after);
    const numbers = JSON.stringify(page.prs.map(p => p.number));
    const [stored, read] = await db.batch<{ number?: number; updated_at?: string; review_id?: number; edited_at?: string | null }>([
      db.prepare('SELECT number, updated_at FROM pr WHERE repo = ? AND number IN (SELECT value FROM json_each(?))').bind(repo, numbers),
      db.prepare('SELECT review_id, edited_at FROM review WHERE repo = ? AND pr IN (SELECT value FROM json_each(?))').bind(repo, numbers),
    ]);
    const updatedAt = new Map(stored!.results.map(r => [r.number!, r.updated_at!]));
    const editedAt = new Map(read!.results.map(r => [r.review_id!, r.edited_at ?? null]));

    for (const pr of page.prs) {
      const todo = pr.reviews.filter(r => r.author === AUTHOR && (!editedAt.has(r.id) || editedAt.get(r.id) !== r.editedAt));
      // A PR without a round needs reading only for a new review, and a PR with one also when it changed.
      if (todo.length === 0 && (!updatedAt.has(pr.number) || updatedAt.get(pr.number) === pr.updatedAt)) {
        readUntil = pr.updatedAt;
        continue;
      }
      if (left.prs === 0 || (todo.length > 0 && left.reviews === 0)) {
        result.more = true;
        break list;
      }
      const reviews = todo.slice(0, left.reviews);
      result.rounds += await ingestPr(db, await fetchPr(fetch, token, repo, pr.number, reviews.map(r => r.nodeId)), o.now());
      result.prs++;
      left.prs--;
      left.reviews -= reviews.length;
      if (reviews.length < todo.length) {
        result.more = true;
        break list;
      }
      readUntil = pr.updatedAt;
    }
    if (!page.next) break;
    after = page.next;
  }
  await recordSuccess(db, repo, o.now(), readUntil).run();
  return result;
}
