import { cleanText } from './record/clean';
import type { RawReview } from './record/parse';
import { mankiThread } from './threads';
import type { Thread } from './threads';

/** What GitHub says about one PR, with its reviews and the threads Manki opened. */
export interface PrData {
  repo: string;
  number: number;
  title: string;
  author: string | null;
  state: 'OPEN' | 'MERGED' | 'CLOSED';
  draft: boolean;
  createdAt: string;
  mergedAt: string | null;
  closedAt: string | null;
  updatedAt: string;
  additions: number;
  deletions: number;
  reviews: RawReview[];
  threads: Thread[];
}

export type Fetch = (url: string, init: RequestInit) => Promise<Response>;

interface Actor { login: string; __typename: string }
interface Page<T> { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: T[] }
interface ReviewNode { fullDatabaseId: string; state: string; submittedAt: string | null; lastEditedAt: string | null; author: Actor | null; body: string }
interface CommentNode { author: Actor | null; body: string }
interface ThreadNode { isResolved: boolean; isOutdated: boolean; first: { nodes: CommentNode[] }; last: { nodes: CommentNode[] } }
interface PrFields {
  number: number; title: string; author: Actor | null; state: PrData['state']; isDraft: boolean; createdAt: string; mergedAt: string | null;
  closedAt: string | null; updatedAt: string; additions: number; deletions: number; reviewThreads: Page<ThreadNode>;
}
interface PrNode extends PrFields { reviews: Page<ReviewNode> }

const PR = 'number title author { login __typename } state isDraft createdAt mergedAt closedAt updatedAt additions deletions';
const REVIEW = 'fullDatabaseId state submittedAt lastEditedAt author { login __typename } body';
/** A review without its body, enough to tell whether it was read before. */
const REVIEW_STAMP = 'id fullDatabaseId lastEditedAt author { login __typename }';
const THREAD = `isResolved isOutdated
  first: comments(first: 1) { nodes { author { login __typename } body } }
  last: comments(last: 8) { nodes { author { login __typename } body } }`;
const pageOf = (fields: string) => `pageInfo { hasNextPage endCursor } nodes { ${fields} }`;

const PAGE = `query($owner: String!, $name: String!, $after: String) {
  rateLimit { remaining resetAt }
  repository(owner: $owner, name: $name) {
    pullRequests(first: 10, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { ${PR} reviews(first: 50) { ${pageOf(REVIEW)} } reviewThreads(first: 50) { ${pageOf(THREAD)} } }
    }
  }
}`;

const UPDATED = `query($q: String!, $after: String) {
  rateLimit { remaining resetAt }
  search(query: $q, type: ISSUE, first: 25, after: $after) {
    pageInfo { hasNextPage endCursor }
    nodes { ... on PullRequest { number updatedAt reviews(first: 100) { ${pageOf(REVIEW_STAMP)} } } }
  }
}`;

const DETAIL = `query($owner: String!, $name: String!, $number: Int!, $ids: [ID!]!) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${PR} reviewThreads(first: 50) { ${pageOf(THREAD)} } } }
  nodes(ids: $ids) { ... on PullRequestReview { ${REVIEW} } }
}`;

const MORE = (field: 'reviews' | 'reviewThreads', fields: string) => `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${field}(first: 50, after: $after) { ${pageOf(fields)} } } }
}`;

async function graphql<T>(fetch: Fetch, token: string, query: string, variables: object): Promise<T> {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'manki-review/dashboard' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
  const body = await res.json() as { data?: T; errors?: { message: string }[] };
  if (body.errors?.length || !body.data) throw new Error(`GitHub refused the query: ${body.errors?.[0]?.message ?? 'no data'}`);
  return body.data;
}

/** GraphQL names a bot without the suffix its REST login has. */
const login = (a: Actor | null): string | null => a && (a.__typename === 'Bot' ? `${a.login}[bot]` : a.login);

/** Reads the pages after `first` of one PR's reviews or threads. */
async function rest<T>(fetch: Fetch, token: string, repo: string, number: number, field: 'reviews' | 'reviewThreads', fields: string, first: Page<T>): Promise<T[]> {
  const [owner, name] = repo.split('/') as [string, string];
  const all = [...first.nodes];
  for (let page = first; page.pageInfo.hasNextPage;) {
    const more = await graphql<{ repository: { pullRequest: Record<string, Page<T>> } }>(
      fetch, token, MORE(field, fields), { owner, name, number, after: page.pageInfo.endCursor });
    page = more.repository.pullRequest[field]!;
    all.push(...page.nodes);
  }
  return all;
}

const rawReview = (r: ReviewNode): RawReview => ({
  id: Number(r.fullDatabaseId), state: r.state, submitted_at: r.submittedAt, edited_at: r.lastEditedAt, body: r.body,
  user: r.author && { login: login(r.author)!, type: r.author.__typename },
});

async function prData(fetch: Fetch, token: string, repo: string, pr: PrFields, reviews: ReviewNode[]): Promise<PrData> {
  const threads = await rest(fetch, token, repo, pr.number, 'reviewThreads', THREAD, pr.reviewThreads);
  const comment = (c: CommentNode) => ({ author: login(c.author), body: c.body });
  return {
    repo, number: pr.number, title: cleanText(pr.title), author: login(pr.author), state: pr.state, draft: pr.isDraft, createdAt: pr.createdAt,
    mergedAt: pr.mergedAt, closedAt: pr.closedAt, updatedAt: pr.updatedAt, additions: pr.additions, deletions: pr.deletions,
    reviews: reviews.map(rawReview),
    threads: threads.flatMap(t => mankiThread(t.first.nodes[0] && comment(t.first.nodes[0]), t.last.nodes.map(comment), t.isResolved, t.isOutdated) ?? []),
  };
}

export interface PrPage {
  prs: PrData[];
  next: string | null;
  remaining: number;
  resetAt: string;
}

/** Reads one page of a repository's PRs, the last updated first. Any part that cannot be read throws, so nothing is stored half. */
export async function fetchPrPage(fetch: Fetch, token: string, repo: string, after: string | null): Promise<PrPage> {
  const [owner, name] = repo.split('/') as [string, string];
  const data = await graphql<{ rateLimit: { remaining: number; resetAt: string }; repository: { pullRequests: Page<PrNode> } | null }>(
    fetch, token, PAGE, { owner, name, after });
  if (!data.repository) throw new Error(`${repo} cannot be read`);
  const { pageInfo, nodes } = data.repository.pullRequests;
  const prs: PrData[] = [];
  for (const pr of nodes) prs.push(await prData(fetch, token, repo, pr, await rest(fetch, token, repo, pr.number, 'reviews', REVIEW, pr.reviews)));
  return { prs, next: pageInfo.hasNextPage ? pageInfo.endCursor : null, remaining: data.rateLimit.remaining, resetAt: data.rateLimit.resetAt };
}

/** A review as the list of updated PRs shows it, without its body. */
export interface ReviewStamp { nodeId: string; id: number; editedAt: string | null; author: string | null }

export interface UpdatedPage {
  prs: { number: number; updatedAt: string; reviews: ReviewStamp[] }[];
  next: string | null;
  remaining: number;
}

interface StampNode { id: string; fullDatabaseId: string; lastEditedAt: string | null; author: Actor | null }

/** Lists the PRs of `repo` updated at or after `since`, the oldest update first, with their reviews but no bodies. */
export async function fetchUpdated(fetch: Fetch, token: string, repo: string, since: string, after: string | null): Promise<UpdatedPage> {
  const data = await graphql<{ rateLimit: { remaining: number }; search: Page<{ number?: number; updatedAt: string; reviews: Page<StampNode> }> }>(
    fetch, token, UPDATED, { q: `repo:${repo} is:pr updated:>=${since.replace(/\.\d+Z$/, 'Z')} sort:updated-asc`, after });
  const prs = [];
  for (const pr of data.search.nodes) {
    if (pr.number === undefined) continue;
    const reviews = await rest(fetch, token, repo, pr.number, 'reviews', REVIEW_STAMP, pr.reviews);
    prs.push({
      number: pr.number, updatedAt: pr.updatedAt,
      reviews: reviews.map(r => ({ nodeId: r.id, id: Number(r.fullDatabaseId), editedAt: r.lastEditedAt, author: login(r.author) })),
    });
  }
  return { prs, next: data.search.pageInfo.hasNextPage ? data.search.pageInfo.endCursor : null, remaining: data.rateLimit.remaining };
}

/** Reads one PR with its threads and the reviews `reviewIds` names by node id. */
export async function fetchPr(fetch: Fetch, token: string, repo: string, number: number, reviewIds: string[]): Promise<PrData> {
  const [owner, name] = repo.split('/') as [string, string];
  const data = await graphql<{ repository: { pullRequest: PrFields | null } | null; nodes: (ReviewNode | null)[] }>(
    fetch, token, DETAIL, { owner, name, number, ids: reviewIds });
  const pr = data.repository?.pullRequest;
  if (!pr) throw new Error(`${repo}#${number} cannot be read`);
  return prData(fetch, token, repo, pr, data.nodes.flatMap(n => n && n.fullDatabaseId ? [n] : []));
}
