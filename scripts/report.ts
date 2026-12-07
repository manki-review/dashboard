/**
 * Prints every metric of the local database. Usage: npm run report -- <repo> [<version before> <version after>]
 */
import { getPlatformProxy } from 'wrangler';
import { loadDataset } from '../src/dataset';
import { selectRounds } from '../src/metrics/data';
import { METRICS } from '../src/metrics/metrics';
import { compare, estimate } from '../src/metrics/stats';
import type { Estimate } from '../src/metrics/stats';

const [repo, before, after] = process.argv.slice(2);
if (!repo) throw new Error('Usage: npm run report -- <repo> [<version before> <version after>]');
const { env, dispose } = await getPlatformProxy<Env>();
const data = await loadDataset(env.DB);
await dispose();

const show = (e: Estimate) => e.value === null ? 'unknown' : `${e.value.toFixed(2)}${e.low === null ? '' : ` (${e.low.toFixed(2)} to ${e.high!.toFixed(2)})`}, ${e.prs} PRs, ${e.used} of ${e.total}`;
const parts = (versions?: string[]) => METRICS.map(m => ({ m, ...m.parts(selectRounds(data.rounds, { repos: [repo], ...(versions && { versions }) }), data) }));
if (before && after) {
  const [a, b] = [parts([before]), parts([after])];
  for (const [i, { m }] of a.entries()) {
    const c = compare(a[i]!.parts, a[i]!.total, b[i]!.parts, b[i]!.total);
    console.log(`${m.label}: ${show(c.before)} | ${show(c.after)} | ${c.conclusion}`);
  }
} else {
  for (const { m, parts: p, total } of parts()) console.log(`${m.label}: ${show(estimate(p, total))}`);
}
