/** The benchmark's hold-out cases. No text about them may be stored or shown. */
const HOLDOUT = /bench\/holdout/i;
const HOLDOUT_PATH = /^(\.\/)?bench\/holdout/i;
export const LEFT_OUT = '[left out]';

/** Sections that only list paths or settings, which no metric reads. They are never stored. */
const NEVER_STORED: ReadonlySet<string> = new Set(['config', 'usesOutsideDiff', 'instructions']);
/** A path listed here was kept away from every model, so the record's texts cannot quote it. */
const NOT_READ: ReadonlySet<string> = new Set(['excludedFiles']);

/** Whether `value` holds a hold-out path as a whole value or key, so its texts may quote the file. */
function namesHoldoutFile(value: unknown): boolean {
  if (typeof value === 'string') return HOLDOUT_PATH.test(value);
  if (Array.isArray(value)) return value.some(namesHoldoutFile);
  if (value && typeof value === 'object') {
    return Object.entries(value).some(([key, v]) => !NOT_READ.has(key) && (HOLDOUT_PATH.test(key) || namesHoldoutFile(v)));
  }
  return false;
}

/** Returns `text`, or the left-out mark when it mentions the hold-out cases. */
export function cleanText(text: string): string {
  return HOLDOUT.test(text) ? LEFT_OUT : text;
}

function withoutMentions(value: unknown): unknown {
  if (typeof value === 'string') return cleanText(value);
  if (Array.isArray(value)) return value.map(withoutMentions);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).filter(([key]) => !HOLDOUT.test(key)).map(([key, v]) => [key, withoutMentions(v)]));
  }
  return value;
}

export interface Cleaned {
  record: Record<string, unknown>;
  /** The round read or named a hold-out file, so none of its free text is kept. */
  textWithheld: boolean;
}

/** Returns the record without the sections that are never stored and without hold-out text. */
export function cleanRecord(record: Record<string, unknown>): Cleaned {
  const kept = Object.fromEntries(Object.entries(record).filter(([key]) => !NEVER_STORED.has(key)));
  return { record: withoutMentions(kept) as Record<string, unknown>, textWithheld: namesHoldoutFile(kept) };
}
