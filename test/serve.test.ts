import { applyD1Migrations, createExecutionContext, waitOnExecutionContext } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, expect, test } from 'vitest';
import type { Status } from '../src/data-file';
import { USAGE_FIELDS, weekOf } from '../src/data-file';
import { loadDataset } from '../src/dataset';
import type { PrData } from '../src/github';
import { ingestPr, recordFailure } from '../src/ingest';
import { parseReview } from '../src/record/parse';
import type { RawReview, Round } from '../src/record/parse';
import { serveData } from '../src/serve';

interface Fixture { repo: string; pr: number; review: RawReview }
const fixtures = Object.values(import.meta.glob<Fixture>('./fixtures/*.json', { eager: true, import: 'default' }));
const REPO = 'dashpay/rust-dashcore';

const pr = (f: Fixture, i: number): PrData => ({
  repo: REPO, number: i + 1, title: '<img src=x onerror=alert(1)>', author: 'dev', state: 'MERGED', draft: false, createdAt: f.review.submitted_at!,
  mergedAt: null, closedAt: null, updatedAt: f.review.submitted_at!, additions: 1, deletions: 1, threads: [],
  reviews: [{ ...f.review, id: i + 1 }],
});

const rounds: Round[] = fixtures.map((f, i) => {
  const result = parseReview(REPO, i + 1, { ...f.review, id: i + 1 });
  if (result.kind !== 'round') throw new Error(result.kind);
  return result.round;
});

beforeAll(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  for (const [i, f] of fixtures.entries()) await ingestPr(env.DB, pr(f, i), '2026-12-01T00:00:00Z');
  await recordFailure(env.DB, 'manki-review/token-service', '2026-12-01T00:00:00Z', new Error('GitHub answered HTTP 502'));
});

test('week files hold every round as parsed, with usage per stage and model kept for the fields the pages use', async () => {
  const data = await loadDataset(env.DB);
  expect(data.rounds).toHaveLength(rounds.length);
  expect(data.prs).toHaveLength(fixtures.length);
  for (const original of rounds) {
    const { findings, perStage, perModel, ...facts } = data.rounds.find(r => r.reviewId === original.reviewId)!;
    const { findings: wanted, perStage: stages, perModel: models, ...expected } = original;
    expect(facts).toEqual(expected);
    expect(findings).toEqual(wanted.map(({ title: _t, file: _f, line: _l, ...rest }) => rest));
    for (const [got, want] of [[perStage, stages], [perModel, models]] as const) {
      if (want === null) expect(got).toBeNull();
      else for (const [name, part] of Object.entries(want)) for (const field of USAGE_FIELDS) expect(got![name]![field]).toEqual(part[field]);
    }
  }
});

async function get(path: string) {
  const ctx = createExecutionContext();
  const res = await serveData(new Request(`https://dash.test${path}`), env.DB, ctx, () => '2026-12-01T00:00:00Z');
  await waitOnExecutionContext(ctx);
  return res;
}

test('the status names each repository, its weeks and a failed read', async () => {
  const status = await (await get('/data/status.json'))!.json() as Status;
  expect(status.repos.map(r => r.name)).toEqual(['manki-review/manki', 'manki-review/token-service', 'dashpay/rust-dashcore']);
  const [manki, tokens, dashcore] = status.repos;
  expect(manki!.lastOk).toBeNull();
  expect(tokens!.lastError).toBe('GitHub answered HTTP 502');
  expect(Object.keys(dashcore!.weeks).every(w => weekOf(w) === w)).toBe(true);
  expect(Object.keys(dashcore!.weeks).length).toBeGreaterThan(1);
});

test('a versioned week is cached for good, and PR text stays plain JSON text', async () => {
  const status = await (await get('/data/status.json'))!.json() as Status;
  const [week, stamp] = Object.entries(status.repos[2]!.weeks)[0]!;
  const res = (await get(`/data/week/${REPO}/${week}.json?v=${stamp}`))!;
  expect(res.headers.get('cache-control')).toBe('public, max-age=31536000');
  expect(res.headers.get('content-type')).toContain('application/json');
  const body = await res.text();
  expect(body).toContain('"title":"<img src=x onerror=alert(1)>"');
  expect((await get(`/data/week/${REPO}/${week}.json`))!.headers.get('cache-control')).toBe('public, max-age=60');
  // A hit carries the zone's browser cache time on Cloudflare, which must not reach the browser.
  const path = `https://dash.test/data/week/${REPO}/${week}.json`;
  await (await caches.open('data')).put(path, new Response('{}', { headers: { 'cache-control': 'public, max-age=14400' } }));
  const hit = (await get(`/data/week/${REPO}/${week}.json`))!;
  expect(await hit.text()).toBe('{}');
  expect(hit.headers.get('cache-control')).toBe('public, max-age=60');
});

test('the PR file holds the finding titles the week files leave out', async () => {
  const withTitles = rounds.find(r => r.findings.some(f => f.title))!;
  const file = await (await get(`/data/pr/${REPO}/${withTitles.pr}.json`))!.json() as { rounds: { findings: { title: string | null }[] }[] };
  expect(file.rounds[0]!.findings.map(f => f.title)).toEqual(withTitles.findings.map(f => f.title));
});

test.each([
  ['/data/week/someone/else/2026-11-16.json', 404],
  ['/data/week/dashpay/rust-dashcore/2026-11-17.json', 404],
  ['/data/pr/dashpay/rust-dashcore/abc.json', 404],
  ['/data/anything', 404],
])('%s answers %i', async (path, status) => {
  expect((await get(path))!.status).toBe(status);
});

test('other paths are left to the static assets', async () => {
  expect(await get('/compare')).toBeNull();
});
