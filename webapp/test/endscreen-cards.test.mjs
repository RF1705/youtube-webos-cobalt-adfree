import { rememberChannel } from '../src/sponsorblock-policy.mjs';
import { installMediaDiagnostics } from '../src/media-diagnostics.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import * as filters from '../src/shorts-response-filter.mjs';
import * as adFilters from '../src/ad-response-filter.mjs';
import { stripSponsoredQrCodePopups } from '../src/sponsored-qr-code-block.mjs';
import {
  HIDE_ENDSCREEN_CARDS_CONFIG_KEY,
  stripEndscreenCards
} from '../src/endscreen-cards-block.mjs';
import {
  ENABLE_YOU_THERE_BLOCK_CONFIG_KEY,
  stripYouTherePrompts
} from '../src/you-there-block.mjs';
import {
  HIDE_ENDSCREEN_CARDS_CLASS,
  applyHideEndscreenCards,
  installHideEndscreenCards
} from '../src/endscreen-cards-controller.mjs';

function createMockDocument() {
  const classes = new Set();
  const listeners = new Map();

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
    doc,
    win,
    localStorage
  };
}

function createPreloadParser(configOverrides = {}) {
  const preloadSource = readFileSync(
    new URL('../src/adblock-preload.js', import.meta.url),
    'utf8'
  );
  const config = {
    enableShorts: true,
    enableAdBlock: false,
    enableSponsoredQrCodeBlock: false,
    hideEndscreenCards: false,
    ...configOverrides
  };
  const context = vm.createContext({
    ...filters,
    ...adFilters,
    rememberChannel,
    installMediaDiagnostics,
    stripSponsoredQrCodePopups,
    HIDE_ENDSCREEN_CARDS_CONFIG_KEY,
    stripEndscreenCards,
    ENABLE_YOU_THERE_BLOCK_CONFIG_KEY,
    stripYouTherePrompts,
    configRead: (key) => config[key],
    document: { querySelector: () => null },
    window: {},
    console: { info() {}, log() {}, warn() {}, error() {} }
  });
  vm.runInContext(
    preloadSource.slice(
      preloadSource.indexOf('if (!window.__ytafPreloadExecuted)')
    ),
    context
  );

  return {
    config,
    parse(value) {
      context.input = JSON.stringify(value);
      return JSON.parse(
        vm.runInContext('JSON.stringify(JSON.parse(input))', context)
      );
    }
  };
}

test('hideEndscreenCards defaults to false on fresh and legacy persisted configs', () => {
  const fresh = loadConfigModule();
  assert.equal(fresh.configRead(HIDE_ENDSCREEN_CARDS_CONFIG_KEY), false);

  const legacy = loadConfigModule({
    [fresh.CONFIG_KEY]: JSON.stringify({ enableAdBlock: true })
  });
  assert.equal(legacy.configRead(HIDE_ENDSCREEN_CARDS_CONFIG_KEY), false);
});

test('hideEndscreenCards toggle persists across localStorage reloads', () => {
  const session1 = loadConfigModule();
  assert.equal(session1.configRead(HIDE_ENDSCREEN_CARDS_CONFIG_KEY), false);

  session1.configWrite(HIDE_ENDSCREEN_CARDS_CONFIG_KEY, true);
  assert.equal(session1.configRead(HIDE_ENDSCREEN_CARDS_CONFIG_KEY), true);
  const storedOn = JSON.parse(session1.localStorage[session1.CONFIG_KEY]);
  assert.equal(storedOn[HIDE_ENDSCREEN_CARDS_CONFIG_KEY], true);

  const session2 = loadConfigModule(session1.localStorage);
  assert.equal(session2.configRead(HIDE_ENDSCREEN_CARDS_CONFIG_KEY), true);

  session2.configWrite(HIDE_ENDSCREEN_CARDS_CONFIG_KEY, false);
  const session3 = loadConfigModule(session2.localStorage);
  assert.equal(session3.configRead(HIDE_ENDSCREEN_CARDS_CONFIG_KEY), false);
});

test('controller toggles html.ytaf-hide-endscreen-cards live and cleans up on dispose', () => {
  const { configRead, configWrite, doc } = loadConfigModule();

  const controller = installHideEndscreenCards({
    readConfig: configRead,
    doc
  });
  assert.ok(controller);
  assert.equal(doc.hasClass(HIDE_ENDSCREEN_CARDS_CLASS), false);

  // Unrelated config change must not toggle endscreen cards.
  configWrite('oledBlackTheme', true);
  assert.equal(doc.hasClass(HIDE_ENDSCREEN_CARDS_CLASS), false);

  // Enabling applies the class immediately via ytaf-config-changed.
  configWrite(HIDE_ENDSCREEN_CARDS_CONFIG_KEY, true);
  assert.equal(doc.hasClass(HIDE_ENDSCREEN_CARDS_CLASS), true);

  // Disabling removes the class immediately.
  configWrite(HIDE_ENDSCREEN_CARDS_CONFIG_KEY, false);
  assert.equal(doc.hasClass(HIDE_ENDSCREEN_CARDS_CLASS), false);

  // Re-enabling and disposing removes both the class and listener.
  configWrite(HIDE_ENDSCREEN_CARDS_CONFIG_KEY, true);
  assert.equal(doc.hasClass(HIDE_ENDSCREEN_CARDS_CLASS), true);
  controller.dispose();
  assert.equal(doc.hasClass(HIDE_ENDSCREEN_CARDS_CLASS), false);

  configWrite(HIDE_ENDSCREEN_CARDS_CONFIG_KEY, true);
  assert.equal(doc.hasClass(HIDE_ENDSCREEN_CARDS_CLASS), false);
});

test('controller applies html.ytaf-hide-endscreen-cards on boot when persisted true', () => {
  const initial = loadConfigModule();
  initial.configWrite(HIDE_ENDSCREEN_CARDS_CONFIG_KEY, true);

  const reloaded = loadConfigModule(initial.localStorage);
  installHideEndscreenCards({
    readConfig: reloaded.configRead,
    doc: reloaded.doc
  });
  assert.equal(reloaded.doc.hasClass(HIDE_ENDSCREEN_CARDS_CLASS), true);
});

test('applyHideEndscreenCards handles missing documentElement safely', () => {
  assert.equal(applyHideEndscreenCards(true, {}), false);
  assert.equal(applyHideEndscreenCards(false, null), false);
});

test('stripEndscreenCards removes top-level and wrapped playerResponse endscreen while preserving playback, captions, and Up Next', () => {
  const playerResponse = {
    playabilityStatus: { status: 'OK' },
    videoDetails: { videoId: 'dQw4w9WgXcQ', title: 'Test Video' },
    streamingData: { formats: [{ itag: 22 }] },
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [{ languageCode: 'en' }]
      }
    },
    playerOverlays: {
      playerOverlayRenderer: {
        autoplay: {
          playerOverlayAutoplayRenderer: {
            videoId: 'nextVideoId',
            title: { simpleText: 'Up Next' }
          }
        }
      }
    },
    endscreen: {
      endscreenRenderer: {
        startMs: '180000',
        elements: [
          {
            endscreenElementRenderer: {
              style: 'VIDEO',
              title: { simpleText: 'Recommended' }
            }
          }
        ]
      }
    }
  };

  assert.equal(stripEndscreenCards(playerResponse), true);
  assert.equal('endscreen' in playerResponse, false);
  assert.deepEqual(playerResponse.playabilityStatus, { status: 'OK' });
  assert.deepEqual(playerResponse.videoDetails, {
    videoId: 'dQw4w9WgXcQ',
    title: 'Test Video'
  });
  assert.deepEqual(playerResponse.streamingData, { formats: [{ itag: 22 }] });
  assert.equal(
    playerResponse.captions.playerCaptionsTracklistRenderer.captionTracks[0]
      .languageCode,
    'en'
  );
  assert.equal(
    playerResponse.playerOverlays.playerOverlayRenderer.autoplay
      .playerOverlayAutoplayRenderer.videoId,
    'nextVideoId'
  );

  const wrappedResponse = {
    playerResponse: {
      videoDetails: { videoId: 'wrapped123' },
      endscreen: {
        endscreenRenderer: {
          elements: [{ endscreenElementRenderer: { style: 'CHANNEL' } }]
        }
      }
    },
    contents: {
      singleColumnWatchNextResults: {
        autoplay: { autoplay: { sets: [{ mode: 'NORMAL' }] } }
      }
    }
  };

  assert.equal(stripEndscreenCards(wrappedResponse), true);
  assert.equal('endscreen' in wrappedResponse.playerResponse, false);
  assert.equal(wrappedResponse.playerResponse.videoDetails.videoId, 'wrapped123');
  assert.equal(
    wrappedResponse.contents.singleColumnWatchNextResults.autoplay.autoplay
      .sets[0].mode,
    'NORMAL'
  );
});

test('stripEndscreenCards ignores payloads without endscreenRenderer and non-objects', () => {
  assert.equal(stripEndscreenCards(null), false);
  assert.equal(stripEndscreenCards('text'), false);
  assert.equal(stripEndscreenCards([]), false);

  const unrelated = {
    endscreen: { customSetting: true },
    nested: {
      endscreen: { endscreenRenderer: { elements: [] } }
    }
  };
  assert.equal(stripEndscreenCards(unrelated), false);
  assert.deepEqual(unrelated.endscreen, { customSetting: true });
  assert.ok(unrelated.nested.endscreen.endscreenRenderer);
});

test('preload hook respects hideEndscreenCards default-off and live toggle', () => {
  const payload = {
    videoDetails: { videoId: 'abc123' },
    captions: { playerCaptionsTracklistRenderer: { captionTracks: [] } },
    endscreen: {
      endscreenRenderer: {
        elements: [{ endscreenElementRenderer: { style: 'VIDEO' } }]
      }
    }
  };

  const harness = createPreloadParser({ hideEndscreenCards: false });

  // Default OFF: endscreen payload must pass through untouched.
  const preserved = harness.parse(payload);
  assert.deepEqual(preserved, payload);

  // Enabled live: endscreen payload is stripped cleanly.
  harness.config.hideEndscreenCards = true;
  const stripped = harness.parse(payload);
  assert.equal('endscreen' in stripped, false);
  assert.deepEqual(stripped.videoDetails, payload.videoDetails);
  assert.deepEqual(stripped.captions, payload.captions);

  // Disabled again live: subsequent responses keep endscreen.
  harness.config.hideEndscreenCards = false;
  assert.deepEqual(harness.parse(payload), payload);
});

test('endscreen-cards.css scopes every selector under html.ytaf-hide-endscreen-cards and stays Cobalt 23 compatible', () => {
  const css = readFileSync(
    new URL('../src/endscreen-cards.css', import.meta.url),
    'utf8'
  );
  const withoutComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const ruleBlocks = withoutComments
    .split('}')
    .map((chunk) => chunk.trim())
    .filter(Boolean);

  assert.ok(ruleBlocks.length >= 1, 'expected at least one CSS rule block');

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
        selector.startsWith(`html.${HIDE_ENDSCREEN_CARDS_CLASS} `),
        `unscoped selector found: ${selector}`
      );
    }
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

  // Must never target video, captions, transport controls, progress bar, or post-video Up Next.
  for (const excluded of [
    'video',
    'caption-window',
    'ytlr-progress-bar',
    'ytlr-multi-markers-player-bar-renderer',
    'ytlr-transport-controls-renderer',
    'ytlr-player-overlay-autoplay-renderer',
    'ytlr-watch-next-end-screen-renderer'
  ]) {
    assert.equal(
      withoutComments.includes(excluded),
      false,
      `excluded player or Up Next selector must not be hidden: ${excluded}`
    );
  }
});

test('UI menu, entrypoint, and all language files wire hideEndscreenCards setting', () => {
  const uiSource = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  const enSource = readFileSync(
    new URL('../src/languages/en.js', import.meta.url),
    'utf8'
  );
  const mainSource = readFileSync(
    new URL('../src/adblock-main.js', import.meta.url),
    'utf8'
  );
  const preloadSource = readFileSync(
    new URL('../src/adblock-preload.js', import.meta.url),
    'utf8'
  );

  assert.match(uiSource, /'__hide_endscreen_cards'/);
  assert.match(uiSource, /configRead\('hideEndscreenCards'\)/);
  assert.match(uiSource, /callbackConfig\('hideEndscreenCards'\)/);
  assert.match(enSource, /hideEndscreenCards:\s*'Hide endscreen cards'/);
  assert.match(mainSource, /userScriptStartEndscreenCards\(\)/);
  assert.match(preloadSource, /stripEndscreenCards\(/);

  for (const locale of ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'ru']) {
    const localeSource = readFileSync(
      new URL(`../src/languages/${locale}.js`, import.meta.url),
      'utf8'
    );
    assert.match(
      localeSource,
      /hideEndscreenCards:\s*'[^']+'/,
      `missing hideEndscreenCards translation for locale: ${locale}`
    );
  }
});
