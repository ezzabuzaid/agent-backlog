import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';

import { InvalidReleaseLock } from './invalid-release-lock.ts';
import { ReleaseLock } from './release-lock.ts';

const content = {
  release: '2026-12',
  asOf: '2026-12-31T23:59:59.999Z',
  rules: { gold_qrels: 'rule-a', gold_queries: 'rule-b' },
  card: 'cc',
  tables: {
    gold_qrels: { rows: 120, sha256: 'aa' },
    gold_queries: { rows: 40, sha256: 'bb' },
  },
  subsets: {
    search: {
      features: { project: 'string', automated: 'bool' },
      answers: false,
    },
    similar: { features: {}, answers: true },
  },
  splits: {
    search: { dev: 10, test: 30 },
    similar: { dev: 4, test: 8 },
  },
  funnel: { gold_queries: { duplicate: 3, empty: 1 } },
  checks: [
    { name: 'no-orphan-qrels', severity: 'error' as const, failing: 0 },
    { name: 'judged-share', severity: 'warn' as const, failing: 2 },
  ],
} as const;

test('the digest does not depend on the order of object keys', () => {
  const reordered = {
    checks: content.checks,
    funnel: { gold_queries: { empty: 1, duplicate: 3 } },
    splits: {
      similar: { test: 8, dev: 4 },
      search: { test: 30, dev: 10 },
    },
    tables: {
      gold_queries: { sha256: 'bb', rows: 40 },
      gold_qrels: { sha256: 'aa', rows: 120 },
    },
    subsets: {
      similar: { answers: true, features: {} },
      search: {
        answers: false,
        features: { automated: 'bool', project: 'string' },
      },
    },
    card: 'cc',
    rules: { gold_queries: 'rule-b', gold_qrels: 'rule-a' },
    asOf: content.asOf,
    release: content.release,
  } as const;

  const lock = new ReleaseLock(content);
  const same = new ReleaseLock(reordered);

  assert.equal(same.digest, lock.digest);
});

test('the digest changes when release changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({ ...content, release: '2027-01' });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when asOf changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    asOf: '2027-01-31T23:59:59.999Z',
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when rules changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    rules: { ...content.rules, gold_qrels: 'rule-c' },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when card changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({ ...content, card: 'dd' });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when the type of a feature changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    subsets: {
      ...content.subsets,
      search: {
        features: { project: 'bool', automated: 'bool' },
        answers: false,
      },
    },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when a subset has answers or not', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    subsets: { ...content.subsets, similar: { features: {}, answers: false } },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when tables changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    tables: { ...content.tables, gold_qrels: { rows: 121, sha256: 'aa' } },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when the count of one split changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    splits: { ...content.splits, search: { dev: 11, test: 30 } },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when funnel changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    funnel: { gold_queries: { duplicate: 4, empty: 1 } },
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('the digest changes when checks changes', () => {
  const lock = new ReleaseLock(content);

  const changed = new ReleaseLock({
    ...content,
    checks: content.checks.toReversed(),
  });

  assert.notEqual(changed.digest, lock.digest);
});

test('a written lock reads back equal', async () => {
  await using folder = await new TemporaryFiles().directory('release-lock-');
  const path = join(folder.path, 'release.lock.json');
  const lock = new ReleaseLock(content);

  await lock.write(path);
  const read = await ReleaseLock.read(path);

  assert.deepEqual(read.toJSON(), lock.toJSON());
});

test('a lock whose digest was edited is refused with InvalidReleaseLock', async () => {
  await using folder = await new TemporaryFiles().directory('release-lock-');
  const path = join(folder.path, 'release.lock.json');
  await new ReleaseLock(content).write(path);
  const stored = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...stored, digest: '0'.repeat(64) }));

  await assert.rejects(ReleaseLock.read(path), InvalidReleaseLock);
});

test('a lock whose content was edited is refused with InvalidReleaseLock', async () => {
  await using folder = await new TemporaryFiles().directory('release-lock-');
  const path = join(folder.path, 'release.lock.json');
  await new ReleaseLock(content).write(path);
  const stored = JSON.parse(await readFile(path, 'utf8'));
  await writeFile(path, JSON.stringify({ ...stored, release: '2027-01' }));

  await assert.rejects(ReleaseLock.read(path), InvalidReleaseLock);
});

test('a lock missing a field is refused with InvalidReleaseLock', async () => {
  await using folder = await new TemporaryFiles().directory('release-lock-');
  const path = join(folder.path, 'release.lock.json');
  await new ReleaseLock(content).write(path);
  const { funnel: _funnel, ...stored } = JSON.parse(
    await readFile(path, 'utf8'),
  );
  await writeFile(path, JSON.stringify(stored));

  await assert.rejects(ReleaseLock.read(path), InvalidReleaseLock);
});

test('a lock that stores { queries, minimum } in place of the count of a split is refused with InvalidReleaseLock', async () => {
  await using folder = await new TemporaryFiles().directory('release-lock-');
  const path = join(folder.path, 'release.lock.json');
  const lock: ReleaseLock = Reflect.construct(ReleaseLock, [
    { ...content, splits: { search: { dev: { queries: 10, minimum: 5 } } } },
  ]);
  await lock.write(path);

  await assert.rejects(ReleaseLock.read(path), InvalidReleaseLock);
});

test('a lock file that is not JSON is refused with InvalidReleaseLock', async () => {
  await using folder = await new TemporaryFiles().directory('release-lock-', {
    files: { 'release.lock.json': '{"release": ' },
  });

  await assert.rejects(
    ReleaseLock.read(join(folder.path, 'release.lock.json')),
    InvalidReleaseLock,
  );
});
