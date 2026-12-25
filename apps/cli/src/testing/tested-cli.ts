import { fileURLToPath } from 'node:url';

/**
 * The script that a CLI test file runs as agent-backlog. The file runs once
 * as itself, against the database of its HOME. A file that has a
 * `.remote.test.ts` sibling (add, conditions, errors, readiness, search) runs
 * once more as its import, with `?backend=remote` in its URL: then each
 * command runs through `agent-backlog serve` over that same database. schema-migration has no
 * sibling: one server migrates the database once, so migration under
 * contention is the local store's property.
 *
 * Run the script with an awaited Command, not with spawnSync. The tests of a
 * file start at the same time in one process, and so do their time limits:
 * a run that blocks the process makes each test take as long as the file.
 */
export function cliUnderTest(testFileUrl: string): string {
  const remote = new URL(testFileUrl).searchParams.get('backend') === 'remote';
  return fileURLToPath(
    new URL(remote ? './remote-cli.ts' : '../cli.ts', import.meta.url),
  );
}
