/**
 * Reads the whole history into the local database. Run it again after an interruption and it goes on where it stopped.
 * Usage: npm run backfill
 * Reads the GitHub token from `GITHUB_TOKEN`, or from `gh auth token` when that is unset.
 */
import { execFileSync } from 'node:child_process';
import { getPlatformProxy } from 'wrangler';
import { REPOS } from '../src/config';
import { backfill } from '../src/ingest';
import { readFixRates, readPins, readReleases } from '../src/sources';

const token = process.env.GITHUB_TOKEN || execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
const { env, dispose } = await getPlatformProxy<Env>();
try {
  for (const { name } of REPOS) {
    const complete = await backfill(env.DB, fetch, token, name, {
      since: '2026-11-05T00:00:00Z', keepPoints: 1000, now: () => new Date().toISOString(), log: line => console.log(line),
    });
    if (!complete) process.exitCode = 2;
    console.log(`${name}: ${await readFixRates(env.DB, fetch, token, name)} fix rates, ${await readPins(env.DB, fetch, token, name, 100)} new pins`);
  }
  console.log(`${await readReleases(env.DB, fetch, token)} releases`);
} finally {
  await dispose();
}
