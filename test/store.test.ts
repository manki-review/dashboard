import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { beforeAll, expect, test } from 'vitest';
import { parseReview } from '../src/record/parse';
import type { RawReview, Round } from '../src/record/parse';
import { roundStatements } from '../src/store';
import fixture from './fixtures/v7.7.json';

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS));

const count = async (table: string) => (await env.DB.prepare(`SELECT count(*) AS n FROM ${table}`).first<{ n: number }>())!.n;
const save = (round: Round, raw: Uint8Array | null) => env.DB.batch(roundStatements(env.DB, round, raw, '2026-11-25T00:00:00Z'));

test('reading a review twice leaves one round, and an edit replaces its findings', async () => {
  const result = parseReview(fixture.repo, fixture.pr, fixture.review as RawReview);
  if (result.kind !== 'round') throw new Error(result.kind);
  const { round } = result;
  await save(round, new Uint8Array([1, 2]));
  await save(round, new Uint8Array([1, 2]));
  expect(await count('round')).toBe(1);
  expect(await count('finding')).toBe(round.findings.length);

  const row = await env.DB.prepare('SELECT facts FROM finding WHERE idx = 0').first<{ facts: string }>();
  expect(JSON.parse(row!.facts)).toMatchObject({ severity: round.findings[0]!.severity, place: round.findings[0]!.place });

  await save({ ...round, findings: round.findings.slice(0, 1) }, null);
  expect(await count('round')).toBe(1);
  expect(await count('finding')).toBe(1);
});
