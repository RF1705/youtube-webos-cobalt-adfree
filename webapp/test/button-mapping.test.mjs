import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import * as buttonMapping from '../src/button-mapping.mjs';
import {
  ON_SCREEN_CLOCK_LAST_ACTIVE_MODE_KEY,
  normalizeOnScreenClockMode,
  normalizeOnScreenClockActiveMode,
  normalizeOnScreenClockPosition,
  normalizeOnScreenClockFormat,
  normalizeOnScreenClockStyle
} from '../src/on-screen-clock-controller.mjs';
import * as sponsorPolicy from '../src/sponsorblock-policy.mjs';
import { applyNonDolbyGain, normalizeNonDolbyGain, NON_DOLBY_GAIN_KEY, stepNonDolbyGain } from '../src/non-dolby-gain.mjs';
import { readTvInformation } from '../src/tv-information.mjs';
import {
  VISUALIZER_AUTO_START_KEY,
  normalizeVisualizerAutoStartMinutes
} from '../src/visualizer-auto-start-controller.mjs';

const LOCALES = ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'ru'];

function loadLocale(code) {
  const source = readFileSync(
    new URL(`../src/languages/${code}.js`, import.meta.url),
    'utf8'
  );
  const transformed = source.replace(/^\s*export\s+default\s+/m, 'var __locale = ');
  return vm.runInContext(`${transformed}\n__locale;`, vm.createContext({}));
}

function loadLanguageHelpers(navigatorLanguages) {
  const localeMap = Object.fromEntries(LOCALES.map((code) => [code, loadLocale(code)]));
  const indexSource = readFileSync(
    new URL('../src/languages/index.js', import.meta.url),
    'utf8'
  )
    .replace(/^import\s+\w+\s+from\s+['"]\.\/\w+\.js['"];\s*$/gm, '')
    .replace('const languages = { de, en, es, fr, it, nl, pl, pt, ru };', '')
    .replace(/export\s+function\s+/g, 'function ');
  const context = vm.createContext({
    navigator: { languages: navigatorLanguages, language: navigatorLanguages[0] || '' },
    languages: localeMap
  });
  vm.runInContext(indexSource, context);
  return context;
}

function loadConfigModule(initialStored = undefined) {
  const storage = {};
  if (initialStored !== undefined) {
    storage['ytaf-configuration-cobalt-adfree-v2'] = JSON.stringify(initialStored);
  }
  const source = readFileSync(new URL('../src/config.js', import.meta.url), 'utf8').replace(
    /export function /g,
    'function '
  );
  const context = vm.createContext({
    window: { localStorage: storage, dispatchEvent() {} },
    document: { dispatchEvent() {} },
    console: { info() {}, warn() {}, error() {} }
  });
  vm.runInContext(`${source}\nthis.__read = configRead;\nthis.__write = configWrite;`, context);
  return {
    read: context.__read,
    write: context.__write,
    storage
  };
}

function createUiHarness(options = {}) {
  const nativeCalls = [];
  const notifications = [];
  const elementsById = new Map();
  const listeners = {};
  const frames = new Map();
  let frameId = 0;
  let reloadCount = 0;
  let subtitleCalls = 0;
  let sponsorSkipCalls = 0;
  const bodyClasses = new Set(options.bodyClasses || ['WEB_PAGE_TYPE_WATCH']);
  const video = options.video !== undefined
    ? options.video
    : {
        paused: false,
        currentTime: 30,
        duration: 120,
        playbackRate: 1,
        play() { this.paused = false; },
        pause() { this.paused = true; }
      };

  const configValues = {
    enableAdBlock: true,
    startupPage: 'home',
    muteStartupSound: false,
    qualityPreference: 'auto',
    disableAv1: false,
    enableAutoLogin: false,
    enableDeArrow: false,
    enableDeArrowTitles: true,
    enableDeArrowThumbnails: true,
    hideYouTubeLogo: false,
    enableAutoSubtitles: false,
    enableReturnYouTubeDislike: true,
    enableShorts: true,
    oledBlackTheme: false,
    onScreenClockMode: 'off',
    onScreenClockLastActiveMode: 'always',
    onScreenClockPosition: 'top-left',
    onScreenClockFormat: '12h',
    onScreenClockStyle: 'framed',
    visualizerAutoStartMinutes: 0,
    buttonMappings: buttonMapping.createDefaultButtonMappings(),
    sponsorBlockExcludedChannels: [],
    enableSponsorBlock: true,
    enableSponsorBlockSponsor: true,
    enableSponsorBlockIntro: true,
    enableSponsorBlockOutro: true,
    enableSponsorBlockInteraction: true,
    enableSponsorBlockSelfPromo: true,
    enableSponsorBlockMusicOfftopic: true,
    enableSponsorBlockPreview: true,
    enableSponsorBlockFiller: true,
    enableSponsorBlockHook: true,
    ...(options.config || {})
  };

  function createElement(tagName) {
    const attributes = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tagName).toUpperCase(),
      children: [],
      dataset: {},
      listeners: {},
      style: {},
      clientWidth: 1000,
      clientHeight: 600,
      textContent: '',
      classList: {
        add(...tokens) { tokens.forEach((t) => classes.add(t)); },
        remove(...tokens) { tokens.forEach((t) => classes.delete(t)); },
        contains(token) { return classes.has(token); },
        toggle(token, force) {
          const on = force === undefined ? !classes.has(token) : Boolean(force);
          if (on) classes.add(token);
          else classes.delete(token);
          return on;
        }
      },
      appendChild(child) {
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentElement = this;
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        this.children = this.children.filter((c) => c !== child);
        return child;
      },
      addEventListener(type, listener) { this.listeners[type] = listener; },
      setAttribute(key, value) {
        attributes.set(key, String(value));
        if (key === 'id') {
          this.id = value;
          elementsById.set(`#${value}`, this);
        }
        if (key === 'tabindex') this.tabIndex = Number(value);
      },
      hasAttribute(key) { return attributes.has(key); },
      removeAttribute(key) { attributes.delete(key); },
      getAttribute(key) { return attributes.get(key); },
      focus() { documentMock.activeElement = this; },
      blur() { if (documentMock.activeElement === this) documentMock.activeElement = documentMock.body; },
      getBoundingClientRect() { return { top: 0, bottom: 40 }; },
      querySelectorAll(selector) {
        const descendants = this.children.flatMap((child) => [child, ...child.querySelectorAll(selector)]);
        return descendants.filter((child) => typeof child.tabIndex === 'number');
      },
      contains(item) {
        return item === this || this.children.some((child) => child.contains(item));
      }
    };
    Object.defineProperty(el, 'id', {
      get() { return attributes.get('id') || ''; },
      set(val) { attributes.set('id', val); elementsById.set(`#${val}`, el); }
    });
    return el;
  }

  const documentMock = {
    body: {
      classList: { contains: (cls) => bodyClasses.has(cls) },
      appendChild(child) {
        if (child.classList?.contains('ytaf-notification-container')) return child;
        return child;
      }
    },
    createElement,
    activeElement: null,
    querySelector(selector) {
      if (selector === ':focus') return this.activeElement;
      if (selector === 'video') return video;
      if (selector === '.ytaf-notification-container') return null;
      return elementsById.get(selector) || null;
    },
    querySelectorAll() { return []; },
    addEventListener(type, listener) { listeners[type] = listener; }
  };

  const langContext = loadLanguageHelpers(options.languages || ['en']);
  const checkboxSource = readFileSync(new URL('../src/checkboxTools.js', import.meta.url), 'utf8')
    .replace("import './checkboxTools.css';", '')
    .replace('export const checkboxTools', 'const checkboxTools');
  const choiceSource = readFileSync(new URL('../src/choiceTools.js', import.meta.url), 'utf8')
    .replace("import './choiceTools.css';", '')
    .replace('export const choiceTools', 'const choiceTools');
  const uiSource = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8')
    .replace(/^import\s+[\s\S]*?;\s*$/gm, '')
    .replace(/export\s+function\s+/g, 'function ');

  const windowMock = {
    __ytafUiInitialized: false,
    location: {
      hash: options.hash || '#/watch?v=abcdefghijk',
      href: 'https://www.youtube.com/tv#/watch?v=abcdefghijk',
      reload() { reloadCount += 1; }
    },
    h5vcc: options.nativeMode === 'none'
      ? undefined
      : {
          settings: {
            set(key, value) {
              nativeCalls.push([key, value]);
              if (options.nativeMode === 'blue-only' && key === 'Ytaf.ColorBindings') {
                return false;
              }
              return true;
            }
          }
        },
    sponsorblock: {
      manualSkipOrHighlight() {
        sponsorSkipCalls += 1;
        return options.sponsorSkipResult ?? 'skipped';
      }
    },
    navigator: { userAgent: 'Cobalt/25.lts.60-gold Starboard/14' },
    screen: { width: 1920, height: 1080 },
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' }),
    cancelAnimationFrame(id) { frames.delete(id); },
    requestAnimationFrame(cb) { frames.set(++frameId, cb); return frameId; }
  };

  const context = vm.createContext({
    window: windowMock,
    document: documentMock,
    readTvInformation,
    applyNonDolbyGain, normalizeNonDolbyGain, NON_DOLBY_GAIN_KEY, stepNonDolbyGain,
    ...buttonMapping,
    ON_SCREEN_CLOCK_LAST_ACTIVE_MODE_KEY,
    normalizeOnScreenClockMode,
    normalizeOnScreenClockActiveMode,
    normalizeOnScreenClockPosition,
    normalizeOnScreenClockFormat,
    normalizeOnScreenClockStyle,
    VISUALIZER_AUTO_START_KEY,
    normalizeVisualizerAutoStartMinutes,
    console: { info() {}, warn() {}, error() {} },
    setTimeout(cb, delay) { if (delay === 0) cb(); return 1; },
    Date,
    languageText: langContext.text,
    configRead: (key) => configValues[key],
    configWrite: (key, value) => { configValues[key] = value; },
    ...sponsorPolicy,
    sponsorBlockCategories: ['sponsor'],
    sponsorBlockCategoryConfig: { sponsor: 'enableSponsorBlockSponsor' },
    sponsorBlockCategoryColors: { sponsor: '#00d400' },
    toggleSubtitles: (notify) => {
      subtitleCalls += 1;
      if (typeof notify === 'function') notify('on');
      return true;
    },
    createSettingsHeader: ({ doc, titleText }) => {
      const h = doc.createElement('div');
      h.textContent = titleText;
      return h;
    }
  });

  vm.runInContext(checkboxSource, context);
  vm.runInContext(choiceSource, context);
  vm.runInContext(uiSource, context);
  const origNotify = context.showNotification;
  context.showNotification = (msg, time, variant) => {
    notifications.push({ msg, time, variant });
    return origNotify(msg, time, variant);
  };
  vm.runInContext('userScriptStartUI();', context);

  function dispatchKey(type, props) {
    let prevented = false;
    let stopped = false;
    let immediateStopped = false;
    const evt = {
      type,
      repeat: false,
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
      stopImmediatePropagation() { immediateStopped = true; },
      ...props
    };
    const ret = listeners[type](evt);
    const cbs = Array.from(frames.values());
    frames.clear();
    cbs.forEach((cb) => cb());
    return { prevented, stopped, immediateStopped, ret };
  }

  return {
    nativeCalls,
    notifications,
    video,
    windowMock,
    bodyClasses,
    getConfig: (k) => configValues[k],
    getElement: (id) => elementsById.get('#' + id),
    getReloadCount: () => reloadCount,
    getSubtitleCalls: () => subtitleCalls,
    getSponsorSkipCalls: () => sponsorSkipCalls,
    dispatchKey,
    pressKey(props) {
      const down = dispatchKey('keydown', props);
      const up = dispatchKey('keyup', props);
      return { down, up };
    },
    click(id) {
      elementsById.get('#' + id).parentElement.listeners.click({ preventDefault() {}, stopPropagation() {} });
    },
    setActive(el) { documentMock.activeElement = el; }
  };
}

test('defaults, invalid value normalization, and legacy Blue migration', () => {
  const defaults = buttonMapping.createDefaultButtonMappings();
  assert.deepEqual(defaults.red, { short: 'unassigned', double: 'unassigned', long: 'unassigned' });
  assert.deepEqual(defaults.yellow, { short: 'unassigned', double: 'unassigned', long: 'unassigned' });
  assert.deepEqual(defaults.blue, { short: 'visualizer', double: 'screen_off', long: 'unassigned' });
  assert.equal(defaults['0'], 'toggle_subtitles');
  assert.equal(defaults['1'], 'speed_down');
  assert.equal(defaults['2'], 'unassigned');
  assert.equal(defaults['3'], 'speed_up');
  for (const d of ['4', '5', '6', '7', '8', '9']) {
    assert.equal(defaults[d], 'unassigned');
  }

  // Invalid values fall back safely to defaults (digits reject native-only actions too).
  const normalized = buttonMapping.normalizeButtonMappings({
    red: { short: 'bogus', double: 'refresh_page', long: 123 },
    '0': 'visualizer',
    '5': 'seek_forward_10'
  });
  assert.equal(normalized.red.short, 'unassigned');
  assert.equal(normalized.red.double, 'refresh_page');
  assert.equal(normalized.red.long, 'unassigned');
  assert.equal(normalized['0'], 'toggle_subtitles');
  assert.equal(normalized['5'], 'seek_forward_10');

  // Legacy Blue migration preserves user customization without data loss.
  const migrated = buttonMapping.migrateButtonMappings(undefined, { visualizer: 3, screenOff: 1 });
  assert.deepEqual(migrated.blue, {
    short: 'screen_off',
    double: 'unassigned',
    long: 'visualizer'
  });

  // config.js migrates legacy Blue keys on startup and normalizes invalid buttonMappings.
  const cfgLegacy = loadConfigModule({ blueVisualizerGesture: 3, blueScreenOffGesture: 1 });
  assert.deepEqual({ ...cfgLegacy.read('buttonMappings').blue }, {
    short: 'screen_off',
    double: 'unassigned',
    long: 'visualizer'
  });
  assert.equal(cfgLegacy.read('onScreenClockLastActiveMode'), 'always');

  const cfgInvalid = loadConfigModule({
    onScreenClockLastActiveMode: 'bogus',
    buttonMappings: { '2': 'invalid', blue: { short: 'nope', double: 'screen_off', long: 'refresh_page' } }
  });
  assert.equal(cfgInvalid.read('onScreenClockLastActiveMode'), 'always');
  assert.equal(cfgInvalid.read('buttonMappings')['2'], 'unassigned');
  assert.equal(cfgInvalid.read('buttonMappings').blue.short, 'visualizer');
  assert.equal(cfgInvalid.read('buttonMappings').blue.double, 'screen_off');
  assert.equal(cfgInvalid.read('buttonMappings').blue.long, 'refresh_page');
});

test('18-bit ColorBindings encoding and applyColorBindings fallback chain', () => {
  const custom = buttonMapping.createDefaultButtonMappings();
  custom.red.short = 'refresh_page'; // 3 at shift 0
  custom.red.long = 'screen_off'; // 2 at shift 4
  custom.yellow.double = 'visualizer'; // 1 at shift 8
  custom.blue.short = 'toggle_clock'; // 3 at shift 12
  custom.blue.double = 'screen_off'; // 2 at shift 14
  const expected = (3 << 0) | (2 << 4) | (1 << 8) | (3 << 12) | (2 << 14);
  assert.equal(buttonMapping.encodeColorBindings(custom), expected);

  const calls = [];
  const winFull = { h5vcc: { settings: { set(k, v) { calls.push([k, v]); return true; } } } };
  assert.deepEqual(buttonMapping.applyColorBindings(winFull, custom), { nativeColor: true, nativeBlue: true });
  assert.deepEqual(calls, [['Ytaf.ColorBindings', expected]]);

  const fallbackCalls = [];
  const winBlueOnly = {
    h5vcc: {
      settings: {
        set(k, v) {
          fallbackCalls.push([k, v]);
          return k === 'Ytaf.BlueBindings';
        }
      }
    }
  };
  assert.deepEqual(buttonMapping.applyColorBindings(winBlueOnly, buttonMapping.createDefaultButtonMappings()), {
    nativeColor: false,
    nativeBlue: true
  });
  assert.deepEqual(fallbackCalls.at(-1), ['Ytaf.BlueBindings', 9]);

  assert.deepEqual(buttonMapping.applyColorBindings({}, custom), {
    nativeColor: false,
    nativeBlue: false
  });
});

test('native color gesture, raw color, and digit event parsers', () => {
  assert.deepEqual(
    buttonMapping.parseNativeColorGestureEvent({ ctrlKey: true, altKey: true, keyCode: 403 }),
    { color: 'red', gesture: 'short' }
  );
  assert.deepEqual(
    buttonMapping.parseNativeColorGestureEvent({ ctrlKey: true, altKey: true, shiftKey: true, keyCode: 405 }),
    { color: 'yellow', gesture: 'double' }
  );
  assert.deepEqual(
    buttonMapping.parseNativeColorGestureEvent({ ctrlKey: true, altKey: true, metaKey: true, keyCode: 406 }),
    { color: 'blue', gesture: 'long' }
  );
  assert.equal(buttonMapping.parseNativeColorGestureEvent({ keyCode: 403 }), null);
  assert.equal(buttonMapping.parseRawColorKeyEvent({ keyCode: 403 }), 'red');
  assert.equal(buttonMapping.parseRawColorKeyEvent({ ctrlKey: true, keyCode: 403 }), null);

  assert.equal(buttonMapping.parseDigitKeyEvent({ key: '4' }), '4');
  assert.equal(buttonMapping.parseDigitKeyEvent({ code: 'Digit7' }), '7');
  assert.equal(buttonMapping.parseDigitKeyEvent({ code: 'Numpad2' }), '2');
  assert.equal(buttonMapping.parseDigitKeyEvent({ keyCode: 48 }), '0');
  assert.equal(buttonMapping.parseDigitKeyEvent({ ctrlKey: true, key: '1' }), null);
  assert.equal(buttonMapping.parseDigitKeyEvent({ key: 'a' }), null);
});

test('isDigitShortcutSuppressed blocks editable targets, search keyboard, search page, and visible dialogs', () => {
  const makeDoc = (opts = {}) => ({
    activeElement: opts.activeElement || null,
    body: { classList: { contains: (cls) => Boolean(opts.bodyClasses?.includes(cls)) } },
    querySelectorAll: () => opts.overlays || []
  });
  const win = {
    location: { hash: '#/watch?v=abc' },
    getComputedStyle: (n) => n._style || { display: 'block', visibility: 'visible' }
  };

  assert.equal(buttonMapping.isDigitShortcutSuppressed({ target: null }, makeDoc(), win), false);
  assert.equal(
    buttonMapping.isDigitShortcutSuppressed(
      { target: { closest: (sel) => sel.includes('input') } },
      makeDoc(),
      win
    ),
    true
  );
  assert.equal(
    buttonMapping.isDigitShortcutSuppressed(
      { target: null },
      makeDoc({ activeElement: { closest: (sel) => sel.includes('ytlr-search-keyboard') } }),
      win
    ),
    true
  );
  assert.equal(
    buttonMapping.isDigitShortcutSuppressed(
      { target: null },
      makeDoc({ bodyClasses: ['WEB_PAGE_TYPE_SEARCH'] }),
      win
    ),
    true
  );
  assert.equal(
    buttonMapping.isDigitShortcutSuppressed(
      { target: null },
      makeDoc(),
      { ...win, location: { hash: '#/search?q=test' } }
    ),
    true
  );
  assert.equal(
    buttonMapping.isDigitShortcutSuppressed(
      { target: null },
      makeDoc({ overlays: [{ getAttribute: () => null, getClientRects: () => [{}] }] }),
      win
    ),
    true
  );
  // Hidden template dialogs must not suppress shortcuts.
  assert.equal(
    buttonMapping.isDigitShortcutSuppressed(
      { target: null },
      makeDoc({
        overlays: [
          {
            getAttribute: () => null,
            getClientRects: () => [{}],
            _style: { display: 'none', visibility: 'visible' }
          }
        ]
      }),
      win
    ),
    false
  );
});

test('all mapped webapp actions execute cleanly via native color gestures and digits', () => {
  const mappings = buttonMapping.createDefaultButtonMappings();
  mappings.red.short = 'play_pause';
  mappings.red.double = 'refresh_page';
  mappings.red.long = 'seek_backward_10';
  mappings.yellow.short = 'seek_forward_10';
  mappings.yellow.double = 'toggle_oled_theme';
  mappings.yellow.long = 'sponsorblock_skip';
  mappings['4'] = 'toggle_clock';

  const ui = createUiHarness({
    config: {
      buttonMappings: mappings,
      onScreenClockMode: 'off',
      onScreenClockLastActiveMode: 'watch',
      onScreenClockStyle: 'plain'
    }
  });

  // Play / Pause via RED short
  assert.equal(ui.video.paused, false);
  const redShort = ui.pressKey({ ctrlKey: true, altKey: true, keyCode: 403 });
  assert.equal(redShort.down.prevented, true);
  assert.equal(ui.video.paused, true);
  ui.pressKey({ ctrlKey: true, altKey: true, keyCode: 403 });
  assert.equal(ui.video.paused, false);

  // Refresh page via RED double
  ui.pressKey({ ctrlKey: true, altKey: true, shiftKey: true, keyCode: 403 });
  assert.equal(ui.getReloadCount(), 1);

  // Seek -10s / +10s with clamping
  ui.video.currentTime = 5;
  ui.pressKey({ ctrlKey: true, altKey: true, metaKey: true, keyCode: 403 });
  assert.equal(ui.video.currentTime, 0);
  ui.video.currentTime = 115;
  ui.pressKey({ ctrlKey: true, altKey: true, keyCode: 405 });
  assert.equal(ui.video.currentTime, 119.9);

  // Toggle Pure Black OLED theme syncs config + checkbox DOM
  ui.pressKey({ ctrlKey: true, altKey: true, shiftKey: true, keyCode: 405 });
  assert.equal(ui.getConfig('oledBlackTheme'), true);
  assert.equal(ui.getElement('__oled_black_theme').hasAttribute('checked'), true);
  ui.pressKey({ ctrlKey: true, altKey: true, shiftKey: true, keyCode: 405 });
  assert.equal(ui.getConfig('oledBlackTheme'), false);
  assert.equal(ui.getElement('__oled_black_theme').hasAttribute('checked'), false);

  // SponsorBlock manual skip / highlight
  ui.pressKey({ ctrlKey: true, altKey: true, metaKey: true, keyCode: 405 });
  assert.equal(ui.getSponsorSkipCalls(), 1);

  // Default digit shortcuts: 0=subtitles, 1=speed down, 3=speed up
  const sub = ui.pressKey({ key: '0', keyCode: 48 });
  assert.equal(sub.down.prevented, true);
  assert.equal(sub.up.prevented, true);
  assert.equal(ui.getSubtitleCalls(), 1);
  ui.pressKey({ key: '3', keyCode: 51 });
  assert.equal(ui.video.playbackRate, 1.25);
  ui.pressKey({ key: '1', keyCode: 49 });
  assert.equal(ui.video.playbackRate, 1);

  // Unassigned digit (2) must NEVER be swallowed
  const unassigned = ui.pressKey({ key: '2', keyCode: 50 });
  assert.equal(unassigned.down.prevented, false);
  assert.equal(unassigned.up.prevented, false);

  // Toggle on-screen clock restores last active mode without touching position/format/style
  ui.pressKey({ key: '4', keyCode: 52 });
  assert.equal(ui.getConfig('onScreenClockMode'), 'watch');
  assert.equal(ui.getConfig('onScreenClockPosition'), 'top-left');
  assert.equal(ui.getConfig('onScreenClockFormat'), '12h');
  assert.equal(ui.getConfig('onScreenClockStyle'), 'plain');
  assert.equal(ui.getElement('__on_screen_clock_mode').textContent, 'Playback only');
  ui.pressKey({ key: '4', keyCode: 52 });
  assert.equal(ui.getConfig('onScreenClockMode'), 'off');
  assert.equal(ui.getConfig('onScreenClockLastActiveMode'), 'watch');
  assert.equal(ui.getConfig('onScreenClockPosition'), 'top-left');
  assert.equal(ui.getConfig('onScreenClockFormat'), '12h');
  assert.equal(ui.getConfig('onScreenClockStyle'), 'plain');

  // Digits suppressed on Search page and while Green settings overlay is open
  ui.bodyClasses.add('WEB_PAGE_TYPE_SEARCH');
  assert.equal(ui.pressKey({ key: '4', keyCode: 52 }).down.prevented, false);
  assert.equal(ui.getConfig('onScreenClockMode'), 'off');
  ui.bodyClasses.delete('WEB_PAGE_TYPE_SEARCH');

  ui.pressKey({ key: 'Green', keyCode: 404 });
  assert.equal(ui.pressKey({ key: '4', keyCode: 52 }).down.prevented, false);
  assert.equal(ui.getConfig('onScreenClockMode'), 'off');
});

test('all 9 locales define and translate new button mapping and SponsorBlock manual keys', () => {
  const en = loadLocale('en');
  const requiredUiKeys = [
    'buttonRed',
    'buttonYellow',
    'buttonBlue',
    'buttonOpenSettings',
    'buttonReadOnly',
    'gestureShort',
    'gestureDouble',
    'gestureLong',
    'actionUnassigned',
    'actionVisualizer',
    'actionScreenOff',
    'actionPlayPause',
    'actionRefreshPage',
    'actionSeekBackward10',
    'actionSeekForward10',
    'actionSpeedDown',
    'actionSpeedUp',
    'actionToggleSubtitles',
    'actionToggleOledTheme',
    'actionSponsorBlockSkip',
    'actionToggleClock',
    'buttonRestoreDefaults',
    'buttonDefaultsRestored',
    'seekBackward10Toast',
    'seekForward10Toast',
    'oledBlackThemeOn',
    'oledBlackThemeOff',
    'onScreenClockToast'
  ];
  for (const code of LOCALES) {
    const locale = loadLocale(code);
    for (const key of requiredUiKeys) {
      assert.equal(typeof locale.ui[key], 'string', `${code}.ui.${key}`);
      assert.ok(locale.ui[key].trim().length > 0, `${code}.ui.${key} empty`);
    }
    assert.ok(locale.ui.onScreenClockToast.includes('{mode}'), `${code}.ui.onScreenClockToast placeholder`);
    for (const key of ['highlightJump', 'noSegmentToSkip']) {
      assert.equal(typeof locale.sponsorBlock[key], 'string', `${code}.sponsorBlock.${key}`);
      assert.ok(locale.sponsorBlock[key].trim().length > 0, `${code}.sponsorBlock.${key} empty`);
    }
    if (code !== 'en') {
      assert.notEqual(locale.ui.buttonRestoreDefaults, en.ui.buttonRestoreDefaults, `${code} restore defaults`);
      assert.notEqual(locale.ui.actionRefreshPage, en.ui.actionRefreshPage, `${code} refresh page`);
    }
  }
});

test('legacy runtime without h5vcc shows localized Blue labels and avoids raw action ids', () => {
  const ui = createUiHarness({ nativeMode: 'none' });
  assert.equal(ui.getElement('__button_map_blue_short').textContent, 'Visualizer');
  assert.equal(ui.getElement('__button_map_blue_double').textContent, 'Screen Off');
  assert.equal(ui.getElement('__button_map_blue_long').textContent, 'Unassigned');
  assert.equal(ui.getElement('__button_map_red_short').textContent, 'Unassigned');
});

test('inline preview guard blocks speed_down, speed_up, and toggle_subtitles outside playback pages and cleans up isSubtitleShortcut', () => {
  const ui = createUiHarness({ bodyClasses: ['WEB_PAGE_TYPE_BROWSE'] });

  // Home/Browse inline preview <video> must not be touched by default 0/1/3 shortcuts.
  const subBrowse = ui.pressKey({ key: '0', keyCode: 48 });
  assert.equal(subBrowse.down.prevented, false);
  assert.equal(ui.getSubtitleCalls(), 0);

  const slowerBrowse = ui.pressKey({ key: '1', keyCode: 49 });
  assert.equal(slowerBrowse.down.prevented, false);
  assert.equal(ui.video.playbackRate, 1);

  const fasterBrowse = ui.pressKey({ key: '3', keyCode: 51 });
  assert.equal(fasterBrowse.down.prevented, false);
  assert.equal(ui.video.playbackRate, 1);

  // Switching to Watch re-enables all three actions.
  ui.bodyClasses.delete('WEB_PAGE_TYPE_BROWSE');
  ui.bodyClasses.add('WEB_PAGE_TYPE_WATCH');

  assert.equal(ui.pressKey({ key: '0', keyCode: 48 }).down.prevented, true);
  assert.equal(ui.getSubtitleCalls(), 1);
  assert.equal(ui.pressKey({ key: '3', keyCode: 51 }).down.prevented, true);
  assert.equal(ui.video.playbackRate, 1.25);
  assert.equal(ui.pressKey({ key: '1', keyCode: 49 }).down.prevented, true);
  assert.equal(ui.video.playbackRate, 1);

  // Dead isSubtitleShortcut helper is removed and toggleSubtitles guards non-player pages directly.
  const subtitleSource = readFileSync(new URL('../src/subtitle-shortcut.js', import.meta.url), 'utf8');
  assert.equal(subtitleSource.includes('isSubtitleShortcut'), false);
  const subCtx = vm.createContext({
    document: {
      body: { classList: { contains: (cls) => cls === 'WEB_PAGE_TYPE_BROWSE' } },
      querySelector: () => ({})
    },
    window: {},
    setTimeout() { return 1; }
  });
  vm.runInContext(subtitleSource.replace(/export function /g, 'function '), subCtx);
  assert.equal(subCtx.toggleSubtitles(), false);
});

test('button-mapping shortcuts call stopImmediatePropagation to prevent DeArrow 7 and same-target collisions', () => {
  const mappings = buttonMapping.createDefaultButtonMappings();
  mappings['7'] = 'toggle_clock';
  const ui = createUiHarness({ config: { buttonMappings: mappings } });

  const down = ui.dispatchKey('keydown', { key: '7', keyCode: 55 });
  const press = ui.dispatchKey('keypress', { key: '7', keyCode: 55 });
  const up = ui.dispatchKey('keyup', { key: '7', keyCode: 55 });

  assert.equal(down.prevented, true);
  assert.equal(down.stopped, true);
  assert.equal(down.immediateStopped, true);
  assert.equal(press.prevented, true);
  assert.equal(press.immediateStopped, true);
  assert.equal(up.prevented, true);
  assert.equal(up.immediateStopped, true);
  assert.equal(ui.getConfig('onScreenClockMode'), 'always');
});

test('sponsorblock_skip consumes bound digit when nothing is active (no leak to YouTube seek)', () => {
  const mappings = buttonMapping.createDefaultButtonMappings();
  mappings['5'] = 'sponsorblock_skip';

  const uiNone = createUiHarness({
    config: { buttonMappings: mappings },
    sponsorSkipResult: 'none'
  });
  const down = uiNone.dispatchKey('keydown', { key: '5', keyCode: 53 });
  const press = uiNone.dispatchKey('keypress', { key: '5', keyCode: 53 });
  const up = uiNone.dispatchKey('keyup', { key: '5', keyCode: 53 });
  assert.equal(uiNone.getSponsorSkipCalls(), 1);
  assert.equal(down.prevented, true);
  assert.equal(down.immediateStopped, true);
  assert.equal(press.prevented, true);
  assert.equal(press.immediateStopped, true);
  assert.equal(up.prevented, true);
  assert.equal(up.immediateStopped, true);

  // Outside an active video (manualSkipOrHighlight returns false), the key is not swallowed.
  const uiInactive = createUiHarness({
    config: { buttonMappings: mappings },
    sponsorSkipResult: false
  });
  const inactiveDown = uiInactive.dispatchKey('keydown', { key: '5', keyCode: 53 });
  assert.equal(uiInactive.getSponsorSkipCalls(), 1);
  assert.equal(inactiveDown.prevented, false);
  assert.equal(inactiveDown.immediateStopped, false);
});

test('non-native color fallback hides Red/Yellow Double/Long rows and suppresses trailing keypress/keyup', () => {
  const mappings = buttonMapping.createDefaultButtonMappings();
  mappings.red.short = 'toggle_clock';
  mappings.red.double = 'refresh_page';
  mappings.yellow.long = 'toggle_oled_theme';

  for (const nativeMode of ['none', 'blue-only']) {
    const ui = createUiHarness({ nativeMode, config: { buttonMappings: mappings } });

    // Only Short is mounted for Red and Yellow; Double/Long are omitted.
    assert.ok(ui.getElement('__button_map_red_short'));
    assert.equal(ui.getElement('__button_map_red_double'), undefined);
    assert.equal(ui.getElement('__button_map_red_long'), undefined);
    assert.ok(ui.getElement('__button_map_yellow_short'));
    assert.equal(ui.getElement('__button_map_yellow_double'), undefined);
    assert.equal(ui.getElement('__button_map_yellow_long'), undefined);

    // Blue still mounts all 3 gestures.
    assert.ok(ui.getElement('__button_map_blue_short'));
    assert.ok(ui.getElement('__button_map_blue_double'));
    assert.ok(ui.getElement('__button_map_blue_long'));

    // Summaries ignore hidden non-functional Red/Yellow Double/Long bindings.
    assert.equal(ui.getElement('__button_map_red_toggle').textContent, 'Toggle on-screen clock ›');
    assert.equal(ui.getElement('__button_map_yellow_toggle').textContent, 'Unassigned ›');

    // JS fallback suppresses keydown, trailing keypress, and trailing keyup with stopImmediatePropagation.
    const down = ui.dispatchKey('keydown', { keyCode: 403 });
    const press = ui.dispatchKey('keypress', { keyCode: 403 });
    const up = ui.dispatchKey('keyup', { keyCode: 403 });
    assert.equal(ui.getConfig('onScreenClockMode'), 'always');
    assert.equal(down.prevented, true);
    assert.equal(down.stopped, true);
    assert.equal(down.immediateStopped, true);
    assert.equal(press.prevented, true);
    assert.equal(press.stopped, true);
    assert.equal(press.immediateStopped, true);
    assert.equal(up.prevented, true);
    assert.equal(up.stopped, true);
    assert.equal(up.immediateStopped, true);
  }

  // Native color builds still mount all 3 gestures for Red and Yellow.
  const uiNative = createUiHarness({ nativeMode: 'full', config: { buttonMappings: mappings } });
  assert.ok(uiNative.getElement('__button_map_red_short'));
  assert.ok(uiNative.getElement('__button_map_red_double'));
  assert.ok(uiNative.getElement('__button_map_red_long'));
  assert.ok(uiNative.getElement('__button_map_yellow_short'));
  assert.ok(uiNative.getElement('__button_map_yellow_double'));
  assert.ok(uiNative.getElement('__button_map_yellow_long'));
});
