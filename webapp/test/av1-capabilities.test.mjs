import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {
  DISABLE_AV1_CONFIG_KEY,
  isAv1CodecType,
  installAv1Capabilities
} from '../src/av1-capabilities.mjs';

const LOCALES = ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'ru'];
const AV1_UI_KEYS = ['disableAv1', 'disableAv1Hint'];

function loadLocale(code) {
  const source = readFileSync(
    new URL(`../src/languages/${code}.js`, import.meta.url),
    'utf8'
  );
  const transformed = source.replace(
    /^\s*export\s+default\s+/m,
    'var __locale = '
  );
  const context = vm.createContext({});
  return vm.runInContext(`${transformed}\n__locale;`, context);
}

function loadConfigModule(initialStorage = {}) {
  const localStorage = { ...initialStorage };
  const docListeners = new Map();
  const winListeners = new Map();
  const makeTarget = (listeners) => ({
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (!set) return true;
      for (const fn of Array.from(set)) fn(event);
      return true;
    }
  });

  const doc = makeTarget(docListeners);
  const win = { localStorage, ...makeTarget(winListeners) };

  const source = readFileSync(
    new URL('../src/config.js', import.meta.url),
    'utf8'
  ).replace(/export function /g, 'function ');

  const context = vm.createContext({
    window: win,
    document: doc,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    console: { info() {}, warn() {}, error() {} }
  });

  vm.runInContext(
    `${source}\nthis.__exports = { configRead, configWrite, CONFIG_KEY };`,
    context
  );

  return {
    ...context.__exports,
    localStorage
  };
}

function createWindowFixture() {
  const calls = {
    mediaSource: [],
    mediaCapabilities: [],
    canPlayType: []
  };

  class MockHTMLMediaElement {}
  MockHTMLMediaElement.prototype.canPlayType = function canPlayType(type) {
    calls.canPlayType.push({ receiver: this, type });
    return 'probably';
  };

  const win = {
    MediaSource: {
      isTypeSupported(type) {
        calls.mediaSource.push({ receiver: this, type });
        return true;
      }
    },
    navigator: {
      mediaCapabilities: {
        decodingInfo(config) {
          calls.mediaCapabilities.push({ receiver: this, config });
          return Promise.resolve({
            supported: true,
            smooth: true,
            powerEfficient: true
          });
        }
      }
    },
    HTMLMediaElement: MockHTMLMediaElement
  };

  return { win, calls };
}

test('disableAv1 defaults to false on fresh and legacy configs and persists across reloads', () => {
  const fresh = loadConfigModule();
  assert.equal(fresh.configRead(DISABLE_AV1_CONFIG_KEY), false);

  const legacy = loadConfigModule({
    [fresh.CONFIG_KEY]: JSON.stringify({ enableAdBlock: true })
  });
  assert.equal(legacy.configRead(DISABLE_AV1_CONFIG_KEY), false);

  fresh.configWrite(DISABLE_AV1_CONFIG_KEY, true);
  assert.equal(fresh.configRead(DISABLE_AV1_CONFIG_KEY), true);
  const stored = JSON.parse(fresh.localStorage[fresh.CONFIG_KEY]);
  assert.equal(stored[DISABLE_AV1_CONFIG_KEY], true);

  const reloaded = loadConfigModule(fresh.localStorage);
  assert.equal(reloaded.configRead(DISABLE_AV1_CONFIG_KEY), true);

  reloaded.configWrite(DISABLE_AV1_CONFIG_KEY, false);
  const reloadedOff = loadConfigModule(reloaded.localStorage);
  assert.equal(reloadedOff.configRead(DISABLE_AV1_CONFIG_KEY), false);
});

test('all supported locales define disableAv1 and disableAv1Hint keys', () => {
  const enLocale = loadLocale('en');

  for (const code of LOCALES) {
    const locale = loadLocale(code);
    assert.ok(locale && locale.ui, `${code} must export a ui dictionary`);

    for (const key of AV1_UI_KEYS) {
      assert.equal(
        typeof locale.ui[key],
        'string',
        `${code}.ui.${key} must be a string`
      );
      assert.ok(
        locale.ui[key].trim().length > 0,
        `${code}.ui.${key} must be non-empty`
      );
      if (code !== 'en') {
        assert.notEqual(
          locale.ui[key],
          enLocale.ui[key],
          `${code}.ui.${key} should be translated rather than left in English`
        );
      }
    }
  }
});

test('isAv1CodecType matches AV1 codec strings case-insensitively and ignores other codecs', () => {
  const av1Types = [
    'video/mp4; codecs="av01.0.08M.08"',
    'video/webm; codecs="av01.0.05M.08"',
    'video/mp4; codecs="AV01.0.12M.10"',
    'video/mp4; codecs=av01.0.08M.08; width=1920; height=1080',
    'video/mp4; codecs="mp4a.40.2, av01.0.09M.08"',
    "video/mp4; codecs='av01.0.04M.08'",
    'video/webm; codecs="av1"',
    'video/mp4; codecs="AV1"',
    'video/av1',
    'video/AV1; width=3840; height=2160'
  ];

  for (const type of av1Types) {
    assert.equal(isAv1CodecType(type), true, `expected AV1 match for: ${type}`);
  }

  const nonAv1Types = [
    'video/webm; codecs="vp09.00.41.08"',
    'video/webm; codecs="vp9"',
    'video/mp4; codecs="avc1.640028"',
    'video/mp4; codecs="hev1.1.6.L120.90"',
    'video/mp4; codecs="hvc1.1.6.L93.B0"',
    'audio/webm; codecs="opus"',
    'audio/mp4; codecs="mp4a.40.2"',
    'video/mp4; codecs="av10.0.08M.08"',
    'video/mp4; codecs="myav1"',
    'video/mp4',
    '',
    null,
    undefined,
    123
  ];

  for (const type of nonAv1Types) {
    assert.equal(
      isAv1CodecType(type),
      false,
      `expected non-AV1 for: ${String(type)}`
    );
  }
});

test('intercepts all three APIs when enabled and passes through when disabled', async () => {
  const { win, calls } = createWindowFixture();
  const videoEl = new win.HTMLMediaElement();
  let disableAv1 = false;

  const controller = installAv1Capabilities(win, () => disableAv1);
  assert.ok(controller);
  assert.equal(controller.mediaSource, true);
  assert.equal(controller.mediaCapabilities, true);
  assert.equal(controller.canPlayType, true);

  const av1Mp4 = 'video/mp4; codecs="av01.0.08M.08"';
  const vp9Webm = 'video/webm; codecs="vp09.00.41.08"';

  // Disabled: all three APIs pass straight through to native implementations.
  assert.equal(win.MediaSource.isTypeSupported(av1Mp4), true);
  assert.equal(calls.mediaSource.length, 1);
  assert.equal(calls.mediaSource[0].receiver, win.MediaSource);

  const infoOff = await win.navigator.mediaCapabilities.decodingInfo({
    type: 'media-source',
    video: { contentType: av1Mp4 }
  });
  assert.deepEqual(infoOff, {
    supported: true,
    smooth: true,
    powerEfficient: true
  });
  assert.equal(calls.mediaCapabilities.length, 1);
  assert.equal(
    calls.mediaCapabilities[0].receiver,
    win.navigator.mediaCapabilities
  );

  assert.equal(videoEl.canPlayType(av1Mp4), 'probably');
  assert.equal(calls.canPlayType.length, 1);
  assert.equal(calls.canPlayType[0].receiver, videoEl);

  // Enabled: AV1 is rejected without calling native; VP9 still passes through.
  disableAv1 = true;

  assert.equal(win.MediaSource.isTypeSupported(av1Mp4), false);
  assert.equal(calls.mediaSource.length, 1);
  assert.equal(win.MediaSource.isTypeSupported(vp9Webm), true);
  assert.equal(calls.mediaSource.length, 2);

  const infoAv1On = await win.navigator.mediaCapabilities.decodingInfo({
    type: 'media-source',
    video: { contentType: av1Mp4 }
  });
  assert.deepEqual(infoAv1On, {
    supported: false,
    smooth: false,
    powerEfficient: false
  });
  assert.equal(calls.mediaCapabilities.length, 1);

  const infoVp9On = await win.navigator.mediaCapabilities.decodingInfo({
    type: 'media-source',
    video: { contentType: vp9Webm }
  });
  assert.deepEqual(infoVp9On, {
    supported: true,
    smooth: true,
    powerEfficient: true
  });
  assert.equal(calls.mediaCapabilities.length, 2);

  const infoAudioOnly = await win.navigator.mediaCapabilities.decodingInfo({
    type: 'media-source',
    audio: { contentType: 'audio/webm; codecs="opus"' }
  });
  assert.equal(infoAudioOnly.supported, true);
  assert.equal(calls.mediaCapabilities.length, 3);

  assert.equal(videoEl.canPlayType(av1Mp4), '');
  assert.equal(calls.canPlayType.length, 1);
  assert.equal(videoEl.canPlayType(vp9Webm), 'probably');
  assert.equal(calls.canPlayType.length, 2);

  // Toggling OFF again restores native pass-through immediately.
  disableAv1 = false;
  assert.equal(win.MediaSource.isTypeSupported(av1Mp4), true);
  assert.equal(calls.mediaSource.length, 3);
  const infoRestored = await win.navigator.mediaCapabilities.decodingInfo({
    type: 'media-source',
    video: { contentType: av1Mp4 }
  });
  assert.equal(infoRestored.supported, true);
  assert.equal(calls.mediaCapabilities.length, 4);
  assert.equal(videoEl.canPlayType(av1Mp4), 'probably');
  assert.equal(calls.canPlayType.length, 3);
});

test('installAv1Capabilities is idempotent, restores native methods on uninstall, and handles missing or locked APIs', () => {
  const { win } = createWindowFixture();
  const origMediaSource = win.MediaSource.isTypeSupported;
  const origDecodingInfo = win.navigator.mediaCapabilities.decodingInfo;
  const origCanPlayType = win.HTMLMediaElement.prototype.canPlayType;

  const controller = installAv1Capabilities(win, () => true);
  assert.ok(controller);
  assert.equal(installAv1Capabilities(win, () => true), null);

  controller.uninstall();
  assert.equal(win.MediaSource.isTypeSupported, origMediaSource);
  assert.equal(win.navigator.mediaCapabilities.decodingInfo, origDecodingInfo);
  assert.equal(win.HTMLMediaElement.prototype.canPlayType, origCanPlayType);

  // Missing APIs and non-configurable read-only properties fail safely.
  const lockedWin = {
    MediaSource: {},
    navigator: {}
  };
  Object.defineProperty(lockedWin.MediaSource, 'isTypeSupported', {
    value: () => true,
    writable: false,
    configurable: false
  });
  assert.equal(installAv1Capabilities(lockedWin, () => true), null);
  assert.equal(installAv1Capabilities(null, () => true), null);
});

test('UI menu and preload entrypoint wire disableAv1 setting', () => {
  const uiSource = readFileSync(
    new URL('../src/ui.js', import.meta.url),
    'utf8'
  );
  const preloadSource = readFileSync(
    new URL('../src/adblock-preload.js', import.meta.url),
    'utf8'
  );

  assert.match(uiSource, /'__disable_av1'/);
  assert.match(uiSource, /configRead\('disableAv1'\)/);
  assert.match(uiSource, /callbackConfig\('disableAv1'\)/);
  assert.match(uiSource, /text\('disableAv1Hint'\)/);
  assert.match(preloadSource, /installAv1Capabilities\(/);
});
