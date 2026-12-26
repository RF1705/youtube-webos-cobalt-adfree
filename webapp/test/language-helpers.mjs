import { readdirSync } from 'node:fs';
import { getLanguage, text } from '../src/languages/index.js';

const dir = new URL('../src/languages/', import.meta.url);
export const LOCALES = readdirSync(dir)
  .filter(file => file.endsWith('.js') && file !== 'index.js')
  .map(file => file.slice(0, -3));
const bundles = new Map();
for (const code of LOCALES) {
  bundles.set(code, (await import(new URL(code + '.js', dir))).default);
}

export const loadLocale = code => bundles.get(code);

export function withNavigatorLanguages(languages, fn) {
  const originalDescriptor = Object.getOwnPropertyDescriptor(
    globalThis,
    'navigator'
  );
  Object.defineProperty(globalThis, 'navigator', {
    value: { languages, language: languages[0] || '' },
    configurable: true,
    writable: true
  });
  try {
    return fn();
  } finally {
    if (originalDescriptor) {
      Object.defineProperty(globalThis, 'navigator', originalDescriptor);
    } else {
      delete globalThis.navigator;
    }
  }
}

export function loadLanguageHelpers(languages) {
  return {
    getLanguage: () => withNavigatorLanguages(languages, getLanguage),
    text: (section, key) => withNavigatorLanguages(languages, () => text(section, key))
  };
}
