import assert from 'node:assert/strict';
import { glob } from 'node:fs/promises';
import { join, sep } from 'node:path';
import test from 'node:test';

import { DerivedDataset } from '@eltjs/elt';

import pipeline from './pipeline.ts';

test('every derived dataset carries the prefix of its layer and is in the pipeline', async () => {
  const found: string[] = [];
  const declared: unknown[] = [];
  for await (const path of glob(['silver/*.ts', 'gold/*/*.ts'], {
    cwd: import.meta.dirname,
    exclude: ['**/*.test.ts'],
  })) {
    const { default: dataset }: { default?: unknown } = await import(
      join(import.meta.dirname, path)
    );
    if (!(dataset instanceof DerivedDataset)) continue;
    declared.push(dataset);
    const [layer] = path.split(sep);
    if (!dataset.name.startsWith(`${layer}_`))
      found.push(`${dataset.name} of ${path} has no prefix ${layer}_`);
    if (!pipeline.derived.includes(dataset))
      found.push(`${dataset.name} of ${path} is not in the pipeline`);
  }

  assert.deepEqual(found, []);
  assert.equal(declared.length, pipeline.derived.length);
});
