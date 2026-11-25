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
interface ReviewNode { fullDatabaseId: string; state: string; submittedAt: string | null; author: Actor | null; body: string }
interface CommentNode { author: Actor | null; body: string }
interface ThreadNode { isResolved: boolean; isOutdated: boolean; first: { nodes: CommentNode[] }; last: { nodes: CommentNode[] } }
interface PrNode {
  number: number; title: string; author: Actor | null; state: PrData['state']; isDraft: boolean; createdAt: string; mergedAt: string | null;
  closedAt: string | null; updatedAt: string; additions: number; deletions: number; reviews: Page<ReviewNode>; reviewThreads: Page<ThreadNode>;
}

const REVIEWS = 'pageInfo { hasNextPage endCursor } nodes { fullDatabaseId state submittedAt author { login __typename } body }';
const THREADS = `pageInfo { hasNextPage endCursor } nodes { isResolved isOutdated
  first: comments(first: 1) { nodes { author { login __typename } body } }
  last: comments(last: 8) { nodes { author { login __typename } body } } }`;

const PAGE = `query($owner: String!, $name: String!, $after: String) {
  rateLimit { remaining resetAt }
  repository(owner: $owner, name: $name) {
    pullRequests(first: 10, after: $after, orderBy: { field: UPDATED_AT, direction: DESC }) {
      pageInfo { hasNextPage endCursor }
      nodes { number title author { login __typename } state isDraft createdAt mergedAt closedAt updatedAt additions deletions
        reviews(first: 50) { ${REVIEWS} } reviewThreads(first: 50) { ${THREADS} } }
    }
  }
}`;

const MORE = (field: 'reviews' | 'reviewThreads') => `query($owner: String!, $name: String!, $number: Int!, $after: String) {
  repository(owner: $owner, name: $name) { pullRequest(number: $number) { ${field}(first: 50, after: $after) { ${field === 'reviews' ? REVIEWS : THREADS} } } }
}`;

async function graphql<T>(fetch: Fetch, token: string, query: string, variables: object): Promise<T> {
  const res = await fetch('https://api.github.com/graphql', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'dashboard' },
    body: JSON.stringify({ query, variables }),
  });
  if (!res.ok) throw new Error(`GitHub answered HTTP ${res.status}`);
  const body = await res.json() as { data?: T; errors?: { message: string }[] };
  if (body.errors?.length || !body.data) throw new Error(`GitHub refused the query: ${body.errors?.[0]?.message ?? 'no data'}`);
  return body.data;
}

/** GraphQL names a bot without the suffix its REST login has. */
const login = (a: Actor | null): string | null => a && (a.__typename === 'Bot' ? `${a.login}[bot]` : a.login);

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

  const rest = async <T>(pr: PrNode, field: 'reviews' | 'reviewThreads', first: Page<T>): Promise<T[]> => {
    const all = [...first.nodes];
    for (let page = first; page.pageInfo.hasNextPage;) {
      const more = await graphql<{ repository: { pullRequest: Record<string, Page<T>> } }>(
        fetch, token, MORE(field), { owner, name, number: pr.number, after: page.pageInfo.endCursor });
      page = more.repository.pullRequest[field]!;
      all.push(...page.nodes);
    }
    return all;
  };

  const prs: PrData[] = [];
  for (const pr of nodes) {
    const reviews = await rest(pr, 'reviews', pr.reviews);
    const threads = await rest(pr, 'reviewThreads', pr.reviewThreads);
    const comment = (c: CommentNode) => ({ author: login(c.author), body: c.body });
    prs.push({
      repo, number: pr.number, title: cleanText(pr.title), author: login(pr.author), state: pr.state, draft: pr.isDraft, createdAt: pr.createdAt,
      mergedAt: pr.mergedAt, closedAt: pr.closedAt, updatedAt: pr.updatedAt, additions: pr.additions, deletions: pr.deletions,
      reviews: reviews.map(r => ({
        id: Number(r.fullDatabaseId), state: r.state, submitted_at: r.submittedAt, body: r.body,
        user: r.author && { login: login(r.author)!, type: r.author.__typename },
      })),
      threads: threads.flatMap(t => mankiThread(t.first.nodes[0] && comment(t.first.nodes[0]), t.last.nodes.map(comment), t.isResolved, t.isOutdated) ?? []),
    });
  }
  return { prs, next: pageInfo.hasNextPage ? pageInfo.endCursor : null, remaining: data.rateLimit.remaining, resetAt: data.rateLimit.resetAt };
}
