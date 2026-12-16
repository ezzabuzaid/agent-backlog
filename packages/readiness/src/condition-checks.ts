import type { CheckedCondition, RanCheck } from '@agent-backlog/backlog';

import { GitWorkingTree } from './git-working-tree.ts';
import { type CheckResult, NpmRegistry } from './npm-registry.ts';

/**
 * Runs the npm and Git checks of conditions on this machine, where the
 * user's npm and checkouts are, and answers each condition with its result.
 * A check that several conditions share, the same package and range or the
 * same checkout and glob, runs once.
 */
export async function runChecks(
  conditions: readonly CheckedCondition[],
): Promise<RanCheck[]> {
  const npm = new NpmRegistry();
  const git = new GitWorkingTree();
  const runs = new Map<string, Promise<CheckResult>>();
  return await Promise.all(
    conditions.map(async (condition) => {
      const key =
        condition.kind === 'published'
          ? `published ${condition.packageName}@${condition.range}`
          : `clean ${condition.gitCommonDirectory} ${condition.glob}`;
      const result =
        runs.get(key) ??
        (condition.kind === 'published'
          ? npm.check(condition.packageName, condition.range)
          : git.checkClean(condition.gitCommonDirectory, condition.glob));
      runs.set(key, result);
      return { condition, result: await result };
    }),
  );
}
