import assert from 'node:assert/strict';
import test from 'node:test';
import { applyNonDolbyGain, normalizeNonDolbyGain, stepNonDolbyGain } from '../src/non-dolby-gain.mjs';

test('defaults to 70 and accepts every integer from 0 to 100', () => {
  for (let value = 0; value <= 100; value++) assert.equal(normalizeNonDolbyGain(value), value);
  for (const value of [undefined, null, '70', -1, 0.5, 101, 110, NaN]) assert.equal(normalizeNonDolbyGain(value), 70);
});

test('remote adjustment is one percentage point and never wraps', () => {
  assert.equal(stepNonDolbyGain(0, -1), 0);
  assert.equal(stepNonDolbyGain(100, 1), 100);
  assert.equal(stepNonDolbyGain(70, 1), 71);
  assert.equal(stepNonDolbyGain(70, -1), 69);
});

test('native setting applies the stored value and later changes', () => {
  const calls = [];
  const win = { h5vcc: { settings: { set(key, value) { calls.push([key, value]); return true; } } } };
  assert.equal(applyNonDolbyGain(win, undefined), true);
  assert.equal(applyNonDolbyGain(win, 100), true);
  assert.equal(applyNonDolbyGain(win, 0), true);
  assert.equal(applyNonDolbyGain(win, 71), true);
  assert.deepEqual(calls, [['Ytaf.NonDolbyGainPercent', 70], ['Ytaf.NonDolbyGainPercent', 100],
    ['Ytaf.NonDolbyGainPercent', 0], ['Ytaf.NonDolbyGainPercent', 71]]);
});

test('older or rejecting native settings are safe', () => {
  assert.equal(applyNonDolbyGain({}, 70), false);
  assert.equal(applyNonDolbyGain({ h5vcc: { settings: { set: () => false } } }, 70), false);
  assert.equal(applyNonDolbyGain({ h5vcc: { settings: { set() { throw new Error('unsupported'); } } } }, 70), false);
});
