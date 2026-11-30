import { test } from 'node:test';
import assert from 'node:assert/strict';
import { getFactCheckMode, FACTCHECK_MODE_KEY } from './mode.js';

function kvReturning(value) {
  const keys = [];
  return {
    keys,
    get: async key => { keys.push(key); return value; },
  };
}

function kvThrowing() {
  return { get: async () => { throw new Error('KV unreachable'); } };
}

test('reads the fact-check mode from the vance:factcheck-mode key', async () => {
  const kv = kvReturning('off');
  await getFactCheckMode(kv);
  assert.deepEqual(kv.keys, ['vance:factcheck-mode']);
  assert.equal(FACTCHECK_MODE_KEY, 'vance:factcheck-mode');
});

test('returns off when the stored value is off', async () => {
  assert.equal(await getFactCheckMode(kvReturning('off')), 'off');
});

test('returns shadow when the stored value is shadow', async () => {
  assert.equal(await getFactCheckMode(kvReturning('shadow')), 'shadow');
});

test('returns enforce when the stored value is enforce', async () => {
  assert.equal(await getFactCheckMode(kvReturning('enforce')), 'enforce');
});

test('returns shadow when the key is unset', async () => {
  assert.equal(await getFactCheckMode(kvReturning(null)), 'shadow');
});

test('returns shadow when the stored value is undefined', async () => {
  assert.equal(await getFactCheckMode(kvReturning(undefined)), 'shadow');
});

test('returns shadow for a value in the wrong case', async () => {
  assert.equal(await getFactCheckMode(kvReturning('OFF')), 'shadow');
});

test('returns shadow for a value with a trailing space', async () => {
  assert.equal(await getFactCheckMode(kvReturning('off ')), 'shadow');
});

test('returns shadow for a value that is not a string', async () => {
  assert.equal(await getFactCheckMode(kvReturning({ mode: 'off' })), 'shadow');
});

test('returns shadow for a number', async () => {
  assert.equal(await getFactCheckMode(kvReturning(0)), 'shadow');
});

test('returns shadow when the KV read throws', async () => {
  assert.equal(await getFactCheckMode(kvThrowing()), 'shadow');
});
