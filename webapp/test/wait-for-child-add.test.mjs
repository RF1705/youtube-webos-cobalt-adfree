import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import test from 'node:test';

const source = readFileSync(new URL('../src/utils.js', import.meta.url), 'utf8');
const waitForChildAddSource = source.slice(
  source.indexOf('export async function waitForChildAdd')
).replace('export async function', 'async function');

test('waitForChildAdd supports Cobalt NodeLists without an iterator', async () => {
  let callback;
  let disconnected = false;
  class MutationObserver {
    constructor(fn) { callback = fn; }
    observe() {}
    disconnect() { disconnected = true; }
  }
  const waitForChildAdd = runInNewContext(
    waitForChildAddSource + '\nwaitForChildAdd;',
    { MutationObserver }
  );
  const target = {};
  const other = {};
  const addedNodes = { length: 2, item: index => [other, target][index] };
  assert.equal(addedNodes[Symbol.iterator], undefined);
  const pending = waitForChildAdd({}, node => node === target);
  callback([{ type: 'childList', addedNodes }]);
  assert.equal(await pending, target);
  assert.equal(disconnected, true);
});
