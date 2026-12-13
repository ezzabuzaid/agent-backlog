#!/usr/bin/env -S node --conditions=@agent-backlog/source
import module from 'node:module';

// Static imports load before a module's body runs, so the program loads only
// after the compile cache is on; TypeScript's lib/tsc.js does the same before
// it loads the compiler from _tsc.js.
module.enableCompileCache();
await import('./program.ts');
