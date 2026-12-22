import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBlueBindings, changeBlueBinding, applyBlueBindings } from '../src/blue-bindings.mjs';

test('defaults, invalid values and duplicate assignments', () => {
  assert.deepEqual(normalizeBlueBindings({}), { visualizer: 1, screenOff: 2 });
  assert.deepEqual(normalizeBlueBindings({ visualizer: 9, screenOff: '3' }), { visualizer: 1, screenOff: 2 });
  assert.deepEqual(normalizeBlueBindings({ visualizer: 3, screenOff: 3 }), { visualizer: 3, screenOff: 0 });
});

test('both functions can use any gesture, conflicts swap, disabled may repeat', () => {
  const defaults = normalizeBlueBindings({});
  assert.deepEqual(changeBlueBinding(defaults, 'screenOff', 1), { visualizer: 2, screenOff: 1 });
  assert.deepEqual(changeBlueBinding(defaults, 'visualizer', 3), { visualizer: 3, screenOff: 2 });
  assert.deepEqual(changeBlueBinding({ visualizer: 0, screenOff: 2 }, 'screenOff', 0), { visualizer: 0, screenOff: 0 });
  for (let a = 0; a <= 3; a++) for (let b = 0; b <= 3; b++) {
    const original = normalizeBlueBindings({ visualizer: a, screenOff: b });
    for (const action of ['visualizer', 'screenOff']) for (let gesture = 0; gesture <= 3; gesture++) {
      const next = changeBlueBinding(original, action, gesture);
      assert.equal(next[action], gesture);
      assert.ok(next.visualizer === 0 || next.visualizer !== next.screenOff);
    }
  }
});

test('native API accepts combined setting; old runtimes fail safely', () => {
  let payload;
  const win = { h5vcc: { settings: { set: (...args) => { payload = args; return true; } } } };
  assert.equal(applyBlueBindings(win, { visualizer: 3, screenOff: 1 }), true);
  assert.deepEqual(payload, ['Ytaf.BlueBindings', 7]);
  assert.equal(applyBlueBindings({}, {}), false);
  assert.equal(applyBlueBindings({ h5vcc: { settings: { set: () => { throw Error('unsupported'); } } } }, {}), false);
});
