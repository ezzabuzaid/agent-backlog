import * as clack from '@clack/prompts';

import type { BacklogKind, WorkType } from '@agent-backlog/backlog';

import { CliError, nextCommand } from './errors.ts';
import { nonBlank } from './values.ts';

/** An input a run lacks, as the words that would give it: `--kind <kind>`, `<question>`. */
export type Input = readonly string[];

/**
 * A write that needs consent: the question and its effects. A severe one
 * also names the target that a person types to confirm it.
 */
export type Confirmation =
  | {
      readonly tier: 'destructive';
      readonly message: string;
      readonly effects: readonly string[];
    }
  | {
      readonly tier: 'severe';
      readonly message: string;
      readonly effects: readonly string[];
      readonly target: string;
    };

/**
 * The prompts of one run. Interactively they ask for a missing input or a
 * confirmation; non-interactively they fail with `missing_value` or
 * `confirmation_required`, whose next command is the run's own words with
 * the missing ones as placeholders.
 */
export class Prompts {
  readonly #interactive: boolean;
  readonly #argv: readonly string[];

  constructor(interactive: boolean, argv: readonly string[]) {
    this.#interactive = interactive;
    this.#argv = argv;
  }

  /**
   * Non-interactively, fails at once with every input that has no value, so
   * one retry can give all of them; interactively, the prompts ask later.
   */
  requireInputs(inputs: readonly (readonly [Input, unknown])[]): void {
    if (this.#interactive) return;
    const missing = inputs
      .filter(([, value]) => value === undefined)
      .map(([input]) => input);
    if (missing.length > 0) throw this.#missing(missing);
  }

  async title(value: string | undefined): Promise<string> {
    const given = nonBlank(value);
    if (given !== undefined) return given;
    this.#requireInteractive(['--title', '<TEXT>']);
    const title = await clack.text({
      message: 'Title',
      placeholder: 'Describe the backlog item',
      validate: (input) =>
        nonBlank(input) === undefined ? 'A title is required.' : undefined,
    });
    return unwrapPrompt(title).trim();
  }

  async kind(value: BacklogKind | undefined): Promise<BacklogKind> {
    if (value !== undefined) return value;
    this.#requireInteractive(['--kind', '<KIND>']);
    return unwrapPrompt(
      await clack.select<BacklogKind>({
        message: 'Kind',
        options: [
          {
            value: 'feature',
            label: 'Feature',
            hint: 'New capability or value',
          },
          {
            value: 'defect',
            label: 'Defect',
            hint: 'Existing behavior is incorrect',
          },
          {
            value: 'risk',
            label: 'Risk',
            hint: 'Security, reliability, or recurring-failure exposure',
          },
          {
            value: 'debt',
            label: 'Debt',
            hint: 'Friction that slows future work',
          },
        ],
      }),
    );
  }

  async workType(value: WorkType | undefined): Promise<WorkType> {
    if (value !== undefined) return value;
    this.#requireInteractive(['--work-type', '<TYPE>']);
    return unwrapPrompt(
      await clack.select<WorkType>({
        message: 'Work type',
        options: [
          {
            value: 'business',
            label: 'Business',
            hint: 'Creates direct customer or business value',
          },
          {
            value: 'internal',
            label: 'Internal',
            hint: 'Improves our own capability or tooling',
          },
          {
            value: 'change',
            label: 'Change',
            hint: 'Scheduled modification to existing behavior',
          },
          {
            value: 'unplanned',
            label: 'Unplanned',
            hint: 'Interrupt or incident — arrived outside planning',
          },
        ],
      }),
    );
  }

  /** Free text that the tool keeps exactly as given: a question, an answer, a note. */
  async text(
    value: string | undefined,
    label: string,
    input: Input,
  ): Promise<string> {
    if (value !== undefined && nonBlank(value) !== undefined) return value;
    this.#requireInteractive(input);
    const text = await clack.text({
      message: label,
      validate: (entered) =>
        nonBlank(entered) === undefined ? `${label} is required.` : undefined,
    });
    return unwrapPrompt(text);
  }

  /** The command to run when none is given. */
  async command(
    choices: readonly { value: string; label: string }[],
  ): Promise<string> {
    this.#requireInteractive(['<command>']);
    return unwrapPrompt(
      await clack.select<string>({
        message: 'What would you like to do?',
        options: [...choices],
      }),
    );
  }

  /**
   * Consent for a destructive or severe write: `--yes` gives it; else a
   * destructive one asks yes or no, and a severe one asks to type its
   * target. A refusal cancels.
   */
  async confirm(request: Confirmation, yes: boolean): Promise<void> {
    if (yes) return;
    if (!this.#interactive) {
      throw new CliError({
        reason: 'confirmation_required',
        message: `${request.message} Rerun with --yes to confirm.`,
        data: { effects: [...request.effects] },
        next: [
          nextCommand(
            [...this.#argv, '--yes'],
            `Only after a human approves: ${request.effects.join(' ')}`,
          ),
        ],
      });
    }
    clack.log.warn(request.effects.join('\n'));
    if (request.tier === 'severe') {
      const { target } = request;
      const typed = unwrapPrompt(
        await clack.text({
          message: `${request.message} Type ${target} to confirm.`,
        }),
      );
      if (typed.trim() !== target) throw cancelled();
      return;
    }
    const confirmed = unwrapPrompt(
      await clack.confirm({ message: request.message, initialValue: false }),
    );
    if (!confirmed) throw cancelled();
  }

  /** Fails unless a person at a terminal can answer prompts. */
  requireTerminal(next: readonly string[]): void {
    if (this.#interactive) return;
    throw new CliError({
      reason: 'terminal_required',
      message: 'This command requires an interactive terminal.',
      data: {},
      next: [nextCommand(next)],
    });
  }

  #requireInteractive(input: Input): void {
    if (!this.#interactive) throw this.#missing([input]);
  }

  #missing(inputs: readonly Input[]): CliError {
    const named = inputs.map((input) => input.join(' '));
    return new CliError({
      reason: 'missing_value',
      message: `Missing ${named.join(', ')}.`,
      data: { inputs: named },
      next: [nextCommand([...this.#argv, ...inputs.flat()])],
    });
  }
}

function cancelled(): CliError {
  return new CliError({ reason: 'canceled', message: 'Cancelled.', data: {} });
}

function unwrapPrompt<Value>(value: Value | typeof clack.CANCEL_SYMBOL): Value {
  if (clack.isCancel(value)) throw cancelled();
  return value;
}
