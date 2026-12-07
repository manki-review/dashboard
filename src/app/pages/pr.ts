import { REPOS } from '../../config';
import { approved } from '../../metrics/data';
import { isPosted } from '../../metrics/metrics';
import { externalLink, githubPr, repoConfig, shortName } from '../common';
import type { Ctx } from '../common';
import { h } from '../dom';
import { plural, value } from '../format';
import { loadPr } from '../load';
import type { PrFile } from '../load';

type Found = PrFile['rounds'][number]['findings'][number];

const PLACES: Record<string, string> = { thread: 'own thread', body: 'review body', earlier_thread: 'under an earlier thread', record: 'record only' };
const ORIGINS: Record<string, string> = { new: 'new', reviewed: 'late, on code an earlier round read', earlier: 'repeats an earlier round' };

const HELD: Record<string, string> = { conflict: 'a merge conflict', draft: 'a draft', config: 'the settings', unread: 'files it could not read', warnings: 'open warnings', refused: 'a refused approval' };

function verdictText(r: Pick<PrFile['rounds'][number], 'verdict' | 'reviewState' | 'held'>): string {
  if (r.verdict === 'APPROVE' && !approved(r)) return `approval held${r.held && r.held !== 'no' ? ` by ${HELD[r.held]}` : ''}`;
  return `verdict ${r.verdict?.toLowerCase().replaceAll('_', ' ') ?? 'unknown'}`;
}

/** Every round of one PR as a timeline, with its findings, verdict, cost and version. */
export async function renderPr(ctx: Ctx): Promise<Node> {
  const target = ctx.view.pr;
  if (!target || !REPOS.some(r => r.name === target.repo)) return h('div', { class: 'wrap' }, h('div', { class: 'empty' }, 'This PR is not in a repository the dashboard reads.'));
  let file;
  try {
    file = await loadPr(target.repo, target.number);
  } catch (error) {
    return h('div', { class: 'wrap' }, h('div', { class: 'empty', role: 'alert' }, `The PR could not be loaded: ${String(error)}.`));
  }
  const pr = file.prs[0];
  const rounds = file.rounds;
  const cost = rounds.every(r => r.usage.cost !== null) ? value('usd', rounds.reduce((n, r) => n + r.usage.cost!, 0)) : 'unknown';
  return h('div', {},
    h('div', { class: 'filters' }, h('div', { class: 'wrap' },
      h('h1', {}, `${shortName(target.repo)}#${target.number}${pr?.title ? `: ${pr.title}` : ''}`,
        h('small', {}, `${pr ? `${pr.state.toLowerCase()}, ` : ''}${plural(rounds.length, 'round')}, ${cost} in all. `, externalLink(githubPr(target.repo, target.number), 'Open on GitHub'))),
      repoConfig(target.repo)?.unreleased ? h('span', { class: 'unrel' }, 'Versions include unreleased changes') : null)),
    h('div', { class: 'wrap' }, rounds.length === 0 ? h('div', { class: 'empty' }, 'Manki left no round record on this PR.')
      : h('ol', { class: 'timeline' }, rounds.map(r => {
        const posted = r.findings.filter(f => isPosted(f));
        const others = r.findings.filter(f => !isPosted(f));
        const finding = (f: Found, left: boolean) => h('li', { class: left ? 'left' : null },
          h('span', { class: `sev ${f.severity ?? ''}` }, f.severity ?? 'unknown'),
          h('span', {}, f.title ?? (r.textWithheld ? 'Text withheld' : 'No title in the record')),
          h('span', { class: 'meta' }, [
            f.file ? `${f.file}${f.line ? `:${f.line}` : ''}` : null, f.finders.join(', ') || null,
            left ? (f.unpostedReason?.replaceAll('_', ' ') ?? (f.relisted ? 'listed again' : PLACES[f.place ?? ''] ?? 'place unknown')) : PLACES[f.place ?? ''],
            f.origin ? ORIGINS[f.origin] : null,
          ].filter(Boolean).join(', ')));
        return h('li', { class: r.outcome === 'READY' ? 'ready' : null },
          h('div', { class: 'round-head' },
            h('h3', {}, `Round ${r.round ?? '?'}`),
            h('span', {}, `${r.at.slice(0, 16).replace('T', ' ')} UTC`),
            h('span', { class: 'mono' }, r.version ?? 'unknown version'),
            h('span', {}, `${r.outcome?.toLowerCase().replaceAll('_', ' ') ?? 'no outcome'}, ${verdictText(r)}${r.reviewState === 'DISMISSED' ? ', dismissed on GitHub' : ''}`),
            h('span', {}, `${value('usd', r.usage.cost)}, ${r.wallClockMs === null ? 'time unknown' : value('minutes', r.wallClockMs / 60_000)}`),
            r.incomplete ? h('span', { class: 'chip unknown' }, 'incomplete') : null,
            r.reviewClass ? h('span', { class: 'chip' }, r.reviewClass) : null),
          posted.length ? h('ul', { class: 'findings' }, posted.map(f => finding(f, false))) : h('p', { class: 'mute' }, 'Posted no finding.'),
          others.length ? h('details', {}, h('summary', {}, `${plural(others.length, 'finding')} not posted by this round`), h('ul', { class: 'findings' }, others.map(f => finding(f, true)))) : null);
      }))));
}
