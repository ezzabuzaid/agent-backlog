import { homedir } from 'node:os';

import { claudeCodeRoot } from '@deepagents/trajectory';

import { bronzePath, extract } from './bronze/bronze.ts';

const counts = await extract({
  root: claudeCodeRoot({ ...process.env, HOME: homedir() }),
  path: bronzePath,
});
for (const { stream, written, deleted, rows } of counts)
  console.log(
    `${stream}: ${rows} rows (${written} written, ${deleted} deleted)`,
  );
console.log(bronzePath);
