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
);
