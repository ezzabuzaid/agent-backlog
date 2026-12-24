import { defineConfig, globalIgnores } from 'eslint/config';

import baseConfig, { modernNodeRecommended } from '../../../eslint.config.mjs';

export default defineConfig(
  // Projects of their own: a mod runs in Claude Code, not on Node.
  globalIgnores(['judge-mod/', 'plan-mod/']),
  ...baseConfig,
  {
    files: ['**/*.ts'],
    extends: [modernNodeRecommended],
  },
);
