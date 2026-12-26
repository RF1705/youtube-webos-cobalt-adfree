import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import { text as languageText } from '../src/languages/index.js';
import { LOCALES, loadLocale, withNavigatorLanguages } from './language-helpers.mjs';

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
  for (const locale of LOCALES) {
    const bundle = loadLocale(locale);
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

test('ui.js formats localized playback speed toast for supported locales', () => {
  const cases = [
    [['ja-JP', 'ko'], '再生速度: 1.5x'],
    [['ko-KR'], '재생 속도: 1.5x'],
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
  const handled = withNavigatorLanguages(['xx-XX', 'zz'], () => adjust(1));
  assert.equal(handled, true);
  assert.equal(video.playbackRate, 1.5);
  assert.deepEqual(notifications, [
    { message: 'Playback speed: 1.5x', time: 1800, variant: 'green' }
  ]);
});
