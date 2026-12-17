/** A form in which an agent saw a list's result, by the id it prints. */
type OutputForm = {
  readonly name: string;
  readonly pattern: (id: number) => RegExp;
};

const FORMS: readonly OutputForm[] = [
  /**
   * `#<id>` at a line start after `│`, spaces or tabs: the CLI's text output
   * prints `│  #8394  title`, and an add or show card starts with `◇`.
   */
  { name: 'text', pattern: (id) => new RegExp(`^[│ \\t]*#${id}(?!\\d)`, 'm') },
  /**
   * `"id":` and `<id>` with any whitespace between, anywhere: `--json` as the
   * CLI indents it and as `jq -c` compacts it; an escaped `\"id\":` inside a
   * JSON string does not match.
   */
  { name: 'json', pattern: (id) => new RegExp(`"id":\\s*${id}(?!\\d)`) },
  /**
   * `id=<id>` or `id: <id>` at a line start after spaces or tabs: the agent's
   * own reformat of the JSON, and not prose such as `condition id: 77`.
   */
  {
    name: 'reformat',
    pattern: (id) => new RegExp(`^[ \\t]*id(?:=|: )${id}(?!\\d)`, 'm'),
  },
  /**
   * The id alone at a line start after spaces or tabs, then a space, tab,
   * `,`, `:` or the line's end: jq's `.[].id`, `[.[].id]`, `@csv` or
   * `"\(.id) \(.title)"`; a `-` after it does not match, so a line that starts
   * with a date such as 2026-12-14 does not show #2026.
   */
  {
    name: 'bare',
    pattern: (id) => new RegExp(`^[ \\t]*${id}(?=[ \\t,:]|$)`, 'm'),
  },
];

/**
 * Whether a list's output printed the item where a list prints a result, in
 * one of the forms an agent saw it in (`FORMS`). Matched anywhere, an id that
 * a title, a commit message or another command of the call names would count
 * too.
 * Each form needs no digit after the id, so #83 is not #8394. A `cat -n` or
 * `wc -l` line in the same Bash call can still read as a line-start id.
 * Claude Code keeps only a preview of a long output in the transcript, and
 * the agent saw only that preview, so an id past it is not shown.
 */
export function shows(output: string, id: number): boolean {
  return FORMS.some(({ pattern }) => pattern(id).test(output));
}
