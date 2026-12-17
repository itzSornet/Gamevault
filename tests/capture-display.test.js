'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { selectSource } = require('../src/backend/capture-display');
const first = { id: 1, size: { width: 800, height: 600 }, scaleFactor: 1 };
const second = { id: 2, size: { width: 1365, height: 768 }, scaleFactor: 1.5 };
const displays = [first, second];

test('capture uses the selected monitor and fractional scale', () => {
  const src = { display_id: '2' };
  assert.deepEqual(selectSource([{ display_id: '1' }, src], second, displays),
    { src, width: 2048, height: 1152 });
});

test('portal selection without an ID keeps native constraints and ambiguous sources fail closed', () => {
  const src = { display_id: '' };
  assert.deepEqual(selectSource([src], null, displays), { src });
  assert.throws(() => selectSource([src, src], second, displays), /identify/);
  assert.throws(() => selectSource([{ display_id: '1' }], second, displays), /identify/);
});
