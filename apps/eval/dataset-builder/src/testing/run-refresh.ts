import { execFile } from 'node:child_process';
import { join } from 'node:path';
import { promisify } from 'node:util';

/**
 * Runs the `refresh` script on the transcripts and the backlog store of the
 * home folder `home`, writes `output/warehouse.sqlite` there, and returns the
 * lines it printed. Rejects with the script's stderr when it fails.
 */
export async function runRefresh(home: string): Promise<string[]> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    [
      '--conditions=@agent-backlog/source',
      join(import.meta.dirname, '../refresh.ts'),
    ],
    { cwd: home, env: { HOME: home } },
  );
  return stdout.trimEnd().split('\n');
}
