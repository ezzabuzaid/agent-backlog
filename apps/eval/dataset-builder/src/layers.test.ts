import assert from 'node:assert/strict';
import { glob } from 'node:fs/promises';
import { join, sep } from 'node:path';
import test from 'node:test';

import { Connection, DerivedDataset } from '@eltjs/elt';

import { DatasetBuilder } from '@agent-backlog/datasets';

import pipeline from './pipeline.ts';

// The default export of each file that the pattern names, by its path.
async function defaultExports(pattern: string): Promise<[string, unknown][]> {
  const found: [string, unknown][] = [];
  for await (const path of glob(pattern, {
    cwd: import.meta.dirname,
    exclude: ['**/*.test.ts'],
  })) {
    const module: { default?: unknown } = await import(
      join(import.meta.dirname, path)
    );
    found.push([path, module.default]);
  }
  return found;
}

test('every file of bronze default-exports a connection that the pipeline runs', async () => {
  const files = await defaultExports('bronze/*.ts');

  const wrong = files.filter(
    ([, connection]) =>
      !(connection instanceof Connection) ||
      !pipeline.connections.includes(connection),
  );

  assert.deepEqual(
    wrong.map(([path]) => path),
    [],
  );
  assert.equal(files.length, pipeline.connections.length);
});

test('every file of silver and gold default-exports a dataset with the prefix of its layer that the pipeline refreshes, or in gold a DatasetBuilder of such datasets', async () => {
  const files = [
    ...(await defaultExports('silver/*.ts')),
    ...(await defaultExports('gold/*/*.ts')),
  ];

  const builders = files.filter(
    ([path, dataset]) =>
      path.startsWith(`gold${sep}`) &&
      dataset instanceof DatasetBuilder &&
      dataset.members.every((member) => pipeline.derived.includes(member)),
  );
  const tables = files.filter(
    ([path, dataset]) =>
      dataset instanceof DerivedDataset &&
      dataset.name.startsWith(`${path.split(sep)[0]}_`) &&
      pipeline.derived.includes(dataset),
  );

  const right = new Set([...builders, ...tables]);
  assert.deepEqual(
    files.filter((file) => !right.has(file)).map(([path]) => path),
    [],
  );
  assert.equal(tables.length, pipeline.derived.length);
});
