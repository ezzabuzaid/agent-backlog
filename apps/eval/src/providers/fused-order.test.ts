import assert from 'node:assert/strict';
import { test } from 'node:test';

import { fusedOrder } from './fused-order.ts';

test('the matches come in the order of the fused search', () => {
  const order = fusedOrder([1, 2, 3], [3, 1, 2]);

  assert.deepEqual(order, [3, 1, 2]);
});

test('an id that only the fused search finds is left out', () => {
  const order = fusedOrder([1, 2], [9, 2, 8, 1]);

  assert.deepEqual(order, [2, 1]);
});

test('the matches the fused search does not rank follow in their keyword order', () => {
  const order = fusedOrder([5, 4, 3, 2, 1], [2, 4]);

  assert.deepEqual(order, [2, 4, 5, 3, 1]);
});

test('no keyword match gives an empty list', () => {
  const order = fusedOrder([], [1, 2]);

  assert.deepEqual(order, []);
});
