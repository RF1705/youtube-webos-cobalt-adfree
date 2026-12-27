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
  OLED_WATCH_PLAYER_MASK_CLASS,
  OLED_WATCH_OVERFLOW_FADE_CLASS,
  OLED_WATCH_OVERFLOW_FADE_GRADIENT,
  isOledWatchPanel,
  isVisibleOledWatchPanel,
  isOledWatchPlayerMask,
  isOledWatchOverflowFade,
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
      const isWatchSurfaceSelector =
        selector === 'html.ytaf-oled-black body.WEB_PAGE_TYPE_WATCH ytlr-animated-overlay > div.ytaf-oled-watch-panel' ||
        selector === 'html.ytaf-oled-black body.WEB_PAGE_TYPE_WATCH ytlr-app > ytlr-player-container.ytaf-oled-watch-backdrop';
      const isWatchPlayerMaskSelector =
        selector === 'html.ytaf-oled-black body.WEB_PAGE_TYPE_WATCH ytlr-player > div.ytaf-oled-watch-player-mask' ||
        selector === 'html.ytaf-oled-black body.WEB_PAGE_TYPE_WATCH ytlr-squeezeback-player-overlay > div.ytaf-oled-watch-player-mask';
      assert.ok(
        isAppUiSelector ||
          isNonPlaybackPageSelector ||
          isWatchSurfaceSelector ||
          isWatchPlayerMaskSelector,
        `YouTube selector must be scoped to a non-playback page or an explicit watch sidesheet: ${selector}`
      );
      if (isWatchSurfaceSelector) {
        assert.match(bodyPart.trim(), /^background-color:\s*#000000\s*!important;$/);
      }
      if (isWatchPlayerMaskSelector) {
        assert.match(bodyPart.trim(), /^box-shadow:\s*0\s+0\s+0\s+1\.4rem\s+#000000\s*!important;$/);
        assert.equal(bodyPart.includes('background-color'), false, 'player mask must never set background-color');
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
  const playerMask = 'html.ytaf-oled-black body.WEB_PAGE_TYPE_WATCH ytlr-player > div.ytaf-oled-watch-player-mask';
  const squeezebackMask =
    'html.ytaf-oled-black body.WEB_PAGE_TYPE_WATCH ytlr-squeezeback-player-overlay > div.ytaf-oled-watch-player-mask';
  const accounts = 'html.ytaf-oled-black body.WEB_PAGE_TYPE_ACCOUNTS';
  assert.doesNotMatch(css, /\.(?:QnUWQc|TYE3Ed)\b/, 'avoid obfuscated subscription selectors');
  assert.equal(css.includes('overflow-fade'), false, 'overflow-fade is applied inline, not via dead stylesheet CSS');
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

  for (const selector of [playerMask, squeezebackMask]) {
    assert.match(
      declarations.get(selector) || '',
      /^box-shadow:\s*0\s+0\s+0\s+1\.4rem\s+#000000\s*!important;$/,
      selector
    );
  }

  const allowedWatchSelectors = new Set([watch, backdrop, playerMask, squeezebackMask]);
  for (const selector of declarations.keys()) {
    if (selector.includes('ytlr-tv-secondary-nav-renderer') || selector.includes('ytVirtualListContainer') || selector.includes('ytLrTvBrowseRendererHost') ||
        selector.includes('ytLrTvSurfaceContentRendererContentHasOffsetInlineSearchBar')) {
      assert.ok(selector.startsWith(browse + ' '), selector);
    }
    if (selector.includes('WEB_PAGE_TYPE_WATCH')) {
      assert.ok(allowedWatchSelectors.has(selector), selector);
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

test('watch panel detector accepts resting and incoming dark right-hand overlay panes and separates visibility', () => {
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
  assert.equal(isVisibleOledWatchPanel(panel, view), true);

  // Incoming right-hand sliding submenu starting off-screen right (rect.right > width * 1.02).
  const slidingRect = { left: 1920, right: 2604, top: 0, bottom: 1080, width: 684, height: 1080 };
  assert.equal(isOledWatchPanel({ ...panel, getBoundingClientRect: () => slidingRect }, view), true);
  assert.equal(isVisibleOledWatchPanel({ ...panel, getBoundingClientRect: () => slidingRect }, view), true);

  // Frame-0 opacity: 0 panel may be painted black immediately, but does not activate backdrop yet.
  const frame0Panel = {
    ...panel,
    style: { ...panel.style, opacity: '0' },
    getBoundingClientRect: () => slidingRect
  };
  assert.equal(isOledWatchPanel(frame0Panel, view), true);
  assert.equal(isVisibleOledWatchPanel(frame0Panel, view), false);

  // Reject display:none, visibility:hidden/collapse, fullscreen, left-hand, far off-screen, video, and non-dark-gray.
  assert.equal(isOledWatchPanel({ ...panel, style: { ...panel.style, display: 'none' } }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, style: { ...panel.style, visibility: 'hidden' } }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, style: { ...panel.style, visibility: 'collapse' } }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, getBoundingClientRect: () => ({
    ...rect, left: 0, right: 1920, width: 1920
  }) }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, getBoundingClientRect: () => ({
    ...rect, left: 0, right: 684
  }) }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, getBoundingClientRect: () => ({
    ...rect, left: 2100, right: 2784
  }) }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, querySelector: () => ({}) }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, style: { ...panel.style, backgroundColor: 'rgb(26, 26, 26)' } }, view), false);
  assert.equal(isOledWatchPanel({ ...panel, style: { ...panel.style, backgroundColor: 'rgb(0, 0, 0)' },
    classList: { contains: (cls) => cls === OLED_WATCH_PANEL_CLASS } }, view), true);
});

test('player mask detector accepts only dark-gray box-shadow masks and ignores focus-ring', () => {
  const view = {
    getComputedStyle: (node) => node.style
  };
  const makeNode = (boxShadow, idomkey = '', marked = false) => ({
    style: { boxShadow },
    getAttribute: (name) => (name === 'idomkey' ? idomkey : null),
    classList: { contains: (cls) => marked && cls === OLED_WATCH_PLAYER_MASK_CLASS }
  });

  assert.equal(isOledWatchPlayerMask(makeNode('rgb(15, 15, 15) 0px 0px 0px 24.9744px'), view, false), true);
  assert.equal(isOledWatchPlayerMask(makeNode('0px 0px 0px 24.9744px rgb(15, 15, 15)'), view, false), true);
  assert.equal(isOledWatchPlayerMask(makeNode('rgb(0, 0, 0) 0px 0px 0px 26.88px', '', true), view, true), true);
  assert.equal(isOledWatchPlayerMask(makeNode('rgb(0, 0, 0) 0px 0px 0px 26.88px', '', false), view, false), false);
  assert.equal(isOledWatchPlayerMask(makeNode('none'), view, false), false);
  assert.equal(isOledWatchPlayerMask(makeNode('rgb(241, 241, 241) 0px 0px 0px 9px'), view, false), false);
  assert.equal(
    isOledWatchPlayerMask(makeNode('rgb(15, 15, 15) 0px 0px 0px 24.9744px', 'focus-ring'), view, false),
    false
  );
});

test('watch tracking marks panels, sliding frame-0 submenus, backdrop and player masks safely', () => {
  const { configRead, configWrite, doc } = loadConfigModule();
  const makeClassSet = () => {
    const set = new Set();
    return {
      set,
      classList: {
        contains: (cls) => set.has(cls),
        add: (cls) => set.add(cls),
        remove: (cls) => set.delete(cls)
      }
    };
  };

  let panelRect = { left: 1920, right: 2604, top: 0, bottom: 1080, width: 684, height: 1080 };
  let panelOpacity = '0';
  const panelState = makeClassSet();
  const panel = {
    classList: panelState.classList,
    getBoundingClientRect: () => panelRect,
    querySelector: () => null
  };

  const backdropState = makeClassSet();
  const backdrop = {
    localName: 'ytlr-player-container',
    classList: backdropState.classList
  };

  const playerMaskState = makeClassSet();
  const playerMask = {
    localName: 'div',
    classList: playerMaskState.classList,
    getAttribute: () => null,
    closest: (sel) => (sel.includes('ytlr-player') ? playerMask : null)
  };

  const squeezebackMaskState = makeClassSet();
  const squeezebackMask = {
    localName: 'div',
    classList: squeezebackMaskState.classList,
    getAttribute: () => null,
    closest: (sel) => (sel.includes('ytlr-squeezeback-player-overlay') ? squeezebackMask : null)
  };

  const focusRingState = makeClassSet();
  const focusRing = {
    localName: 'div',
    classList: focusRingState.classList,
    getAttribute: (name) => (name === 'idomkey' ? 'focus-ring' : null)
  };

  const plainOverlayState = makeClassSet();
  const plainOverlay = {
    localName: 'div',
    classList: plainOverlayState.classList,
    getAttribute: () => null
  };

  let backdropColor = 'rgb(15, 15, 15)';
  let maskShadow = '0px 0px 0px 24.9744px rgb(15, 15, 15)';
  let panelOpen = true;
  let callback;
  let disconnected = false;
  const frames = new Map();
  let nextFrame = 0;
  doc.defaultView = {
    innerWidth: 1920, innerHeight: 1080,
    getComputedStyle: (node) => {
      if (node === backdrop) {
        return {
          backgroundColor: backdropState.set.has(OLED_WATCH_BACKDROP_CLASS) ? 'rgb(0, 0, 0)' : backdropColor,
          opacity: '1'
        };
      }
      if (node === playerMask) {
        return {
          boxShadow: playerMaskState.set.has(OLED_WATCH_PLAYER_MASK_CLASS)
            ? '0px 0px 0px 26.88px rgb(0, 0, 0)'
            : maskShadow
        };
      }
      if (node === squeezebackMask) {
        return {
          boxShadow: squeezebackMaskState.set.has(OLED_WATCH_PLAYER_MASK_CLASS)
            ? '0px 0px 0px 26.88px rgb(0, 0, 0)'
            : maskShadow
        };
      }
      if (node === focusRing) {
        return { boxShadow: '0px 0px 0px 24.9744px rgb(15, 15, 15)' };
      }
      if (node === plainOverlay) {
        return { boxShadow: 'none' };
      }
      return {
        backgroundColor: panelState.set.has(OLED_WATCH_PANEL_CLASS) ? 'rgb(0, 0, 0)' : 'rgb(15, 15, 15)',
        opacity: panelOpacity
      };
    },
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
    if (selector === 'ytlr-player > div, ytlr-squeezeback-player-overlay > div') {
      return [playerMask, squeezebackMask, focusRing, plainOverlay];
    }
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
  assert.equal(panelState.set.size, 0);
  assert.equal(backdropState.set.size, 0);
  assert.equal(playerMaskState.set.size, 0);
  assert.equal(squeezebackMaskState.set.size, 0);

  // Frame-0 sliding submenu (off-screen right, opacity 0): painted immediately,
  // but backdrop and player masks stay inactive until opacity > 0.
  doc.body.classList.remove('WEB_PAGE_TYPE_BROWSE');
  doc.body.classList.add('WEB_PAGE_TYPE_WATCH');
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(panelState.set.has(OLED_WATCH_PANEL_CLASS), true);
  assert.equal(backdropState.set.size, 0);
  assert.equal(playerMaskState.set.size, 0);
  assert.equal(squeezebackMaskState.set.size, 0);

  // Once opacity > 0 (still sliding in from right), backdrop and both dark-gray masks activate,
  // while focus-ring and plain overlay remain untouched.
  panelOpacity = '1';
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(panelState.set.has(OLED_WATCH_PANEL_CLASS), true);
  assert.equal(backdropState.set.has(OLED_WATCH_BACKDROP_CLASS), true);
  assert.equal(playerMaskState.set.has(OLED_WATCH_PLAYER_MASK_CLASS), true);
  assert.equal(squeezebackMaskState.set.has(OLED_WATCH_PLAYER_MASK_CLASS), true);
  assert.equal(focusRingState.set.size, 0);
  assert.equal(plainOverlayState.set.size, 0);

  // Panel settles at resting coordinates and keeps all classes across re-scans.
  panelRect = { left: 1218, right: 1902, top: 0, bottom: 1080, width: 684, height: 1080 };
  callback([{ target: squeezebackMask, type: 'attributes' }]);
  flush();
  assert.equal(panelState.set.has(OLED_WATCH_PANEL_CLASS), true);
  assert.equal(backdropState.set.has(OLED_WATCH_BACKDROP_CLASS), true);
  assert.equal(playerMaskState.set.has(OLED_WATCH_PLAYER_MASK_CLASS), true);
  assert.equal(squeezebackMaskState.set.has(OLED_WATCH_PLAYER_MASK_CLASS), true);

  // Closing the sidesheet restores fullscreen and cleans up backdrop + player masks.
  panelOpen = false;
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(panelState.set.size, 0);
  assert.equal(backdropState.set.size, 0);
  assert.equal(playerMaskState.set.size, 0);
  assert.equal(squeezebackMaskState.set.size, 0);

  // Opening the sidesheet with a transparent player must not paint backdrop,
  // and removing dark-gray mask box-shadow removes mask tags.
  panelOpen = true;
  backdropColor = 'rgba(0, 0, 0, 0)';
  maskShadow = 'none';
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(panelState.set.has(OLED_WATCH_PANEL_CLASS), true);
  assert.equal(backdropState.set.size, 0);
  assert.equal(playerMaskState.set.size, 0);
  assert.equal(squeezebackMaskState.set.size, 0);

  // When the native opaque gray backdrop and squeezeback masks appear, they are themed.
  backdropColor = 'rgb(15, 15, 15)';
  maskShadow = '0px 0px 0px 24.9744px rgb(15, 15, 15)';
  callback([{ target: backdrop, type: 'attributes' }]);
  flush();
  assert.equal(backdropState.set.has(OLED_WATCH_BACKDROP_CLASS), true);
  assert.equal(playerMaskState.set.has(OLED_WATCH_PLAYER_MASK_CLASS), true);
  assert.equal(squeezebackMaskState.set.has(OLED_WATCH_PLAYER_MASK_CLASS), true);

  // Navigating to Shorts clears all Watch classes.
  doc.body.classList.remove('WEB_PAGE_TYPE_WATCH');
  doc.body.classList.add('WEB_PAGE_TYPE_SHORTS');
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(panelState.set.size, 0);
  assert.equal(backdropState.set.size, 0);
  assert.equal(playerMaskState.set.size, 0);
  assert.equal(squeezebackMaskState.set.size, 0);

  // Returning to Watch re-applies classes, and turning OLED off clears everything and disconnects.
  doc.body.classList.remove('WEB_PAGE_TYPE_SHORTS');
  doc.body.classList.add('WEB_PAGE_TYPE_WATCH');
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(panelState.set.has(OLED_WATCH_PANEL_CLASS), true);
  assert.equal(backdropState.set.has(OLED_WATCH_BACKDROP_CLASS), true);
  assert.equal(playerMaskState.set.has(OLED_WATCH_PLAYER_MASK_CLASS), true);
  assert.equal(squeezebackMaskState.set.has(OLED_WATCH_PLAYER_MASK_CLASS), true);

  configWrite(OLED_BLACK_THEME_CONFIG_KEY, false);
  assert.equal(panelState.set.size, 0);
  assert.equal(backdropState.set.size, 0);
  assert.equal(playerMaskState.set.size, 0);
  assert.equal(squeezebackMaskState.set.size, 0);
  assert.equal(disconnected, true);
  controller.dispose();
});

test('overflow-fade detector matches Cobalt unwrapped and standard 15,15,15 gradients and ignores non-gray fades', () => {
  const view = {
    getComputedStyle: (node) => node.computed
  };
  const makeFade = (backgroundImage, marked = false) => ({
    computed: { backgroundImage },
    classList: { contains: (cls) => marked && cls === OLED_WATCH_OVERFLOW_FADE_CLASS }
  });

  // Cobalt 25 unwrapped computed serialization
  assert.equal(
    isOledWatchOverflowFade(
      makeFade('3.141593rad, rgba(15, 15, 15, 0) 10.18%, rgba(15, 15, 15, 0.8) 36.79%, rgb(15, 15, 15) 74.7%)'),
      view,
      false
    ),
    true
  );
  // Standard CSS serialization
  assert.equal(
    isOledWatchOverflowFade(
      makeFade('linear-gradient(180deg, rgba(15, 15, 15, 0) 10.18%, rgb(15, 15, 15) 74.7%)'),
      view,
      false
    ),
    true
  );
  // Already-marked node showing our pure-black Cobalt serialization stays tracked
  assert.equal(
    isOledWatchOverflowFade(
      makeFade('3.141593rad, rgba(0, 0, 0, 0) 10.18%, rgba(0, 0, 0, 0.8) 36.79%, rgb(0, 0, 0) 74.7%', true),
      view,
      true
    ),
    true
  );
  // Unmarked black gradient or non-gray gradient or none must be ignored
  assert.equal(
    isOledWatchOverflowFade(
      makeFade('3.141593rad, rgba(0, 0, 0, 0) 10.18%, rgb(0, 0, 0) 74.7%', false),
      view,
      false
    ),
    false
  );
  assert.equal(
    isOledWatchOverflowFade(
      makeFade('linear-gradient(180deg, rgba(33, 33, 33, 0), rgb(33, 33, 33))'),
      view,
      false
    ),
    false
  );
  assert.equal(isOledWatchOverflowFade(makeFade('none'), view, false), false);
});

test('watch tracking applies inline overflow-fade gradient without loops, handles lazy insertion, and restores cleanly', () => {
  const { configRead, configWrite, doc } = loadConfigModule();
  const makeClassSet = () => {
    const set = new Set();
    return {
      set,
      classList: {
        contains: (cls) => set.has(cls),
        add: (cls) => set.add(cls),
        remove: (cls) => set.delete(cls)
      }
    };
  };

  const makeFadeNode = (defaultComputedBg) => {
    const cls = makeClassSet();
    let inlineBg = '';
    let inlinePriority = '';
    let setCalls = 0;
    let removeCalls = 0;
    return {
      localName: 'div',
      classSet: cls.set,
      classList: cls.classList,
      closest: (sel) => (sel === 'ytlr-animated-overlay' ? panel : null),
      style: {
        setProperty(name, value, priority) {
          if (name === 'background-image') {
            setCalls += 1;
            inlineBg = value;
            inlinePriority = priority || '';
          }
        },
        removeProperty(name) {
          if (name === 'background-image') {
            removeCalls += 1;
            inlineBg = '';
            inlinePriority = '';
          }
        },
        getPropertyValue(name) {
          return name === 'background-image' ? inlineBg : '';
        },
        getPropertyPriority(name) {
          return name === 'background-image' ? inlinePriority : '';
        }
      },
      get computedBackgroundImage() {
        if (inlineBg) {
          return '3.141593rad, rgba(0, 0, 0, 0) 10.18%, rgba(0, 0, 0, 0.8) 36.79%, rgb(0, 0, 0) 74.7%';
        }
        return defaultComputedBg;
      },
      get setCalls() { return setCalls; },
      get removeCalls() { return removeCalls; }
    };
  };

  const cobaltGrayFade =
    '3.141593rad, rgba(15, 15, 15, 0) 10.18%, rgba(15, 15, 15, 0.8) 36.79%, rgb(15, 15, 15) 74.7%';
  const initialFade = makeFadeNode(cobaltGrayFade);
  const nonGrayFade = makeFadeNode('linear-gradient(180deg, rgba(40, 40, 40, 0), rgb(40, 40, 40))');
  const lazyAnswerFade = makeFadeNode(cobaltGrayFade);

  let activeFades = [initialFade, nonGrayFade];
  let panelOpen = true;
  const panelState = makeClassSet();
  const panel = {
    localName: 'div',
    classList: panelState.classList,
    closest: (sel) => (sel === 'ytlr-animated-overlay' ? panel : null),
    getBoundingClientRect: () => ({
      left: 1218, right: 1902, top: 0, bottom: 1080, width: 684, height: 1080
    }),
    querySelector: () => null,
    querySelectorAll: (selector) =>
      selector === 'ytlr-item-section-renderer > div[idomkey="overflow-fade"]' ? activeFades : []
  };

  let callback;
  const frames = new Map();
  let nextFrame = 0;
  let scheduledCount = 0;
  doc.defaultView = {
    innerWidth: 1920,
    innerHeight: 1080,
    getComputedStyle: (node) => {
      if (node === panel) {
        return {
          backgroundColor: panelState.set.has(OLED_WATCH_PANEL_CLASS) ? 'rgb(0, 0, 0)' : 'rgb(15, 15, 15)',
          opacity: '1'
        };
      }
      return { backgroundImage: node.computedBackgroundImage };
    },
    addEventListener() {},
    removeEventListener() {},
    requestAnimationFrame(fn) {
      scheduledCount += 1;
      frames.set(++nextFrame, fn);
      return nextFrame;
    },
    cancelAnimationFrame(id) { frames.delete(id); },
    MutationObserver: class {
      constructor(fn) { callback = fn; }
      observe() {}
      disconnect() {}
    }
  };
  doc.querySelectorAll = (selector) => {
    if (selector === 'ytlr-animated-overlay > div') return panelOpen ? [panel] : [];
    return [];
  };
  function flush() {
    for (const [id, fn] of frames) {
      frames.delete(id);
      fn();
    }
  }

  const controller = installOledBlackTheme({ readConfig: configRead, doc });
  configWrite(OLED_BLACK_THEME_CONFIG_KEY, true);
  doc.body.classList.remove('WEB_PAGE_TYPE_BROWSE');
  doc.body.classList.add('WEB_PAGE_TYPE_WATCH');
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();

  // Applies exact inline !important black gradient to 15,15,15 fade and ignores non-gray fade.
  assert.equal(initialFade.style.getPropertyValue('background-image'), OLED_WATCH_OVERFLOW_FADE_GRADIENT);
  assert.equal(initialFade.style.getPropertyPriority('background-image'), 'important');
  assert.equal(initialFade.classSet.has(OLED_WATCH_OVERFLOW_FADE_CLASS), true);
  assert.equal(initialFade.setCalls, 1);
  assert.equal(nonGrayFade.style.getPropertyValue('background-image'), '');
  assert.equal(nonGrayFade.classSet.has(OLED_WATCH_OVERFLOW_FADE_CLASS), false);
  assert.equal(nonGrayFade.setCalls, 0);

  // Self-triggered attribute mutations on the already-applied fade must not schedule a feedback loop.
  const beforeSelfMutation = scheduledCount;
  callback([{ target: initialFade, type: 'attributes' }]);
  assert.equal(scheduledCount, beforeSelfMutation);
  assert.equal(initialFade.setCalls, 1);

  // Lazily inserted overflow-fade node inside the open panel (e.g., AI answer view) is handled cleanly,
  // while the replaced previous fade is restored and the already-applied node is not re-written.
  activeFades = [initialFade, lazyAnswerFade];
  callback([{ target: panel, type: 'childList', addedNodes: [lazyAnswerFade], removedNodes: [] }]);
  flush();
  assert.equal(initialFade.setCalls, 1);
  assert.equal(lazyAnswerFade.style.getPropertyValue('background-image'), OLED_WATCH_OVERFLOW_FADE_GRADIENT);
  assert.equal(lazyAnswerFade.style.getPropertyPriority('background-image'), 'important');
  assert.equal(lazyAnswerFade.classSet.has(OLED_WATCH_OVERFLOW_FADE_CLASS), true);
  assert.equal(lazyAnswerFade.setCalls, 1);

  // Closing the watch panel restores inline background-image and removes marker class.
  panelOpen = false;
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(initialFade.style.getPropertyValue('background-image'), '');
  assert.equal(initialFade.classSet.has(OLED_WATCH_OVERFLOW_FADE_CLASS), false);
  assert.equal(lazyAnswerFade.style.getPropertyValue('background-image'), '');
  assert.equal(lazyAnswerFade.classSet.has(OLED_WATCH_OVERFLOW_FADE_CLASS), false);

  // Re-opening applies again, and navigating to Shorts cleans up.
  panelOpen = true;
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(lazyAnswerFade.classSet.has(OLED_WATCH_OVERFLOW_FADE_CLASS), true);
  doc.body.classList.remove('WEB_PAGE_TYPE_WATCH');
  doc.body.classList.add('WEB_PAGE_TYPE_SHORTS');
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(lazyAnswerFade.style.getPropertyValue('background-image'), '');
  assert.equal(lazyAnswerFade.classSet.has(OLED_WATCH_OVERFLOW_FADE_CLASS), false);

  // Returning to Watch re-applies, and turning OLED Care Mode off cleanly restores.
  doc.body.classList.remove('WEB_PAGE_TYPE_SHORTS');
  doc.body.classList.add('WEB_PAGE_TYPE_WATCH');
  callback([{ target: doc.body, type: 'attributes' }]);
  flush();
  assert.equal(lazyAnswerFade.classSet.has(OLED_WATCH_OVERFLOW_FADE_CLASS), true);
  configWrite(OLED_BLACK_THEME_CONFIG_KEY, false);
  assert.equal(lazyAnswerFade.style.getPropertyValue('background-image'), '');
  assert.equal(lazyAnswerFade.classSet.has(OLED_WATCH_OVERFLOW_FADE_CLASS), false);
  assert.ok(lazyAnswerFade.removeCalls >= 3);

  controller.dispose();
});
