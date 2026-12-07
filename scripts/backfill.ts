/**
 * Reads the whole history into the database. Run it again after an interruption and it goes on where it stopped.
 * Usage: npm run backfill [-- --remote]
 * Writes to the local database, or with `--remote` to the deployed one through the `remote` environment of
 * `wrangler.jsonc`. Reads the GitHub token from `GITHUB_TOKEN`, or from `gh auth token` when that is unset.
 */
import { execFileSync } from 'node:child_process';
import { getPlatformProxy } from 'wrangler';
import { REPOS, SINCE } from '../src/config';
import { backfill } from '../src/ingest';
import { refreshWeeks } from '../src/serve';
import { readFixRates, readPins, readReleases } from '../src/sources';

const remote = process.argv.includes('--remote');
const token = process.env.GITHUB_TOKEN || execFileSync('gh', ['auth', 'token'], { encoding: 'utf8' }).trim();
const now = () => new Date().toISOString();
const { env, dispose } = await getPlatformProxy<Env>(remote ? { environment: 'remote' } : {});
try {
  for (const { name } of REPOS) {
    const complete = await backfill(env.DB, fetch, token, name, { since: SINCE, keepPoints: 1000, now, log: line => console.log(line) });
    if (!complete) process.exitCode = 2;
    const fixes = await readFixRates(env.DB, fetch, token, name, now());
    console.log(`${name}: ${fixes ?? 'unchanged'} fix rates, ${await readPins(env.DB, fetch, token, name, 100)} new pins`);
  }
  console.log(`${await readReleases(env.DB, fetch, token) ?? 'unchanged'} releases`);
  await refreshWeeks(env.DB).run();
} finally {
  await dispose();
}
