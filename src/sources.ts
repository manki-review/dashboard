import type { FixCount } from './metrics/data';
import type { Fetch } from './github';
import { finderGroup } from './record/finder';
import { SEVERITIES } from './record/parse';
import { list, num, obj, oneOf, str } from './record/read';
import { migrateStoredSeverities } from './vendor/manki';

/** The workflow line that names the Manki version a repository reviews with. */
const PIN = /uses:\s*(?:manki-review\/manki@(\S+)|(\.\/))/;

/**
 * Reads a GitHub REST path. Returns null for a missing path and 'unchanged' when the ETag stored for it still holds,
 * which GitHub answers without using the rate limit. `keep` stores the new ETag once the caller has used the answer.
 */
async function get(db: D1Database, fetch: Fetch, token: string, path: string, accept = 'application/vnd.github+json'):
  Promise<{ res: Response; keep: () => Promise<void> } | null | 'unchanged'> {
  const url = `https://api.github.com/${path}`;
  const known = await db.prepare('SELECT etag FROM etag WHERE url = ?').bind(`${url} ${accept}`).first<{ etag: string }>();
  const res = await fetch(url, {
    method: 'GET',
    headers: { authorization: `Bearer ${token}`, accept, 'user-agent': 'manki-review/dashboard', ...(known && { 'if-none-match': known.etag }) },
  });
  if (res.status === 304) return 'unchanged';
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status} for ${path}`);
  const etag = res.headers.get('etag');
  return {
    res,
    keep: async () => {
      if (etag) await db.prepare('INSERT OR REPLACE INTO etag (url, etag) VALUES (?, ?)').bind(`${url} ${accept}`, etag).run();
    },
  };
}

/** The counts of one fix-rate line, with each finder named by its group as in the round records. */
export function fixCounts(line: unknown): FixCount[] {
  return list(obj(line).counts).map(value => {
    const c = obj(value);
    const name = str(c.specialist);
    return {
      severity: oneOf(c.severity, SEVERITIES), finder: name && finderGroup(name), category: str(c.category, 40),
      posted: num(c.posted) ?? 0, fixed: num(c.fixed) ?? 0, dismissed: num(c.dismissed) ?? 0, untouched: num(c.untouched) ?? 0,
    };
  });
}

/** Stores the counts of each merged PR's fix-rate line of `repo`. Returns the number of lines, or null when the file is unchanged. */
export async function readFixRates(db: D1Database, fetch: Fetch, token: string, repo: string, storedAt: string): Promise<number | null> {
  const got = await get(db, fetch, token, `repos/manki-review/review-memory/contents/${repo}/metrics/fix-rate.jsonl`, 'application/vnd.github.raw');
  if (got === 'unchanged') return null;
  if (!got) return 0;
  const rows = (await got.res.text()).split('\n').flatMap(text => {
    try {
      const line = migrateStoredSeverities(JSON.parse(text));
      const pr = num(obj(line).pr);
      return pr === null ? [] : [{ pr, counts: JSON.stringify(fixCounts(line)) }];
    } catch {
      return [];
    }
  });
  await db.prepare(`INSERT INTO fix_rate (repo, pr, counts, stored_at) SELECT ?1, value ->> 'pr', value ->> 'counts', ?3 FROM json_each(?2) WHERE true
    ON CONFLICT (repo, pr) DO UPDATE SET counts = excluded.counts, stored_at = excluded.stored_at WHERE fix_rate.counts IS NOT excluded.counts`)
    .bind(repo, JSON.stringify(rows), storedAt).run();
  await got.keep();
  return rows.length;
}

/** Stores the published releases of Manki. Returns their number, or null when the list is unchanged. */
export async function readReleases(db: D1Database, fetch: Fetch, token: string): Promise<number | null> {
  const got = await get(db, fetch, token, 'repos/manki-review/manki/releases?per_page=100');
  if (got === 'unchanged') return null;
  const rows = (got ? list(await got.res.json()) : []).flatMap(r => {
    const version = str(obj(r).tag_name)?.match(/^v(\d+\.\d+\.\d+)$/)?.[1];
    const at = str(obj(r).published_at);
    return version && at && obj(r).draft !== true ? [{ version, at }] : [];
  });
  await db.prepare(`INSERT INTO release (version, published_at) SELECT value ->> 'version', value ->> 'at' FROM json_each(?) WHERE true
    ON CONFLICT (version) DO UPDATE SET published_at = excluded.published_at`).bind(JSON.stringify(rows)).run();
  await got?.keep();
  return rows.length;
}

/**
 * Stores the version `repo`'s workflow names at each commit that changed the file. At most `limit` new commits are
 * read per call, and the list is read again until every commit is stored. Returns the number of new commits read.
 */
export async function readPins(db: D1Database, fetch: Fetch, token: string, repo: string, limit: number): Promise<number> {
  const got = await get(db, fetch, token, `repos/${repo}/commits?path=.github/workflows/manki.yml&per_page=100`);
  if (got === 'unchanged' || !got) return 0;
  const known = new Set((await db.prepare('SELECT sha FROM pin WHERE repo = ?').bind(repo).all<{ sha: string }>()).results.map(r => r.sha));
  const fresh = list(await got.res.json()).flatMap(c => {
    const sha = str(obj(c).sha);
    const at = str(obj(obj(obj(c).commit).committer).date);
    return sha && at && !known.has(sha) ? [{ sha, at }] : [];
  });
  for (const { sha, at } of fresh.slice(0, limit)) {
    const file = await get(db, fetch, token, `repos/${repo}/contents/.github/workflows/manki.yml?ref=${sha}`, 'application/vnd.github.raw');
    const found = PIN.exec(file && file !== 'unchanged' ? await file.res.text() : '');
    await db.prepare('INSERT OR REPLACE INTO pin (repo, sha, at, ref) VALUES (?, ?, ?, ?)').bind(repo, sha, at, found?.[1] ?? found?.[2] ?? '').run();
  }
  if (fresh.length <= limit) await got.keep();
  return Math.min(fresh.length, limit);
}
