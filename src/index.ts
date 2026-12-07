import { BUDGET, PINS_PER_RUN, REPOS, SINCE } from './config';
import { recordFailure, recordSuccess } from './ingest';
import { refreshWeeks, serveData } from './serve';
import { readFixRates, readPins, readReleases } from './sources';
import { updateRepo } from './update';

const now = () => new Date().toISOString();

/** Runs every read of one scheduled run. A failed repository is recorded and the others go on. */
export async function runUpdate(env: Env, fetch: typeof globalThis.fetch): Promise<void> {
  for (const { name } of REPOS) {
    try {
      const result = await updateRepo(env.DB, fetch, env.GITHUB_TOKEN, name, { since: SINCE, budget: BUDGET, now });
      await readFixRates(env.DB, fetch, env.GITHUB_TOKEN, name, now());
      await readPins(env.DB, fetch, env.GITHUB_TOKEN, name, PINS_PER_RUN);
      console.log(JSON.stringify({ repo: name, ...result }));
    } catch (error) {
      await recordFailure(env.DB, name, now(), error);
      console.error(JSON.stringify({ repo: name, error: String(error) }));
    }
  }
  try {
    await readReleases(env.DB, fetch, env.GITHUB_TOKEN);
    await recordSuccess(env.DB, 'releases', now(), null).run();
  } catch (error) {
    await recordFailure(env.DB, 'releases', now(), error);
  }
  await refreshWeeks(env.DB).run();
}

export default {
  async fetch(request, env, ctx): Promise<Response> {
    return await serveData(request, env.DB, ctx, now) ?? env.ASSETS.fetch(request);
  },
  async scheduled(_controller, env): Promise<void> {
    await runUpdate(env, fetch);
  },
} satisfies ExportedHandler<Env>;
