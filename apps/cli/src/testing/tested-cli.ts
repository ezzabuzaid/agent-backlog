import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { type TemporaryDirectory, TemporaryFiles } from '@zukhruf/fs';
import {
  Command,
  type Completed,
  type Environment,
  ExitError,
} from '@zukhruf/process';

import { type InspectedItem, inspectedItemResult } from './cli-results.ts';

/**
 * The CLI that a test file runs as agent-backlog. The file runs once as
 * itself, against the database of its HOME. A file that has a
 * `.remote.test.ts` sibling (add, conditions, errors, readiness, search) runs
 * once more as its import, with `?backend=remote` in its URL: then each
 * command runs through `agent-backlog serve` over that same database.
 * schema-migration has no sibling: one server migrates the database once, so
 * migration under contention is the local store's property.
 */
export class TestedCli {
  readonly #script: string;

  constructor(testFileUrl: string) {
    const remote =
      new URL(testFileUrl).searchParams.get('backend') === 'remote';
    this.#script = fileURLToPath(
      new URL(remote ? './remote-cli.ts' : '../cli.ts', import.meta.url),
    );
  }

  /**
   * A new HOME. An abort of `signal` stops each command that the HOME runs. A
   * test gives its `t.signal`: at its time limit the command that it awaits
   * then rejects, so the test ends and removes the HOME.
   */
  async home(signal: AbortSignal): Promise<CliHome> {
    return new CliHome(
      this.#script,
      signal,
      await new TemporaryFiles().directory('agent-backlog-cli-'),
    );
  }
}

/**
 * A HOME of its own for the CLI and for Git: the backlog database, the Git
 * configuration and the repositories of one test, removed when it ends.
 */
export class CliHome implements AsyncDisposable {
  readonly #script: string;
  readonly #signal: AbortSignal;
  readonly #folder: TemporaryDirectory;
  readonly path: string;
  /**
   * The environment of the tests with this HOME, and without what the machine
   * gives the CLI: its server, its Claude Code session, and its OpenRouter
   * key, so no test makes a paid call.
   */
  readonly env: Environment;

  constructor(script: string, signal: AbortSignal, folder: TemporaryDirectory) {
    this.#script = script;
    this.#signal = signal;
    this.#folder = folder;
    this.path = folder.path;
    this.env = {
      ...process.env,
      HOME: folder.path,
      AGENT_BACKLOG_URL: undefined,
      CLAUDE_CODE_SESSION_ID: undefined,
      OPENROUTER_API_KEY: undefined,
    };
  }

  /** One run of the CLI in `cwd`, with `env` on top of the environment. */
  command(cwd: string, args: readonly string[], env?: Environment): Command {
    return new Command(
      process.execPath,
      ['--no-warnings', this.#script, ...args],
      {
        cwd,
        env: { ...this.env, ...env },
        clock: globalThis,
      },
    );
  }

  /**
   * Runs the CLI to its end. The run must not block the process: the tests of
   * a file start at the same time in one process, and so do their time limits,
   * so with spawnSync each test takes as long as the file.
   */
  async agentBacklog(
    cwd: string,
    args: readonly string[],
    env?: Environment,
  ): Promise<CliRun> {
    const run = await this.command(cwd, args, env).run({
      signal: this.#signal,
    });
    return new CliRun(args, run);
  }

  /**
   * An item filed in the checkout `cwd`: internal debt, with the `options` of
   * `items create` that the test is about.
   */
  async filedItem(
    cwd: string,
    title: string,
    options: readonly string[] = [],
    env?: Environment,
  ): Promise<InspectedItem> {
    const filed = await this.agentBacklog(
      cwd,
      [
        ...['items', 'create', '--title', title],
        ...['--kind', 'debt', '--work-type', 'internal'],
        ...options,
        '--json',
      ],
      env,
    );
    return inspectedItemResult.parse(filed.json()).item;
  }

  async git(cwd: string, args: readonly string[]): Promise<void> {
    const run = await new Command('git', args, {
      cwd,
      env: this.env,
      clock: globalThis,
    }).run({ signal: this.#signal });
    if (run.exitCode !== 0) throw new ExitError(`git ${args.join(' ')}`, run);
  }

  /** The path of a new Git repository in this HOME. */
  async gitRepository(name: string): Promise<string> {
    const directory = join(this.path, name);
    await mkdir(directory);
    await this.git(directory, ['init', '--quiet']);
    return directory;
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.#folder.cleanup();
  }
}

/** What one command of the CLI answered. */
export class CliRun {
  readonly #args: readonly string[];
  readonly #run: Completed;
  /** The exit code, or the signal that ended the CLI. */
  readonly status: number | NodeJS.Signals;
  readonly stdout: string;
  readonly stderr: string;

  constructor(args: readonly string[], run: Completed) {
    this.#args = args;
    this.#run = run;
    this.status = run.signal === undefined ? run.exitCode : run.signal;
    this.stdout = run.stdout;
    this.stderr = run.stderr;
  }

  /** The document that the command printed. A failed command throws its end. */
  json(): unknown {
    if (this.status !== 0) throw this.#unexpectedEnd();
    return JSON.parse(this.stdout);
  }

  /**
   * The failure of the command, with the document that it wrote on stderr. A
   * command that succeeded throws its end.
   */
  refusal(): {
    status: number | NodeJS.Signals;
    stdout: string;
    stderr: unknown;
  } {
    if (this.status === 0) throw this.#unexpectedEnd();
    return {
      status: this.status,
      stdout: this.stdout,
      stderr: JSON.parse(this.stderr),
    };
  }

  // doctor reports a problem on stdout and leaves stderr empty.
  #unexpectedEnd(): ExitError {
    return new ExitError(`agent-backlog ${this.#args.join(' ')}`, {
      ...this.#run,
      stderr: this.stderr || this.stdout,
    });
  }
}
