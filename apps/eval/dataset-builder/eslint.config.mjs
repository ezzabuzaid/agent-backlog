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

// The file of a layer is its dataset (Ezz, 2026-12-22): a helper lives outside
// the layers.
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
      'boundaries/files': [
        { pattern: 'src/**/*.ts', category: 'source' },
        { pattern: 'src/**/*.test.ts', category: 'test' },
      ],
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
              from: {
                element: { isUnknown: true },
                file: { categories: { noneOf: ['test'] } },
              },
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
    ignores: ['**/*.test.ts'],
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
    ignores: ['**/*.test.ts'],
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
    ignores: ['**/*.test.ts'],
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
);
