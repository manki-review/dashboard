import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeEach, expect, test, vi } from 'vitest';
import type { Fetch } from '../src/github';
import { runUpdate } from '../src/index';
import { updateRepo } from '../src/update';
import type { Budget } from '../src/update';
import fixture from './fixtures/v7.7.json';

const REPO = 'manki-review/token-service';
const bot = { login: 'manki-review', __typename: 'Bot' };
const person = { login: 'dev', __typename: 'User' };
const page = <T>(nodes: T[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });

interface Review { id: number; author?: typeof bot; editedAt?: string | null; body?: string }
interface Pr { number: number; updatedAt: string; state?: string; reviews: Review[] }

/** A fake GitHub that serves `prs` to the update's queries and records which review bodies were asked for. */
function github(prs: Pr[], fail = false) {
  const asked: string[][] = [];
  const fetch = vi.fn<Fetch>(async (url, init) => {
    if (fail) return new Response('', { status: 502 });
    if (!url.endsWith('/graphql')) return new Response('', { status: 404 });
    const { query, variables } = JSON.parse(init.body as string) as { query: string; variables: Record<string, unknown> };
    const stamp = (r: Review) => ({ id: `node${r.id}`, fullDatabaseId: String(r.id), lastEditedAt: r.editedAt ?? null, author: r.author ?? bot });
    if (query.includes('search(')) {
      const since = (variables.q as string).match(/updated:>=(\S+)/)![1]!;
      return Response.json({ data: {
        rateLimit: { remaining: 5000, resetAt: 'later' },
        search: page(prs.filter(p => p.updatedAt >= since).map(p => ({ number: p.number, updatedAt: p.updatedAt, reviews: page(p.reviews.map(stamp)) }))),
      } });
    }
    const pr = prs.find(p => p.number === variables.number)!;
    const ids = variables.ids as string[];
    asked.push(ids);
    return Response.json({ data: {
      repository: { pullRequest: {
        number: pr.number, title: 'A change', author: person, state: pr.state ?? 'OPEN', isDraft: false, createdAt: '2026-11-20T00:00:00Z', mergedAt: null,
        closedAt: null, updatedAt: pr.updatedAt, additions: 1, deletions: 1, reviewThreads: page([]),
      } },
      nodes: pr.reviews.filter(r => ids.includes(`node${r.id}`)).map(r => ({
        fullDatabaseId: String(r.id), state: 'COMMENTED', submittedAt: pr.updatedAt, lastEditedAt: r.editedAt ?? null, author: r.author ?? bot,
        body: r.body ?? fixture.review.body,
      })),
    } });
  });
  return { fetch, asked };
}

const BUDGET: Budget = { pages: 2, prs: 3, reviews: 4 };
let clock = 0;
const run = (fetch: Fetch, budget = BUDGET) =>
  updateRepo(env.DB, fetch, 't', REPO, { since: '2026-11-05T00:00:00Z', budget, now: () => `2026-12-01T00:00:${String(clock++).padStart(2, '0')}Z` });
const all = async (sql: string) => (await env.DB.prepare(sql).all()).results;

beforeEach(async () => {
  await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
  await env.DB.batch(['finding', 'round', 'review', 'pr', 'repo', 'fix_rate', 'etag'].map(t => env.DB.prepare(`DELETE FROM ${t}`)));
  clock = 0;
});

test('reads only new reviews of Manki, and nothing again on the next run', async () => {
  const prs = [{ number: 1, updatedAt: '2026-11-20T00:00:00Z', reviews: [{ id: 10 }, { id: 11, author: person }] }];
  const first = github(prs);
  expect(await run(first.fetch)).toEqual({ prs: 1, rounds: 1, more: false });
  expect(first.asked).toEqual([['node10']]);
  expect(await all('SELECT review_id, kind FROM review')).toEqual([{ review_id: 10, kind: 'round' }]);
  expect(await all('SELECT read_until, last_error FROM repo')).toEqual([{ read_until: '2026-11-20T00:00:00Z', last_error: null }]);

  const second = github(prs);
  expect(await run(second.fetch)).toEqual({ prs: 0, rounds: 0, more: false });
  expect(second.asked).toEqual([]);
});

test('an edited review is read again and replaces its round', async () => {
  await run(github([{ number: 1, updatedAt: '2026-11-20T00:00:00Z', reviews: [{ id: 10 }] }]).fetch);
  const edited = github([{ number: 1, updatedAt: '2026-11-21T00:00:00Z', reviews: [{ id: 10, editedAt: '2026-11-21T00:00:00Z' }] }]);
  expect(await run(edited.fetch)).toMatchObject({ rounds: 1 });
  expect(edited.asked).toEqual([['node10']]);
  expect(await all('SELECT count(*) AS n FROM round')).toEqual([{ n: 1 }]);
});

test('a changed PR is read without its reviews, and its data changes only when what the page shows did', async () => {
  await run(github([{ number: 1, updatedAt: '2026-11-20T00:00:00Z', reviews: [{ id: 10 }] }]).fetch);
  const [before] = await all('SELECT stored_at FROM pr');

  const touched = github([{ number: 1, updatedAt: '2026-11-21T00:00:00Z', reviews: [{ id: 10 }] }]);
  await run(touched.fetch);
  expect(touched.asked).toEqual([[]]);
  expect(await all('SELECT stored_at FROM pr')).toEqual([before]);

  await run(github([{ number: 1, updatedAt: '2026-11-22T00:00:00Z', state: 'MERGED', reviews: [{ id: 10 }] }]).fetch);
  expect(await all('SELECT state FROM pr')).toEqual([{ state: 'MERGED' }]);
  expect(await all('SELECT stored_at FROM pr')).not.toEqual([before]);
});

test('a PR without a record is not stored, and its reviews are not read again', async () => {
  const prs = [{ number: 1, updatedAt: '2026-11-20T00:00:00Z', reviews: [{ id: 10, body: 'No record here.' }] }];
  await run(github(prs).fetch);
  expect(await all('SELECT kind FROM review')).toEqual([{ kind: 'none' }]);
  expect(await all('SELECT count(*) AS n FROM pr')).toEqual([{ n: 0 }]);
  const again = github([{ ...prs[0]!, updatedAt: '2026-11-21T00:00:00Z' }]);
  await run(again.fetch);
  expect(again.asked).toEqual([]);
});

test('stops at the budget and goes on where it stopped', async () => {
  const prs = [
    { number: 1, updatedAt: '2026-11-20T00:00:00Z', reviews: [{ id: 10 }, { id: 11 }, { id: 12 }] },
    { number: 2, updatedAt: '2026-11-21T00:00:00Z', reviews: [{ id: 20 }] },
  ];
  const budget = { pages: 2, prs: 3, reviews: 2 };
  expect(await run(github(prs).fetch, budget)).toEqual({ prs: 1, rounds: 2, more: true });
  expect(await all('SELECT read_until FROM repo')).toEqual([{ read_until: null }]);

  const second = github(prs);
  expect(await run(second.fetch, budget)).toEqual({ prs: 2, rounds: 2, more: false });
  expect(second.asked).toEqual([['node12'], ['node20']]);
  expect(await all('SELECT count(*) AS n FROM round')).toEqual([{ n: 4 }]);
  expect(await all('SELECT read_until FROM repo')).toEqual([{ read_until: '2026-11-21T00:00:00Z' }]);
});

test('a failed read is recorded per repository, and the others are still read', async () => {
  const { fetch } = github([], true);
  await runUpdate({ ...env, GITHUB_TOKEN: 't' }, fetch as unknown as typeof globalThis.fetch);
  const rows = await all('SELECT name, last_ok, last_error FROM repo ORDER BY name');
  expect(rows).toHaveLength(4);
  expect(rows.every(r => r.last_ok === null && String(r.last_error).includes('HTTP 502'))).toBe(true);
});
