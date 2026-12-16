/** How a run talks to its caller; every command reads it from here. */
export interface Modes {
  /** Results and errors as JSON documents instead of text. */
  readonly json: boolean;
  /** A prompt may ask for a missing input or a confirmation. */
  readonly interactive: boolean;
}

/**
 * The modes of a run: non-interactive with --json, --non-interactive, CI, an
 * agent, or a stdin or stderr that is no terminal (vercel.com/design/cli,
 * "Resolve modes independently").
 */
export function resolveModes(options: {
  json?: boolean;
  nonInteractive?: boolean;
}): Modes {
  const json = options.json === true;
  const interactive =
    !json &&
    options.nonInteractive !== true &&
    !process.env.CI &&
    !process.env.CLAUDECODE &&
    !process.env.CLAUDE_CODE_ENTRYPOINT &&
    !process.env.AI_AGENT &&
    process.stdin.isTTY === true &&
    process.stderr.isTTY === true;
  return { json, interactive };
}
