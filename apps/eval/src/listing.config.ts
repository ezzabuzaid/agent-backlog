import { readFile } from 'node:fs/promises';

import type {
  AssertionValueFunction,
  TestCase,
  UnifiedConfig,
} from 'promptfoo';

// build-tests writes the tests; each names its job in metadata.job.
const tests: TestCase[] = JSON.parse(
  await readFile(new URL('../data/tests.json', import.meta.url), 'utf8'),
);

/** The answer lists exactly the ids of vars.expected, in any order. */
const sameItems: AssertionValueFunction = (output, { vars }) => {
  const found: readonly { readonly id: string }[] = JSON.parse(output);
  const actual = new Set(found.map(({ id }) => id));
  const expected = new Set(Object.keys(vars['expected'] ?? {}));
  const missing = expected.difference(actual);
  const extra = actual.difference(expected);
  const pass = missing.size === 0 && extra.size === 0;
  return {
    pass,
    score: pass ? 1 : 0,
    reason: pass
      ? `the ${actual.size} items of today's list --search`
      : `missing ${[...missing].join(', ') || 'none'}; extra ${[...extra].join(', ') || 'none'}`,
  };
};

export default {
  description:
    "Whether a search lists exactly the items of today's list --search (#7515)",
  prompts: ['{{query}}'],
  providers: [
    { id: 'file://providers/search.ts', label: 'search' },
    { id: 'file://providers/all-words-fused.ts', label: 'all-words-fused' },
  ],
  defaultTest: { assert: [{ type: 'javascript', value: sameItems }] },
  tests: tests.filter(({ metadata }) => metadata?.['job'] === 'listing'),
} satisfies UnifiedConfig;
