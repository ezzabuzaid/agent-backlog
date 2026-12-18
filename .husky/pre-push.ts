#!/usr/bin/env node
// .husky/pre-push is a link to this file. NewestRelease runs after
// MergeUpstream: when npm has a newer @zukhruf or @eltjs release, it commits
// the bump of every pin and lockfile and stops the push once, so the next push
// builds against it (zukhruf git-hooks ADR 0007). @zukhruf moves first, so the
// `^` ranges of an @eltjs release resolve to the repo's own @zukhruf copy.
// Build builds, lints and tests each pushed commit in its own snapshot, never
// the working tree. NODE_ENV is set for the tools, so a shell that sets another
// value builds the same.
import {
  Build,
  MergeUpstream,
  NewestRelease,
  prePush,
} from '@zukhruf/git-hooks';

await prePush([
  new MergeUpstream(),
  new NewestRelease({ scope: '@zukhruf' }),
  new NewestRelease({ scope: '@eltjs' }),
  // This repo has no CI, so the push is the only gate that runs the tests
  // (Ezz, 2026-12-04, zukhruf #7232).
  new Build({
    targets: ['build', 'lint', 'test', 'api-report'],
    env: { NODE_ENV: 'production' },
  }),
]);
