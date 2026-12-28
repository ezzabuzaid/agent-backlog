import { millisecondsInDay } from 'date-fns/constants';

import type {
  Backlog,
  CleanCondition,
  Condition,
  DoctorCheck,
  PublishedCondition,
} from '@agent-backlog/backlog';
import { SCHEMA_VERSION } from '@agent-backlog/backlog-store';
import {
  GitRepositoryRequiredError,
  resolveCurrentGitRepository,
} from '@agent-backlog/git-repository';
import {
  ConditionEvaluator,
  GitWorkingTree,
  NpmRegistry,
} from '@agent-backlog/readiness';

import { printDoctorReport } from './presentation.ts';

const LONG_WAIT_DAYS = 30;

export function reportChecks(checks: DoctorCheck[], json: boolean): void {
  const ok = checks.every((check) => check.status !== 'fail');
  printDoctorReport({ checks, ok }, json);
  if (!ok) process.exitCode = 1;
}

export async function doctorChecks(
  repository: Backlog,
): Promise<DoctorCheck[]> {
  const diagnostics = await repository.diagnose();
  return [
    {
      label: 'Storage',
      status: 'pass',
      detail: diagnostics.databasePath,
    },
    {
      label: 'Runtime',
      status: 'pass',
      detail: `Node ${process.versions.node}, SQLite ${diagnostics.sqliteVersion}`,
    },
    createSchemaCheck(diagnostics.schemaVersion),
    createIntegrityCheck(diagnostics.integrityMessages),
    createForeignKeyCheck(diagnostics.foreignKeyViolationCount),
    await createRepositoryCheck(repository, diagnostics.schemaVersion),
    ...(diagnostics.schemaVersion === SCHEMA_VERSION
      ? await createConditionChecks(repository)
      : []),
  ];
}

function createSchemaCheck(schemaVersion: number): DoctorCheck {
  if (schemaVersion === SCHEMA_VERSION) {
    return {
      label: 'Schema',
      status: 'pass',
      detail: `Version ${schemaVersion}`,
    };
  }

  return {
    label: 'Schema',
    status: 'fail',
    detail: `Expected version ${SCHEMA_VERSION}, found ${schemaVersion}`,
  };
}

function createIntegrityCheck(messages: string[]): DoctorCheck {
  const ok = messages.length === 1 && messages[0] === 'ok';
  return {
    label: 'Integrity',
    status: ok ? 'pass' : 'fail',
    detail: ok ? 'PRAGMA integrity_check passed' : messages.join('; '),
  };
}

function createForeignKeyCheck(violationCount: number): DoctorCheck {
  return {
    label: 'Foreign keys',
    status: violationCount === 0 ? 'pass' : 'fail',
    detail:
      violationCount === 0
        ? 'No violations'
        : `${violationCount} ${violationCount === 1 ? 'violation' : 'violations'}`,
  };
}

async function createRepositoryCheck(
  repository: Backlog,
  schemaVersion: number,
): Promise<DoctorCheck> {
  if (schemaVersion !== SCHEMA_VERSION) {
    return {
      label: 'Repository',
      status: 'warn',
      detail: 'Skipped because the database schema is not current',
    };
  }

  try {
    const current = resolveCurrentGitRepository();
    const registered = await repository.findRepositoryByGitCommonDirectory(
      current.gitCommonDirectory,
    );

    return registered
      ? {
          label: 'Repository',
          status: 'pass',
          detail: `${registered.name} (#${registered.id}) is registered`,
        }
      : {
          label: 'Repository',
          status: 'warn',
          detail: `${current.name} is not registered; agent-backlog items create registers it`,
        };
  } catch (error) {
    if (error instanceof GitRepositoryRequiredError) {
      return {
        label: 'Repository',
        status: 'warn',
        detail: 'Skipped because the current directory is not a Git repository',
      };
    }
    throw error;
  }
}

/**
 * The doctor is read-only, so it reads the last stored npm and Git results
 * and runs its own checks without storing them.
 */
async function createConditionChecks(
  repository: Backlog,
): Promise<DoctorCheck[]> {
  const conditions = [
    ...(
      await new ConditionEvaluator(repository.conditions, {
        refresh: false,
      }).evaluate()
    ).values(),
  ].flat();
  const nowMs = await repository.conditions.nowMs();

  return [
    await createPublishedPackageCheck(
      conditions.filter(
        (condition): condition is Condition & PublishedCondition =>
          condition.kind === 'published',
      ),
    ),
    await createCleanRepositoryCheck(
      conditions.filter(
        (condition): condition is Condition & CleanCondition =>
          condition.kind === 'clean',
      ),
    ),
    createLongWaitCheck(conditions, nowMs),
    createTriggerProseCheck(
      await repository.conditions.listTriggerProseWithoutConditions(),
    ),
  ];
}

async function createPublishedPackageCheck(
  conditions: PublishedCondition[],
): Promise<DoctorCheck> {
  const npm = new NpmRegistry();
  const packageNames = [
    ...new Set(conditions.map((condition) => condition.packageName)),
  ];
  const answers = await Promise.all(
    packageNames.map(async (packageName) => ({
      packageName,
      answer: await npm.exists(packageName),
    })),
  );
  const problems = answers.flatMap(({ packageName, answer }) => {
    if (answer.state === 'met') return [];
    const items = conditions
      .filter((condition) => condition.packageName === packageName)
      .map((condition) => `#${condition.itemId}`)
      .join(', ');
    return [`${answer.detail} (${items})`];
  });

  return problems.length === 0
    ? {
        label: 'Published conditions',
        status: 'pass',
        detail: `${packageNames.length} ${packageNames.length === 1 ? 'package is' : 'packages are'} on npm`,
      }
    : {
        label: 'Published conditions',
        status: 'warn',
        detail: problems.join('; '),
      };
}

async function createCleanRepositoryCheck(
  conditions: CleanCondition[],
): Promise<DoctorCheck> {
  const git = new GitWorkingTree();
  const answers = await Promise.all(
    conditions.map(async (condition) => ({
      condition,
      answer: await git.checkClean(
        condition.gitCommonDirectory,
        condition.glob,
      ),
    })),
  );
  const problems = answers
    .filter(({ answer }) => answer.state === 'unknown')
    .map(
      ({ condition, answer }) =>
        `#${condition.itemId} names ${condition.repositoryName}, whose checkout the tool cannot read: ${answer.detail}`,
    );

  return problems.length === 0
    ? {
        label: 'Clean conditions',
        status: 'pass',
        detail: `${conditions.length} ${conditions.length === 1 ? 'condition names a readable checkout' : 'conditions name readable checkouts'}`,
      }
    : {
        label: 'Clean conditions',
        status: 'warn',
        detail: problems.join('; '),
      };
}

function createLongWaitCheck(
  conditions: Condition[],
  nowMs: number,
): DoctorCheck {
  const waiting = conditions.filter(
    (condition) =>
      condition.state !== 'met' &&
      nowMs - condition.createdAtMs >= LONG_WAIT_DAYS * millisecondsInDay,
  );

  return waiting.length === 0
    ? {
        label: 'Long waits',
        status: 'pass',
        detail: `No condition is still not met after ${LONG_WAIT_DAYS} days`,
      }
    : {
        label: 'Long waits',
        status: 'warn',
        detail: `Not met after ${LONG_WAIT_DAYS} days: ${waiting.map((condition) => `#${condition.itemId} (${condition.kind})`).join(', ')}`,
      };
}

function createTriggerProseCheck(itemIds: number[]): DoctorCheck {
  return itemIds.length === 0
    ? {
        label: 'Trigger prose',
        status: 'pass',
        detail: 'Every open item that names a trigger has a condition',
      }
    : {
        label: 'Trigger prose',
        status: 'warn',
        detail: `${itemIds.length} open ${itemIds.length === 1 ? 'item says' : 'items say'} "Trigger:" but ${itemIds.length === 1 ? 'has' : 'have'} no condition: ${itemIds.map((id) => `#${id}`).join(', ')}`,
      };
}
