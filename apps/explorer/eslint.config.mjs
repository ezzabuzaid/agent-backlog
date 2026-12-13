import zukhruf from '@zukhruf/eslint';
import tailwind from '@zukhruf/eslint/tailwind';
import { defineConfig } from 'eslint/config';

import baseConfig, { modernNodeRecommended } from '../../eslint.config.mjs';

export default defineConfig(
  ...baseConfig,
  ...zukhruf.configs['shadcn'],
  ...tailwind,
  // The page (App.tsx, main.tsx, src/app) runs in the browser; the API and
  // this folder's config run on Node.
  {
    files: ['**/*.ts'],
    ignores: ['src/app/**'],
    extends: [modernNodeRecommended],
  },
);
