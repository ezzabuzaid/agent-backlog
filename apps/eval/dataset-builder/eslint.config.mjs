import boundaries from 'eslint-plugin-boundaries';
import { defineConfig } from 'eslint/config';

import baseConfig, { modernNodeRecommended } from '../../../eslint.config.mjs';

// The elt classes that declare a dataset.
const declarers = {
  '@eltjs/elt': [
    'CompositeDataset',
    'Connection',
    'Copy',
    'DerivedDataset',
    'RowRule',
    'Rule',
    'TableRule',
    'UniformRule',
    'UniformTableRule',
  ],
  '@eltjs/elt-sqlite': ['ComputedDataset', 'View'],
};

const tables = declarers['@eltjs/elt-sqlite'].join('|');
const defaultExport = 'ExportDefaultDeclaration > NewExpression';

// A file directly in a layer is its dataset (Ezz, 2026-12-22). What a dataset
// needs besides is in a folder of its layer, named for what it reads (#9880).
const isNo = (classes) =>
  `Program:not(:has(${defaultExport}[callee.name=/^(${classes})$/]))`;
const hasNoPrefix = (prefix) =>
  `${defaultExport}[callee.name=/^(${tables})$/] > ObjectExpression > Property[key.name='name'] > Literal[value=/^(?!${prefix})/]`;

export default defineConfig(
  ...baseConfig,
  {
    files: ['**/*.ts'],
    extends: [modernNodeRecommended],
  },
  // The layout of docs/dataset-framework.md (#9551): src/bronze, src/silver and
  // one src/gold/<dataset> folder per published dataset.
  {
    files: ['src/**/*.ts'],
    plugins: { boundaries },
    settings: {
      'boundaries/root-path': import.meta.dirname,
      'boundaries/elements': [
        { type: 'bronze', pattern: 'src/bronze' },
        { type: 'silver', pattern: 'src/silver' },
        { type: 'gold', pattern: 'src/gold/*', capture: ['dataset'] },
      ],
      // The plugin skips a file that is in no folder above and has no category.
      'boundaries/files': [{ pattern: 'src/**/*.ts', category: 'source' }],
    },
    rules: {
      'boundaries/dependencies': [
        'error',
        {
          default: 'allow',
          checkAllOrigins: true,
          policies: [
            {
              from: { element: { type: 'bronze' } },
              disallow: { to: { element: { type: ['silver', 'gold'] } } },
              message:
                'Dataset layout: bronze imports neither silver nor gold.',
            },
            {
              from: { element: { type: 'silver' } },
              disallow: { to: { element: { type: 'gold' } } },
              message: 'Dataset layout: silver imports bronze, never gold.',
            },
            {
              from: { element: { type: 'gold' } },
              disallow: { to: { element: { type: 'bronze' } } },
              message: 'Dataset layout: gold imports silver, never bronze.',
            },
            {
              from: { element: { type: 'gold' } },
              disallow: {
                to: {
                  element: {
                    type: 'gold',
                    captured: {
                      dataset: '!{{ from.element.captured.dataset }}',
                    },
                  },
                },
              },
              message:
                'Dataset layout: gold/{{ from.element.captured.dataset }} imports no other gold dataset.',
            },
            {
              from: { element: { isUnknown: true } },
              disallow: [
                {
                  to: { module: { source: '@eltjs/elt' } },
                  dependency: { specifiers: declarers['@eltjs/elt'] },
                },
                {
                  to: { module: { source: '@eltjs/elt-sqlite' } },
                  dependency: { specifiers: declarers['@eltjs/elt-sqlite'] },
                },
              ],
              message:
                'Dataset layout: a dataset is declared only under src/bronze, src/silver or src/gold/<dataset>.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/bronze/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: isNo('Connection'),
          message:
            'Dataset layout: a file of src/bronze default-exports its new Connection.',
        },
      ],
    },
  },
  {
    files: ['src/silver/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: isNo(tables),
          message:
            'Dataset layout: a file of src/silver default-exports its new View or ComputedDataset.',
        },
        {
          selector: hasNoPrefix('silver_'),
          message:
            'Dataset layout: the name of a silver table starts with silver_.',
        },
      ],
    },
  },
  {
    files: ['src/gold/*/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: isNo(`${tables}|DatasetBuilder`),
          message:
            'Dataset layout: a file of src/gold/<dataset> default-exports its new View, ComputedDataset or DatasetBuilder.',
        },
        {
          selector: hasNoPrefix('gold_'),
          message:
            'Dataset layout: the name of a gold table starts with gold_.',
        },
      ],
    },
  },
  {
    files: ['src/{bronze,silver}/*/**/*.ts', 'src/gold/*/*/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: `NewExpression[callee.name=/^(Connection|DatasetBuilder|${tables})$/]`,
          message:
            'Dataset layout: a dataset is a file directly in src/bronze, src/silver or src/gold/<dataset>.',
        },
      ],
    },
  },
  {
    files: ['src/*/**/*.ts'],
    ignores: ['src/{bronze,silver,gold}/**'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: 'Program',
          message:
            'Dataset layout: src has three folders, bronze, silver and gold (Ezz, 2026-12-24).',
        },
      ],
    },
  },
  // A test is a black box (Ezz, 2026-12-24): it runs the command of the target
  // draft over src and reads what a user sees.
  {
    files: ['test/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              regex: String.raw`^\.`,
              message:
                'A test is a black box: it runs the command over src and imports no file of the project.',
            },
            {
              group: ['node:sqlite', '@zukhruf/sqlite-open', '@eltjs/*'],
              message:
                'A test is a black box: it reads the published folder, the printed lines and the exit code, never the warehouse.',
            },
          ],
        },
      ],
    },
  },
  {
    files: ['src/**/*.test.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        { selector: 'Program', message: 'A test lives in test/, not in src.' },
      ],
    },
  },
);
