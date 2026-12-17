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

test('only the active recorder can request desktop or microphone access', () => {
  const { recorderPermission } = require('../src/backend/capture-display');
  const recorder = {};
  for (const permission of ['display-capture', 'media']) {
    assert.equal(recorderPermission(recorder, recorder, permission), true);
    assert.equal(recorderPermission(recorder, {}, permission), false);
    assert.equal(recorderPermission(null, null, permission), false);
  }
  assert.equal(recorderPermission(recorder, recorder, 'geolocation'), false);
});
