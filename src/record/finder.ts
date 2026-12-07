const CHECKS: ReadonlyArray<[RegExp, string]> = [
  [/^Claim check\b/, 'Claim check'],
  [/^Sweep\b/, 'Sweep'],
  [/^Second read\b/, 'Second read'],
  [/^Sibling (field|code)\b/, 'Sibling comparison'],
  [/^Pattern check\b/, 'Pattern check'],
  [/^Consumer check\b/, 'Consumer check'],
  [/^Reference check\b/, 'Reference check'],
  [/^Fix check\b/, 'Fix check'],
  [/^Limit producers\b/, 'Sibling comparison'],
  [/^Verdict reader$/, 'Verdict reader'],
  [/^Scope reader$/, 'Scope reader'],
];

const MODEL_NAME = /^(?:Quick check · )?((?:Claude|GPT|Gemini) [\w. ]+?)(?: · .*)?$/;
const LEGACY_FINDER = /^(?:Pair finder|Finder) \(([\w.-]+)\)$/;

/** Returns the group a reviewer name counts in: its model for a finder, its kind for a check, the name itself otherwise. */
export function finderGroup(name: string): string {
  for (const [pattern, group] of CHECKS) if (pattern.test(name)) return group;
  const model = MODEL_NAME.exec(name)?.[1];
  if (model) return model;
  const legacy = LEGACY_FINDER.exec(name)?.[1];
  const id = legacy && /^claude-(\w+)-(\d+)-(\d+)$/.exec(legacy);
  if (id) return `Claude ${id[1]![0]!.toUpperCase()}${id[1]!.slice(1)} ${id[2]}.${id[3]}`;
  return name.slice(0, 60);
}
