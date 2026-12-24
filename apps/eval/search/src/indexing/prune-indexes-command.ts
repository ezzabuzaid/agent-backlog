import { glob } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

import { CollectionLoader } from '@capricious/cli/collection';

import { indexes } from './index-folder.ts';
import { IndexPruner } from './index-pruner.ts';

const { values } = parseArgs({ options: { 'dry-run': { type: 'boolean' } } });
const dryRun = values['dry-run'] === true;

const folder = new URL('../collections/', import.meta.url);
const snapshots = new Set<string>();
for await (const file of glob('*.ts', { cwd: fileURLToPath(folder) })) {
  const loaded: unknown = await import(new URL(file, folder).href);
  // A file beside the collections that they share has no default export.
  if (
    typeof loaded === 'object' &&
    loaded !== null &&
    'default' in loaded &&
    loaded.default instanceof CollectionLoader
  )
    snapshots.add(await loaded.default.snapshot());
}

const { kept, removed } = await new IndexPruner(indexes).prune(snapshots, {
  dryRun,
});
for (const name of kept) console.log(`keep\t${name}`);
console.log(`keep: ${kept.length} files`);
const verdict = dryRun ? 'would remove' : 'removed';
for (const { name, bytes } of removed)
  console.log(`${verdict}\t${bytes}\t${name}`);
const total = removed.reduce((sum, { bytes }) => sum + bytes, 0);
console.log(`${verdict}: ${removed.length} files, ${total} bytes`);
