import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync } from 'node:fs';
import en from '../src/languages/en.js';
import { getLanguage, resolveLanguage } from '../src/languages/index.js';

const dir = new URL('../src/languages/', import.meta.url);
const placeholders = value => (value.match(/\{[^{}]+\}/g) || []).sort();

function withLanguageGlobals(overrides, fn) {
  const keys = ['navigator', 'document', 'window'];
  const originals = new Map();
  for (const key of keys) {
    originals.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    if (Object.prototype.hasOwnProperty.call(overrides, key)) {
      if (overrides[key] === undefined) {
        delete globalThis[key];
      } else {
        Object.defineProperty(globalThis, key, {
          value: overrides[key],
          configurable: true,
          writable: true
        });
      }
    } else {
      delete globalThis[key];
    }
  }
  try {
    return fn();
  } finally {
    for (const key of keys) {
      const original = originals.get(key);
      if (original) {
        Object.defineProperty(globalThis, key, original);
      } else {
        delete globalThis[key];
      }
    }
  }
}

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

test('getLanguage detects YouTube document.documentElement.lang over default navigator en-US', () => {
  assert.equal(
    withLanguageGlobals(
      {
        navigator: { language: 'en-US', languages: ['en-US'] },
        document: { documentElement: { lang: 'ko' } }
      },
      getLanguage
    ),
    'ko'
  );

  assert.equal(
    withLanguageGlobals(
      {
        navigator: { language: 'en-US', languages: [] },
        document: { documentElement: { lang: 'ko-KR' } }
      },
      getLanguage
    ),
    'ko'
  );
});

test('getLanguage detects window.ytcfg.get("HL") over default navigator en-US', () => {
  assert.equal(
    withLanguageGlobals(
      {
        navigator: { language: 'en-US', languages: ['en-US'] },
        window: {
          ytcfg: {
            get(key) {
              return key === 'HL' ? 'pt-BR' : undefined;
            }
          }
        }
      },
      getLanguage
    ),
    'pt-br'
  );
});

test('getLanguage falls back cleanly when document.documentElement.lang is unsupported', () => {
  assert.equal(
    withLanguageGlobals(
      {
        navigator: { language: 'de-DE', languages: ['fr-FR', 'en-US'] },
        document: { documentElement: { lang: 'xx-YY' } }
      },
      getLanguage
    ),
    'fr'
  );

  assert.equal(
    withLanguageGlobals(
      {
        navigator: { language: 'zz-ZZ', languages: ['zz-ZZ'] },
        document: { documentElement: { lang: 'xx-YY' } }
      },
      getLanguage
    ),
    'en'
  );
});

test('getLanguage evaluates dynamically and tolerates throwing DOM/ytcfg accessors', () => {
  const doc = { documentElement: { lang: '' } };
  const win = { ytcfg: null };
  withLanguageGlobals(
    {
      navigator: { language: 'en-US', languages: ['en-US'] },
      document: doc,
      window: win
    },
    () => {
      assert.equal(getLanguage(), 'en');
      doc.documentElement.lang = 'ko-KR';
      assert.equal(getLanguage(), 'ko');
      doc.documentElement.lang = '';
      win.ytcfg = { get: key => (key === 'HL' ? 'pt-BR' : '') };
      assert.equal(getLanguage(), 'pt-br');
    }
  );

  assert.equal(
    withLanguageGlobals(
      {
        navigator: { language: 'ja-JP', languages: ['ja-JP'] },
        document: {
          get documentElement() {
            throw new Error('DOM unavailable');
          }
        },
        window: {
          ytcfg: {
            get() {
              throw new Error('ytcfg unavailable');
            }
          }
        }
      },
      getLanguage
    ),
    'ja'
  );
});
