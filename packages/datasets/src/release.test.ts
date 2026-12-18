import assert from 'node:assert/strict';
import test from 'node:test';

import { InvalidDeclaration, Release } from './index.ts';

test('a release keeps its name and cut-off', () => {
  const cutOff = new Date('2026-12-31T23:59:59.999Z');

  const release = new Release({ name: '2026-12', cutOff });

  assert.equal(release.name, '2026-12');
  assert.equal(release.cutOff.toISOString(), '2026-12-31T23:59:59.999Z');
});

test('a release with an empty name is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Release({ name: '', cutOff: new Date('2026-12-31') }),
    InvalidDeclaration,
  );
});

test('a release with a blank name is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Release({ name: '   ', cutOff: new Date('2026-12-31') }),
    InvalidDeclaration,
  );
});

test('a release with an invalid cut-off date is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Release({ name: '2026-12', cutOff: new Date('not a date') }),
    InvalidDeclaration,
  );
});
