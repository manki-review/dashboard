import { makeCtx, shortName } from './common';
import type { Ctx } from './common';
import { h } from './dom';
import { ago } from './format';
import { load } from './load';
import type { Loaded } from './load';
import { renderCompare } from './pages/compare';
import { renderCost } from './pages/cost';
import { renderLoops } from './pages/loops';
import { renderNoise } from './pages/noise';
import { renderOverview } from './pages/overview';
import { renderPr } from './pages/pr';
import { renderPrs } from './pages/prs';
import { renderQuality } from './pages/quality';
import { readView } from './state';
import type { View } from './state';

const NAV: [string, string][] = [['', 'Overview'], ['compare', 'Versions'], ['noise', 'Noise'], ['loops', 'Loops'], ['cost', 'Cost and speed'], ['quality', 'Outcomes']];
/** An update older than this means the scheduled reads stopped. */
const STALE_MS = 60 * 60_000;

const app = document.getElementById('app')!;
let loaded: Loaded | null = null;

function theme(view: View): 'day' | 'night' {
  const saved = localStorage.getItem('theme');
  return view.theme ?? (saved === 'day' || saved === 'night' ? saved : matchMedia('(prefers-color-scheme: dark)').matches ? 'night' : 'day');
}

function header(ctx: Ctx): HTMLElement {
  const { status, unreadable } = ctx.loaded;
  const failed = status.repos.filter(r => r.lastError).map(r => r.name).concat(status.sources.filter(s => s.lastError).map(s => s.name));
  const lastOk = status.repos.map(r => r.lastOk).filter((x): x is string => x !== null).sort().at(0) ?? null;
  const stale = lastOk === null || Date.parse(ctx.now) - Date.parse(lastOk) > STALE_MS;
  const current = theme(ctx.view);
  const setTheme = (t: 'day' | 'night') => {
    localStorage.setItem('theme', t);
    ctx.go(ctx.href({ theme: null }));
    document.documentElement.dataset.theme = t;
  };
  const health = failed.length > 0
    ? h('div', { class: 'health failed', role: 'status' }, h('span', { class: 'dot' }), `Last update failed for ${failed.map(shortName).join(', ')}`)
    : h('div', { class: `health${stale ? ' failed' : ''}`, role: 'status' }, h('span', { class: 'dot' }), stale ? `No update since ${ago(lastOk, Date.parse(ctx.now))}` : `Updated ${ago(lastOk, Date.parse(ctx.now))}`);
  const alerts = [
    ...status.repos.filter(r => r.lastError).map(r => h('div', {}, h('b', {}, `${r.name}: `), `the last read ${ago(r.lastTry, Date.parse(ctx.now))} failed (${r.lastError}). `,
      r.lastOk ? `Its data is from ${ago(r.lastOk, Date.parse(ctx.now))}.` : 'It has never been read.')),
    ...status.sources.filter(s => s.lastError).map(s => h('div', {}, h('b', {}, `${s.name}: `), `the last read failed (${s.lastError}).`)),
    ...[...unreadable].filter(name => !status.repos.find(r => r.name === name)?.lastError)
      .map(name => h('div', {}, h('b', {}, `${name}: `), 'its data could not be loaded, so it is left out instead of shown as zero. Reload to try again.')),
  ];
  return h('div', {},
    h('header', { class: 'top' }, h('div', { class: 'wrap' },
      h('a', { class: 'brand', href: ctx.href({ page: '' }), 'data-nav': true }, h('img', { src: '/manki.png', alt: '' }), 'Manki', h('span', { class: 'sub' }, 'review dashboard')),
      h('nav', { class: 'pages', 'aria-label': 'Pages' }, NAV.map(([page, label]) =>
        h('a', { href: ctx.href({ page }), 'data-nav': true, 'aria-current': ctx.view.page === page ? 'page' : null }, label))),
      health,
      h('div', { class: 'seg', role: 'group', 'aria-label': 'Theme' },
        h('button', { 'aria-pressed': String(current === 'day'), onclick: () => setTheme('day') }, 'Day'),
        h('button', { 'aria-pressed': String(current === 'night'), onclick: () => setTheme('night') }, 'Night')))),
    alerts.length ? h('div', { class: 'alert', role: 'alert' }, h('div', { class: 'wrap' }, alerts)) : null);
}

async function render(): Promise<void> {
  const view = readView(new URL(location.href));
  document.documentElement.dataset.theme = theme(view);
  if (!loaded) {
    app.replaceChildren(h('div', { class: 'loading' }, 'Loading the review data.'));
    try {
      loaded = await load();
    } catch (error) {
      app.replaceChildren(h('div', { class: 'wrap' }, h('div', { class: 'empty', role: 'alert' }, `The data could not be loaded: ${String(error)}. Reload to try again.`)));
      return;
    }
  }
  const ctx = makeCtx(view, loaded, href => {
    history.pushState(null, '', href);
    void render();
  });
  const pages: Record<string, (ctx: Ctx) => Node | Promise<Node>> = {
    '': renderOverview, compare: renderCompare, noise: renderNoise, loops: renderLoops, cost: renderCost, quality: renderQuality, prs: renderPrs, pr: renderPr,
  };
  const body = await pages[view.page]!(ctx);
  const at = `${new Date(loaded.status.at).toISOString().slice(0, 16).replace('T', ' ')} UTC`;
  app.replaceChildren(header(ctx), h('main', {}, body), h('footer', {}, h('div', { class: 'wrap' },
    h('span', {}, `Data read from the round records in Manki's reviews, as of ${at}.`),
    h('span', {}, 'Every number comes with its sample. A change is named only with 10 or more PRs on each side and a 95% range that leaves out no change.'),
    h('a', { href: 'https://github.com/manki-review/manki-dashboard', rel: 'noopener' }, 'Source and metric definitions'))));
  document.title = `Manki reviews: ${view.page ? NAV.find(([p]) => p === view.page)?.[1] ?? 'PR' : 'Overview'}`;
}

document.addEventListener('click', event => {
  const a = (event.target as Element).closest('a[data-nav]');
  if (!a || event.metaKey || event.ctrlKey || event.shiftKey || (event as MouseEvent).button !== 0) return;
  event.preventDefault();
  history.pushState(null, '', a.getAttribute('href'));
  void render().then(() => window.scrollTo(0, 0));
});
addEventListener('popstate', () => void render());
void render();
