import type { ConditionState } from '@agent-backlog/backlog';

// npm retries a failed request with a backoff of its own, so an offline check
// can take long; past this bound the answer is unknown.
const NPM_TIMEOUT_MS = 60_000;

export interface CheckResult {
  state: ConditionState;
  detail: string;
}

/** Answers questions about packages with `npm view`, as the user's npm is set up. */
export class NpmRegistry {
  /** Whether npm has a version of the package in the range. */
  async check(packageName: string, range: string): Promise<CheckResult> {
    const answer = await this.#view(`${packageName}@${range}`, 'version');
    if (answer.kind === 'failed') return answer.result;
    if (answer.kind === 'not-found') {
      return { state: 'not-met', detail: answer.summary };
    }
    const versions = [answer.value].flat();
    const latest = versions.at(-1);
    return typeof latest === 'string'
      ? { state: 'met', detail: `${packageName}@${latest} is published` }
      : { state: 'not-met', detail: `No version matches ${range}` };
  }

  /** Whether npm knows the package at all; unknown when npm cannot answer. */
  async exists(packageName: string): Promise<CheckResult> {
    const answer = await this.#view(packageName, 'name');
    if (answer.kind === 'failed') return answer.result;
    return answer.kind === 'not-found'
      ? { state: 'not-met', detail: `${packageName} is not on npm` }
      : { state: 'met', detail: `${packageName} is on npm` };
  }

  async #view(
    spec: string,
    field: string,
  ): Promise<
    | { kind: 'found'; value: unknown }
    | { kind: 'not-found'; summary: string }
    | { kind: 'failed'; result: CheckResult }
  > {
    const unanswered = (summary: string) => ({
      kind: 'failed' as const,
      result: {
        state: 'unknown' as const,
        detail: `npm view ${spec}: ${summary}`,
      },
    });
    const { Command, ExitError } = await import('@zukhruf/process');
    try {
      const view = await new Command('npm', ['view', spec, field, '--json'], {
        env: process.env,
        clock: globalThis,
      }).run({ signal: AbortSignal.timeout(NPM_TIMEOUT_MS) });
      if (view.exitCode === 0) {
        return {
          kind: 'found',
          value: view.stdout.trim() ? JSON.parse(view.stdout) : [],
        };
      }
      const failure = readNpmError(view.stdout);
      if (failure?.code === 'E404') {
        return { kind: 'not-found', summary: failure.summary };
      }
      return unanswered(failure?.summary ?? new ExitError('npm', view).message);
    } catch (error) {
      return unanswered(Error.isError(error) ? error.message : String(error));
    }
  }
}

/** npm prints a failure of `--json` as `{ "error": { code, summary } }` on stdout. */
function readNpmError(
  stdout: string,
): { code: string; summary: string } | undefined {
  try {
    const parsed: unknown = JSON.parse(stdout);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      'error' in parsed &&
      typeof parsed.error === 'object' &&
      parsed.error !== null &&
      'code' in parsed.error &&
      'summary' in parsed.error
    ) {
      return {
        code: String(parsed.error.code),
        summary: String(parsed.error.summary),
      };
    }
  } catch (parseError) {
    // Output that is not JSON means npm did not run to its own error report.
    if (!(parseError instanceof SyntaxError)) throw parseError;
  }
  return undefined;
}
