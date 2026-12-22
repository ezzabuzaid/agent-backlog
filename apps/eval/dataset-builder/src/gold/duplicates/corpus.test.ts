import assert from 'node:assert/strict';
import { join } from 'node:path';
import test from 'node:test';

import { TemporaryFiles } from '@zukhruf/fs';
import { open } from '@zukhruf/sqlite-open';

import { runRefreshOnItems } from '../../testing/run-refresh-on-items.ts';

// The corpus text of each item, in the order of `descriptions`, ids from 1.
async function corpusTexts(folder: string, descriptions: readonly string[]) {
  await runRefreshOnItems(
    folder,
    descriptions.map((description, at) => ({
      title: `item ${at + 1}`,
      description,
    })),
  );

  using database = open(join(folder, 'output/warehouse.sqlite'), {
    readOnly: true,
  });
  return database
    .prepare(
      'SELECT _id, title, text FROM gold_duplicates_corpus ORDER BY CAST(_id AS INTEGER)',
    )
    .all()
    .map((row, at) => {
      assert.equal(row['_id'], String(at + 1));
      assert.equal(row['title'], `item ${at + 1}`);
      return row['text'];
    });
}

test('the closing note of an answer goes and the rest of its text stays as it was', async () => {
  await using folder = await new TemporaryFiles().directory('gold-');

  const [text] = await corpusTexts(folder.path, [
    'Rank by  score;\n\n- title first.\n- then text\n\nClosed: duplicate of #2 (Order the results).\n\nMeasured on dev.\n',
    'by title',
  ]);

  assert.equal(
    text,
    'Rank by  score;\n\n- title first.\n- then text\n\nMeasured on dev.\n',
  );
});

test('a cut inside a line keeps the line break beside it', async () => {
  await using folder = await new TemporaryFiles().directory('gold-');

  const texts = await corpusTexts(folder.path, [
    'Rank by score. Duplicate of #3.\nMeasured on dev.',
    'Rank by score.\nDuplicate of #3. Measured on dev.',
    'by title',
  ]);

  assert.deepEqual(texts, [
    'Rank by score.\nMeasured on dev.',
    'Rank by score.\nMeasured on dev.',
    'by title',
  ]);
});

test('a note is cut to its full stop, over its semicolons', async () => {
  await using folder = await new TemporaryFiles().directory('gold-');

  const [text] = await corpusTexts(folder.path, [
    'Rank by score. Closed: duplicate of #2 (same order; the test moved to rank.ts); fixed there. Measured on dev.',
    'by title',
  ]);

  assert.equal(text, 'Rank by score. Measured on dev.');
});

test('the sentences that name each of two items that ask are both cut', async () => {
  await using folder = await new TemporaryFiles().directory('gold-');

  const [text] = await corpusTexts(folder.path, [
    'Duplicate of #2. Rank by score. The work moved on in #3.',
    'by title',
    'duplicate of #1',
  ]);

  assert.equal(text, 'Rank by score.');
});

test('a sentence that names another item stays, also when its id starts with that of the item that asks', async () => {
  await using folder = await new TemporaryFiles().directory('gold-');

  const [text] = await corpusTexts(folder.path, [
    'Blocked by #3. See #20 for the index. Duplicate of #2.',
    'by title',
    'by score',
  ]);

  assert.equal(text, 'Blocked by #3. See #20 for the index.');
});

test('an item that answers nothing keeps its whole text, with its own note', async () => {
  await using folder = await new TemporaryFiles().directory('gold-');

  const texts = await corpusTexts(folder.path, [
    'by title',
    'Rank by score. Duplicate of #1.',
    'See #2.',
  ]);

  assert.deepEqual(texts, [
    'by title',
    'Rank by score. Duplicate of #1.',
    'See #2.',
  ]);
});

test('an answer whose description is only its note has an empty text', async () => {
  await using folder = await new TemporaryFiles().directory('gold-');

  const texts = await corpusTexts(folder.path, [
    'Closed: duplicate of #2 (Order the results).',
    'by title',
  ]);

  assert.deepEqual(texts, ['', 'by title']);
});
