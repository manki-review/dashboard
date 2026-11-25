import type { Fetch } from './github';
import { obj, num, str } from './record/read';
import { migrateStoredSeverities } from './vendor/manki';

/** The workflow line that names the Manki version a repository reviews with. */
const PIN = /uses:\s*(?:manki-review\/manki@(\S+)|(\.\/))/;

async function get(fetch: Fetch, token: string, path: string, accept = 'application/vnd.github+json'): Promise<Response | null> {
  const res = await fetch(`https://api.github.com/${path}`, { method: 'GET', headers: { authorization: `Bearer ${token}`, accept, 'user-agent': 'dashboard' } });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status} for ${path}`);
  return res;
}

/** Stores one line per merged PR of `repo`'s fix rates. A repository without the file yet has none. */
export async function readFixRates(db: D1Database, fetch: Fetch, token: string, repo: string): Promise<number> {
  const res = await get(fetch, token, `repos/manki-review/review-memory/contents/${repo}/metrics/fix-rate.jsonl`, 'application/vnd.github.raw');
  if (!res) return 0;
  const rows = (await res.text()).split('\n').flatMap(line => {
    try {
      const row = obj(migrateStoredSeverities(JSON.parse(line)));
      return num(row.pr) === null ? [] : [{ pr: row.pr, line: JSON.stringify({ pr: row.pr, counts: row.counts, calibration: row.calibration }) }];
    } catch {
      return [];
    }
  });
  await db.prepare(`INSERT INTO fix_rate (repo, pr, line) SELECT ?, value ->> 'pr', value ->> 'line' FROM json_each(?) WHERE true
    ON CONFLICT (repo, pr) DO UPDATE SET line = excluded.line`).bind(repo, JSON.stringify(rows)).run();
  return rows.length;
}

export async function readReleases(db: D1Database, fetch: Fetch, token: string): Promise<number> {
  const res = await get(fetch, token, 'repos/manki-review/manki/releases?per_page=100');
  const rows = (await res?.json() as unknown[] ?? []).flatMap(r => {
    const version = str(obj(r).tag_name)?.match(/^v(\d+\.\d+\.\d+)$/)?.[1];
    const at = str(obj(r).published_at);
    return version && at && obj(r).draft !== true ? [{ version, at }] : [];
  });
  await db.prepare(`INSERT INTO release (version, published_at) SELECT value ->> 'version', value ->> 'at' FROM json_each(?) WHERE true
    ON CONFLICT (version) DO UPDATE SET published_at = excluded.published_at`).bind(JSON.stringify(rows)).run();
  return rows.length;
}

/** Stores the version `repo`'s workflow names at each commit that changed the file. At most `limit` new commits are read per call. */
export async function readPins(db: D1Database, fetch: Fetch, token: string, repo: string, limit: number): Promise<number> {
  const res = await get(fetch, token, `repos/${repo}/commits?path=.github/workflows/manki.yml&per_page=100`);
  const known = new Set((await db.prepare('SELECT sha FROM pin WHERE repo = ?').bind(repo).all<{ sha: string }>()).results.map(r => r.sha));
  const commits = (await res?.json() as unknown[] ?? []).flatMap(c => {
    const sha = str(obj(c).sha);
    const at = str(obj(obj(obj(c).commit).committer).date);
    return sha && at && !known.has(sha) ? [{ sha, at }] : [];
  }).slice(0, limit);
  for (const { sha, at } of commits) {
    const file = await get(fetch, token, `repos/${repo}/contents/.github/workflows/manki.yml?ref=${sha}`, 'application/vnd.github.raw');
    const found = PIN.exec(await file?.text() ?? '');
    await db.prepare('INSERT OR REPLACE INTO pin (repo, sha, at, ref) VALUES (?, ?, ?, ?)').bind(repo, sha, at, found?.[1] ?? found?.[2] ?? '').run();
  }
  return commits.length;
}
