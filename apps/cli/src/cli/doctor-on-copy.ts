import { randomUUID } from 'node:crypto';
import { addAbortListener } from 'node:events';
import { join } from 'node:path';
import { backup } from 'node:sqlite';

import * as clack from '@clack/prompts';
import { TemporaryFiles, isErrno } from '@zukhruf/fs';
import { Shutdown } from '@zukhruf/shutdown';
import {
  MissingError,
  SQLITE_CANTOPEN,
  open,
  sqliteResultCode,
} from '@zukhruf/sqlite-open';

import type { DoctorCheck } from '@agent-backlog/backlog';
import {
  BacklogRepository,
  SCHEMA_VERSION,
  getBacklogDirectory,
} from '@agent-backlog/backlog-store';

import { invalidArguments, toCliError } from './errors.ts';
import { printChecks, printJson } from './presentation.ts';

// https://www.sqlite.org/rescode.html; @zukhruf/sqlite-open does not export them.
const SQLITE_IOERR = 10;
const SQLITE_FULL = 13;

/** A full disk gives each of these: it depends on the file that SQLite makes then. */
const FULL_DISK_CODES = [SQLITE_IOERR, SQLITE_FULL, SQLITE_CANTOPEN];

const STEPS = [
  'Copy',
  'Backlog',
  'Search index',
  'Keyword search',
  'Search by meaning',
] as const;

type Step = (typeof STEPS)[number];

/** The index comes first, so the copy of the backlog is never older than it. */
const DATA_FILES = ['search.sqlite', 'backlog.sqlite'] as const;

/**
 * More pages than a file has, so the copy is one step: SQLite starts a copy of
 * many steps again after each write of another process.
 */
const EVERY_PAGE = 2 ** 31 - 1;

const OUTCOMES = {
  usable: { exitCode: 0, message: 'This version can use the data.' },
  unusable: { exitCode: 1, message: 'This version cannot use the data.' },
  // EX_TEMPFAIL of sysexits.h: "the user is invited to retry".
  'no-verdict': {
    exitCode: 75,
    message:
      'No verdict: a fault outside this version stopped the check. Run it again when the fault is gone.',
  },
} as const;

interface PassedStep {
  readonly label: Step;
  readonly detail: string;
}

type Trial =
  | { readonly outcome: 'usable'; readonly passed: readonly PassedStep[] }
  | {
      readonly outcome: 'unusable' | 'no-verdict';
      readonly passed: readonly PassedStep[];
      readonly stoppedAt: Step;
      readonly reason: string;
    };

export function reportOnCopy(trial: Trial, json: boolean): void {
  const { exitCode, message } = OUTCOMES[trial.outcome];
  const checks = trial.passed.map((step): DoctorCheck => ({
    ...step,
    status: 'pass',
  }));
  if (trial.outcome !== 'usable') {
    checks.push(
      {
        label: trial.stoppedAt,
        status: trial.outcome === 'unusable' ? 'fail' : 'warn',
        detail: trial.reason,
      },
      ...STEPS.slice(STEPS.indexOf(trial.stoppedAt) + 1).map(
        (label): DoctorCheck => ({
          label,
          status: 'warn',
          detail: `Not run because "${trial.stoppedAt}" did not pass`,
        }),
      ),
    );
  }
  process.exitCode = exitCode;
  if (json) {
    printJson({ outcome: trial.outcome, checks });
    return;
  }
  clack.intro('agent-backlog');
  printChecks(checks);
  clack.outro(message);
}

export async function tryOnCopy(): Promise<Trial> {
  if (process.env.AGENT_BACKLOG_URL !== undefined) {
    throw invalidArguments(
      '--on-copy reads the data files of this machine, but AGENT_BACKLOG_URL is set. On the machine that has the files, run: env -u AGENT_BACKLOG_URL agent-backlog doctor --on-copy',
      '--on-copy',
    );
  }
  const passed: PassedStep[] = [];
  let step: Step = 'Copy';
  const pass = (detail: string) => {
    passed.push({ label: step, detail });
  };
  using shutdown = new Shutdown();
  using stack = new DisposableStack();
  try {
    const copy = stack.use(
      new TemporaryFiles().directorySync('agent-backlog-on-copy-'),
    );
    // A search pass takes no signal and can run for a minute, so a stop removes
    // the copy at once and ends the process (@zukhruf/shutdown README, "End a
    // program that a library keeps alive").
    stack.use(
      addAbortListener(shutdown.signal, () => {
        copy.cleanup();
        process.exit();
      }),
    );
    const directory = copy.path;
    pass(await copyDataFiles(directory));

    step = 'Backlog';
    const repository = stack.adopt(
      new BacklogRepository(directory),
      (opened) => {
        opened.close();
      },
    );
    const read = readStoredRows(repository);
    // Words that no other item holds, so only the new item can answer.
    const [word, sameMeaning] = [newWord(), newWord()];
    const { id } = repository.create(
      { name: 'doctor --on-copy', gitCommonDirectory: directory },
      { title: word, kind: 'debt', workType: 'internal' },
    );
    pass(`Schema ${SCHEMA_VERSION} opens; ${read}; a new item is created`);

    step = 'Search index';
    const { BacklogSearch, StandInEmbeddingModel } =
      await import('@agent-backlog/search');
    const standIn = new StandInEmbeddingModel([word, sameMeaning]);
    const search = new BacklogSearch({
      directory,
      repository,
      model: standIn.model,
      clock: globalThis,
    });
    pass('Opens');

    step = 'Keyword search';
    if (!(await search.keywords(word, {})).includes(id)) {
      throw new Error('The search does not find the new item.');
    }
    pass('Finds the new item');

    step = 'Search by meaning';
    const similar = await search.similar(sameMeaning, {}, 1);
    if (similar.found === 'by words') throw similar.warning;
    if (!similar.ids.includes(id)) {
      throw new Error('The search does not find the new item.');
    }
    pass(
      `Finds the new item; a search by meaning would send ${standIn.texts} texts to the model`,
    );
    return { outcome: 'usable', passed };
  } catch (error) {
    // The copy reads no row, so its failure says nothing about this version.
    const undecided = step === 'Copy' || isFaultOfMachine(error);
    return {
      outcome: undecided ? 'no-verdict' : 'unusable',
      passed,
      stoppedAt: step,
      reason: messageOnOneLine(error),
    };
  }
}

function isFaultOfMachine(error: unknown): boolean {
  // elt and the search wrap the error of SQLite, some more than once.
  for (let cause = error; Error.isError(cause); cause = cause.cause) {
    const result = sqliteResultCode(cause);
    if (
      isErrno(cause, 'ENOSPC') ||
      (result !== undefined && FULL_DISK_CODES.includes(result.code)) ||
      toCliError(cause).reason === 'search_index_busy'
    ) {
      return true;
    }
  }
  return false;
}

async function copyDataFiles(directory: string): Promise<string> {
  const details: string[] = [];
  for (const file of DATA_FILES) {
    try {
      using source = open(join(getBacklogDirectory(), file), {
        readOnly: true,
      });
      await backup(source, join(directory, file), { rate: EVERY_PAGE });
      details.push(`${file} is copied`);
    } catch (error) {
      if (!(error instanceof MissingError)) throw error;
      details.push(`${file} is not made yet`);
    }
  }
  return details.join('; ');
}

/**
 * Reads each row as the commands and a new search index read it. The readers
 * come first: their error names the value that this version refuses.
 */
function readStoredRows(repository: BacklogRepository): string {
  const items = repository.list();
  const conditions = repository.conditions.list(items.map(({ id }) => id));
  repository.listRepositories();
  repository.changes(null).toArray();
  const { integrityMessages, foreignKeyViolationCount } = repository.diagnose();
  const integrity = integrityMessages.join('; ');
  if (integrity !== 'ok') {
    throw new Error(`The integrity check found: ${integrity}`);
  }
  if (foreignKeyViolationCount > 0) {
    throw new Error(`Foreign key violations: ${foreignKeyViolationCount}`);
  }
  return `${count(items)} items and ${count(conditions)} conditions read`;
}

function count(rows: readonly unknown[]): string {
  return rows.length.toLocaleString('en-US');
}

function newWord(): string {
  return randomUUID().replaceAll('-', '');
}

function messageOnOneLine(error: unknown): string {
  const message = Error.isError(error) ? error.message : String(error);
  return message.replaceAll(/\s*\n\s*/g, ' ');
}
