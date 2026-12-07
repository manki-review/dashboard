import { dismissed, prEndings, threadEndings } from '../../metrics/breakdowns';
import type { PrEnding, ThreadEnding } from '../../metrics/breakdowns';
import { readable, table, weeklySection } from '../blocks';
import { hbar } from '../charts';
import { leftOutNote, rounds, section, shortName } from '../common';
import type { Ctx } from '../common';
import { h } from '../dom';
import { filters } from '../filters';
import { value } from '../format';

const ENDINGS: PrEnding[] = ['approved', 'held', 'not approved', 'incomplete'];
const THREADS: ThreadEnding[] = ['fixed', 'agreed', 'withdrawn', 'resolved without a reply', 'outdated', 'open'];

export function renderQuality(ctx: Ctx): Node {
  const share = (n: number, of: number) => of ? n / of : null;
  return h('div', {},
    filters(ctx, 'Outcomes', 'How reviews ended: approved, held, incomplete or dismissed, and how the threads Manki opened ended.'),
    h('div', { class: 'wrap' },
      section('How PRs ended', `Finished PRs by their last round: approved, ready but held (a conflict, a draft or an open warning kept the approval back and Manki posted a comment), not approved, or incomplete. ${leftOutNote(ctx.view.filter)}`,
        table(['Repository', ...ENDINGS.flatMap(e => [e, '']), 'PRs'], readable(ctx).map(name => {
          const endings = prEndings(rounds(ctx, { repos: [name] }), ctx.data);
          const total = ENDINGS.reduce((n, e) => n + endings[e], 0);
          return [shortName(name), ...ENDINGS.flatMap(e => [`${endings[e]} (${value('share', share(endings[e], total))})`, hbar(share(endings[e], total))]), total];
        }), [9])),
      weeklySection(ctx, 'held'),
      section('Dismissed verdicts', 'Approvals and change requests GitHub now shows as dismissed, by a person or by Manki when a later round replaced them. A dismissed approval still counts as an approval everywhere else.',
        table(['Repository', 'Approvals dismissed', 'Change requests dismissed'], readable(ctx).map(name => {
          const [approve, request] = dismissed(rounds(ctx, { repos: [name] }));
          return [shortName(name), `${approve!.rounds} of ${approve!.of}`, `${request!.rounds} of ${request!.of}`];
        }))),
      section('How threads ended', 'The review threads Manki opened on the PRs of this view, by severity and how they ended: Manki settled them as fixed, agreed or withdrawn, a person resolved them without a reply, the code moved on, or they are still open.',
        h('div', { class: 'grid2' }, readable(ctx).map(name => {
          const rows = threadEndings(rounds(ctx, { repos: [name] }), ctx.data);
          const severities = ['blocker', 'warning', 'note'].filter(sv => rows.some(r => r.severity === sv));
          return h('div', {}, h('h3', {}, shortName(name)),
            rows.length === 0 ? h('div', { class: 'empty' }, 'No thread in this view.')
              : table(['Ending', ...severities], THREADS.map(e => [e, ...severities.map(sv => rows.find(r => r.ending === e && r.severity === sv)?.threads ?? 0)]), severities.map((_, i) => i + 1)));
        }))),
      weeklySection(ctx, 'late', 'Late findings per week'),
      weeklySection(ctx, 'ready')));
}
