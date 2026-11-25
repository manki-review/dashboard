import { gzipSync } from 'node:zlib';
import type { Fetch, PrData } from './github';
import { fetchPrPage } from './github';
import { parseReview } from './record/parse';
import { saveRound } from './store';

/** Stores one PR and every round its reviews hold. Returns the number of rounds. A PR Manki never reviewed is left out. */
export async function ingestPr(db: D1Database, pr: PrData): Promise<number> {
  const results = pr.reviews.map(review => parseReview(pr.repo, pr.number, review));
  const rounds = results.flatMap(r => r.kind === 'round' ? [r] : []);
  const undecoded = results.filter(r => r.kind === 'undecoded').length;
  if (rounds.length === 0 && undecoded === 0) return 0;
  for (const { round, stored } of rounds) await saveRound(db, round, gzipSync(JSON.stringify(stored)));
  await db.prepare(`INSERT INTO pr (repo, number, title, author, state, draft, created_at, merged_at, closed_at, updated_at, additions, deletions, undecoded, threads)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (repo, number) DO UPDATE SET title = excluded.title, author = excluded.author, state = excluded.state, draft = excluded.draft,
      created_at = excluded.created_at, merged_at = excluded.merged_at, closed_at = excluded.closed_at, updated_at = excluded.updated_at,
      additions = excluded.additions, deletions = excluded.deletions, undecoded = excluded.undecoded, threads = excluded.threads`)
    .bind(pr.repo, pr.number, pr.title.slice(0, 300), pr.author, pr.state, pr.draft ? 1 : 0, pr.createdAt, pr.mergedAt, pr.closedAt, pr.updatedAt,
      pr.additions, pr.deletions, undecoded, JSON.stringify(pr.threads))
    .run();
  return rounds.length;
}

export interface BackfillOptions {
  /** PRs last updated before this hold no record. */
  since: string;
  /** Stops while this many of the hour's points are left, so other tools keep working. */
  keepPoints: number;
  now: () => string;
  log: (line: string) => void;
}

/** Reads the history of `repo`, going on where an interrupted run stopped. Returns whether it is complete. */
export async function backfill(db: D1Database, fetch: Fetch, token: string, repo: string, o: BackfillOptions): Promise<boolean> {
  const state = await db.prepare('SELECT cursor, started_at, done_at FROM backfill WHERE repo = ?').bind(repo)
    .first<{ cursor: string | null; started_at: string; done_at: string | null }>();
  const resume = state && !state.done_at ? state : undefined;
  const startedAt = resume?.started_at ?? o.now();
  let cursor = resume?.cursor ?? null;
  await db.prepare('INSERT INTO backfill (repo, cursor, started_at) VALUES (?, ?, ?) ON CONFLICT (repo) DO UPDATE SET cursor = excluded.cursor, started_at = excluded.started_at, done_at = NULL')
    .bind(repo, cursor, startedAt).run();
  for (;;) {
    let page;
    try {
      page = await fetchPrPage(fetch, token, repo, cursor);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      await db.prepare('INSERT INTO repo (name, last_try, last_error) VALUES (?1, ?2, ?3) ON CONFLICT (name) DO UPDATE SET last_try = ?2, last_error = ?3')
        .bind(repo, o.now(), message).run();
      throw error;
    }
    const wanted = page.prs.filter(pr => pr.updatedAt >= o.since);
    let rounds = 0;
    for (const pr of wanted) rounds += await ingestPr(db, pr);
    const done = page.next === null || wanted.length < page.prs.length;
    o.log(`${repo}: ${wanted.length} PRs, ${rounds} rounds, ${page.remaining} points left`);
    if (done) {
      await db.batch([
        db.prepare('UPDATE backfill SET done_at = ?, cursor = NULL WHERE repo = ?').bind(o.now(), repo),
        // A change during the backfill moves its PR ahead of the cursor, so the next read starts where this one did.
        db.prepare('INSERT INTO repo (name, last_ok, last_try, read_until) VALUES (?1, ?2, ?2, ?3) ON CONFLICT (name) DO UPDATE SET last_ok = ?2, last_try = ?2, last_error = NULL, read_until = ?3')
          .bind(repo, o.now(), startedAt),
      ]);
      return true;
    }
    cursor = page.next;
    await db.prepare('UPDATE backfill SET cursor = ? WHERE repo = ?').bind(cursor, repo).run();
    if (page.remaining < o.keepPoints) {
      o.log(`${repo}: stopped to keep ${o.keepPoints} points, run again after ${page.resetAt}`);
      return false;
    }
  }
}
