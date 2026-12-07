import { REPOS } from '../../config';
import type { RoundRow } from '../../metrics/data';
import { METRICS } from '../../metrics/metrics';
import type { Metric } from '../../metrics/metrics';
import { compare, estimate, MIN_PRS } from '../../metrics/stats';
import type { Comparison, Estimate } from '../../metrics/stats';
import { timeChart } from '../charts';
import { arrowIcon, judge, leftOutNote, metric, repoConfig, rounds, section, shortName, sideLabel, sideVersions, versionsOf } from '../common';
import type { Ctx, Kind } from '../common';
import { h, s } from '../dom';
import { filters } from '../filters';
import { change, day, plural, sample, value } from '../format';

const GROUPS: { title: string; ids: string[] }[] = [
  { title: 'Review loops', ids: ['rounds_per_pr', 'one_round', 'rounds_to_approval'] },
  { title: 'Noise', ids: ['warnings', 'blockers', 'notes', 'fix_rate'] },
  { title: 'Missed and outcomes', ids: ['late', 'ready', 'held'] },
  { title: 'Cost and speed', ids: ['cost_round', 'cost_pr', 'minutes', 'queue', 'cache', 'failed'] },
];

/** The two sides a repository is compared on by default: its two newest versions with 10 or more rounds. */
function defaultSides(list: RoundRow[]): [string | null, string | null] {
  const counted = versionsOf(list).filter(v => v.rounds >= 10).map(v => v.version);
  return [counted.at(-2) ?? null, counted.at(-1) ?? null];
}

function compareSides(ctx: Ctx, list: RoundRow[], before: string, after: string) {
  const all = versionsOf(list).map(v => v.version);
  const [a, b] = [sideVersions(before, all), sideVersions(after, all)].map(v => list.filter(r => r.version !== null && v.includes(r.version)));
  return METRICS.map(m => {
    const [x, y] = [m.parts(a!, ctx.data), m.parts(b!, ctx.data)];
    const c = compare(x.parts, x.total, y.parts, y.total);
    return { m, c, v: judge(m, c) };
  });
}

function changeCell(m: Metric, c: Comparison, kind: Kind, max: number): HTMLElement {
  const pos = (rel: number) => 50 + Math.max(-1, Math.min(1, rel / max)) * 50;
  const base = c.before.value;
  const track = h('div', { class: 'track', 'aria-hidden': 'true' },
    h('div', { class: 'base' }), h('div', { class: 'gridl', style: 'left:25%' }), h('div', { class: 'gridl', style: 'left:75%' }), h('div', { class: 'zero' }));
  let text: HTMLElement;
  if (c.change === null) {
    track.append(h('div', { class: 'no-bar' }, h('span', {}, 'Unknown on one side')));
    text = h('div', { class: 'chg' }, 'No change can be worked out');
  } else if (!base) {
    track.append(h('div', { class: 'no-bar' }, h('span', {}, c.change === 0 ? 'Zero on both sides' : 'Was zero, no relative change')));
    text = h('div', { class: 'chg' }, h('b', {}, change(m.unit, c.change)), c.low === null ? '' : `range ${change(m.unit, c.low)} to ${change(m.unit, c.high)}`);
  } else {
    const rel = (c.change / base) * 100;
    if (c.low !== null && c.high !== null) {
      const [x1, x2] = [pos((c.low / base) * 100), pos((c.high / base) * 100)];
      track.append(h('div', { class: `bar ${kind}`, style: `left:${x1}%;width:${Math.max(0.6, x2 - x1)}%` }));
    }
    track.append(h('div', { class: `est ${kind}`, style: `left:${pos(rel)}%` }));
    text = h('div', { class: 'chg' }, h('b', {}, `${rel > 0 ? '+' : rel < 0 ? '−' : '±'}${Math.abs(rel).toFixed(0)}%`),
      `${change(m.unit, c.change)}${c.low === null ? ', no range' : `, range ${change(m.unit, c.low)} to ${change(m.unit, c.high)}`}`);
  }
  return h('div', { role: 'cell' }, track, text);
}

function side(tag: string, e: Estimate, m: Metric): HTMLElement {
  return h('div', { class: 'side', role: 'cell' },
    h('span', { class: 'tag' }, tag),
    h('div', { class: `v${e.value === null ? ' unknown' : ''}` }, e.value === null ? 'Unknown' : value(m.unit, e.value)),
    h('div', { class: 's' }, sample(e, m.over)),
    e.low === null ? null : h('div', { class: 's' }, `range ${value(m.unit, e.low)} to ${value(m.unit, e.high)}`));
}

/** One small chart per metric of its value per version, with its range, and the two compared sides marked. */
function versionChart(m: Metric, points: { version: string; e: Estimate; side: 'before' | 'after' | null }[]): HTMLElement {
  const W = 420, H = 130, L = 46, R = 8, T = 12, B = 22;
  const known = points.filter(p => p.e.value !== null);
  if (known.length === 0) return h('p', { class: 'mute' }, 'Unknown for every version in this view.');
  const vals = known.flatMap(p => [p.e.value!, p.e.low ?? p.e.value!, p.e.high ?? p.e.value!]);
  const hi = Math.max(...vals, m.unit === 'share' ? 0 : 0.01) * 1.05 || 1;
  const x = (i: number) => L + (points.length === 1 ? (W - L - R) / 2 : (i * (W - L - R)) / (points.length - 1));
  const y = (v: number) => T + (1 - v / hi) * (H - T - B);
  const svg = s('svg', { viewBox: `0 0 ${W} ${H}`, class: 'chart', role: 'img' },
    s('title', {}, `${m.label} per version`),
    [0, 0.5, 1].map(f => [s('line', { x1: L, x2: W - R, y1: y(f * hi), y2: y(f * hi), class: 'tick' }), s('text', { x: L - 5, y: y(f * hi) + 4, 'text-anchor': 'end' }, value(m.unit, f * hi))]));
  points.forEach((p, i) => {
    if (p.e.value === null) return;
    const strong = p.e.prs >= MIN_PRS;
    if (p.e.low !== null && p.e.high !== null) svg.append(s('line', { x1: x(i), x2: x(i), y1: y(p.e.low), y2: y(p.e.high), class: 'whisker s1' }));
    const title = s('title', {}, `${p.version}: ${value(m.unit, p.e.value)}, ${sample(p.e, m.over)}`);
    if (p.side === 'before') svg.append(s('rect', { x: x(i) - 4.5, y: y(p.e.value) - 4.5, width: 9, height: 9, class: 's2', 'stroke-width': 1.5 }, title));
    else if (p.side === 'after') svg.append(s('circle', { cx: x(i), cy: y(p.e.value), r: 5, class: 's2', 'stroke-width': 1.5 }, title));
    else svg.append(s('circle', { cx: x(i), cy: y(p.e.value), r: 3, class: `s1${strong ? '' : ' hollow'}`, 'stroke-width': 1.3 }, title));
  });
  const every = Math.ceil(points.length / 8);
  points.forEach((p, i) => { if (i % every === 0 || p.side) svg.append(s('text', { x: x(i), y: H - 6, 'text-anchor': 'middle', class: 'release-label' }, p.version)); });
  return h('div', {}, svg);
}

export function renderCompare(ctx: Ctx): Node {
  const names = ctx.view.filter.repos?.length === 1 ? ctx.view.filter.repos : null;
  // Repositories pinned to releases come first, the one with the most rounds leading, since manki reviews itself with unreleased code.
  const count = (name: string) => ctx.loaded.data.rounds.filter(r => r.repo === name).length;
  const order = [...REPOS].sort((a, b) => Number(a.unreleased) - Number(b.unreleased) || count(b.name) - count(a.name)).map(r => r.name).filter(n => !ctx.loaded.unreadable.has(n));
  const repo = names?.[0] && !ctx.loaded.unreadable.has(names[0]) ? names[0] : order[0];
  const head = filters(ctx, 'Compare two versions', 'Pick a repository and two versions, or two minor series such as 7.8.x. Each side counts the rounds that ran that version.', { period: false, versions: false });
  if (!repo) return h('div', {}, head, h('div', { class: 'wrap' }, h('div', { class: 'empty' }, 'No repository could be read.')));

  const listOf = (name: string) => rounds(ctx, { repos: [name], versions: [], from: undefined, to: undefined });
  const list = listOf(repo);
  const [defBefore, defAfter] = defaultSides(list);
  const before = ctx.view.before ?? defBefore;
  const after = ctx.view.after ?? defAfter;
  const config = repoConfig(repo)!;

  const tabs = h('div', { class: 'tabs', role: 'tablist' }, order.map(name => {
    const own = listOf(name);
    const [b, a] = defaultSides(own);
    const results = b && a ? compareSides(ctx, own, b, a) : [];
    const better = results.filter(r => r.v.kind === 'good').length;
    const worse = results.filter(r => r.v.kind === 'bad').length;
    const line = !b || !a ? 'Fewer than two versions with 10+ rounds' : `${a} against ${b}: ${[better && `${better} better`, worse && `${worse} worse`].filter(Boolean).join(', ') || 'too little data'}`;
    return h('a', { href: ctx.href({ filter: { ...ctx.view.filter, repos: [name] }, before: null, after: null }), 'data-nav': true, role: 'tab', 'aria-current': String(name === repo) },
      h('b', {}, shortName(name)), h('small', {}, line), repoConfig(name)?.unreleased ? h('small', {}, 'Versions include unreleased changes') : null);
  }));

  const all = versionsOf(list);
  const minors = [...new Set(all.map(v => v.version.split('.').slice(0, 2).join('.')))];
  const options = [...all.toReversed().map(v => [v.version, `${v.version}, ${plural(v.rounds, 'round')}`]), ...minors.toReversed().map(m => [m, `${m}.x, every ${m} release`])];
  const picker = (label: string, current: string | null, key: 'before' | 'after') => h('label', {}, label,
    h('select', { onchange: (e: Event) => ctx.go(ctx.href({ filter: { ...ctx.view.filter, repos: [repo] }, before, after, [key]: (e.target as HTMLSelectElement).value })) },
      current ? null : h('option', { value: '', selected: true }, 'Pick a version'),
      options.map(([v, text]) => h('option', { value: v!, selected: v === current }, text!))));

  if (!before || !after || before === after) {
    return h('div', {}, head, h('div', { class: 'wrap' }, tabs,
      h('div', { class: 'hero' }, h('div', {}, h('h2', {}, before === after && before ? `Both sides are ${sideLabel(before)}. Pick another version to compare with.` : `${shortName(repo)} has too few versions with 10 or more rounds. Pick two versions.`),
        h('div', { class: 'pickers' }, picker('Compare', after, 'after'), h('span', {}, 'against'), picker('Before', before, 'before'))))));
  }

  const results = compareSides(ctx, list, before, after);
  const tally = (kind: Kind) => results.filter(r => r.v.kind === kind);
  const better = tally('good').map(r => r.m.label.toLowerCase());
  const worse = tally('bad').map(r => r.m.label.toLowerCase());
  const sentence = `${sideLabel(after)} against ${sideLabel(before)} on ${shortName(repo)}: ${[
    better.length && `better on ${better.join(', ')}`, worse.length && `worse on ${worse.join(', ')}`,
  ].filter(Boolean).join(', ') || 'no clear change'}${tally('unsure').length ? `, ${tally('unsure').length === results.length ? 'everything' : 'everything else'} too little data` : ''}.`;
  const allVersions = all.map(v => v.version);
  const sideRounds = (side: string) => list.filter(r => r.version !== null && sideVersions(side, allVersions).includes(r.version));
  const describe = (side: string) => {
    const own = sideRounds(side);
    const release = ctx.loaded.status.releases.find(r => r.version === side);
    return `${sideLabel(side)}${release ? `, released ${day(release.at)}` : ''}: ${plural(own.length, 'round')} on ${plural(new Set(own.map(r => r.pr)).size, 'PR')}`;
  };

  const max = (() => {
    let m = 0;
    for (const { c } of results) if (c.before.value && c.change !== null) for (const v of [c.change, c.low, c.high]) if (v !== null) m = Math.max(m, Math.abs(v / c.before.value) * 100);
    return [20, 50, 100].find(step => m <= step) ?? 100;
  })();
  const axis = h('div', { class: 'axis' }, h('span', { class: 'dir', style: 'left:0' }, 'Went down'), h('span', { class: 'dir', style: 'right:0' }, 'Went up'),
    [-1, -0.5, 0, 0.5, 1].map(f => h('span', { style: `left:${50 + f * 50}%` }, f === 0 ? '0' : `${f > 0 ? '+' : '−'}${Math.abs(f * max)}%`)));
  const byId = new Map(results.map(r => [r.m.id, r]));
  const card = h('div', { class: 'sc', role: 'table' },
    h('div', { class: 'sc-row sc-head', role: 'row' },
      h('div', { role: 'columnheader' }, 'Metric'), h('div', { role: 'columnheader' }, `${sideLabel(before)} (before)`), h('div', { role: 'columnheader' }, `${sideLabel(after)} (after)`),
      h('div', { role: 'columnheader' }, axis), h('div', { role: 'columnheader' }, 'Result')),
    GROUPS.map(g => {
      const rows = g.ids.map(id => byId.get(id)!);
      const unsure = rows.filter(r => r.v.kind === 'unsure').length;
      const summary = unsure === rows.length ? `Too little data on all ${rows.length}`
        : [['good', 'better'], ['bad', 'worse'], ['flat', 'changed'], ['unsure', 'too little data']].map(([k, w]) => [rows.filter(r => r.v.kind === k).length, w] as const).filter(([n]) => n).map(([n, w]) => `${n} ${w}`).join(', ');
      return [h('div', { class: 'sc-group', role: 'row' }, h('h3', { role: 'rowheader' }, g.title), h('span', {}, summary)),
        rows.map(({ m, c, v }) => h('div', { class: 'sc-row', role: 'row' },
          h('div', { role: 'rowheader' }, h('div', { class: 'm-label' }, m.label),
            h('div', { class: 'm-note' }, h('span', { class: 'm-dir' }, m.better === 'lower' ? 'Lower is better. ' : m.better === 'higher' ? 'Higher is better. ' : 'Neither side is better. '), m.decides)),
          side(`${sideLabel(before)} (before)`, c.before, m), side(`${sideLabel(after)} (after)`, c.after, m),
          changeCell(m, c, v.kind, max),
          h('div', { role: 'cell' }, h('span', { class: `result ${v.kind}` }, arrowIcon(v.arrow), v.word),
            v.kind === 'unsure' && c.before.prs >= MIN_PRS && c.after.prs >= MIN_PRS ? h('span', { class: 'result-sub' }, 'Range includes no change')
              : v.kind === 'unsure' ? h('span', { class: 'result-sub' }, `Fewer than ${MIN_PRS} PRs on a side`) : null)))];
    }));

  const sides = new Set([...sideVersions(before, allVersions), ...sideVersions(after, allVersions)]);
  const trendVersions = all.filter(v => v.rounds >= 5 || sides.has(v.version));
  const trends = h('div', { class: 'grid2' }, METRICS.map(m => h('div', {},
    h('h3', {}, m.label), h('p', { class: 'caption' }, `${m.decides} Square: ${sideLabel(before)}, ring: ${sideLabel(after)}, hollow: fewer than ${MIN_PRS} PRs.`),
    versionChart(m, trendVersions.map(v => {
      const sel = list.filter(r => r.version === v.version);
      const parts = m.parts(sel, ctx.data);
      return { version: v.version, e: estimate(parts.parts, parts.total), side: sideVersions(after, allVersions).includes(v.version) ? 'after' : sideVersions(before, allVersions).includes(v.version) ? 'before' : null };
    })))));

  const daily = timeChart(order.filter(n => !ctx.view.filter.repos?.length || n === repo).slice(0, 1).map(name => ({
    name: shortName(name),
    points: [...Map.groupBy(listOf(name), r => r.at.slice(0, 10))].map(([d, rs]) => ({ at: `${d}T12:00:00Z`, value: rs.length })),
  })), { unit: 'count', releases: ctx.loaded.status.releases.map(r => ({ at: r.at, label: r.version })), height: 170 });

  return h('div', {}, head, h('div', { class: 'wrap' }, tabs,
    h('div', { class: 'hero' },
      h('div', {},
        h('h2', {}, sentence),
        h('p', {}, `${describe(after)}. ${describe(before)}. ${leftOutNote(ctx.view.filter)}`),
        config.unreleased ? h('p', {}, h('span', { class: 'unrel' }, 'Versions include unreleased changes'), ' Each round of this repository ran the code of its own PR, so a version here is the release plus that PR.') : null,
        h('div', { class: 'pickers' }, picker('Compare', after, 'after'), h('span', {}, 'against'), picker('Before', before, 'before'))),
      h('div', { class: 'tiles' }, ([['good', 'Better'], ['bad', 'Worse'], ['flat', 'Changed, no better side'], ['unsure', 'Too little data']] as const).map(([k, label]) =>
        h('div', { class: `tile${tally(k).length ? '' : ' zero'}` }, h('div', { class: 'n' }, tally(k).length), h('div', { class: 'l' }, label))))),
    section(`Scorecard for ${sideLabel(after)} against ${sideLabel(before)}`,
      `One row per metric. Before and after are the value with its 95% range and sample. The bar is the change as a share of the before value with its 95% range, and a dashed bar is too little data whichever side of zero it sits on. ${leftOutNote(ctx.view.filter)}`, card),
    section('Each metric per version', `The value per version with its 95% range, for versions with 5 or more rounds on ${shortName(repo)}. Rounds are grouped by the version that reviewed them, so one PR can count for two versions.`, trends),
    section('Rounds per day', `Every round on ${shortName(repo)} in this view, with the release dates as dotted lines.`, daily)));
}
