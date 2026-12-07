# Manki dashboard

A live dashboard of how [Manki](https://github.com/manki-review/manki) reviews develop over time and across releases, per repository. It answers one question first: did a release make reviews better or worse, and on which repository?

It is a Cloudflare Worker with a D1 database. Every 15 minutes it reads the round records Manki leaves in its reviews, stores them, and serves them as small JSON files. The page computes every metric in the browser from those files. Nothing in this project calls a language model.

## Pages

- **Overview**: one column per repository, comparing the last 7 to 56 days with the same length before. Each metric shows its value, the change with its 95% range, the sample, and a line per version.
- **Versions**: a scorecard of every metric for two versions, or two minor series such as `7.8.x`, on one repository.
- **Noise**: posted warnings and notes per week, the share fixed by severity, finder and category, the findings the filters left out, and the trigger scores of warnings.
- **Loops**: rounds per PR, PRs done in one round, and what each round of the longest loops added.
- **Cost and speed**: cost per round and per PR, cost by stage and by model, minutes per round, runner waits, failed calls and retries.
- **Outcomes**: how PRs and threads ended, held approvals, dismissed verdicts and late findings.
- **PRs** and **PR**: the PRs behind any number, and the round timeline of one PR.

Every filter (repository, period, version, review class, finder and the four kinds of rounds left out by default) lives in the URL, so a view can be shared as a link.

## Metrics

A metric is a ratio summed over PRs: for example rounds per PR is all rounds over all finished PRs. Its 95% range comes from a bootstrap that resamples whole PRs 2000 times, so rounds of one PR never count as independent.

A change is named better or worse only when each side has at least 10 PRs and the range of the change leaves out zero. Anything else says "too little data". Every number on the page comes with its sample.

| Metric | Counts | Over |
| --- | --- | --- |
| Rounds per PR | rounds | finished PRs |
| Done in one round | PRs with one round | finished PRs |
| Rounds to first approval | rounds up to the first approval GitHub shows | finished PRs that got one |
| Posted blockers, warnings, notes per round | posted findings of that severity | rounds from 7.5.0 on |
| Blockers and warnings fixed | findings the fix-rate line counts as fixed | merged PRs with a fix-rate line |
| Late blockers and warnings | new findings on code an earlier round had read | follow-up rounds whose record can say so |
| Cost per round, cost per PR | cost at public prices | rounds or PRs with a cost (from 6.1) |
| Minutes per round | time the review ran | rounds that record it |
| Minutes before a round starts | runner wait | rounds from 7.4 on |
| Input read from cache | cached input tokens | input tokens, which already include the cache |
| Failed model calls | failed calls | calls |
| Rounds that ended ready | ready rounds | rounds |
| Approvals held | ready rounds posted as a comment | ready rounds with an approve verdict |

Rules that keep the numbers honest:

- A PR reviewed by more than one version counts for rounds on each version, but for no per-PR metric of a single version.
- Open PRs count for per-round metrics only, since they may get more rounds.
- Incomplete, trivial, draft and forced rounds are left out unless picked.
- `manki-review/manki` reviews itself with the code of each PR, so its versions include unreleased changes and are marked as such.
- A held approval keeps the approve verdict in the record but GitHub shows it as a comment. Only an approval GitHub shows, or later dismissed, counts as one.
- A finding whose record does not say where it was posted shows as unknown, never as zero.
- A repository whose last read failed, or that was never read, is shown as unreadable, never as zero.

## Sources

All sources are public and read with a GitHub token that can read public repositories only.

- **Round records**: the review bodies of the `manki-review[bot]` account on each PR. Only reviews by that account are read. The record is decompressed with a size cap, validated field by field, and stored. Titles and texts from PRs are treated as untrusted and only ever shown as text.
- **Fix rates**: `metrics/fix-rate.jsonl` of each repository in [`manki-review/review-memory`](https://github.com/manki-review/review-memory).
- **Releases**: the releases of `manki-review/manki`.
- **Pins**: the Manki version each commit of `.github/workflows/manki.yml` names.

The parsing of round records is copied from Manki itself by `npm run sync-manki -- <commit sha>`, and CI fails when the copy no longer matches the commit its header names. Benchmark results are not part of the dashboard.

## Run it locally

```sh
npm ci
npm run migrate          # create the local database
npm run backfill         # read every PR since `SINCE` in src/config.ts, about 6 minutes
npm run dev              # http://localhost:8787
```

The backfill reads the token from `GITHUB_TOKEN`, or from `gh auth token` when that is unset. `npm run report -- <owner/repo> [<before> <after>]` prints every metric of the local database.

To run the scheduled update locally, give the Worker the token through the environment and call the handler:

```sh
CLOUDFLARE_INCLUDE_PROCESS_ENV=true GITHUB_TOKEN="$(gh auth token)" npx wrangler dev --test-scheduled --env-file /dev/null
curl "http://localhost:8787/cdn-cgi/handler/scheduled?cron=*/15+*+*+*+*"
```

`npm run typecheck` and `npm test` are what CI runs.

## Add a repository

1. Check that the repository is public and reviewed by Manki.
2. Add one line to `REPOS` in `src/config.ts`. Set `unreleased: true` only for a repository that reviews itself with the code of each PR.
3. Backfill it: `npm run backfill` locally, or `npm run backfill -- --remote` for the deployed database. The scheduled update then keeps it current.

A repository needs no other setting. Its fix rates appear once `manki-review/review-memory` holds its `fix-rate.jsonl`.

## Deploy

The dashboard runs at https://manki-dashboard.dustinface.me as the Worker `manki-dashboard`, with the D1 database `manki-dashboard`. `wrangler.jsonc` pins the Cloudflare account, so no command reaches another account the same login sees.

Deploys run from GitHub Actions on a push to `main` that touches the Worker or its page, and wait for the owner to approve the `production` environment. The deploy token can change this Worker only, not the database, so a migration is applied by hand before its PR is merged: `npx wrangler d1 migrations apply DB --remote`.

One-time setup, already done:

1. Created the database with `npx wrangler d1 create manki-dashboard`, applied the migrations, and backfilled it with `npm run backfill -- --remote`. Both use the wrangler login of this machine.
2. Deployed the Worker once by hand with `npx wrangler deploy`, which created the Worker and its custom domain. A token scoped to one Worker can only be made for a Worker that exists.
3. Created a Cloudflare account API token with the Workers role Editor on the Worker `manki-dashboard` only, and Zone, Workers Routes, Edit on the zone `dustinface.me` for the custom domain. It is the secret `CLOUDFLARE_API_TOKEN` of the `production` environment, which has the owner as required reviewer.
4. Set a fine-grained GitHub token with read access to public repositories only on the Worker: `npx wrangler secret put GITHUB_TOKEN`.

The status line at the top of the page shows when the data was last updated, and warns when the last read of a repository failed or the update is more than an hour old.

## Limits

The Worker runs on the Cloudflare free plan. One scheduled run reads at most 2 pages of updated PRs, 3 PRs and 4 review bodies per repository (`BUDGET` in `src/config.ts`), so it stays inside 10 ms of CPU time and 50 subrequests. A larger burst of reviews is read over the following runs.
