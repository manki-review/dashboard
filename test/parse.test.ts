import { gzipSync } from 'node:zlib';
import { describe, expect, test } from 'vitest';
import { finderGroup } from '../src/record/finder';
import { parseReview } from '../src/record/parse';
import type { RawReview, Round } from '../src/record/parse';

interface Fixture { repo: string; pr: number; review: RawReview }
const fixtures = import.meta.glob<Fixture>('./fixtures/*.json', { eager: true, import: 'default' });
const fixture = (name: string): Fixture => fixtures[`./fixtures/${name}.json`]!;

function parsed(f: Fixture): Round {
  const result = parseReview(f.repo, f.pr, f.review);
  if (result.kind !== 'round') throw new Error(result.kind);
  return result.round;
}

function review(record: unknown, over: Partial<RawReview> = {}): RawReview {
  return {
    id: 1, user: { login: 'manki-review[bot]', type: 'Bot' }, state: 'COMMENTED', submitted_at: '2026-11-20T00:00:00Z',
    body: `text\n<!-- manki-context: ${JSON.stringify(record)} -->`, ...over,
  };
}
const record = (over: object = {}) => ({ meta: { round: 1, timestamp: '2026-11-20T10:00:00Z', mankiVersion: '7.7.5', outcome: 'READY' }, verdict: 'APPROVE', ...over });
const read = (over: object = {}) => parsed({ repo: 'o/r', pr: 1, review: review(record(over)) });

describe('real records', () => {
  test.each(Object.keys(fixtures))('%s parses with the basics', (path) => {
    const round = parsed(fixtures[path]!);
    expect(round.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(round.round).toBeGreaterThan(0);
    expect(round.findings.every(f => f.severity !== null)).toBe(true);
    expect(round.findings.every(f => f.finders.length > 0)).toBe(true);
  });

  test.each([
    ['v5.3', { cost: null, wall: null, queued: null, place: null, held: null }],
    ['v6.0', { cost: null, wall: null, queued: null, place: null, held: null }],
    ['v7.3', { cost: expect.any(Number), wall: expect.any(Number), queued: null, place: null }],
    ['v7.7', { cost: expect.any(Number), wall: expect.any(Number), queued: expect.any(Number), place: expect.any(String) }],
  ])('%s keeps what its release did not record as unknown', (name, expected) => {
    const round = parsed(fixture(name));
    expect({ cost: round.usage.cost, wall: round.wallClockMs, queued: round.queuedMs, place: round.findings[0]!.place, held: round.held })
      .toMatchObject(expected);
  });

  test('old severities are migrated', () => {
    expect(new Set(parsed(fixture('v5.3')).findings.map(f => f.severity))).not.toContain(null);
  });

  test('special rounds are marked', () => {
    expect(parsed(fixture('incomplete')).incomplete).toBe(true);
    expect(parsed(fixture('trivial')).group).toBe('trivial');
    expect(parsed(fixture('gzip-cut')).cut).toBe(true);
    expect(parsed(fixture('gzip')).cut).toBe(false);
  });
});

describe('who may write a record', () => {
  test.each([
    ['a person', { login: 'someone', type: 'User' }],
    ['another bot', { login: 'github-actions[bot]', type: 'Bot' }],
    ['a person named like the bot', { login: 'manki-review[bot]', type: 'User' }],
  ])('ignores a record from %s', (_, user) => {
    expect(parseReview('o/r', 1, review(record(), { user })).kind).toBe('ignored');
  });

  test('a record quoted above the real one does not count', () => {
    const body = `<!-- manki-context: ${JSON.stringify(record({ verdict: 'COMMENT' }))} -->\n<!-- manki-context: ${JSON.stringify(record())} -->`;
    expect(parsed({ repo: 'o/r', pr: 1, review: review({}, { body }) }).verdict).toBe('APPROVE');
  });
});

describe('bad records', () => {
  test.each([
    ['not JSON', '<!-- manki-context: {oops -->'],
    ['not gzip', '<!-- manki-context-gzip: AAAA -->'],
    ['a decompression bomb', `<!-- manki-context-gzip: ${gzipSync(Buffer.alloc(8 * 1024 * 1024)).toString('base64')} -->`],
    ['no time', '<!-- manki-context: {"meta":{"timestamp":"soon"}} -->'],
    ['an array', '<!-- manki-context: [] -->'],
  ])('%s is undecoded or undated, never a crash', (_, body) => {
    const result = parseReview('o/r', 1, review({}, { body, submitted_at: null }));
    expect(result.kind).toBe('undecoded');
  });

  test('wrong types become unknown', () => {
    const round = read({ usage: { estimatedCostUsd: 'free', wallClockMs: -1 }, findings: { entries: [{ severity: 7, posted: 'moon', title: 5 }] }, verdict: 'MAYBE' });
    expect(round.usage.cost).toBeNull();
    expect(round.wallClockMs).toBeNull();
    expect(round.verdict).toBeNull();
    expect(round.findings[0]).toMatchObject({ severity: null, place: null, title: null });
  });
});

test('reads the 7.8.0 fields', () => {
  const round = read({
    approval: { held: 'warnings', warningsHeld: true },
    findings: { entries: [], unposted: [{ severity: 'warning', unpostedReason: 'rare_trigger', importance: { trigger: 2, overall: 4, introduced: 5, matters: 3 } }] },
  });
  expect(round.held).toBe('warnings');
  expect(round.findings[0]).toMatchObject({ list: 'unposted', unpostedReason: 'rare_trigger', triggerScore: 2, overallScore: 4 });
});

describe('hold-out text', () => {
  const entry = (file: string, title: string) => ({ severity: 'warning', posted: 'thread', title, fingerprint: { file, lineStart: 3 } });

  test('a mention is replaced and the rest kept', () => {
    const result = parseReview('o/r', 1, review(record({ findings: { entries: [entry('src/a.ts', 'see bench/holdout/x'), entry('src/b.ts', 'fine')] } })));
    expect(JSON.stringify(result)).not.toContain('bench/holdout');
    expect(result.kind === 'round' && result.round.findings.map(f => f.title)).toEqual(['[left out]', 'fine']);
  });

  test('a round on such a file keeps numbers and no text', () => {
    const result = parseReview('o/r', 1, review(record({ findings: { entries: [entry('bench/holdout/x.yml', 'quotes it')] } })));
    expect(JSON.stringify(result)).not.toMatch(/bench\/holdout|quotes it/);
    expect(result).toMatchObject({ stored: { withheld: true }, round: { textWithheld: true, findings: [{ severity: 'warning', title: null, file: null }] } });
  });

  test('a path in the settings or lists that are never stored withholds nothing', () => {
    const result = parseReview('o/r', 1, review(record({ config: { p: 'bench/holdout/**' }, usesOutsideDiff: ['bench/holdout/x'], diff: { excludedFiles: [{ path: 'bench/holdout/x' }] } })));
    expect(JSON.stringify(result)).not.toContain('bench/holdout');
    expect(result).toMatchObject({ round: { textWithheld: false } });
  });
});

test.each([
  ['Claude Opus 5.5 · xhigh', 'Claude Opus 5.5'],
  ['Claude Opus 5.5 · high · surroundings', 'Claude Opus 5.5'],
  ['Quick check · Claude Sonnet 5.5', 'Claude Sonnet 5.5'],
  ['Pair finder (claude-opus-5-5)', 'Claude Opus 5.5'],
  ['GPT 6.2 Sol · high', 'GPT 6.2 Sol'],
  ['Claim check 4', 'Claim check'],
  ['Sibling field: a vs b', 'Sibling comparison'],
  ['zizmor', 'zizmor'],
])('%s counts as %s', (name, group) => {
  expect(finderGroup(name)).toBe(group);
});
