import { fileURLToPath } from 'node:url';

/**
 * The script that a CLI test file runs as agent-backlog. The file runs once
 * as itself, against the database of its HOME, and once more as the import of
 * its `.remote.test.ts` sibling, with `?backend=remote` in its URL: then each
 * command runs through `agent-backlog serve` over that same database.
 */
export function cliUnderTest(testFileUrl: string): string {
  const remote = new URL(testFileUrl).searchParams.get('backend') === 'remote';
  return fileURLToPath(
    new URL(remote ? './remote-cli.ts' : '../cli.ts', import.meta.url),
  );
}
