import { REPOS } from '../config';
import { byVersion } from '../metrics/data';
import { shortName, versionsOf } from './common';
import type { Ctx } from './common';
import { h } from './dom';

/**
 * The filters every page shares. Each change is a new URL. The overview's period is a length it compares with the
 * period before (`days`), the other pages' period is a range of dates (`range`).
 */
export function filters(ctx: Ctx, title: string, subtitle: string, opts: { period?: 'days' | 'range' | false; versions?: boolean } = {}): HTMLElement {
  const f = ctx.view.filter;
  const repos = f.repos ?? [];
  const toggleRepo = (name: string) => {
    const shown = repos.length ? repos : REPOS.map(r => r.name);
    const next = shown.includes(name) ? shown.filter(r => r !== name) : [...shown, name];
    ctx.go(ctx.href({ filter: { ...f, repos: next.length === REPOS.length || next.length === 0 ? [] : next } }));
  };
  const select = (label: string, value: string, options: [string, string][], onChange: (v: string) => void) =>
    h('label', {}, label, h('select', { onchange: (e: Event) => onChange((e.target as HTMLSelectElement).value) },
      options.map(([v, text]) => h('option', { value: v, selected: v === value }, text))));
  const all = ctx.loaded.data.rounds;
  const versions = versionsOf(all).map(v => v.version).sort((a, b) => byVersion(b, a));
  const classes = [...new Set(all.map(r => r.reviewClass).filter((c): c is string => c !== null))].sort();
  const finders = [...new Set(all.flatMap(r => r.findings.flatMap(x => x.finders)))].sort();
  const flags = (['incomplete', 'trivial', 'drafts', 'forced'] as const);
  return h('div', { class: 'filters' }, h('div', { class: 'wrap' },
    h('h1', {}, title, h('small', {}, subtitle)),
    h('div', { class: 'picks', role: 'group', 'aria-label': 'Repositories' }, REPOS.map(r =>
      h('button', { 'aria-pressed': String(repos.length === 0 || repos.includes(r.name)), onclick: () => toggleRepo(r.name) }, h('span', { class: 'box' }), shortName(r.name)))),
    (opts.period ?? 'range') === 'days'
      ? select('Period', String(ctx.view.days), [['7', 'Last 7 days'], ['14', 'Last 14 days'], ['28', 'Last 28 days'], ['56', 'Last 56 days']],
        v => ctx.go(ctx.href({ days: Number(v), filter: { ...f, from: undefined, to: undefined } })))
      : opts.period === false ? null : rangeSelect(ctx, select),
    opts.versions === false ? null : select('Version', f.versions?.[0] ?? '', [['', 'All versions'], ...versions.map(v => [v, v] as [string, string])],
      v => ctx.go(ctx.href({ filter: { ...f, versions: v ? [v] : [] } }))),
    select('Review class', f.classes?.[0] ?? '', [['', 'All classes'], ...classes.map(c => [c, c] as [string, string])],
      v => ctx.go(ctx.href({ filter: { ...f, classes: v ? [v] : [] } }))),
    select('Finder', f.finder ?? '', [['', 'All finders'], ...finders.map(c => [c, c] as [string, string])],
      v => ctx.go(ctx.href({ filter: { ...f, finder: v || undefined } }))),
    h('div', { class: 'picks', role: 'group', 'aria-label': 'Also count' }, flags.map(flag =>
      h('button', { 'aria-pressed': String(Boolean(f[flag])), title: `Also count ${flag} rounds`, onclick: () => ctx.go(ctx.href({ filter: { ...f, [flag]: !f[flag] } })) },
        h('span', { class: 'box' }), flag === 'drafts' ? 'drafts' : flag))),
    f.finder ? h('p', { class: 'filter-note' }, `Finder ${f.finder}: findings and fix rates count only its findings. Rounds, cost and time are not split by finder.`) : null));
}


const DAY_MS = 86_400_000;

/** A period of dates for the detail pages: all time, the last N days, or the range a link brought. */
function rangeSelect(ctx: Ctx, select: (label: string, value: string, options: [string, string][], onChange: (v: string) => void) => HTMLElement): HTMLElement {
  const f = ctx.view.filter;
  const today = Date.parse(`${ctx.now.slice(0, 10)}T00:00:00.000Z`);
  const lengths = [7, 14, 28, 56];
  const days = f.from && !f.to ? Math.round((today + DAY_MS - Date.parse(f.from)) / DAY_MS) : null;
  const current = !f.from && !f.to ? '' : days !== null && lengths.includes(days) ? String(days) : 'custom';
  const options: [string, string][] = [['', 'All time'], ...lengths.map(n => [String(n), `Last ${n} days`] as [string, string])];
  if (current === 'custom') options.push(['custom', `${f.from?.slice(0, 10) ?? 'start'} to ${f.to?.slice(0, 10) ?? 'now'}`]);
  return select('Period', current, options, v => {
    if (v === 'custom') return;
    const from = v ? new Date(today + DAY_MS - Number(v) * DAY_MS).toISOString() : undefined;
    ctx.go(ctx.href({ filter: { ...f, from, to: undefined } }));
  });
}
