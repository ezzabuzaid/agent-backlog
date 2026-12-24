import { defineConfig, globalIgnores } from 'eslint/config';

import baseConfig, { modernNodeRecommended } from '../../../eslint.config.mjs';

export default defineConfig(
  // A project of its own: the mod runs in Claude Code, not on Node.
  globalIgnores(['judge-mod/']),
  ...baseConfig,
  {
    files: ['**/*.ts'],
    extends: [modernNodeRecommended],
  },
);
