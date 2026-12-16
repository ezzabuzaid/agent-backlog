#!/usr/bin/env node
// .husky/commit-msg is a link to this file. Each push can release, so the
// message must give nx release its scope and no breaking change, which would
// make a major version; it ends with no attribution trailer. A commit that
// changes what a published package ships needs a type that releases, a fix of
// one needs its test, and a change of its public API names the items of its
// consumers.
import {
  ConsumerItems,
  FixTest,
  NoAttributionTrailer,
  NoBreakingChange,
  NxReleaseScope,
  ReleaseType,
  commitMsg,
} from '@zukhruf/git-hooks';

await commitMsg([
  new NxReleaseScope(),
  new NoBreakingChange(),
  new NoAttributionTrailer(),
  new ReleaseType(),
  new FixTest(),
  new ConsumerItems(),
]);
