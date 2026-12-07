import { gzipSync } from 'node:zlib';
import type { Fetch, PrData } from './github';
import { fetchPrPage } from './github';
import { AUTHOR, parseReview } from './record/parse';
import { roundStatements } from './store';

/**
 * Stores the reviews of `pr` that Manki's account wrote, with every round they hold, and the PR itself once any of its
 * reviews holds a record. `pr.reviews` may hold only the new or edited reviews. Everything is written in one batch.
 * Returns the number of rounds.
 */
export async function ingestPr(db: D1Database, pr: PrData, storedAt: string): Promise<number> {
  const own = pr.reviews.filter(r => r.user?.login === AUTHOR && r.user.type === 'Bot');
  const results = own.map(review => ({ review, result: parseReview(pr.repo, pr.number, review) }));
  const seen = results.map(({ review, result }) => ({
    id: review.id, edited: review.edited_at ?? null, kind: result.kind === 'ignored' ? 'none' : result.kind,
  }));
  const rounds = results.flatMap(({ result }) => result.kind === 'round' ? [result] : []);
  await db.batch([
    db.prepare(`INSERT INTO review (review_id, repo, pr, edited_at, kind) SELECT value ->> 'id', ?, ?, value ->> 'edited', value ->> 'kind' FROM json_each(?) WHERE true
      ON CONFLICT (review_id) DO UPDATE SET edited_at = excluded.edited_at, kind = excluded.kind`).bind(pr.repo, pr.number, JSON.stringify(seen)),
    ...rounds.flatMap(({ round, stored }) => roundStatements(db, round, gzipSync(JSON.stringify(stored)), storedAt)),
    // `stored_at` moves only when something a page shows changed, so an unchanged PR keeps its data file cached.
    db.prepare(`INSERT INTO pr (repo, number, title, author, state, draft, created_at, merged_at, closed_at, updated_at, additions, deletions, undecoded, threads, stored_at)
      SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, (SELECT count(*) FROM review WHERE repo = ?1 AND pr = ?2 AND kind = 'undecoded'), ?13, ?14
      WHERE EXISTS (SELECT 1 FROM review WHERE repo = ?1 AND pr = ?2 AND kind != 'none')
      ON CONFLICT (repo, number) DO UPDATE SET title = excluded.title, author = excluded.author, state = excluded.state, draft = excluded.draft,
        created_at = excluded.created_at, merged_at = excluded.merged_at, closed_at = excluded.closed_at, updated_at = excluded.updated_at,
        additions = excluded.additions, deletions = excluded.deletions, undecoded = excluded.undecoded, threads = excluded.threads,
        stored_at = CASE WHEN (pr.title, pr.author, pr.state, pr.draft, pr.created_at, pr.merged_at, pr.closed_at, pr.additions, pr.deletions, pr.undecoded, pr.threads)
          IS (excluded.title, excluded.author, excluded.state, excluded.draft, excluded.created_at, excluded.merged_at, excluded.closed_at, excluded.additions,
            excluded.deletions, excluded.undecoded, excluded.threads) THEN pr.stored_at ELSE excluded.stored_at END`)
      .bind(pr.repo, pr.number, pr.title.slice(0, 300), pr.author, pr.state, pr.draft ? 1 : 0, pr.createdAt, pr.mergedAt, pr.closedAt, pr.updatedAt,
        pr.additions, pr.deletions, JSON.stringify(pr.threads), storedAt),
  ]);
  return rounds.length;
}

/** Records a failed read of `repo`, so the page can warn about it. */
export async function recordFailure(db: D1Database, repo: string, at: string, error: unknown): Promise<void> {
  const message = (error instanceof Error ? error.message : String(error)).slice(0, 300);
  await db.prepare('INSERT INTO repo (name, last_try, last_error) VALUES (?1, ?2, ?3) ON CONFLICT (name) DO UPDATE SET last_try = ?2, last_error = ?3')
    .bind(repo, at, message).run();
}

/** Records a successful read of `repo`. `readUntil` moves only forward. */
export function recordSuccess(db: D1Database, repo: string, at: string, readUntil: string | null): D1PreparedStatement {
  return db.prepare(`INSERT INTO repo (name, last_ok, last_try, read_until) VALUES (?1, ?2, ?2, ?3)
    ON CONFLICT (name) DO UPDATE SET last_ok = ?2, last_try = ?2, last_error = NULL,
      read_until = CASE WHEN repo.read_until IS NULL OR ?3 > repo.read_until THEN coalesce(?3, repo.read_until) ELSE repo.read_until END`)
    .bind(repo, at, readUntil);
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
      await recordFailure(db, repo, o.now(), error);
      throw error;
    }
    const wanted = page.prs.filter(pr => pr.updatedAt >= o.since);
    let rounds = 0;
    for (const pr of wanted) rounds += await ingestPr(db, pr, o.now());
    const done = page.next === null || wanted.length < page.prs.length;
    o.log(`${repo}: ${wanted.length} PRs, ${rounds} rounds, ${page.remaining} points left`);
    if (done) {
      await db.batch([
        db.prepare('UPDATE backfill SET done_at = ?, cursor = NULL WHERE repo = ?').bind(o.now(), repo),
        // A change during the backfill moves its PR ahead of the cursor, so the next read starts where this one did.
        recordSuccess(db, repo, o.now(), startedAt),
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
