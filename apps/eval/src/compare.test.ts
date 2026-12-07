import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import { retrievalScoreNames, scorers } from './scorers.ts';

const compare = fileURLToPath(new URL('compare.ts', import.meta.url));

type Test = {
  readonly queryId: string;
  readonly metadata: Readonly<Record<string, string>>;
  readonly expected: Readonly<Record<string, number>>;
  readonly answers: Readonly<Record<string, readonly string[]>>;
};

// A promptfoo output file of the eval: one row for each provider and test,
// graded by the eval's own scorers.
function promptfooOutput(tests: readonly Test[]) {
  const results = tests.flatMap(({ queryId, metadata, expected, answers }) =>
    Object.entries(answers).map(([label, ids]) => {
      const vars = { query: queryId, queryId, expected };
      const output = JSON.stringify(
        ids.map((id, index) => ({ id, score: ids.length - index })),
      );
      const grades = retrievalScoreNames.map((name) =>
        scorers.functions[name]?.(output, { vars }),
      );
      return {
        testIdx: tests.findIndex((test) => test.queryId === queryId),
        promptIdx: 0,
        provider: { id: `file://providers/${label}.ts`, label },
        vars,
        testCase: { vars, metadata },
        response: { output },
        failureReason: 0,
        latencyMs: 1,
        namedScores: Object.assign(
          {},
          ...grades.map((grade) => grade?.namedScores),
        ),
        gradingResult: {
          reason: 'graded',
          namedScoreWeights: Object.assign(
            {},
            ...grades.map((grade) => grade?.namedScoreWeights),
          ),
        },
      };
    }),
  );
  return {
    evalId: 'eval-test',
    results: { timestamp: '2026-12-07T00:00:00.000Z', results },
  };
}

const tests: readonly Test[] = [
  {
    queryId: 'lookup-a',
    metadata: { job: 'lookup', origin: 'search' },
    expected: { '1': 1 },
    answers: {
      search: ['2', '1'],
      'all-words-fused': ['1', '2'],
      similar: ['3'],
    },
  },
  {
    queryId: 'lookup-b',
    metadata: { job: 'lookup', origin: 'similar' },
    expected: { '4': 1 },
    answers: {
      search: ['5', '6', '4'],
      'all-words-fused': ['4'],
      similar: ['4'],
    },
  },
  {
    queryId: 'lookup-c',
    metadata: { job: 'lookup', origin: 'search' },
    expected: { '7': 1 },
    answers: {
      search: ['7'],
      'all-words-fused': ['8', '7'],
      similar: ['7'],
    },
  },
  {
    queryId: 'duplicate-d',
    metadata: { job: 'duplicate' },
    expected: { '9': 1 },
    answers: { search: [], 'all-words-fused': ['9'], similar: ['9'] },
  },
];

// The page that compare prints for the tests, which it reads on stdin.
function comparePage(args: readonly string[]): string {
  return execFileSync(process.execPath, [compare, '-', ...args], {
    input: JSON.stringify(promptfooOutput(tests)),
    encoding: 'utf8',
  });
}

test('--job keeps the tests of that job, paired across the two providers', () => {
  const page = comparePage(['search', 'all-words-fused', '--job', 'lookup']);

  assert.match(page, /all-words-fused against search/);
  for (const id of ['lookup-a', 'lookup-b', 'lookup-c'])
    assert.match(page, new RegExp(id));
  assert.doesNotMatch(page, /duplicate-d/);
});

test('--origin keeps the lookups of that origin', () => {
  const page = comparePage([
    'search',
    'all-words-fused',
    '--job',
    'lookup',
    '--origin',
    'search',
  ]);

  assert.match(page, /lookup-a/);
  assert.match(page, /lookup-c/);
  assert.doesNotMatch(page, /lookup-b|duplicate-d/);
});

test('two runs on the same output print the same page', () => {
  const first = comparePage(['search', 'all-words-fused']);
  const second = comparePage(['search', 'all-words-fused']);

  assert.equal(first, second);
});
