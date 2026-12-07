import { extractReviewRecords, hasReviewRecord, migrateStoredSeverities } from '../vendor/manki';
import { cleanRecord } from './clean';
import { finderGroup } from './finder';
import { list, num, obj, oneOf, str } from './read';
import type { Json } from './read';

/** The account whose reviews hold round records. Any other author's text is never parsed. */
export const AUTHOR = 'manki-review[bot]';

/** A review as GitHub's REST API lists it. */
export interface RawReview {
  id: number;
  user: { login: string; type: string } | null;
  body: string | null;
  state: string;
  submitted_at: string | null;
  /** When the body was last edited, so a later read can tell an edited review from a known one. */
  edited_at?: string | null;
}

export const SEVERITIES = ['blocker', 'warning', 'note'] as const;
export type Severity = (typeof SEVERITIES)[number];

const OUTCOMES = ['READY', 'ADDRESS_FIRST', 'INCOMPLETE', 'NOT_CONVERGING', 'BUDGET'] as const;
const VERDICTS = ['APPROVE', 'COMMENT', 'REQUEST_CHANGES'] as const;
const PLACES = ['thread', 'body', 'earlier_thread', 'record'] as const;
const ORIGINS = ['new', 'reviewed', 'earlier'] as const;
const HELD = ['conflict', 'draft', 'config', 'unread', 'warnings', 'refused'] as const;

export interface UsagePart {
  cost: number | null;
  calls: number | null;
  failedCalls: number | null;
  totalTokens: number | null;
  inputTokens: number | null;
  outputTokens: number | null;
  cacheReadTokens: number | null;
  cacheWriteTokens: number | null;
  durationMs: number | null;
  /** Calls without a known price, which `cost` leaves out. */
  unpricedCalls: number | null;
}

export interface Finding {
  /** `posted` lists what the round recorded as its findings, `unposted` what its filters left out. */
  list: 'posted' | 'unposted';
  severity: Severity | null;
  category: string | null;
  finders: string[];
  /** Where the round put it. Null when the record is older than the field, so the place is unknown. */
  place: (typeof PLACES)[number] | null;
  unpostedReason: string | null;
  origin: (typeof ORIGINS)[number] | null;
  /** Listed again from an earlier round, so it is no finding of this round. */
  relisted: boolean;
  raisedIn: number | null;
  checkStatus: string | null;
  /** The trigger score of a warning rated since 7.8.0. */
  triggerScore: number | null;
  overallScore: number | null;
  threadId: string | null;
  title: string | null;
  file: string | null;
  line: number | null;
}

export interface Round {
  reviewId: number;
  repo: string;
  pr: number;
  round: number | null;
  at: string;
  version: string | null;
  outcome: (typeof OUTCOMES)[number] | null;
  verdict: (typeof VERDICTS)[number] | null;
  /** GitHub's current state of the review, which a later dismissal changes. */
  reviewState: string;
  trigger: string | null;
  draft: boolean;
  incomplete: boolean;
  forced: boolean;
  reviewClass: string | null;
  group: string | null;
  /** `no`, or what held an approval. Null when the record does not say. */
  held: 'no' | (typeof HELD)[number] | null;
  diffLines: number | null;
  files: number | null;
  /** Whether the record can say which findings sit on code an earlier round reviewed. */
  originsProven: boolean;
  queuedMs: number | null;
  wallClockMs: number | null;
  retries: number | null;
  usage: UsagePart;
  perStage: Record<string, UsagePart> | null;
  perModel: Record<string, UsagePart> | null;
  /** The record was cut to fit the review, so some lists may be missing. */
  cut: boolean;
  textWithheld: boolean;
  findings: Finding[];
}

export type ParseResult =
  | { kind: 'round'; round: Round; stored: Json }
  | { kind: 'ignored' }
  | { kind: 'undecoded'; reason: string };

function usagePart(value: unknown): UsagePart {
  const u = obj(value);
  return {
    cost: num(u.estimatedCostUsd),
    calls: num(u.calls),
    failedCalls: num(u.failedCalls),
    totalTokens: num(u.totalTokens),
    inputTokens: num(u.inputTokens),
    outputTokens: num(u.outputTokens),
    cacheReadTokens: num(u.cacheReadTokens),
    cacheWriteTokens: num(u.cacheWriteTokens),
    durationMs: num(u.durationMs),
    unpricedCalls: num(u.unpricedCalls),
  };
}

function usageParts(value: unknown): Record<string, UsagePart> | null {
  if (!value || typeof value !== 'object') return null;
  return Object.fromEntries(Object.entries(value).slice(0, 40).map(([name, part]) => [name.slice(0, 60), usagePart(part)]));
}

function finding(value: unknown, listName: Finding['list'], textWithheld: boolean): Finding {
  const e = obj(value);
  const at = obj(e.fingerprint);
  const importance = obj(e.importance);
  const reviewers = list(e.reviewers).length > 0 ? list(e.reviewers) : [e.specialist];
  return {
    list: listName,
    severity: oneOf(e.severity, SEVERITIES),
    category: str(e.category, 40),
    finders: [...new Set(reviewers.flatMap(r => typeof r === 'string' ? [finderGroup(r)] : []))].slice(0, 8),
    place: oneOf(e.posted, PLACES),
    unpostedReason: str(e.unpostedReason, 40),
    origin: oneOf(e.origin, ORIGINS),
    relisted: e.relisted === true,
    raisedIn: num(e.raisedIn),
    checkStatus: str(e.checkStatus, 40),
    triggerScore: num(importance.trigger),
    overallScore: num(importance.overall),
    threadId: str(e.threadId, 100),
    title: textWithheld ? null : str(e.title, 300),
    file: textWithheld ? null : str(at.file, 300),
    line: num(at.lineStart),
  };
}

/** Whether the version is 7.5.0 or later, from which a record says when origins are unknown. */
function saysOrigins(version: string | null): boolean {
  const [major = 0, minor = 0] = (version ?? '').split('.').map(Number);
  return major > 7 || (major === 7 && minor >= 5);
}

/** Reads the round record of one review. Only a review of `AUTHOR` can hold one. */
export function parseReview(repo: string, pr: number, review: RawReview): ParseResult {
  if (review.user?.login !== AUTHOR || review.user.type !== 'Bot' || !review.body || !hasReviewRecord(review.body)) return { kind: 'ignored' };
  const { records, errors } = extractReviewRecords(review.body);
  let parsed: unknown;
  try {
    if (errors.length > 0 || records[0] === undefined) return { kind: 'undecoded', reason: errors[0] ?? 'no record' };
    parsed = migrateStoredSeverities(JSON.parse(records[0]) as unknown);
  } catch {
    return { kind: 'undecoded', reason: 'not JSON' };
  }
  const meta = obj(obj(parsed).meta);
  const at = str(meta.timestamp, 40) ?? review.submitted_at;
  if (!at || Number.isNaN(Date.parse(at))) return { kind: 'undecoded', reason: 'no time' };

  const { record, textWithheld } = cleanRecord(obj(parsed));
  const findings = obj(record.findings);
  const routing = obj(record.routing);
  const approval = obj(record.approval);
  const usage = obj(record.usage);
  const cap = obj(meta.cap);
  const trigger = obj(meta.trigger);
  const diff = obj(record.diff);
  const diffState = str(obj(record.judge).interRoundDiffState);
  const metrics = list(obj(record.reviewers).agentMetrics);
  const version = str(meta.mankiVersion, 30);
  const bypass = str(cap.bypassReason);

  const round: Round = {
    reviewId: review.id,
    repo,
    pr,
    round: num(meta.round),
    at: new Date(at).toISOString(),
    version: version && /^\d+\.\d+\.\d+/.test(version) ? version : null,
    outcome: oneOf(meta.outcome, OUTCOMES),
    verdict: oneOf(record.verdict, VERDICTS),
    reviewState: review.state.slice(0, 30),
    trigger: str(trigger.event, 80),
    draft: meta.draft === true,
    incomplete: meta.incomplete === true || meta.outcome === 'INCOMPLETE',
    forced: cap.forceReview === true || (bypass !== null && bypass !== 'within_cap'),
    reviewClass: str(routing.class, 40),
    group: str(routing.group, 40),
    held: approval.held === false ? 'no' : oneOf(approval.held, HELD),
    diffLines: num(diff.lines),
    files: num(diff.filesReviewed),
    originsProven: saysOrigins(version) && findings.originsWithoutPrior !== true && diffState !== null && diffState !== 'unknown',
    queuedMs: num(obj(record.runner).queuedMs),
    wallClockMs: num(usage.wallClockMs),
    retries: metrics.length > 0 ? metrics.reduce<number>((sum, m) => sum + (num(obj(m).retryCount) ?? 0), 0) : null,
    usage: usagePart(usage),
    perStage: usageParts(usage.perStage),
    perModel: usageParts(usage.perModel),
    cut: list(meta.omitted).length > 0,
    textWithheld,
    findings: [
      ...list(findings.entries).map(e => finding(e, 'posted', textWithheld)),
      ...list(findings.unposted).map(e => finding(e, 'unposted', textWithheld)),
    ],
  };
  return { kind: 'round', round, stored: textWithheld ? { withheld: true } : record };
}
