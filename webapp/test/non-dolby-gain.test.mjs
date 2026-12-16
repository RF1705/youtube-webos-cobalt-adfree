import assert from 'node:assert/strict';
import test from 'node:test';
import { applyNonDolbyGain, normalizeNonDolbyGain, NON_DOLBY_GAIN_OPTIONS } from '../src/non-dolby-gain.mjs';

test('defaults to 70 and accepts only valid menu values', () => {
  for (const value of NON_DOLBY_GAIN_OPTIONS) assert.equal(normalizeNonDolbyGain(value), value);
  for (const value of [undefined, null, '70', 0, 71, 110, NaN]) assert.equal(normalizeNonDolbyGain(value), 70);
});

test('native setting applies the stored value and later changes', () => {
  const calls = [];
  const win = { h5vcc: { settings: { set(key, value) { calls.push([key, value]); return true; } } } };
  assert.equal(applyNonDolbyGain(win, undefined), true);
  assert.equal(applyNonDolbyGain(win, 100), true);
  assert.deepEqual(calls, [['Ytaf.NonDolbyGainPercent', 70], ['Ytaf.NonDolbyGainPercent', 100]]);
});

test('older or rejecting native settings are safe', () => {
  assert.equal(applyNonDolbyGain({}, 70), false);
  assert.equal(applyNonDolbyGain({ h5vcc: { settings: { set: () => false } } }, 70), false);
  assert.equal(applyNonDolbyGain({ h5vcc: { settings: { set() { throw new Error('unsupported'); } } } }, 70), false);
});
