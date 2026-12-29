import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import { rememberChannel } from '../src/sponsorblock-policy.mjs';
import { installMediaDiagnostics } from '../src/media-diagnostics.mjs';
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

function loadConfigModule(initialStorage = {}) {
  const localStorage = { ...initialStorage };
  const doc = {
    addEventListener() {},
    dispatchEvent() {
      return true;
    }
  };
  const win = {
    localStorage,
    addEventListener() {},
    dispatchEvent() {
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
    enableYouThereBlock: false,
    ...configOverrides
  };
  let stripCalls = 0;
  const trackedStripYouTherePrompts = (value) => {
    stripCalls += 1;
    return stripYouTherePrompts(value);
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
    stripYouTherePrompts: trackedStripYouTherePrompts,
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
    getStripCalls: () => stripCalls,
    parse(value) {
      context.input = JSON.stringify(value);
      return JSON.parse(
        vm.runInContext('JSON.stringify(JSON.parse(input))', context)
      );
    }
  };
}

test('enableYouThereBlock defaults to false and persists across reloads', () => {
  const fresh = loadConfigModule();
  assert.equal(fresh.configRead(ENABLE_YOU_THERE_BLOCK_CONFIG_KEY), false);

  const legacy = loadConfigModule({
    [fresh.CONFIG_KEY]: JSON.stringify({ enableAdBlock: true })
  });
  assert.equal(legacy.configRead(ENABLE_YOU_THERE_BLOCK_CONFIG_KEY), false);

  fresh.configWrite(ENABLE_YOU_THERE_BLOCK_CONFIG_KEY, true);
  assert.equal(fresh.configRead(ENABLE_YOU_THERE_BLOCK_CONFIG_KEY), true);
  const reloaded = loadConfigModule(fresh.localStorage);
  assert.equal(reloaded.configRead(ENABLE_YOU_THERE_BLOCK_CONFIG_KEY), true);

  reloaded.configWrite(ENABLE_YOU_THERE_BLOCK_CONFIG_KEY, 0);
  assert.equal(reloaded.configRead(ENABLE_YOU_THERE_BLOCK_CONFIG_KEY), false);
});

test('stripYouTherePrompts removes youThereRenderer while keeping unrelated messages intact', () => {
  const notification = {
    notificationActionRenderer: {
      responseText: { simpleText: 'Added to Watch Later' }
    }
  };
  const tooltip = {
    tooltipRenderer: {
      promoConfig: { promoId: 'unrelated' }
    }
  };
  const payload = {
    videoDetails: { videoId: 'dQw4w9WgXcQ', title: 'Test Video' },
    messages: [
      notification,
      {
        youThereRenderer: {
          configData: {
            youThereData: {
              lactThresholdMs: '1800000',
              promptDelaySec: 10
            }
          }
        }
      },
      tooltip,
      { youThereRenderer: {} }
    ]
  };

  assert.equal(stripYouTherePrompts(payload), true);
  assert.equal(payload.messages.length, 2);
  assert.equal(payload.messages[0], notification);
  assert.equal(payload.messages[1], tooltip);
  assert.deepEqual(payload.videoDetails, {
    videoId: 'dQw4w9WgXcQ',
    title: 'Test Video'
  });
});

test('stripYouTherePrompts preserves empty array validity when all messages are stripped or already empty', () => {
  const onlyYouThere = {
    messages: [{ youThereRenderer: { configData: {} } }]
  };
  assert.equal(stripYouTherePrompts(onlyYouThere), true);
  assert.deepEqual(onlyYouThere.messages, []);

  const alreadyEmpty = { messages: [] };
  const emptyRef = alreadyEmpty.messages;
  assert.equal(stripYouTherePrompts(alreadyEmpty), false);
  assert.equal(alreadyEmpty.messages, emptyRef);

  const unrelatedOnly = {
    messages: [{ mealbarPromoRenderer: { id: 'promo' } }]
  };
  const unrelatedRef = unrelatedOnly.messages;
  assert.equal(stripYouTherePrompts(unrelatedOnly), false);
  assert.equal(unrelatedOnly.messages, unrelatedRef);
});

test('stripYouTherePrompts handles nested playerResponse, watchNextResponse, and array watch payloads', () => {
  const keepPlayer = { notificationActionRenderer: { id: 'player-keep' } };
  const keepNext = { notificationActionRenderer: { id: 'next-keep' } };
  const wrapped = {
    playerResponse: {
      videoDetails: { videoId: 'wrapped123' },
      messages: [
        { youThereRenderer: { configData: {} } },
        keepPlayer
      ]
    },
    watchNextResponse: {
      messages: [
        keepNext,
        { youThereRenderer: { configData: {} } }
      ]
    }
  };

  assert.equal(stripYouTherePrompts(wrapped), true);
  assert.deepEqual(wrapped.playerResponse.messages, [keepPlayer]);
  assert.equal(wrapped.playerResponse.messages[0], keepPlayer);
  assert.deepEqual(wrapped.watchNextResponse.messages, [keepNext]);
  assert.equal(wrapped.watchNextResponse.messages[0], keepNext);

  const chunked = [
    {
      playerResponse: {
        messages: [{ youThereRenderer: {} }]
      }
    },
    {
      watchNextResponse: {
        messages: [{ otherRenderer: { ok: true } }, { youThereRenderer: {} }]
      }
    }
  ];

  assert.equal(stripYouTherePrompts(chunked), true);
  assert.deepEqual(chunked[0].playerResponse.messages, []);
  assert.deepEqual(chunked[1].watchNextResponse.messages, [
    { otherRenderer: { ok: true } }
  ]);
});

test('stripYouTherePrompts safely ignores malformed, missing, and unrelated nested fields', () => {
  assert.equal(stripYouTherePrompts(null), false);
  assert.equal(stripYouTherePrompts(undefined), false);
  assert.equal(stripYouTherePrompts('text'), false);
  assert.equal(stripYouTherePrompts(42), false);
  assert.equal(stripYouTherePrompts([]), false);
  assert.equal(stripYouTherePrompts({}), false);
  assert.equal(stripYouTherePrompts({ messages: null }), false);
  assert.equal(stripYouTherePrompts({ messages: 'not-an-array' }), false);
  assert.equal(stripYouTherePrompts({ messages: {} }), false);
  assert.equal(stripYouTherePrompts({ playerResponse: null }), false);
  assert.equal(stripYouTherePrompts({ watchNextResponse: 'bad' }), false);

  const malformedEntries = {
    messages: [null, undefined, 123, 'str', { youThereRenderer: null }, { youThereRenderer: false }]
  };
  const malformedRef = malformedEntries.messages;
  assert.equal(stripYouTherePrompts(malformedEntries), false);
  assert.equal(malformedEntries.messages, malformedRef);

  const unrelatedNested = {
    nested: {
      messages: [{ youThereRenderer: { configData: {} } }]
    }
  };
  assert.equal(stripYouTherePrompts(unrelatedNested), false);
  assert.equal(unrelatedNested.nested.messages.length, 1);
});

test('preload hook performs zero work when disabled and strips youThereRenderer when enabled live', () => {
  const payload = {
    videoDetails: { videoId: 'abc123' },
    messages: [
      { notificationActionRenderer: { responseText: { simpleText: 'Keep me' } } },
      { youThereRenderer: { configData: { youThereData: { lactThresholdMs: '1800000' } } } }
    ],
    playerResponse: {
      messages: [
        { youThereRenderer: { configData: {} } }
      ]
    }
  };

  const harness = createPreloadParser({ enableYouThereBlock: false });

  // Disabled (default): zero calls / zero traversal, payload untouched.
  const preserved = harness.parse(payload);
  assert.equal(harness.getStripCalls(), 0);
  assert.deepEqual(preserved, payload);

  // Enabled live: strips both top-level and nested playerResponse prompts.
  harness.config.enableYouThereBlock = true;
  const stripped = harness.parse(payload);
  assert.equal(harness.getStripCalls(), 1);
  assert.deepEqual(stripped.messages, [payload.messages[0]]);
  assert.deepEqual(stripped.playerResponse.messages, []);
  assert.deepEqual(stripped.videoDetails, payload.videoDetails);

  // Disabled again live: no further traversal, payload untouched.
  harness.config.enableYouThereBlock = false;
  const preservedAgain = harness.parse(payload);
  assert.equal(harness.getStripCalls(), 1);
  assert.deepEqual(preservedAgain, payload);
});

test('UI menu, preload, and all 29 locale files wire enableYouThereBlock', async () => {
  const uiSource = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  const preloadSource = readFileSync(
    new URL('../src/adblock-preload.js', import.meta.url),
    'utf8'
  );

  assert.match(uiSource, /'__you_there_block'/);
  assert.match(uiSource, /configRead\('enableYouThereBlock'\)/);
  assert.match(uiSource, /callbackConfig\('enableYouThereBlock'\)/);
  assert.match(preloadSource, /stripYouTherePrompts\(/);

  const langDir = new URL('../src/languages/', import.meta.url);
  const localeFiles = readdirSync(langDir).filter(
    (file) => file.endsWith('.js') && file !== 'index.js'
  );
  assert.equal(localeFiles.length, 29);
  assert.ok(localeFiles.includes('ca.js'), 'expected Catalan locale ca.js');

  for (const file of localeFiles) {
    const { default: translations } = await import(new URL(file, langDir));
    assert.ok(
      typeof translations.ui.youThereBlock === 'string' &&
        translations.ui.youThereBlock.trim().length > 0,
      `missing youThereBlock translation in ${file}`
    );
  }
});
