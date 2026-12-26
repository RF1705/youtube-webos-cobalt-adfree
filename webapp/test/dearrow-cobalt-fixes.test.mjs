import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

function readSrc(relPath) {
  return readFileSync(new URL(`../src/${relPath}`, import.meta.url), 'utf8');
}

/**
 * Strips ES module import/export syntax so the browser-targeted src/dearrow/*.js
 * modules can be executed together in an isolated VM simulating Cobalt 23.
 */
function stripModuleSyntax(code) {
  return code
    .replace(/^\s*import\s+[^;]+;\s*$/gm, '')
    .replace(/^\s*export\s+\{[^}]*\}\s+from\s+['"][^'"]+['"];\s*$/gm, '')
    .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');
}

function createClassList() {
  const set = new Set();
  return {
    add(cls) {
      set.add(cls);
    },
    remove(cls) {
      set.delete(cls);
    },
    contains(cls) {
      return set.has(cls);
    },
    toggle(cls, force) {
      if (force === undefined) {
        if (set.has(cls)) {
          set.delete(cls);
          return false;
        }
        set.add(cls);
        return true;
      }
      if (force) set.add(cls);
      else set.delete(cls);
      return Boolean(force);
    }
  };
}

function createFakeTile({ videoId, title, thumbUrl, singleQuoted = false, useImgTag = false }) {
  const textNode = { nodeType: 3, nodeValue: title, nextSibling: null };
  const titleEl = {
    firstChild: textNode,
    get textContent() {
      return textNode.nodeValue;
    },
    set textContent(v) {
      textNode.nodeValue = v;
    }
  };
  const imgEl = useImgTag ? { src: thumbUrl } : null;
  const quote = singleQuoted ? "'" : '"';
  const thumbEl = {
    style: {
      backgroundImage: useImgTag ? '' : `url(${quote}${thumbUrl}${quote})`
    },
    querySelector(sel) {
      return sel === 'img' ? imgEl : null;
    }
  };
  const metaEl = {
    getElementsByTagName() {
      return [];
    }
  };
  const tile = {
    _titleEl: titleEl,
    _thumbEl: thumbEl,
    _imgEl: imgEl,
    querySelector(sel) {
      if (sel === 'ytlr-thumbnail-details') return thumbEl;
      if (sel === 'ytlr-tile-metadata-renderer yt-formatted-string') return titleEl;
      if (sel === 'ytlr-tile-metadata-renderer') return metaEl;
      return null;
    }
  };
  return tile;
}

function createCobaltDeArrowHarness({
  initialConfig = {},
  tiles = [],
  xhrHandler = () => ({ status: 404, body: '{}' }),
  imageHandler = (img) => setTimeout(() => img.onload && img.onload(), 0),
  withCanvas = false
} = {}) {
  const listeners = new Map();
  const config = {
    enableDeArrow: false,
    enableDeArrowTitles: true,
    enableDeArrowThumbnails: true,
    hideYouTubeLogo: false,
    ...initialConfig
  };

  const doc = {
    documentElement: { classList: createClassList() },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      const fns = listeners.get(event.type) || [];
      for (const fn of fns) fn(event);
    },
    querySelectorAll(sel) {
      if (sel === 'ytlr-tile-renderer') return tiles;
      return [];
    },
    createElement(tag) {
      if (tag === 'canvas' && withCanvas) {
        return {
          width: 0,
          height: 0,
          getContext() {
            return null;
          }
        };
      }
      return { style: {} };
    }
  };

  const win = {
    __ytafConfigState: config,
    localStorage: {},
    addEventListener() {},
    dispatchEvent() {}
  };

  const imageRequests = [];
  class CobaltImage {
    constructor() {
      this._src = '';
      this.onload = null;
      this.onerror = null;
      // Cobalt 23 HTMLImageElement IDL has no naturalWidth / naturalHeight.
    }
    get src() {
      return this._src;
    }
    set src(url) {
      this._src = url;
      imageRequests.push(url);
      imageHandler(this, url);
    }
  }

  const xhrRequests = [];
  class MockXHR {
    open(method, url) {
      this.method = method;
      this.url = url;
      this.status = 0;
      this.responseText = '';
    }
    send() {
      xhrRequests.push(this.url);
      setTimeout(() => {
        const res = xhrHandler(this.url);
        if (res.error) {
          if (this.onerror) this.onerror();
          return;
        }
        this.status = res.status;
        this.responseText = typeof res.body === 'string' ? res.body : JSON.stringify(res.body);
        if (this.onload) this.onload();
      }, 0);
    }
    abort() {
      if (this.onabort) this.onabort();
    }
  }

  const context = vm.createContext({
    window: win,
    document: doc,
    Image: CobaltImage,
    XMLHttpRequest: MockXHR,
    URL,
    Map,
    Set,
    WeakMap,
    Promise,
    JSON,
    Math,
    Number,
    Object,
    Array,
    Boolean,
    Error,
    String,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    console: { info() {}, log() {}, warn() {}, error() {}, debug() {} }
  });

  if (withCanvas) {
    context.HTMLCanvasElement = function HTMLCanvasElement() {};
    context.HTMLCanvasElement.prototype = {};
  }

  // Load config-adapter + dearrow modules in dependency order, overriding SWEEP_DELAY to 10ms for fast tests.
  const files = [
    'dearrow/constants.js',
    'dearrow/log.js',
    'dearrow/selectors.js',
    'dearrow/state.js',
    'dearrow/formatter.js',
    'dearrow/fetch-timeout.js',
    'dearrow/thumbs.js',
    'dearrow/titles.js',
    'dearrow/tiles.js',
    'dearrow/sweep.js',
    'dearrow/lookup.js',
    'dearrow/index.js'
  ];

  // Minimal configRead/configAddChangeListener shim matching config-adapter.js
  vm.runInContext(
    `
    const __aliases = { dearrowCrowdTitles: 'enableDeArrowTitles', dearrowCrowdThumbnails: 'enableDeArrowThumbnails' };
    const __fixed = { dearrowTitleFormatting: 'disable', dearrowCleanEmojis: false, dearrowThumbnailFallback: 'original', dearrowShowBadge: true, upgradeThumbnails: false };
    function configRead(key) {
      if (Object.prototype.hasOwnProperty.call(__fixed, key)) return __fixed[key];
      return window.__ytafConfigState[__aliases[key] || key];
    }
    function configAddChangeListener(key, callback) {
      if (Object.prototype.hasOwnProperty.call(__fixed, key)) return;
      document.addEventListener('ytaf-config-changed', (event) => {
        if (event.detail && event.detail.key === (__aliases[key] || key)) callback();
      });
    }
    `,
    context
  );

  for (const file of files) {
    let code = stripModuleSyntax(readSrc(file));
    if (file === 'dearrow/constants.js') {
      code = code.replace('export const SWEEP_DELAY = 300;', 'const SWEEP_DELAY = 10;');
      code = code.replace('const SWEEP_DELAY = 300;', 'const SWEEP_DELAY = 10;');
    }
    vm.runInContext(code, context, { filename: file });
  }

  function setConfig(key, value) {
    config[key] = value;
    doc.dispatchEvent({ type: 'ytaf-config-changed', detail: { key, value } });
  }

  return {
    context,
    doc,
    win,
    config,
    setConfig,
    xhrRequests,
    imageRequests,
    videos: vm.runInContext('videos', context),
    thumbOwner: vm.runInContext('thumbOwner', context),
    loadThumb: vm.runInContext('loadThumb', context)
  };
}

test('dearrow.css uses Cobalt-safe selectors targeting ytlr-logo-entity with no attribute selectors or :has()', () => {
  const logoCss = readSrc('dearrow.css');
  assert.match(logoCss, /html\.ytaf-hide-youtube-logo\s+ytlr-logo-entity/);
  assert.match(logoCss, /html\.ytaf-hide-youtube-logo\s+ytlr-logo-entity\s+ytlr-thumbnail-details/);
  assert.equal(logoCss.includes('['), false, 'Cobalt 23 does not implement CSS attribute selectors');
  assert.equal(logoCss.includes(':has('), false, 'Cobalt 23 does not support :has()');

  const badgeCss = readSrc('dearrow/dearrow.css');
  assert.equal(/^\s*\/\//m.test(badgeCss), false, 'CSS must not contain // JS comments');
});

test('installDeArrow toggles ytaf-hide-youtube-logo class on startup and live config changes', () => {
  const listeners = new Map();
  const classList = createClassList();
  const state = { hideYouTubeLogo: true, enableDeArrow: false };
  const doc = {
    documentElement: { classList },
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
    }
  };
  const ctx = vm.createContext({
    document: doc,
    window: {},
    configRead: (key) => state[key],
    Boolean,
    Object,
    setInterval,
    clearInterval
  });
  vm.runInContext(stripModuleSyntax(readSrc('dearrow.js')), ctx, { filename: 'dearrow.js' });
  ctx.installDeArrow();
  assert.equal(classList.contains('ytaf-hide-youtube-logo'), true);

  state.hideYouTubeLogo = false;
  doc.dispatchEvent({ type: 'ytaf-config-changed', detail: { key: 'hideYouTubeLogo', value: false } });
  assert.equal(classList.contains('ytaf-hide-youtube-logo'), false);

  state.hideYouTubeLogo = true;
  doc.dispatchEvent({ type: 'ytaf-config-changed', detail: { key: 'hideYouTubeLogo', value: true } });
  assert.equal(classList.contains('ytaf-hide-youtube-logo'), true);
});

test('installDeArrow 7 shortcut ignores defaultPrevented, open Green menu, and suppressed digit contexts', async () => {
  const { isDigitShortcutSuppressed } = await import('../src/button-mapping.mjs');
  const listeners = new Map();
  const bodyChildren = [];
  const bodyClasses = createClassList();
  bodyClasses.add('WEB_PAGE_TYPE_WATCH');
  const menuEl = { style: { display: 'none', visibility: 'hidden' } };
  const state = { hideYouTubeLogo: false, enableDeArrow: true };
  let searchHash = '#/watch?v=abcdefghijk';
  const doc = {
    documentElement: { classList: createClassList() },
    body: {
      classList: bodyClasses,
      appendChild(node) {
        node.parentNode = this;
        bodyChildren.push(node);
        return node;
      },
      removeChild(node) {
        const idx = bodyChildren.indexOf(node);
        if (idx >= 0) bodyChildren.splice(idx, 1);
        node.parentNode = null;
        return node;
      }
    },
    activeElement: null,
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    dispatchEvent(event) {
      for (const fn of listeners.get(event.type) || []) fn(event);
    },
    querySelector(sel) {
      if (sel === '.ytaf-ui-container') return menuEl;
      return null;
    },
    querySelectorAll() {
      return [];
    },
    createElement() {
      return { style: {}, textContent: '', parentNode: null };
    }
  };
  const win = {
    location: {
      get hash() {
        return searchHash;
      }
    },
    __ytafDeArrowDebug: () => ({ hits: 1 }),
    getComputedStyle: () => ({ display: 'block', visibility: 'visible' })
  };
  const ctx = vm.createContext({
    document: doc,
    window: win,
    configRead: (key) => state[key],
    isDigitShortcutSuppressed,
    Boolean,
    Object,
    setInterval: () => 1,
    clearInterval() {}
  });
  vm.runInContext(stripModuleSyntax(readSrc('dearrow.js')), ctx, { filename: 'dearrow.js' });
  ctx.installDeArrow();

  function fireSeven(extra = {}) {
    let prevented = false;
    let stopped = false;
    doc.dispatchEvent({
      type: 'keydown',
      key: '7',
      keyCode: 55,
      repeat: false,
      defaultPrevented: false,
      preventDefault() { prevented = true; },
      stopPropagation() { stopped = true; },
      ...extra
    });
    return { prevented, stopped };
  }

  // Ignored when already defaultPrevented (e.g., consumed by button mapping).
  assert.equal(fireSeven({ defaultPrevented: true }).prevented, false);
  assert.equal(bodyChildren.length, 0);

  // Ignored while Green settings menu is open via event.
  doc.dispatchEvent({ type: 'ytaf-ui-visibility-changed', detail: { open: true } });
  assert.equal(fireSeven().prevented, false);
  assert.equal(bodyChildren.length, 0);
  doc.dispatchEvent({ type: 'ytaf-ui-visibility-changed', detail: { open: false } });

  // Ignored while Green settings menu DOM container is visible.
  menuEl.style.display = 'block';
  menuEl.style.visibility = 'visible';
  assert.equal(fireSeven().prevented, false);
  assert.equal(bodyChildren.length, 0);
  menuEl.style.display = 'none';
  menuEl.style.visibility = 'hidden';

  // Ignored when isDigitShortcutSuppressed is true (Search page or editable target).
  bodyClasses.add('WEB_PAGE_TYPE_SEARCH');
  assert.equal(fireSeven().prevented, false);
  assert.equal(bodyChildren.length, 0);
  bodyClasses.remove('WEB_PAGE_TYPE_SEARCH');

  assert.equal(
    fireSeven({ target: { closest: (sel) => sel.includes('input') } }).prevented,
    false
  );
  assert.equal(bodyChildren.length, 0);

  // Works normally when none of the guards apply, and toggles back off.
  assert.equal(fireSeven().prevented, true);
  assert.equal(bodyChildren.length, 1);
  assert.equal(fireSeven().prevented, true);
  assert.equal(bodyChildren.length, 0);
});

test('Cobalt 23 loadThumb resolves validated URL directly without canvas or naturalWidth and returns null on error', async () => {
  const { loadThumb, thumbOwner } = createCobaltDeArrowHarness({
    imageHandler: (img, url) => {
      setTimeout(() => {
        if (url.includes('missing')) img.onerror && img.onerror();
        else img.onload && img.onload();
      }, 0);
    }
  });

  const okUrl = 'https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=dQw4w9WgXcQ&time=12.5';
  const resolved = await loadThumb(okUrl, 'dQw4w9WgXcQ');
  assert.equal(resolved, okUrl);
  assert.equal(thumbOwner(okUrl), 'dQw4w9WgXcQ');

  const failed = await loadThumb('https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=missing1234&time=1', 'missing1234');
  assert.equal(failed, null);
});

test('loadThumb falls back to validated URL when canvas getContext returns null', async () => {
  const { loadThumb } = createCobaltDeArrowHarness({
    withCanvas: true,
    imageHandler: (img) => {
      img.naturalWidth = 1280;
      img.naturalHeight = 720;
      setTimeout(() => img.onload && img.onload(), 0);
    }
  });

  const url = 'https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=abcdefghijk&time=5';
  const resolved = await loadThumb(url, 'abcdefghijk');
  assert.equal(resolved, url);
});

test('toggling DeArrow ON live updates visible titles and thumbnails without navigation, and OFF restores originals', async () => {
  const videoId = 'dQw4w9WgXcQ';
  const originalThumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const tile = createFakeTile({
    videoId,
    title: 'CLICKBAIT TITLE!!!',
    thumbUrl: originalThumb,
    singleQuoted: true
  });

  const duplicate = createFakeTile({ videoId, title: 'CLICKBAIT TITLE!!!', thumbUrl: originalThumb });
  const { videos, setConfig, xhrRequests, imageRequests } = createCobaltDeArrowHarness({
    initialConfig: { enableDeArrow: false, enableDeArrowTitles: true, enableDeArrowThumbnails: true },
    tiles: [tile, duplicate],
    xhrHandler: () => ({
      status: 200,
      body: {
        titles: [{ title: 'Clean Descriptive Title', votes: 10 }],
        thumbnails: [{ timestamp: 42.5, votes: 5 }]
      }
    })
  });

  assert.equal(videos.size, 0);

  // Toggle DeArrow ON while already on the screen (no InnerTube response arrived).
  setConfig('enableDeArrow', true);
  await new Promise((r) => setTimeout(r, 60));

  const expectedThumb = `https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=${videoId}&time=42.5`;
  assert.equal(xhrRequests.length, 1);
  assert.equal(imageRequests.length, 1);
  assert.equal(tile._titleEl.textContent, 'Clean Descriptive Title');
  assert.equal(tile._thumbEl.style.backgroundImage, `url("${expectedThumb}")`);

  assert.equal(duplicate._titleEl.textContent, 'Clean Descriptive Title');
  assert.equal(duplicate._thumbEl.style.backgroundImage, `url("${expectedThumb}")`);
  // Toggle DeArrow OFF: both title and thumbnail must immediately revert.
  setConfig('enableDeArrow', false);
  assert.equal(tile._titleEl.textContent, 'CLICKBAIT TITLE!!!');
  assert.equal(tile._thumbEl.style.backgroundImage, `url("${originalThumb}")`);
  assert.equal(videos.size, 0);

  assert.equal(duplicate._titleEl.textContent, 'CLICKBAIT TITLE!!!');
  assert.equal(duplicate._thumbEl.style.backgroundImage, `url("${originalThumb}")`);
  // Toggle DeArrow ON a second time on the same screen: must re-seed and apply again.
  setConfig('enableDeArrow', true);
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(tile._titleEl.textContent, 'Clean Descriptive Title');
  assert.equal(tile._thumbEl.style.backgroundImage, `url("${expectedThumb}")`);
});

test('negative thumbnail timestamp is ignored and img-tag tiles are supported', async () => {
  const videoId = 'abcdefghijk';
  const originalThumb = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`;
  const tile = createFakeTile({
    videoId,
    title: 'Original Title',
    thumbUrl: originalThumb,
    useImgTag: true
  });

  const { setConfig, imageRequests } = createCobaltDeArrowHarness({
    initialConfig: { enableDeArrow: false },
    tiles: [tile],
    xhrHandler: () => ({
      status: 200,
      body: {
        titles: [{ title: 'Better Title', votes: 2 }],
        thumbnails: [{ timestamp: -1, votes: 2 }]
      }
    })
  });

  setConfig('enableDeArrow', true);
  await new Promise((r) => setTimeout(r, 60));

  assert.equal(tile._titleEl.textContent, 'Better Title');
  assert.equal(imageRequests.length, 0);
  assert.equal(tile._imgEl.src, originalThumb);
});
