import assert from 'node:assert/strict';
import { test } from 'node:test';

import { lookups, searches } from './lookups.ts';

test('a search is paired with the next show, update or done before the next list', () => {
  const found = lookups([
    'agent-backlog list --search "queue lock"',
    'git status',
    'cd ~/repo && agent-backlog show 41',
    'agent-backlog update 42 --status done',
    'agent-backlog list --similar=retry\\ budget',
    "agent-backlog done '#7'",
  ]);

  assert.deepEqual(found, [
    { query: 'queue lock', origin: 'search', id: 41 },
    { query: 'retry budget', origin: 'similar', id: 7 },
  ]);
});

test('a search that no show, update or done follows before the next list gives no lookup', () => {
  const found = lookups([
    'agent-backlog list --search orphan',
    'agent-backlog list --status open',
    'agent-backlog show 3',
    'agent-backlog list --similar "never opened"',
  ]);

  assert.deepEqual(found, []);
});

test('quoted queries parse whole, and a search and its pick can share one command line', () => {
  const found = lookups([
    `agent-backlog list --search 'it''s "quoted" | not a pipe' && agent-backlog show 9`,
  ]);

  assert.deepEqual(found, [
    { query: `its "quoted" | not a pipe`, origin: 'search', id: 9 },
  ]);
});

test('a line shell-quote cannot parse gives no call, and the others still pair', () => {
  const found = lookups([
    'agent-backlog list --search kept',
    'echo ${String(1)} && agent-backlog list --search lost',
    'agent-backlog show 5',
  ]);

  assert.deepEqual(found, [{ query: 'kept', origin: 'search', id: 5 }]);
});

test('a search whose query holds a shell variable gives no lookup and closes the open search', () => {
  const found = lookups([
    'agent-backlog list --search known',
    'for w in a b; do agent-backlog list --search "$w"; done',
    'agent-backlog show 5',
  ]);

  assert.deepEqual(found, []);
});

test('searches lists every search, paired or not', () => {
  const found = searches([
    'agent-backlog list --search "a b"; agent-backlog list',
    'agent-backlog list --similar c # agent-backlog list --search d',
  ]);

  assert.deepEqual(found, [
    { query: 'a b', origin: 'search' },
    { query: 'c', origin: 'similar' },
  ]);
});
