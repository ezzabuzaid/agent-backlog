type OutputForm = (id: number) => RegExp;

const FORMS: readonly OutputForm[] = [
  // The CLI's text output: `│  #8394  title`.
  (id) => new RegExp(`^[│ \\t]*#${id}(?!\\d)`, 'm'),
  // `--json`, indented or compacted by `jq -c`.
  (id) => new RegExp(`"id":\\s*${id}(?!\\d)`),
  // The agent's own reformat of the JSON; line-start only, so prose such as `condition id: 77` does not match.
  (id) => new RegExp(`^[ \\t]*id(?:=|: )${id}(?!\\d)`, 'm'),
  // jq's `.[].id` or `@csv`; no `-` after it, so a date such as 2026-12-14 does not show #2026.
  (id) => new RegExp(`^[ \\t]*${id}(?=[ \\t,:]|$)`, 'm'),
];

/**
 * Only where a list prints a result, so an id a title names does not count;
 * each form needs no digit after the id, so #83 is not #8394. The transcript
 * keeps only the preview the agent saw, so an id past it is not shown.
 */
export function shows(output: string, id: number): boolean {
  return FORMS.some((pattern) => pattern(id).test(output));
}
