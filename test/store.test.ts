import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, expect, test } from 'vitest';
import { parseReview } from '../src/record/parse';
import type { RawReview } from '../src/record/parse';
import { saveRound } from '../src/store';
import fixture from './fixtures/v7.7.json';

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS));

const count = async (table: string) => (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;

test('reading a review twice leaves one round, and an edit replaces its findings', async () => {
  const result = parseReview(fixture.repo, fixture.pr, fixture.review as RawReview);
  if (result.kind !== 'round') throw new Error(result.kind);
  const { round } = result;
  await saveRound(env.DB, round, new Uint8Array([1, 2]));
  await saveRound(env.DB, round, new Uint8Array([1, 2]));
  expect(await count('round')).toBe(1);
  expect(await count('finding')).toBe(round.findings.length);

  const row = await env.DB.prepare('SELECT facts FROM finding WHERE idx = 0').first<{ facts: string }>();
  expect(JSON.parse(row!.facts)).toMatchObject({ severity: round.findings[0]!.severity, place: round.findings[0]!.place });

  await saveRound(env.DB, { ...round, findings: round.findings.slice(0, 1) }, null);
  expect(await count('round')).toBe(1);
  expect(await count('finding')).toBe(1);
});
