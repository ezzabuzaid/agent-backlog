import { readFile } from 'node:fs/promises';

import type { TestCase, UnifiedConfig } from 'promptfoo';

import { retrievalScoreNames, scorers } from './scorers.ts';

// build-tests writes the tests; each names its job in metadata.job.
const tests: TestCase[] = JSON.parse(
  await readFile(new URL('../data/tests.json', import.meta.url), 'utf8'),
);

export default {
  description:
    'The items that each search finds for a duplicate or a looked-up item (#7515)',
  // The providers read vars.query; the prompt only names the test in the
  // viewer.
  prompts: ['{{query}}'],
  providers: [
    { id: 'file://providers/search.ts', label: 'search' },
    { id: 'file://providers/similar.ts', label: 'similar' },
    { id: 'file://providers/all-words-fused.ts', label: 'all-words-fused' },
  ],
  defaultTest: { assert: scorers.assert(...retrievalScoreNames) },
  tests: tests.filter(
    ({ metadata }) =>
      metadata?.['job'] === 'duplicate' || metadata?.['job'] === 'lookup',
  ),
} satisfies UnifiedConfig;
