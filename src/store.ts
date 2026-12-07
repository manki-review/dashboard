import type { Round } from './record/parse';

/** The statements that write `round` and its findings. A second write of the same review replaces the first. */
export function roundStatements(db: D1Database, round: Round, raw: Uint8Array | null, storedAt: string): D1PreparedStatement[] {
  const { findings, reviewId, ...facts } = round;
  const texts = findings.map(({ title, file, line, ...rest }, idx) => ({ idx, title, file, line, facts: rest }));
  return [
    db.prepare('DELETE FROM finding WHERE review_id = ?').bind(reviewId),
    db.prepare(`INSERT INTO round (review_id, repo, pr, at, day, version, facts, raw, stored_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT (review_id) DO UPDATE SET repo = excluded.repo, pr = excluded.pr, at = excluded.at, day = excluded.day,
        version = excluded.version, facts = excluded.facts, raw = excluded.raw, stored_at = excluded.stored_at`)
      .bind(reviewId, round.repo, round.pr, round.at, round.at.slice(0, 10), round.version, JSON.stringify(facts), raw, storedAt),
    // One statement for all findings, since a run may use only 50 queries.
    db.prepare(`INSERT INTO finding (review_id, idx, facts, title, file, line)
      SELECT ?, value ->> 'idx', value -> 'facts', value ->> 'title', value ->> 'file', value ->> 'line' FROM json_each(?)`)
      .bind(reviewId, JSON.stringify(texts)),
  ];
}
