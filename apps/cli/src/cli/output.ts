import * as clack from '@clack/prompts';

import type { CliError } from './errors.ts';
import type { Modes } from './modes.ts';

/**
 * Writes a failure and sets the exit code of its class. With --json, stdout
 * stays empty and stderr gets one single-line document; else stderr gets the
 * message and each next command on a line.
 */
export function writeError(error: CliError, modes: Modes): void {
  process.exitCode = error.exitCode;
  if (modes.json) {
    process.stderr.write(
      `${JSON.stringify({
        status: error.status,
        reason: error.reason,
        message: error.message,
        data: error.data,
        next: error.next,
        ...(error.userActionRequired ? { userActionRequired: true } : {}),
      })}\n`,
    );
    return;
  }
  if (error.reason === 'canceled') {
    clack.cancel(error.message, { output: process.stderr });
    return;
  }
  const next = error.next.map(
    (step) =>
      `Next: ${step.command}${step.when === undefined ? '' : ` (${step.when})`}\n`,
  );
  process.stderr.write(`${error.message}\n${next.join('')}`);
}
