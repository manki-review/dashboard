import { REPOS } from './config';
import { USAGE_FIELDS, weekOf } from './data-file';
import type { Status } from './data-file';

const WEEK = (column: string) => `date(${column}, '-' || ((strftime('%w', ${column}) + 6) % 7) || ' days')`;

const usageSql = (path: string) => `CASE WHEN json_type(r.facts, '${path}') = 'object' THEN json((SELECT json_group_object(key, json_array(${
  USAGE_FIELDS.map(f => `value ->> '${f}'`).join(', ')})) FROM json_each(r.facts, '${path}'))) END`;

/** One JSON array of rounds with their findings, built by the database so the Worker spends no CPU time on it. */
const roundsSql = (where: string, findingFields: string) => `SELECT coalesce(json_group_array(json(row)), '[]') AS json FROM (
  SELECT json_set(r.facts, '$.reviewId', r.review_id, '$.perStage', ${usageSql('$.perStage')}, '$.perModel', ${usageSql('$.perModel')},
    '$.findings', json((SELECT coalesce(json_group_array(json(f.row)), '[]') FROM (
      SELECT ${findingFields} AS row FROM finding WHERE finding.review_id = r.review_id ORDER BY idx) f))) AS row
  FROM round r WHERE ${where} ORDER BY r.at)`;

const prsSql = (where: string) => `SELECT coalesce(json_group_array(json(row)), '[]') AS json FROM (
  SELECT json_object('repo', p.repo, 'number', p.number, 'title', p.title, 'author', p.author, 'state', p.state, 'draft', p.draft,
    'createdAt', p.created_at, 'mergedAt', p.merged_at, 'closedAt', p.closed_at, 'additions', p.additions, 'deletions', p.deletions,
    'undecoded', p.undecoded, 'threads', json(p.threads), 'fixes', json(f.counts)) AS row
  FROM pr p LEFT JOIN fix_rate f ON f.repo = p.repo AND f.pr = p.number WHERE ${where} ORDER BY p.number)`;

/**
 * Stores, per repository and week, when its data last changed. The update calls it after each run, so a visitor's
 * request reads one row instead of every round.
 */
export function refreshWeeks(db: D1Database): D1PreparedStatement {
  return db.prepare(`INSERT OR REPLACE INTO summary (key, json) SELECT 'weeks', coalesce(json_group_array(json_object('repo', repo, 'week', week, 'stamp', stamp)), '[]') FROM (
    SELECT repo, week, max(stamp) AS stamp FROM (
      SELECT repo, ${WEEK('day')} AS week, stored_at AS stamp FROM round
      UNION ALL SELECT repo, ${WEEK('substr(created_at, 1, 10)')}, stored_at FROM pr
      UNION ALL SELECT p.repo, ${WEEK('substr(p.created_at, 1, 10)')}, f.stored_at FROM fix_rate f JOIN pr p ON p.repo = f.repo AND p.number = f.pr
    ) GROUP BY repo, week)`);
}

interface RepoRow { name: string; last_ok: string | null; last_try: string | null; last_error: string | null }

export async function readStatus(db: D1Database, now: string): Promise<Status> {
  const [repos, weeks, releases, pins] = await db.batch<Record<string, string | null>>([
    db.prepare('SELECT name, last_ok, last_try, last_error FROM repo'),
    db.prepare(`SELECT json FROM summary WHERE key = 'weeks'`),
    db.prepare('SELECT version, published_at AS at FROM release ORDER BY published_at'),
    db.prepare('SELECT repo, at, ref FROM pin ORDER BY at'),
  ]);
  const rows = repos!.results as unknown as RepoRow[];
  const stamps = JSON.parse(weeks!.results[0]?.json ?? '[]') as { repo: string; week: string; stamp: string }[];
  const names = new Set<string>(REPOS.map(r => r.name));
  const state = (row: RepoRow | undefined) => ({ lastOk: row?.last_ok ?? null, lastTry: row?.last_try ?? null, lastError: row?.last_error ?? null });
  return {
    at: now,
    repos: REPOS.map(({ name, unreleased }) => ({
      name, unreleased, ...state(rows.find(r => r.name === name)),
      weeks: Object.fromEntries(stamps.filter(s => s.repo === name).map(s => [s.week, s.stamp])),
    })),
    sources: rows.filter(r => !names.has(r.name)).map(r => ({ name: r.name, ...state(r) })),
    releases: releases!.results as unknown as Status['releases'],
    pins: (pins!.results as unknown as Status['pins']).filter(p => names.has(p.repo)),
  };
}

/** The JSON text of one repository's week file, assembled from one array per day so no single result nears D1's 2 MB limit. */
export async function readWeek(db: D1Database, repo: string, week: string): Promise<string> {
  const days = Array.from({ length: 7 }, (_, i) => new Date(Date.parse(`${week}T00:00:00Z`) + i * 86_400_000).toISOString().slice(0, 10));
  const results = await db.batch<{ json: string }>([
    ...days.map(day => db.prepare(roundsSql('r.repo = ? AND r.day = ?', 'facts')).bind(repo, day)),
    db.prepare(prsSql(`p.repo = ? AND ${WEEK('substr(p.created_at, 1, 10)')} = ?`)).bind(repo, week),
  ]);
  const parts = results.slice(0, 7).map(r => r.results[0]!.json.slice(1, -1)).filter(Boolean);
  return `{"rounds":[${parts.join(',')}],"prs":${results[7]!.results[0]!.json}}`;
}

/** Every round of one PR with its findings' titles and places, and the PR itself. */
export async function readPr(db: D1Database, repo: string, number: number): Promise<string> {
  const [rounds, prs] = await db.batch<{ json: string }>([
    db.prepare(roundsSql('r.repo = ? AND r.pr = ?', `json_set(facts, '$.title', title, '$.file', file, '$.line', line)`)).bind(repo, number),
    db.prepare(prsSql('p.repo = ? AND p.number = ?')).bind(repo, number),
  ]);
  return `{"rounds":${rounds!.results[0]!.json},"prs":${prs!.results[0]!.json}}`;
}

const isWeek = (week: string) => /^\d{4}-\d{2}-\d{2}$/.test(week) && weekOf(week) === week;

/**
 * Answers `/data/...`. Week files are named by their version, so they are cached for good; the status changes with
 * every update and is cached for a minute. Answers null for any other path.
 */
export async function serveData(request: Request, db: D1Database, ctx: ExecutionContext, now: () => string): Promise<Response | null> {
  const url = new URL(request.url);
  const json = (body: BodyInit | null) => new Response(body, { headers: { 'content-type': 'application/json; charset=utf-8', 'x-content-type-options': 'nosniff' } });
  let build: (() => Promise<Response>) | undefined;
  let maxAge = 60;
  const repoOf = (owner?: string, name?: string) => REPOS.find(r => r.name === `${owner}/${name}`)?.name;
  const parts = url.pathname.split('/').slice(2);
  if (url.pathname === '/data/status.json') {
    build = async () => json(JSON.stringify(await readStatus(db, now())));
  } else if (parts[0] === 'week' && parts.length === 4) {
    const [, owner, name, file] = parts;
    const repo = repoOf(owner, name);
    const week = file?.replace(/\.json$/, '') ?? '';
    // Only a versioned URL may be kept for good, since its version changes with its data.
    if (repo && isWeek(week)) {
      build = async () => json(await readWeek(db, repo, week));
      if (url.searchParams.has('v')) maxAge = 31_536_000;
    }
  } else if (parts[0] === 'pr' && parts.length === 4) {
    const [, owner, name, file] = parts;
    const repo = repoOf(owner, name);
    const number = Number(file?.replace(/\.json$/, ''));
    if (repo && Number.isSafeInteger(number) && number > 0) {
      build = async () => json(await readPr(db, repo, number));
      maxAge = 300;
    }
  }
  if (!build) return url.pathname.startsWith('/data/') ? new Response('Not found', { status: 404 }) : null;
  if (request.method !== 'GET') return new Response('Method not allowed', { status: 405 });

  const cache = await caches.open('data');
  const hit = await cache.match(request);
  // Cloudflare gives a cached response object the zone's browser cache time, so a hit is answered as a new response.
  const response = hit ? json(hit.body) : await build();
  response.headers.set('cache-control', `public, max-age=${maxAge}`);
  if (!hit) ctx.waitUntil(cache.put(request, response.clone()));
  return response;
}
