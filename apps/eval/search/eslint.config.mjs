import { defineConfig, globalIgnores } from 'eslint/config';

import baseConfig, { modernNodeRecommended } from '../../../eslint.config.mjs';

export default defineConfig(
  // A project of its own: a mod runs in Claude Code, not on Node.
  globalIgnores(['plan-mod/']),
  ...baseConfig,
  {
    files: ['**/*.ts'],
    extends: [modernNodeRecommended],
  },
);
