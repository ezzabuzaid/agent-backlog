import assert from 'node:assert/strict';
import test from 'node:test';

import { InvalidDeclaration, Split } from './index.ts';

test('a split keeps its name, role and releases', () => {
  const split = new Split({
    name: 'fresh',
    role: 'test',
    releases: 'newest',
  });

  assert.deepEqual(
    {
      name: split.name,
      role: split.role,
      releases: split.releases,
    },
    { name: 'fresh', role: 'test', releases: 'newest' },
  );
});

test('a split with no releases takes all of them', () => {
  const split = new Split({ name: 'dev', role: 'dev' });

  assert.equal(split.releases, 'all');
});

test('a split keeps the releases it names in their order', () => {
  const split = new Split({
    name: 'test',
    role: 'test',
    releases: ['2026-12', '2026-11'],
  });

  assert.deepEqual(split.releases, ['2026-12', '2026-11']);
});

test('a split keeps its releases when the caller later changes its array', () => {
  const releases = ['2026-12'];
  const split = new Split({ name: 'test', role: 'test', releases });

  releases.push('2027-01');

  assert.deepEqual(split.releases, ['2026-12']);
});

test('a split with a blank name is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Split({ name: '  ', role: 'dev' }),
    InvalidDeclaration,
  );
});

test('a split whose name is not a Hugging Face split name (datasets naming.py:29, no dash) is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Split({ name: 'held-out', role: 'test' }),
    InvalidDeclaration,
  );
});

test('a split with a role other than dev or test is refused with InvalidDeclaration', () => {
  assert.throws(
    () => Reflect.construct(Split, [{ name: 'train', role: 'train' }]),
    InvalidDeclaration,
  );
});

test('a split with an empty releases list is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Split({ name: 'test', role: 'test', releases: [] }),
    InvalidDeclaration,
  );
});

test('a split that names one release twice is refused with InvalidDeclaration', () => {
  assert.throws(
    () =>
      new Split({
        name: 'test',
        role: 'test',
        releases: ['2026-12', '2026-11', '2026-12'],
      }),
    InvalidDeclaration,
  );
});
