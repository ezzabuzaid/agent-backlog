import assert from 'node:assert/strict';
import test from 'node:test';

import { InvalidDeclaration, Split } from './index.ts';

test('a split keeps its name, role, releases and minimum', () => {
  const split = new Split({
    name: 'fresh',
    role: 'test',
    releases: 'newest',
    minimum: 60,
  });

  assert.deepEqual(
    {
      name: split.name,
      role: split.role,
      releases: split.releases,
      minimum: split.minimum,
    },
    { name: 'fresh', role: 'test', releases: 'newest', minimum: 60 },
  );
});

test('a split with no releases takes all of them', () => {
  const split = new Split({ name: 'dev', role: 'dev', minimum: 60 });

  assert.equal(split.releases, 'all');
});

test('a split keeps the releases it names in their order', () => {
  const split = new Split({
    name: 'test',
    role: 'test',
    releases: ['2026-12', '2026-11'],
    minimum: 60,
  });

  assert.deepEqual(split.releases, ['2026-12', '2026-11']);
});

test('a split keeps its releases when the caller later changes its array', () => {
  const releases = ['2026-12'];
  const split = new Split({ name: 'test', role: 'test', releases, minimum: 1 });

  releases.push('2027-01');

  assert.deepEqual(split.releases, ['2026-12']);
});

test('a split with a blank name is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Split({ name: '  ', role: 'dev', minimum: 60 }),
    InvalidDeclaration,
  );
});

test('a split whose name is not a Hugging Face split name (datasets naming.py:29, no dash) is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Split({ name: 'held-out', role: 'test', minimum: 60 }),
    InvalidDeclaration,
  );
});

test('a split with a role other than dev or test is refused with InvalidDeclaration', () => {
  assert.throws(
    () =>
      Reflect.construct(Split, [{ name: 'train', role: 'train', minimum: 60 }]),
    InvalidDeclaration,
  );
});

test('a split with a zero minimum is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Split({ name: 'dev', role: 'dev', minimum: 0 }),
    InvalidDeclaration,
  );
});

test('a split with a negative minimum is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Split({ name: 'dev', role: 'dev', minimum: -5 }),
    InvalidDeclaration,
  );
});

test('a split with a fractional minimum is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Split({ name: 'dev', role: 'dev', minimum: 59.5 }),
    InvalidDeclaration,
  );
});

test('a split with a NaN minimum is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Split({ name: 'dev', role: 'dev', minimum: Number.NaN }),
    InvalidDeclaration,
  );
});

test('a split with an empty releases list is refused with InvalidDeclaration', () => {
  assert.throws(
    () => new Split({ name: 'test', role: 'test', releases: [], minimum: 60 }),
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
        minimum: 60,
      }),
    InvalidDeclaration,
  );
});
