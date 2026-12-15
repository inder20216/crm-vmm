import assert from 'node:assert/strict';
import test from 'node:test';
import { computeMissedCalls } from './missedCalls.js';

const NOW = Date.parse('2026-12-15T12:00:00Z');
const base = NOW - 2 * 60 * 60 * 1000;
const at = min => new Date(base + min * 60000).toISOString();

function call(min, extra = {}) {
  return {
    phone: '9999882939',
    direction: 'outbound',
    disposition: '',
    duration_seconds: 0,
    started_at: at(min),
    ...extra,
  };
}

function failedCallbacks(count, startMin = 1) {
  return Array.from({ length: count }, (_, i) => call(startMin + i));
}

test('an inbound missed call starts at Recent Missed', () => {
  const calls = computeMissedCalls([call(0, { direction: 'inbound' })], NOW);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].stage, 1);
});

test('failed callbacks advance 2nd, 3rd and 4th rounds', () => {
  for (const [attempts, stage] of [[1, 2], [2, 3], [3, 4]]) {
    const calls = computeMissedCalls([call(0, { direction: 'inbound' }), ...failedCallbacks(attempts)], NOW);
    assert.equal(calls.length, 1, `${attempts} callbacks should stay active`);
    assert.equal(calls[0].stage, stage);
  }
});

test('a fourth failed callback removes the number from every round', () => {
  const calls = computeMissedCalls([call(0, { direction: 'inbound' }), ...failedCallbacks(4)], NOW);
  assert.deepEqual(calls, []);
});

test('a connected callback removes the number from every round', () => {
  const calls = computeMissedCalls([
    call(0, { direction: 'inbound' }),
    ...failedCallbacks(2),
    call(3, { disposition: 'answered', duration_seconds: 42 }),
  ], NOW);
  assert.deepEqual(calls, []);
});

test('answered disposition counts as connected even with zero duration', () => {
  const calls = computeMissedCalls([
    call(0, { direction: 'inbound' }),
    call(1, { disposition: 'answered', duration_seconds: 0 }),
  ], NOW);
  assert.deepEqual(calls, []);
});

test('explicit missed or not-answered callbacks still advance the round', () => {
  const calls = computeMissedCalls([
    call(0, { direction: 'inbound' }),
    call(1, { disposition: 'missed', duration_seconds: 45 }),
    call(2, { disposition: 'not answered', duration_seconds: 12 }),
  ], NOW);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].stage, 3);
});

test('a new inbound missed call restarts at Recent Missed', () => {
  const calls = computeMissedCalls([
    call(0, { direction: 'inbound' }),
    ...failedCallbacks(3),
    call(10, { direction: 'inbound' }),
  ], NOW);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].stage, 1);
  assert.equal(calls[0].missedSince, at(10));
});

test('local and +91-prefixed forms are grouped into one streak', () => {
  const calls = computeMissedCalls([
    call(0, { direction: 'inbound', phone: '9999882939' }),
    call(1, { disposition: 'missed', phone: '+919999882939' }),
  ], NOW);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].stage, 2);
});

test('rows outside the 15-day lookback are ignored', () => {
  const stale = new Date(NOW - 16 * 86400000).toISOString();
  const calls = computeMissedCalls([call(0, { direction: 'inbound', started_at: stale })], NOW);
  assert.deepEqual(calls, []);
});
