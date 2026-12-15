import { readFile } from 'node:fs/promises';

import {
  type Configuration,
  type Factors,
  SearchSpace,
  grid,
} from '@zukhruf/search-space';
import { z } from 'zod';

/**
 * What a configuration decides about one pass. Every space the bench runs
 * declares these six factors, so a configuration of any space reads as one.
 */
const SettingsSchema = z
  .object({
    /** PRAGMA cache_size on each connection: pages when positive, KiB when negative. */
    cacheSize: z.number().int(),
    /** PRAGMA mmap_size on each connection, in bytes. */
    mmapSize: z.number().int().nonnegative(),
    /** PRAGMA temp_store on each connection. */
    tempStore: z.enum(['default', 'file', 'memory']),
    /** The page size of the backlog copy, rebuilt with VACUUM. */
    pageSize: z.union([
      z.literal(512),
      z.literal(1024),
      z.literal(2048),
      z.literal(4096),
      z.literal(8192),
      z.literal(16384),
      z.literal(32768),
      z.literal(65536),
    ]),
    /** Prepare a statement on each call, or one per SQL text per connection. */
    statements: z.enum(['per-call', 'reused']),
    /** SQL that the fresh backlog copy runs before the pass, as one script. */
    ddl: z.string(),
  })
  .strict();

export type Settings = z.infer<typeof SettingsSchema>;

/** A configuration the bench runs: its id in every space, and its settings. */
export interface Candidate {
  readonly id: string;
  readonly settings: Settings;
}

/**
 * Round 1 of the pilot: the settings of SQLite itself. The first level of
 * each factor is what agent-backlog runs today, so `at(0)` is the baseline.
 * A factor's value must be a string, a number or a boolean, so extra DDL is
 * one SQL script, not a list.
 */
export const round1 = new SearchSpace({
  cacheSize: [
    {
      value: -2000,
      source:
        'the app today: backlog-store sets no cache_size, so SQLITE_DEFAULT_CACHE_SIZE=-2000 (2 MiB) of the SQLite in Node 26.14 (pragma_compile_options, probed)',
    },
    {
      value: -65536,
      source:
        '64 MiB: more than the whole backlog snapshot (21 MB), so every page it reads stays cached (pilot plan step 4)',
    },
    {
      value: -262144,
      source:
        '256 MiB: most of the search index snapshot (280 MB) as well (pilot plan step 4)',
    },
  ],
  mmapSize: [
    {
      value: 0,
      source:
        'the app today: SQLITE_DEFAULT_MMAP_SIZE=0 of the SQLite in Node 26.14 (pragma_compile_options, probed)',
    },
    {
      value: 268435456,
      source:
        '256 MiB, the example value of sqlite.org/mmap.html (pilot plan step 4)',
    },
    {
      value: 1073741824,
      source:
        '1 GiB: both files whole (21 MB + 280 MB), under SQLITE_MAX_MMAP_SIZE=0x7fff0000 of Node 26.14 (probed; pilot plan step 4)',
    },
  ],
  tempStore: [
    {
      value: 'default',
      source:
        'the app today: no temp_store, so SQLITE_TEMP_STORE=1 (files) of Node 26.14 (probed)',
    },
    {
      value: 'memory',
      source:
        'zukhruf snapshot-differential ADR 0012 weighs temp_store (it keeps FILE for a heap bound); MEMORY spares the file of a temp b-tree (pilot plan step 4)',
    },
  ],
  pageSize: [
    {
      value: 4096,
      source:
        'the app today: the snapshot header says 4096, SQLITE_DEFAULT_PAGE_SIZE of Node 26.14 (probed)',
    },
    { value: 8192, source: 'twice the default page (pilot plan step 4)' },
    { value: 16384, source: 'four times the default page (pilot plan step 4)' },
  ],
  statements: [
    {
      value: 'per-call',
      source:
        'the app today: BacklogRepository prepares its SQL on each call (packages/backlog-store/src/database/backlog-repository.ts registerRepository)',
    },
    {
      value: 'reused',
      source:
        'one prepared statement per SQL text and connection: no statement is reused today (pilot plan Context, Explore)',
    },
  ],
  ddl: [{ value: '', source: 'the schema of the snapshot, unchanged' }],
});

/** The app's settings today: the first level of each factor of round 1. */
export const baseline = candidateOf(grid(round1).at(0));

/** A configuration of any space whose factors are the six of Settings. */
export function candidateOf(configuration: Configuration<Factors>): Candidate {
  const parsed = SettingsSchema.safeParse(configuration.values);
  if (!parsed.success) {
    throw new Error(
      `Configuration ${configuration.id} ${JSON.stringify(configuration.values)} is not one the bench runs: ${z.prettifyError(parsed.error)}`,
    );
  }
  return { id: configuration.id, settings: parsed.data };
}

const Level = z
  .object({
    value: z.union([z.string(), z.number(), z.boolean()]),
    source: z.string(),
  })
  .strict();

/**
 * A space declared in a JSON file, as `new SearchSpace` takes it: each
 * factor of Settings with its levels, each level with its source. Round 2
 * declares its DDL here, one script per level.
 */
export async function readSpace(file: string): Promise<SearchSpace<Factors>> {
  const factors = z
    .record(z.string(), z.tuple([Level], Level))
    .parse(JSON.parse(await readFile(file, 'utf8')));
  return new SearchSpace<Factors>(factors);
}
