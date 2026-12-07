import type { Filter } from '../metrics/data';

/** Everything a view depends on, kept in the URL so a view can be shared. */
export interface View {
  page: string;
  /** The PR the PR page shows. */
  pr: { repo: string; number: number } | null;
  filter: Filter;
  /** The length in days of the period the overview compares with the one before. */
  days: number;
  /** The two sides the comparison shows: a version such as 7.8.2, or a minor series such as 7.8 for every 7.8.x. */
  before: string | null;
  after: string | null;
  theme: 'day' | 'night' | null;
}

export const PAGES = ['', 'compare', 'noise', 'loops', 'cost', 'quality', 'prs', 'pr'] as const;
const FLAGS = ['incomplete', 'trivial', 'drafts', 'forced'] as const;
const VERSION = /^\d+\.\d+\.\d+$/;

/** Reads the view from a URL. Unknown values are dropped, never trusted. */
export function readView(url: URL): View {
  const q = url.searchParams;
  const [, page = '', owner, name, number] = url.pathname.split('/');
  const list = (key: string) => q.get(key)?.split(',').filter(Boolean) ?? [];
  const date = (key: string) => /^\d{4}-\d{2}-\d{2}$/.test(q.get(key) ?? '') ? `${q.get(key)}T00:00:00.000Z` : undefined;
  const version = (key: string) => /^\d+\.\d+(\.\d+)?$/.test(q.get(key) ?? '') ? q.get(key) : null;
  const theme = q.get('theme');
  const days = Number(q.get('days'));
  const filter: Filter = {
    repos: list('repo'), versions: list('version').filter(v => VERSION.test(v)), classes: list('class'),
    from: date('from'), to: date('to'), finder: q.get('finder') || undefined,
  };
  for (const flag of FLAGS) if (q.get(flag) === '1') filter[flag] = true;
  return {
    page: (PAGES as readonly string[]).includes(page) ? page : '',
    pr: page === 'pr' && owner && name && /^\d+$/.test(number ?? '') ? { repo: `${owner}/${name}`, number: Number(number) } : null,
    filter, days: [7, 14, 28, 56].includes(days) ? days : 14, before: version('before'), after: version('after'),
    theme: theme === 'day' || theme === 'night' ? theme : null,
  };
}

/** Writes a view as a path and query, leaving out what is at its default. */
export function viewHref(view: View): string {
  const q = new URLSearchParams();
  const f = view.filter;
  if (f.repos?.length) q.set('repo', f.repos.join(','));
  if (f.versions?.length) q.set('version', f.versions.join(','));
  if (f.classes?.length) q.set('class', f.classes.join(','));
  if (f.from) q.set('from', f.from.slice(0, 10));
  if (f.to) q.set('to', f.to.slice(0, 10));
  if (f.finder) q.set('finder', f.finder);
  for (const flag of FLAGS) if (f[flag]) q.set(flag, '1');
  if (view.days !== 14) q.set('days', String(view.days));
  if (view.before) q.set('before', view.before);
  if (view.after) q.set('after', view.after);
  if (view.theme) q.set('theme', view.theme);
  const path = view.page === 'pr' && view.pr ? `/pr/${view.pr.repo}/${view.pr.number}` : `/${view.page}`;
  const query = q.toString();
  return query ? `${path}?${query}` : path;
}
