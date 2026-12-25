import assert from 'node:assert/strict';
import { join } from 'node:path';
import { test } from 'node:test';

import { open } from '@zukhruf/sqlite-open';

import { TestedCli } from './tested-cli.ts';

const CLI = new TestedCli(import.meta.url);

test('json() of a failed doctor, which prints its report on stdout, throws the end of the run', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');
  const created = await home.agentBacklog(alpha, [
    ...['items', 'create', '--title', 'in a lost repository'],
    ...['--kind', 'debt', '--work-type', 'internal', '--json'],
  ]);
  assert.equal(created.status, 0, created.stderr);
  {
    using database = open(join(home.path, '.agent-backlog', 'backlog.sqlite'), {
      enableForeignKeyConstraints: false,
    });
    database.exec('UPDATE backlog_items SET repository_id = 99');
  }

  const doctor = await home.agentBacklog(alpha, ['doctor', '--json']);

  assert.equal(doctor.status, 1, doctor.stderr);
  assert.partialDeepStrictEqual(JSON.parse(doctor.stdout), { ok: false });
  assert.throws(() => doctor.json(), { name: 'ExitError' });
});

test('refusal() of a run that succeeded throws the end of the run', async (t) => {
  await using home = await CLI.home(t.signal);
  const alpha = await home.gitRepository('alpha');

  const listed = await home.agentBacklog(alpha, ['items', 'list', '--json']);

  assert.equal(listed.status, 0, listed.stderr);
  assert.throws(() => listed.refusal(), { name: 'ExitError' });
});
