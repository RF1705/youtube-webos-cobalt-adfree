import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import de from '../src/languages/de.js';
import en from '../src/languages/en.js';
import es from '../src/languages/es.js';
import fr from '../src/languages/fr.js';
import it from '../src/languages/it.js';
import nl from '../src/languages/nl.js';
import pl from '../src/languages/pl.js';
import pt from '../src/languages/pt.js';
import ru from '../src/languages/ru.js';
import { text as languageText } from '../src/languages/index.js';

const LOCALES = { en, de, es, fr, it, nl, pl, pt, ru };

function withNavigatorLanguages(languages, fn) {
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

function setupAdjustPlaybackRate(initialRate = 1.25) {
  const notifications = [];
  const video = { playbackRate: initialRate };
  const uiSource = readFileSync(
    new URL('../src/ui.js', import.meta.url),
    'utf8'
  );

  const textStart = uiSource.indexOf('function text(key) {');
  const textEnd = uiSource.indexOf('\nexport function userScriptStartUI()', textStart);
  assert.ok(textStart >= 0 && textEnd > textStart);

  const ratesStart = uiSource.indexOf('  const PLAYBACK_RATES =');
  const ratesEnd = uiSource.indexOf(';', ratesStart) + 1;
  assert.ok(ratesStart >= 0 && ratesEnd > ratesStart);

  const adjustStart = uiSource.indexOf('  function adjustPlaybackRate(direction) {');
  const adjustEnd = uiSource.indexOf('\n  function scrollMenuItemIntoView(', adjustStart);
  assert.ok(adjustStart >= 0 && adjustEnd > adjustStart);

  const context = vm.createContext({
    languageText,
    document: {
      querySelector: (selector) => (selector === 'video' ? video : null)
    },
    showNotification(message, time, variant) {
      notifications.push({ message, time, variant });
    }
  });

  vm.runInContext(
    [
      uiSource.slice(textStart, textEnd),
      uiSource.slice(ratesStart, ratesEnd),
      uiSource.slice(adjustStart, adjustEnd)
    ].join('\n'),
    context
  );

  return {
    video,
    notifications,
    adjust: (direction) => vm.runInContext(`adjustPlaybackRate(${direction})`, context)
  };
}

test('all supported locales define ui.playbackSpeed with {rate} placeholder', () => {
  for (const [locale, bundle] of Object.entries(LOCALES)) {
    assert.equal(
      typeof bundle.ui?.playbackSpeed,
      'string',
      `Missing ui.playbackSpeed in ${locale}`
    );
    assert.ok(
      bundle.ui.playbackSpeed.includes('{rate}'),
      `Expected {rate} placeholder in ${locale}.ui.playbackSpeed`
    );
  }
});

test('ui.js formats localized playback speed toast for en, pt, de, fr, and ru', () => {
  const cases = [
    [['en-US'], 'Playback speed: 1.5x'],
    [['pt-BR', 'pt'], 'Velocidade de reprodução: 1.5x'],
    [['de-DE'], 'Wiedergabegeschwindigkeit: 1.5x'],
    [['fr-FR'], 'Vitesse de lecture : 1.5x'],
    [['ru-RU'], 'Скорость воспроизведения: 1.5x']
  ];

  for (const [languages, expected] of cases) {
    const { video, notifications, adjust } = setupAdjustPlaybackRate(1.25);
    const handled = withNavigatorLanguages(languages, () => adjust(1));
    assert.equal(handled, true);
    assert.equal(video.playbackRate, 1.5);
    assert.deepEqual(notifications, [
      { message: expected, time: 1800, variant: 'green' }
    ]);
  }
});

test('ui.js falls back to English playback speed toast for unknown locales', () => {
  const { video, notifications, adjust } = setupAdjustPlaybackRate(1.25);
  const handled = withNavigatorLanguages(['ja-JP', 'ko'], () => adjust(1));
  assert.equal(handled, true);
  assert.equal(video.playbackRate, 1.5);
  assert.deepEqual(notifications, [
    { message: 'Playback speed: 1.5x', time: 1800, variant: 'green' }
  ]);
});
