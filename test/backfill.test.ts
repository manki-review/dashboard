import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Fetch } from '../src/github';
import { backfill } from '../src/ingest';
import { mankiThread } from '../src/threads';
import fixture from './fixtures/v7.7.json';

const REPO = 'o/r';
const bot = { login: 'manki-review', __typename: 'Bot' };
const page = <T>(nodes: T[], endCursor: string | null = null) => ({ pageInfo: { hasNextPage: endCursor !== null, endCursor }, nodes });

function pr(number: number, updatedAt = '2026-11-20T00:00:00Z', reviews = [{ fullDatabaseId: String(number), author: bot }]) {
  return {
    number, title: 'A change', author: { login: 'dev', __typename: 'User' }, state: 'MERGED', isDraft: false, createdAt: updatedAt, mergedAt: updatedAt,
    closedAt: updatedAt, updatedAt, additions: 1, deletions: 1, reviewThreads: page([]),
    reviews: page(reviews.map(r => ({ ...r, state: 'APPROVED', submittedAt: updatedAt, body: fixture.review.body }))),
  };
}

/** Answers page `after` from `pages`, and a missing page with HTTP 502. */
function github(pages: Record<string, { prs: unknown[]; next?: string; remaining?: number }>): Fetch {
  return vi.fn(async (_url: string, init: RequestInit) => {
    const { variables } = JSON.parse(init.body as string) as { variables: { after: string | null } };
    const found = pages[variables.after ?? 'start'];
    if (!found) return new Response('', { status: 502 });
    return Response.json({ data: {
      rateLimit: { remaining: found.remaining ?? 5000, resetAt: 'later' },
      repository: { pullRequests: page(found.prs, found.next ?? null) },
    } });
  });
}

const run = (fetch: Fetch) => backfill(env.DB, fetch, 't', REPO, { since: '2026-11-05', keepPoints: 100, now: () => '2026-11-25T00:00:00Z', log: () => undefined });
const all = async (sql: string) => (await env.DB.prepare(sql).all()).results;

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.batch(['finding', 'round', 'pr', 'repo', 'backfill'].map(t => env.DB.prepare(`DELETE FROM ${t}`)));
});

test('running it twice creates no duplicates', async () => {
  const pages = { start: { prs: [pr(2)], next: 'a' }, a: { prs: [pr(1)] } };
  expect(await run(github(pages))).toBe(true);
  expect(await run(github(pages))).toBe(true);
  expect(await all('SELECT count(*) AS n FROM round')).toEqual([{ n: 2 }]);
  expect(await all('SELECT number FROM pr ORDER BY number')).toEqual([{ number: 1 }, { number: 2 }]);
});

test('a failed read is recorded and the next run goes on there', async () => {
  await expect(run(github({ start: { prs: [pr(2)], next: 'a' } }))).rejects.toThrow('HTTP 502');
  expect(await all('SELECT last_ok, last_error FROM repo')).toEqual([{ last_ok: null, last_error: 'GitHub answered HTTP 502' }]);

  const second = github({ a: { prs: [pr(1)] } });
  expect(await run(second)).toBe(true);
  expect(second).toHaveBeenCalledTimes(1);
  expect(await all('SELECT last_error, read_until FROM repo')).toEqual([{ last_error: null, read_until: '2026-11-25T00:00:00Z' }]);
});

test('stops while points are kept for other tools', async () => {
  expect(await run(github({ start: { prs: [pr(2)], next: 'a', remaining: 50 } }))).toBe(false);
  expect(await all('SELECT cursor, done_at FROM backfill')).toEqual([{ cursor: 'a', done_at: null }]);
});

test('stops at PRs older than the records and leaves out PRs without one', async () => {
  const unreviewed = pr(3, '2026-11-21T00:00:00Z', [{ fullDatabaseId: '9', author: { login: 'someone', __typename: 'User' } }]);
  expect(await run(github({ start: { prs: [unreviewed, pr(2), pr(1, '2026-10-01T00:00:00Z')], next: 'a' } }))).toBe(true);
  expect(await all('SELECT number FROM pr')).toEqual([{ number: 2 }]);
});

const reply = (outcome: string, author = 'manki-review[bot]') => ({ author, body: `Done.\n<!-- manki -->\n<!-- manki-reply-record: ${JSON.stringify({ decision: { outcome, thread: 'resolves' } })} -->` });
const root = { author: 'manki-review[bot]', body: 'A finding\n<!-- manki:suggestion:a-slug -->' };

test.each([
  ['Manki settled it', root, [reply('Agreed'), reply('Fixed')], { severity: 'note', decision: 'Fixed' }],
  ['a person wrote a record', root, [reply('Fixed', 'someone')], { severity: 'note', decision: null }],
  ['another bot opened it', { ...root, author: 'other[bot]' }, [reply('Fixed')], undefined],
])('thread: %s', (_, first, later, expected) => {
  const thread = mankiThread(first, later, true, false);
  if (expected) expect(thread).toMatchObject(expected);
  else expect(thread).toBeUndefined();
});
