import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import en from '../src/languages/en.js';
import { resolveLanguage } from '../src/languages/index.js';

const dir = new URL('../src/languages/', import.meta.url);
const placeholders = value => (value.match(/\{[^{}]+\}/g) || []).sort();

for (const file of readdirSync(dir)) {
  if (!file.endsWith('.js') || file === 'index.js') continue;
  const code = file.slice(0, -3);
  test(`${code} is registered and matches English keys and placeholders`, async () => {
    assert.equal(resolveLanguage([code]), code);
    const { default: translations } = await import(new URL(file, dir));
    assert.deepEqual(Object.keys(translations).sort(), Object.keys(en).sort());
    for (const [section, entries] of Object.entries(en)) {
      const actual = translations[section];
      assert.deepEqual(Object.keys(actual).sort(), Object.keys(entries).sort(), section);
      for (const [key, source] of Object.entries(entries)) {
        const label = `${section}.${key}`;
        assert.ok(typeof actual[key] === 'string' && actual[key].trim(), label);
        assert.deepEqual(placeholders(actual[key]), placeholders(source), label);
      }
    }
  });
}

test('regional variants, preference order and fallback', () => {
  assert.equal(resolveLanguage(['pt-BR', 'en']), 'pt-br');
  assert.equal(resolveLanguage(['PT_BR']), 'pt-br');
  assert.equal(resolveLanguage(['pt-PT', 'pt-BR']), 'pt');
  assert.equal(resolveLanguage(['pt']), 'pt');
  assert.equal(resolveLanguage(['xx', 'hu-HU', 'en']), 'hu');
  assert.equal(resolveLanguage(['no-NO']), 'nb');
  assert.equal(resolveLanguage(['nb-NO']), 'nb');
  assert.equal(resolveLanguage(['xx']), 'en');
  assert.equal(resolveLanguage([]), 'en');
});
