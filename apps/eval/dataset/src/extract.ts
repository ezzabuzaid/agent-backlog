import { homedir } from 'node:os';

import { claudeCodeRoot } from '@deepagents/trajectory';

import { extract } from './bronze/bronze.ts';
import { warehousePath } from './destination.ts';

const counts = await extract({
  root: claudeCodeRoot({ ...process.env, HOME: homedir() }),
  path: warehousePath,
});
for (const { stream, written, deleted, rows } of counts)
  console.log(
    `${stream}: ${rows} rows (${written} written, ${deleted} deleted)`,
  );
console.log(warehousePath);
