import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {
  OLED_BLACK_THEME_CLASS,
  OLED_BLACK_THEME_CONFIG_KEY,
  OLED_PREVIEW_PLAYING_CLASS,
  OLED_WATCH_PANEL_CLASS,
  OLED_WATCH_BACKDROP_CLASS,
  isOledWatchPanel,
  applyOledBlackTheme,
  installOledBlackTheme
} from '../src/oled-black-theme-controller.mjs';

function createMockDocument() {
  const classes = new Set();
  const bodyClasses = new Set(['WEB_PAGE_TYPE_BROWSE']);
  const listeners = new Map();
  let videos = [];

  return {
    documentElement: {
      classList: {
        add(cls) {
          classes.add(cls);
        },
        remove(cls) {
          classes.delete(cls);
        },
        contains(cls) {
          return classes.has(cls);
        }
      }
    },
    body: {
      classList: {
        add(cls) {
          bodyClasses.add(cls);
        },
        remove(cls) {
          bodyClasses.delete(cls);
        },
        contains(cls) {
          return bodyClasses.has(cls);
        }
      }
    },
    querySelectorAll(selector) {
      return selector === 'video' ? videos : [];
    },
    setVideos(nextVideos) {
      videos = nextVideos;
    },
    addEventListener(type, fn) {
      if (!listeners.has(type)) {
        listeners.set(type, new Set());
      }
      listeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      const set = listeners.get(type);
      if (set) {
        set.delete(fn);
      }
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (!set) return true;
      for (const fn of Array.from(set)) {
        fn(event);
      }
      return true;
    },
    hasClass(cls) {
      return classes.has(cls);
    }
  };
}

function loadConfigModule(initialStorage = {}) {
  const localStorage = { ...initialStorage };
  const doc = createMockDocument();
  const winListeners = new Map();
  const win = {
    localStorage,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) {
        winListeners.set(type, new Set());
      }
      winListeners.get(type).add(fn);
    },
    dispatchEvent(event) {
      const set = winListeners.get(event.type);
      if (!set) return true;
      for (const fn of Array.from(set)) {
        fn(event);
      }
      return true;
    }
  };

  const source = readFileSync(new URL('../src/config.js', import.meta.url), 'utf8')
    .replace(/export function /g, 'function ');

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
    doc,
    win,
    localStorage
  };
}

test('oledBlackTheme defaults to false on fresh and legacy persisted configs', () => {
  const fresh = loadConfigModule();
  assert.equal(fresh.configRead(OLED_BLACK_THEME_CONFIG_KEY), false);

  const legacy = loadConfigModule({
    [fresh.CONFIG_KEY]: JSON.stringify({ enableAdBlock: true })
  });
  assert.equal(legacy.configRead(OLED_BLACK_THEME_CONFIG_KEY), false);
});

test('oledBlackTheme toggle persists across localStorage reloads', () => {
  const session1 = loadConfigModule();
  assert.equal(session1.configRead(OLED_BLACK_THEME_CONFIG_KEY), false);

  session1.configWrite(OLED_BLACK_THEME_CONFIG_KEY, true);
  assert.equal(session1.configRead(OLED_BLACK_THEME_CONFIG_KEY), true);
  const storedOn = JSON.parse(session1.localStorage[session1.CONFIG_KEY]);
  assert.equal(storedOn[OLED_BLACK_THEME_CONFIG_KEY], true);

  const session2 = loadConfigModule(session1.localStorage);
  assert.equal(session2.configRead(OLED_BLACK_THEME_CONFIG_KEY), true);

  session2.configWrite(OLED_BLACK_THEME_CONFIG_KEY, false);
  const session3 = loadConfigModule(session2.localStorage);
  assert.equal(session3.configRead(OLED_BLACK_THEME_CONFIG_KEY), false);
});

test('controller toggles html.ytaf-oled-black live without restart and respects default-off', () => {
  const { configRead, configWrite, doc } = loadConfigModule();

  const controller = installOledBlackTheme({ readConfig: configRead, doc });
  assert.ok(controller);
  assert.equal(doc.hasClass(OLED_BLACK_THEME_CLASS), false);

  // Unrelated config change must not enable the theme.
  configWrite('enableShorts', false);
  assert.equal(doc.hasClass(OLED_BLACK_THEME_CLASS), false);

  // Enabling applies the class immediately via ytaf-config-changed.
  configWrite(OLED_BLACK_THEME_CONFIG_KEY, true);
  assert.equal(doc.hasClass(OLED_BLACK_THEME_CLASS), true);

  // Disabling removes the class immediately.
  configWrite(OLED_BLACK_THEME_CONFIG_KEY, false);
  assert.equal(doc.hasClass(OLED_BLACK_THEME_CLASS), false);

  // Re-enabling and disposing removes both the class and the listener.
  configWrite(OLED_BLACK_THEME_CONFIG_KEY, true);
  assert.equal(doc.hasClass(OLED_BLACK_THEME_CLASS), true);
  controller.dispose();
  assert.equal(doc.hasClass(OLED_BLACK_THEME_CLASS), false);

  configWrite(OLED_BLACK_THEME_CONFIG_KEY, true);
  assert.equal(doc.hasClass(OLED_BLACK_THEME_CLASS), false);
});

test('controller applies html.ytaf-oled-black immediately on boot when persisted true', () => {
  const initial = loadConfigModule();
  initial.configWrite(OLED_BLACK_THEME_CONFIG_KEY, true);

  const reloaded = loadConfigModule(initial.localStorage);
  installOledBlackTheme({ readConfig: reloaded.configRead, doc: reloaded.doc });
  assert.equal(reloaded.doc.hasClass(OLED_BLACK_THEME_CLASS), true);
});

test('applyOledBlackTheme handles missing documentElement safely', () => {
  assert.equal(applyOledBlackTheme(true, {}), false);
  assert.equal(applyOledBlackTheme(false, null), false);
});

test('oled-black-theme.css scopes every selector under html.ytaf-oled-black and stays Cobalt 23 compatible', () => {
  const css = readFileSync(
    new URL('../src/oled-black-theme.css', import.meta.url),
    'utf8'
  );
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleBlocks = withoutComments
    .split('}')
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  assert.ok(ruleBlocks.length >= 6, 'expected multiple themed rule blocks');

  for (const block of ruleBlocks) {
    const [selectorPart, bodyPart] = block.split('{');
    assert.ok(bodyPart && bodyPart.trim().length > 0, 'rule must have declarations');
    const selectors = selectorPart
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);
    assert.ok(selectors.length > 0);
    for (const selector of selectors) {
      assert.ok(
        selector.startsWith(`html.${OLED_BLACK_THEME_CLASS}`),
        `unscoped selector found: ${selector}`
      );
      const isAppUiSelector =
        /^html\.ytaf-oled-black\s+[.#]ytaf-/.test(selector);
      const isNonPlaybackPageSelector =
        /^html\.ytaf-oled-black(?:\.ytaf-oled-preview-playing|:not\(\.ytaf-oled-preview-playing\))?\s+body\.WEB_PAGE_TYPE_(BROWSE|SEARCH|SETTINGS|ACCOUNT_SELECTOR|ACCOUNTS)(?:$|\s)/.test(
          selector
        );
      const isWatchSidesheetSelector =
        selector === 'html.ytaf-oled-black body.WEB_PAGE_TYPE_WATCH ytlr-animated-overlay > div.ytaf-oled-watch-panel' ||
        selector === 'html.ytaf-oled-black body.WEB_PAGE_TYPE_WATCH ytlr-app > ytlr-player-container.ytaf-oled-watch-backdrop';
      assert.ok(
        isAppUiSelector || isNonPlaybackPageSelector || isWatchSidesheetSelector,
        `YouTube selector must be scoped to a non-playback page or an explicit watch sidesheet: ${selector}`
      );
      if (isWatchSidesheetSelector) {
        assert.match(bodyPart.trim(), /^background-color:\s*#000000\s*!important;$/);
      }
    }
  }

  // Must use pure black #000000.
  assert.match(withoutComments, /#000000\b/);

  // Must never use `background:` shorthand (which wipes inline/CSS background-image artwork).
  assert.equal(
    /(?:^|[;\s{])background\s*:/.test(withoutComments),
    false,
    'must use background-color instead of background shorthand'
  );

  // Browse/surface rules must not strip background-image (preserves channel banners).
  for (const block of ruleBlocks) {
    const [selectorPart, bodyPart] = block.split('{');
    if (
      selectorPart.includes('ytlr-surface-page') ||
      selectorPart.includes('ytlr-browse-page')
    ) {
      assert.equal(
        bodyPart.includes('background-image'),
        false,
        'surface/browse rules must not override background-image'
      );
    }
  }

  // Inline preview playback must clear sibling surface backgrounds so Cobalt punch-through stays visible.
  assert.match(
    withoutComments,
    /html\.ytaf-oled-black\.ytaf-oled-preview-playing\s+body\.WEB_PAGE_TYPE_BROWSE\s+ytlr-surface-page[^}]*background-color:\s*transparent\s*!important/s
  );

  // Collapsed sidebar and native long-press context menu/dialog containers must not be overridden.
  for (const untouched of [
    'ytlr-guide-response',
    'ytlr-guide-section-renderer',
    'ytLrGuideResponseMask',
    'ytLrGuideResponseBackground',
    'ytlr-popup-container',
    'ytlr-overlay-panel',
    'ytlr-menu-renderer',
    'ytlr-engagement-panel-',
    'ytlr-modal-dialog',
    'ytlr-dialog-renderer',
    'ytlr-confirm-dialog-renderer'
  ]) {
    assert.equal(
      withoutComments.includes(untouched),
      false,
      `collapsed sidebar or native overlay selector must not be overridden: ${untouched}`
    );
  }

  // Must avoid CSS features unsupported by Cobalt 23.lts.6.
  for (const forbidden of [
    'var(',
    ':is(',
    ':where(',
    ':has(',
    'color-mix(',
    'oklch(',
    'backdrop-filter'
  ]) {
    assert.equal(
      withoutComments.includes(forbidden),
      false,
      `Cobalt 23-incompatible CSS token found: ${forbidden}`
    );
  }

  // Must not target video playback, subtitles, progress bars, or preview tiles.
  for (const excluded of [
    'WEB_PAGE_TYPE_SHORTS',
    'html5-video-player',
    'ytlr-player__player-container-player',
    'caption-window',
    'ytlr-progress-bar',
    'ytlr-multi-markers-player-bar-renderer',
    'ytlr-transport-controls-renderer',
    'ytlr-tile-renderer',
    'ytLrWatchDefaultShadow',
    'ytLrWatchDefault2025Shadow'
  ]) {
    assert.equal(
      withoutComments.includes(excluded),
      false,
      `playback or preview selector must not be themed: ${excluded}`
    );
  }
});

test('OLED additions cover the account picker, subscription lists and watch sidesheets safely', () => {
  const css = readFileSync(
    new URL('../src/oled-black-theme.css', import.meta.url),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  const rules = css.split('}').map((block) => block.trim()).filter(Boolean);
  const declarations = new Map();
  for (const rule of rules) {
    const [selectors, body] = rule.split('{');
    for (const selector of selectors.split(',')) {
      declarations.set(selector.trim(), body.trim());
    }
  }

  const account = 'html.ytaf-oled-black body.WEB_PAGE_TYPE_ACCOUNT_SELECTOR';
  const browse = 'html.ytaf-oled-black:not(.ytaf-oled-preview-playing) body.WEB_PAGE_TYPE_BROWSE';
  const watch = 'html.ytaf-oled-black body.WEB_PAGE_TYPE_WATCH ytlr-animated-overlay > div.ytaf-oled-watch-panel';
  const backdrop = 'html.ytaf-oled-black body.WEB_PAGE_TYPE_WATCH ytlr-app > ytlr-player-container.ytaf-oled-watch-backdrop';
  const accounts = 'html.ytaf-oled-black body.WEB_PAGE_TYPE_ACCOUNTS';
  assert.doesNotMatch(css, /\.(?:QnUWQc|TYE3Ed)\b/, 'avoid obfuscated subscription selectors');
  for (const selector of [
    accounts,
    accounts + ' #container',
    accounts + ' #app-background',
    account + ' #app-background',
    account + ' .ytLrAccountSelectorHost',
    account + ' .ytLrAccountPicker',
    browse + ' .ytLrTvBrowseRendererHost',
    browse + ' .ytLrTvSurfaceContentRendererContentHasOffsetInlineSearchBar',
    browse + ' ytlr-surface-page [class="ytVirtualListContainer"]',
    browse + ' ytlr-tv-browse-renderer [class="ytVirtualListContainer"]',
    browse + ' ytlr-tv-browse-renderer ytlr-tv-secondary-nav-renderer > div > div',
    watch,
    backdrop
  ]) {
    assert.match(declarations.get(selector) || '', /^background-color:\s*#000000\s*!important;$/, selector);
  }

  for (const selector of declarations.keys()) {
    if (selector.includes('ytlr-tv-secondary-nav-renderer') || selector.includes('ytVirtualListContainer') || selector.includes('ytLrTvBrowseRendererHost') ||
        selector.includes('ytLrTvSurfaceContentRendererContentHasOffsetInlineSearchBar')) {
      assert.ok(selector.startsWith(browse + ' '), selector);
    }
    if (selector.includes('WEB_PAGE_TYPE_WATCH')) {
      assert.ok(selector === watch || selector === backdrop, selector);
    }
  }
});

test('OLED theme styles .ytaf-info-row and .ytaf-range-wrapper consistently with Green menu rows', () => {
  const css = readFileSync(
    new URL('../src/oled-black-theme.css', import.meta.url),
    'utf8'
  ).replace(/\/\*[\s\S]*?\*\//g, '');
  const declarations = new Map();
  for (const rule of css.split('}').map((block) => block.trim()).filter(Boolean)) {
    const [selectors, body] = rule.split('{');
    for (const selector of selectors.split(',')) {
      declarations.set(selector.trim(), body.trim());
    }
  }

  const baseSelectors = [
    'html.ytaf-oled-black .ytaf-ui-container .toggler-wrapper',
    'html.ytaf-oled-black .ytaf-ui-container .choice-wrapper',
    'html.ytaf-oled-black .ytaf-ui-container .ytaf-info-row',
    'html.ytaf-oled-black .ytaf-ui-container .ytaf-range-wrapper'
  ];
  for (const selector of baseSelectors) {
    assert.match(declarations.get(selector) || '', /^background-color:\s*#000000\s*!important;$/, selector);
  }

  const focusSelectors = [
    'html.ytaf-oled-black .ytaf-ui-container .toggler-wrapper.ytaf-focused',
    'html.ytaf-oled-black .ytaf-ui-container .choice-wrapper.ytaf-focused',
    'html.ytaf-oled-black .ytaf-ui-container .ytaf-info-row:focus',
    'html.ytaf-oled-black .ytaf-ui-container .ytaf-range-wrapper.ytaf-focused'
  ];
  for (const selector of focusSelectors) {
    const body = declarations.get(selector) || '';
    assert.match(body, /background-color:\s*rgba\(68,\s*204,\s*102,\s*0\.16\)\s*!important;/, selector);
    assert.match(body, /border-color:\s*rgba\(68,\s*204,\s*102,\s*0\.9\)\s*!important;/, selector);
  }

  const editingBody =
    declarations.get('html.ytaf-oled-black .ytaf-ui-container .ytaf-range-wrapper.ytaf-range-editing') || '';
  assert.match(editingBody, /background-color:\s*rgba\(68,\s*204,\s*102,\s*0\.28\)\s*!important;/);
  assert.match(editingBody, /border-color:\s*#a4ffbf\s*!important;/);
});

test('controller toggles ytaf-oled-preview-playing only while a preview video plays on non-playback pages', () => {
  const { configRead, configWrite, doc } = loadConfigModule();
  configWrite(OLED_BLACK_THEME_CONFIG_KEY, true);
  installOledBlackTheme({ readConfig: configRead, doc });

  assert.equal(doc.hasClass(OLED_PREVIEW_PLAYING_CLASS), false);

  const previewVideo = {
    paused: false,
    ended: false,
    error: null,
    getBoundingClientRect: () => ({ width: 320, height: 180 })
  };
  doc.setVideos([previewVideo]);
  doc.dispatchEvent({ type: 'playing' });
  assert.equal(doc.hasClass(OLED_PREVIEW_PLAYING_CLASS), true);

  previewVideo.paused = true;
  doc.dispatchEvent({ type: 'pause' });
  assert.equal(doc.hasClass(OLED_PREVIEW_PLAYING_CLASS), false);

  // Never activates on Watch or Shorts pages.
  previewVideo.paused = false;
  doc.body.classList.remove('WEB_PAGE_TYPE_BROWSE');
  doc.body.classList.add('WEB_PAGE_TYPE_WATCH');
  doc.dispatchEvent({ type: 'playing' });
  assert.equal(doc.hasClass(OLED_PREVIEW_PLAYING_CLASS), false);

  // Turning OLED theme off clears preview class too.
  doc.body.classList.remove('WEB_PAGE_TYPE_WATCH');
  doc.body.classList.add('WEB_PAGE_TYPE_BROWSE');
  doc.dispatchEvent({ type: 'playing' });
  assert.equal(doc.hasClass(OLED_PREVIEW_PLAYING_CLASS), true);
  configWrite(OLED_BLACK_THEME_CONFIG_KEY, false);
  assert.equal(doc.hasClass(OLED_PREVIEW_PLAYING_CLASS), false);
});

test('UI menu, entrypoint, and all language files wire oledBlackTheme setting', () => {
  const uiSource = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  const enSource = readFileSync(
    new URL('../src/languages/en.js', import.meta.url),
    'utf8'
  );
  const mainSource = readFileSync(
    new URL('../src/adblock-main.js', import.meta.url),
    'utf8'
  );

  assert.match(uiSource, /'__oled_black_theme'/);
  assert.match(uiSource, /configRead\('oledBlackTheme'\)/);
  assert.match(uiSource, /callbackConfig\('oledBlackTheme'\)/);
  assert.match(enSource, /oledBlackTheme:\s*'Pure black OLED menus'/);
  assert.match(mainSource, /userScriptStartOledBlackTheme\(\)/);

  for (const locale of ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl', 'pt']) {
    const localeSource = readFileSync(
      new URL(`../src/languages/${locale}.js`, import.meta.url),
      'utf8'
    );
    assert.match(
      localeSource,
      /oledBlackTheme:\s*'[^']+'/,
      `missing oledBlackTheme translation for locale: ${locale}`
    );
  }
});

test('watch panel detector accepts only visible dark right-hand overlay content', () => {
  const view = {
    innerWidth: 1920, innerHeight: 1080,
    getComputedStyle: (panel) => panel.style
  };
  const rect = { left: 1218, right: 1902, top: 0, bottom: 1080, width: 684, height: 1080 };
  const panel = {
    style: { backgroundColor: 'rgb(15, 15, 15)', opacity: '1' },
    getBoundingClientRect: () => rect,
    classList: { contains: () => false },
    querySelector: () => null
  };
  assert.equal(isOledWatchPanel(panel, view), true);
  assert.equal(isOledWatchPanel({ ...panel, getBoundingClientRect: () => ({
    ...rect, left: 0, right: 1920, width: 1920
  }) }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, getBoundingClientRect: () => ({
    ...rect, left: 0, right: 684
  }) }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, querySelector: () => ({}) }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, style: { ...panel.style, opacity: '0' } }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, style: { ...panel.style, backgroundColor: 'rgb(26, 26, 26)' } }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, style: { ...panel.style, backgroundColor: 'rgb(0, 0, 0)' },
    classList: { contains: (cls) => cls === OLED_WATCH_PANEL_CLASS } }, view), true);
});

test('watch tracking marks the panel, removes it on navigation and disconnects on disable', () => {
  const { configRead, configWrite, doc } = loadConfigModule();
  const panelClasses = new Set();
  const panel = {
    classList: {
      contains: (cls) => panelClasses.has(cls),
      add: (cls) => panelClasses.add(cls),
      remove: (cls) => panelClasses.delete(cls)
    },
    getBoundingClientRect: () => ({
      left: 1218, right: 1902, top: 0, bottom: 1080, width: 684, height: 1080
    }),
    querySelector: () => null
  };
  const backdropClasses = new Set();
  const backdrop = {
    localName: 'ytlr-player-container',
    classList: {
      add: (cls) => backdropClasses.add(cls),
      remove: (cls) => backdropClasses.delete(cls)
    }
  };
  let backdropColor = 'rgb(15, 15, 15)';
  let panelOpen = true;
  let callback;
  let disconnected = false;
  const frames = new Map();
  let nextFrame = 0;
  doc.defaultView = {
    innerWidth: 1920, innerHeight: 1080,
    getComputedStyle: (node) => ({
      backgroundColor: node === backdrop
        ? (backdropClasses.has(OLED_WATCH_BACKDROP_CLASS) ? 'rgb(0, 0, 0)' : backdropColor)
        : (panelClasses.has(OLED_WATCH_PANEL_CLASS) ? 'rgb(0, 0, 0)' : 'rgb(15, 15, 15)'),
      opacity: '1'
    }),
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(fn) { frames.set(++nextFrame, fn); return nextFrame; },
    cancelAnimationFrame(id) { frames.delete(id); },
    MutationObserver: class {
      constructor(fn) { callback = fn; }
      observe() {}
      disconnect() { disconnected = true; }
    }
  };
  doc.querySelectorAll = (selector) => {
    if (selector === 'ytlr-animated-overlay > div') return panelOpen ? [panel] : [];
    if (selector === 'ytlr-app > ytlr-player-container') return [backdrop];
    return [];
  };
  function flush() {
    for (const [id, fn] of frames) {
      frames.delete(id);
      fn();
    }
  }
  const controller = installOledBlackTheme({ readConfig: configRead, doc });
  assert.equal(callback, undefined);
  configWrite(OLED_BLACK_THEME_CONFIG_KEY, true);
  assert.equal(panelClasses.size, 0);
  assert.equal(backdropClasses.size, 0);
  doc.body.classList.remove('WEB_PAGE_TYPE_BROWSE');
  doc.body.classList.add('WEB_PAGE_TYPE_WATCH');
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(panelClasses.has(OLED_WATCH_PANEL_CLASS), true);
  assert.equal(backdropClasses.has(OLED_WATCH_BACKDROP_CLASS), true);
  // Closing the sidesheet restores fullscreen even on the same watch page.
  panelOpen = false;
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(panelClasses.size, 0);
  assert.equal(backdropClasses.size, 0);
  // Opening the sidesheet with a transparent player must not paint it.
  panelOpen = true;
  backdropColor = 'rgba(0, 0, 0, 0)';
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(panelClasses.has(OLED_WATCH_PANEL_CLASS), true);
  assert.equal(backdropClasses.size, 0);
  // When the native opaque gray backdrop appears, it can be themed.
  backdropColor = 'rgb(15, 15, 15)';
  callback([{ target: backdrop, type: 'attributes' }]);
  flush();
  assert.equal(backdropClasses.has(OLED_WATCH_BACKDROP_CLASS), true);
  doc.body.classList.remove('WEB_PAGE_TYPE_WATCH');
  doc.body.classList.add('WEB_PAGE_TYPE_SHORTS');
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(panelClasses.size, 0);
  assert.equal(backdropClasses.size, 0);
  doc.body.classList.remove('WEB_PAGE_TYPE_SHORTS');
  doc.body.classList.add('WEB_PAGE_TYPE_WATCH');
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(panelClasses.has(OLED_WATCH_PANEL_CLASS), true);
  assert.equal(backdropClasses.has(OLED_WATCH_BACKDROP_CLASS), true);
  configWrite(OLED_BLACK_THEME_CONFIG_KEY, false);
  assert.equal(panelClasses.size, 0);
  assert.equal(backdropClasses.size, 0);
  assert.equal(disconnected, true);
  controller.dispose();
});
