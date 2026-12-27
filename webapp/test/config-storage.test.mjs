import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

const KEY = 'ytaf-configuration-cobalt-adfree-v2';
const source =
  readFileSync(new URL('../src/config.js', import.meta.url), 'utf8').replace(
    /export function /g,
    'function '
  ) + '\nthis.api = { configRead, configWrite };';

function load(localStorage) {
  const context = vm.createContext({
    window: { localStorage, dispatchEvent() {} },
    document: { dispatchEvent() {} },
    CustomEvent: class {},
    console: { info() {}, warn() {}, error() {} }
  });
  // Modules are always strict, so evaluate the source the same way.
  vm.runInContext(`'use strict';\n${source}`, context);
  return context.api;
}

test('stored values that are not a config object fall back to defaults', () => {
  for (const stored of ['null', '5', '"text"', '[]', '{broken']) {
    const { configRead } = load({ [KEY]: stored });
    assert.equal(configRead('enableAdBlock'), true, stored);
    assert.equal(configRead('buttonMappings').blue.short, 'visualizer', stored);
  }
});

test('a failing localStorage write keeps the setting for the session', () => {
  const storage = new Proxy({}, {
    set() {
      throw new Error('QuotaExceededError');
    }
  });
  const { configRead, configWrite } = load(storage);
  assert.doesNotThrow(() => configWrite('enableAdBlock', false));
  assert.equal(configRead('enableAdBlock'), false);
});
