/** The repositories the dashboard reads. Adding one is one line here. `unreleased` marks a repository that reviews itself with the code of each PR. */
export const REPOS = [
  { name: 'manki-review/manki', unreleased: true },
  { name: 'manki-review/token-service', unreleased: false },
  { name: 'dashpay/rust-dashcore', unreleased: false },
] as const;

/** PRs last updated before this hold no round record worth reading. */
export const SINCE = '2026-11-05T00:00:00Z';

/** How much one run may do per repository, so it stays inside a Worker's limits on CPU time and subrequests. */
export interface Budget {
  /** Pages of updated PRs to list. */
  pages: number;
  /** PRs to read in full. */
  prs: number;
  /** Review bodies to read and parse. */
  reviews: number;
}

/** How much one scheduled run reads per repository. A run must stay under 10 ms of CPU time and 50 subrequests. */
export const BUDGET: Budget = { pages: 2, prs: 3, reviews: 4 };

/** Pin commits read per repository and run. */
export const PINS_PER_RUN = 2;
