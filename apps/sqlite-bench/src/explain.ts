import { copyFile, mkdir, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';
import { install } from '@zukhruf/vectors/sqlite';
import { z } from 'zod';

import { freezeClock } from './clock.ts';
import type { Command } from './commands.ts';
import { readWorkload } from './workload.ts';

/**
 * EXPLAIN QUERY PLAN of each distinct SQL text of a workload, on the backlog
 * and the search index as the baseline opens them, into `out/plans.md`.
 */
const { values } = parseArgs({
  options: {
    capture: { type: 'string' },
    backlog: { type: 'string' },
    search: { type: 'string' },
    out: { type: 'string', default: 'out' },
  },
});
if (
  values.capture === undefined ||
  values.backlog === undefined ||
  values.search === undefined
) {
  throw new Error(
    'Usage: explain.ts --capture <dir> --backlog <backlog.sqlite> --search <search.sqlite> [--out out]',
  );
}

const PlanRow = z.object({
  id: z.number(),
  parent: z.number(),
  detail: z.string(),
});

interface Text {
  readonly database: 'backlog' | 'search';
  readonly sql: string;
  readonly commands: Set<Command>;
  runs: number;
}

const workload = await readWorkload(resolve(values.capture));
const texts = new Map<string, Text>();
for (const op of workload.ops) {
  for (const statement of op.statements) {
    // The memory databases are @zukhruf/schema-drift's blank ones, which
    // hold only what a declaration makes, and a failed prepare has no plan.
    if (statement.database === 'memory' || statement.method === 'prepare') {
      continue;
    }
    const key = `${statement.database}\u0000${statement.sql}`;
    const text = texts.get(key) ?? {
      database: statement.database,
      sql: statement.sql,
      commands: new Set<Command>(),
      runs: 0,
    };
    text.commands.add(op.command);
    text.runs += 1;
    texts.set(key, text);
  }
}

await using folder = await new TemporaryFiles().directory(
  'sqlite-bench-explain-',
);
const backlogFile = join(folder.path, 'backlog.sqlite');
await copyFile(resolve(values.backlog), backlogFile);
using backlog = open(backlogFile);
freezeClock(backlog, workload.nowMs);
using search = open(resolve(values.search), { readOnly: true });
install(search);

const sections = [...texts.values()].map((text) => {
  const plan = planOf(text.database === 'backlog' ? backlog : search, text.sql);
  return [
    `## ${text.database}: ${[...text.commands].join(', ')} (${text.runs} runs)`,
    '',
    '```sql',
    text.sql.trim(),
    '```',
    '',
    '```text',
    plan,
    '```',
    '',
  ].join('\n');
});
const out = resolve(values.out);
await mkdir(out, { recursive: true });
await writeFile(
  join(out, 'plans.md'),
  [
    '# Query plans of the workload',
    '',
    `EXPLAIN QUERY PLAN of each of the ${texts.size} distinct SQL texts that reached the backlog or the search index, on the snapshots as the baseline opens them. A plan does not show the statements of a trigger the SQL fires.`,
    '',
    ...sections,
  ].join('\n'),
);
console.log(`${texts.size} plans in ${join(out, 'plans.md')}`);

/** The plan as a tree, one line per step; a statement with no plan gives SQLite's error. */
function planOf(database: DatabaseSync, sql: string): string {
  let rows: unknown[];
  try {
    rows = database.prepare(`EXPLAIN QUERY PLAN ${sql}`).all();
  } catch (error) {
    if (Error.isError(error) && 'errcode' in error) {
      return `(no plan: ${error.message})`;
    }
    throw error;
  }
  if (rows.length === 0) return '(no plan)';
  const depth = new Map<number, number>([[0, -1]]);
  return rows
    .map((row) => {
      const { id, parent, detail } = PlanRow.parse(row);
      const level = (depth.get(parent) ?? -1) + 1;
      depth.set(id, level);
      return `${'  '.repeat(level)}${detail}`;
    })
    .join('\n');
}
