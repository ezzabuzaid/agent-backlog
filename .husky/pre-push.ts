#!/usr/bin/env node
// .husky/pre-push is a link to this file. Build builds and tests each pushed
// commit in its own snapshot, never the working tree. This repo has no CI, so the
// push is the only gate that runs the tests (Ezz, 2026-12-04, zukhruf #7232).
// NODE_ENV is set for the tools, so a shell that sets another value builds the same.
import { Build, MergeUpstream, prePush } from '@zukhruf/git-hooks';

await prePush([
  new MergeUpstream(),
  new Build({ targets: ['build', 'test'], env: { NODE_ENV: 'production' } }),
]);
