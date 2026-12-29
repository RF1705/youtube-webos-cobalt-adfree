import { rememberChannel } from '../src/sponsorblock-policy.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import test from 'node:test';
import * as filters from '../src/shorts-response-filter.mjs';
import * as adFilters from '../src/ad-response-filter.mjs';
import { installMediaDiagnostics } from '../src/media-diagnostics.mjs';
import { stripSponsoredQrCodePopups } from '../src/sponsored-qr-code-block.mjs';
import {
  HIDE_ENDSCREEN_CARDS_CONFIG_KEY,
  stripEndscreenCards
} from '../src/endscreen-cards-block.mjs';
import {
  ENABLE_YOU_THERE_BLOCK_CONFIG_KEY,
  stripYouTherePrompts
} from '../src/you-there-block.mjs';

const source = readFileSync(new URL('../src/adblock-preload.js', import.meta.url), 'utf8');
const normal = { tileRenderer: { onSelectCommand: { watchEndpoint: { videoId: 'normal' } } } };
const shortTile = { tileRenderer: { onSelectCommand: { reelWatchEndpoint: {
  overlay: { reelPlayerOverlayRenderer: { style: 'REEL_PLAYER_OVERLAY_STYLE_SHORTS' } }
} } } };

function parser(enabled = false, downstream = false) {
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
    configRead: (key) => key === 'enableShorts' ? enabled : key === 'enableAdBlock',
    document: { querySelector: () => null },
    window: {},
    console: { info() {}, log() {}, warn() {}, error() {} }
  });
  vm.runInContext(source.slice(source.indexOf('if (!window.__ytafPreloadExecuted)')), context);
  if (downstream) {
    vm.runInContext(`
      const previousParse = JSON.parse;
      JSON.parse = function () { return previousParse.apply(this, arguments); };
    `, context);
  }
  return (value) => {
    context.input = JSON.stringify(value);
    return JSON.parse(vm.runInContext('JSON.stringify(JSON.parse(input))', context));
  };
}

test('preload filters paginated feed responses through a later parser hook', () => {
  const response = { continuationContents: { sectionListContinuation: { contents: [
    { shelfRenderer: { tvhtml5ShelfRendererType: 'TVHTML5_SHELF_RENDERER_TYPE_SHORTS' } },
    normal
  ] } } };
  const filtered = parser(false, true)(response);
  assert.deepEqual(filtered.continuationContents.sectionListContinuation.contents, [normal]);
});

test('preload filters Shorts tiles and direct reel items while keeping ordinary videos', () => {
  const response = { contents: { items: [normal, shortTile, { reelItemRenderer: { videoId: 'short' } }] } };
  assert.deepEqual(parser()(response).contents.items, [normal]);
  assert.deepEqual(parser(true)(response), response);
});

test('preload filters continuation commands without deleting mixed shelves', () => {
  const response = { onResponseReceivedActions: [{ appendContinuationItemsAction: {
    continuationItems: [{ shelfRenderer: { content: { horizontalListRenderer: {
      items: [normal, shortTile]
    } } } }]
  } }] };
  const filtered = parser()(response);
  assert.deepEqual(filtered.onResponseReceivedActions[0].appendContinuationItemsAction
    .continuationItems[0].shelfRenderer.content.horizontalListRenderer.items, [normal]);
});

test('player responses and unrelated JSON are preserved', () => {
  const parse = parser();
  for (const response of [
    { videoDetails: { videoId: 'playing' }, contents: { items: [shortTile] } },
    { settings: { items: [shortTile] } }
  ]) assert.deepEqual(parse(response), response);
  assert.equal(filters.isShortsPath({}), false);
});


test('preload removes homepage ad slots before browse content is consumed', () => {
  const response = { contents: { items: [
    normal,
    { adSlotRenderer: { slotId: 'home-ad' } },
    { richItemRenderer: { content: { adSlotRenderer: { slotId: 'nested' } } } },
    { tvMastheadRenderer: { title: 'advertisement' } }
  ] } };
  const result = parser(true, true)(response);
  assert.deepEqual(result.contents.items[0], normal);
  assert.deepEqual(result.contents.items, [normal]);
});

test('preload removes video ad fields and reel ad entries', () => {
  const response = { videoDetails: { videoId: 'normal' }, adPlacements: [{ ad: 1 }],
    playerAds: [{ ad: 2 }], contents: { items: [normal, {
      reelItemRenderer: { navigationEndpoint: { reelWatchEndpoint: {
        videoType: 'REEL_VIDEO_TYPE_AD'
      } } }
    }] } };
  const result = parser(true)(response);
  assert.deepEqual(result.adPlacements, []);
  assert.deepEqual(result.playerAds, []);
  assert.deepEqual(result.contents.items, [normal]);
});

function createPreloadContext({
  enableShorts = true,
  enableAdBlock = true,
  enableDeArrow = false,
  windowInit = {}
} = {}) {
  const win = { ...windowInit };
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
    configRead: (key) => {
      if (key === 'enableShorts') return enableShorts;
      if (key === 'enableAdBlock') return enableAdBlock;
      if (key === 'enableDeArrow') return enableDeArrow;
      return false;
    },
    document: { querySelector: () => null },
    window: win,
    console: { info() {}, log() {}, warn() {}, error() {} }
  });
  vm.runInContext(
    source.slice(source.indexOf('if (!window.__ytafPreloadExecuted)')),
    context
  );
  return { context, win };
}

function coldStartHomePayload() {
  return {
    contents: {
      tvBrowseRenderer: {
        content: {
          tvSurfaceContentRenderer: {
            content: {
              sectionListRenderer: {
                contents: [
                  {
                    shelfRenderer: {
                      title: { simpleText: 'Recommended' },
                      content: {
                        horizontalListRenderer: {
                          selectedIndex: 0,
                          items: [
                            {
                              tileRenderer: {
                                contentType: 'TILE_CONTENT_TYPE_VIDEO_AD',
                                contentId: 'sponsored-home-1'
                              }
                            },
                            normal,
                            shortTile
                          ]
                        }
                      }
                    }
                  }
                ]
              }
            }
          }
        }
      }
    }
  };
}

test('preload removes Home #1 TILE_CONTENT_TYPE_VIDEO_AD via JSON.parse and respects enableAdBlock=false', () => {
  const { context } = createPreloadContext({ enableAdBlock: true, enableShorts: true });
  context.input = JSON.stringify(coldStartHomePayload());
  const filtered = JSON.parse(vm.runInContext('JSON.stringify(JSON.parse(input))', context));
  const list =
    filtered.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content
      .sectionListRenderer.contents[0].shelfRenderer.content.horizontalListRenderer;
  assert.deepEqual(list.items, [normal, shortTile]);
  assert.equal(list.selectedIndex, 0);

  const disabled = createPreloadContext({ enableAdBlock: false, enableShorts: true });
  disabled.context.input = JSON.stringify(coldStartHomePayload());
  const untouched = JSON.parse(
    vm.runInContext('JSON.stringify(JSON.parse(input))', disabled.context)
  );
  const untouchedItems =
    untouched.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content
      .sectionListRenderer.contents[0].shelfRenderer.content
      .horizontalListRenderer.items;
  assert.equal(untouchedItems.length, 3);
  assert.equal(untouchedItems[0].tileRenderer.contentType, 'TILE_CONTENT_TYPE_VIDEO_AD');
});

test('preload filters window.pendingEarlyBrowse assigned after startup without breaking Promise semantics', async () => {
  const { win } = createPreloadContext({ enableAdBlock: true, enableShorts: false });
  const descriptor = Object.getOwnPropertyDescriptor(win, 'pendingEarlyBrowse');
  assert.equal(descriptor.configurable, true);

  const payload = coldStartHomePayload();
  win.pendingEarlyBrowse = Promise.resolve({ response: payload, source: 'early' });
  const resolved = await win.pendingEarlyBrowse;
  assert.equal(resolved.source, 'early');
  assert.deepEqual(
    resolved.response.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer
      .content.sectionListRenderer.contents[0].shelfRenderer.content
      .horizontalListRenderer.items,
    [normal]
  );

  // Supports resetting/deleting safely
  win.pendingEarlyBrowse = null;
  assert.equal(win.pendingEarlyBrowse, null);
  assert.equal(delete win.pendingEarlyBrowse, true);
});

test('preload filters window.pendingEarlyBrowse already present before preload runs', async () => {
  const payload = coldStartHomePayload();
  const { win } = createPreloadContext({
    enableAdBlock: true,
    enableShorts: true,
    windowInit: { pendingEarlyBrowse: Promise.resolve({ response: payload }) }
  });

  const resolved = await win.pendingEarlyBrowse;
  const items =
    resolved.response.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer
      .content.sectionListRenderer.contents[0].shelfRenderer.content
      .horizontalListRenderer.items;
  assert.deepEqual(items, [normal, shortTile]);
});

test('preload filters inline window.ytInitialData object literals and keeps descriptor configurable', () => {
  const { win } = createPreloadContext({ enableAdBlock: true, enableShorts: true });
  const descriptor = Object.getOwnPropertyDescriptor(win, 'ytInitialData');
  assert.equal(descriptor.configurable, true);

  const payload = coldStartHomePayload();
  win.ytInitialData = payload;
  const items =
    win.ytInitialData.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer
      .content.sectionListRenderer.contents[0].shelfRenderer.content
      .horizontalListRenderer.items;
  assert.deepEqual(items, [normal, shortTile]);

  win.ytInitialData = null;
  assert.equal(win.ytInitialData, null);
});

test('preload handles non-configurable window.ytInitialData safely and avoids double-filtering parsed responses', async () => {
  const preExisting = coldStartHomePayload();
  const win = {};
  Object.defineProperty(win, 'ytInitialData', {
    configurable: false,
    enumerable: true,
    writable: false,
    value: preExisting
  });

  let deArrowCalls = 0;
  win.__ytafDeArrowResponse = () => {
    deArrowCalls += 1;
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
    configRead: (key) => key === 'enableAdBlock' || key === 'enableDeArrow',
    document: { querySelector: () => null },
    window: win,
    console: { info() {}, log() {}, warn() {}, error() {} }
  });
  vm.runInContext(
    source.slice(source.indexOf('if (!window.__ytafPreloadExecuted)')),
    context
  );

  // Non-configurable ytInitialData was still filtered in place without throwing
  assert.deepEqual(
    preExisting.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer
      .content.sectionListRenderer.contents[0].shelfRenderer.content
      .horizontalListRenderer.items,
    [normal]
  );

  // Response parsed through JSON.parse is deduplicated when wrapped in pendingEarlyBrowse
  deArrowCalls = 0;
  context.input = JSON.stringify(coldStartHomePayload());
  const parsed = vm.runInContext('JSON.parse(input)', context);
  win.pendingEarlyBrowse = Promise.resolve({ response: parsed });
  await win.pendingEarlyBrowse;
  assert.equal(deArrowCalls, 1);
});

test('preload preserves existing accessor descriptors on window.ytInitialData and window.pendingEarlyBrowse', async () => {
  let backingInitial = coldStartHomePayload();
  let initialGets = 0;
  let initialSets = 0;
  let backingEarly = Promise.resolve({ response: coldStartHomePayload() });
  let earlyGets = 0;
  let earlySets = 0;

  const win = {};
  Object.defineProperty(win, 'ytInitialData', {
    configurable: true,
    enumerable: true,
    get() {
      initialGets += 1;
      return backingInitial;
    },
    set(v) {
      initialSets += 1;
      backingInitial = v;
    }
  });
  Object.defineProperty(win, 'pendingEarlyBrowse', {
    configurable: true,
    enumerable: true,
    get() {
      earlyGets += 1;
      return backingEarly;
    },
    set(v) {
      earlySets += 1;
      backingEarly = v;
    }
  });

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
    configRead: (key) => key === 'enableAdBlock',
    document: { querySelector: () => null },
    window: win,
    console: { info() {}, log() {}, warn() {}, error() {} }
  });
  vm.runInContext(
    source.slice(source.indexOf('if (!window.__ytafPreloadExecuted)')),
    context
  );

  // Reading through preserved getter filters in place
  const initialRead = win.ytInitialData;
  assert.equal(initialGets, 1);
  assert.deepEqual(
    initialRead.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer
      .content.sectionListRenderer.contents[0].shelfRenderer.content
      .horizontalListRenderer.items,
    [normal]
  );

  // Writing calls original setter with filtered value
  win.ytInitialData = coldStartHomePayload();
  assert.equal(initialSets, 1);
  assert.deepEqual(
    backingInitial.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer
      .content.sectionListRenderer.contents[0].shelfRenderer.content
      .horizontalListRenderer.items,
    [normal]
  );

  // Reading pendingEarlyBrowse preserves existing getter and caches derived promise
  const p1 = win.pendingEarlyBrowse;
  const p2 = win.pendingEarlyBrowse;
  assert.equal(earlyGets, 2);
  assert.equal(p1, p2);
  const resolved = await p1;
  assert.deepEqual(
    resolved.response.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer
      .content.sectionListRenderer.contents[0].shelfRenderer.content
      .horizontalListRenderer.items,
    [normal]
  );

  // Writing pendingEarlyBrowse calls original setter
  win.pendingEarlyBrowse = Promise.resolve({ response: coldStartHomePayload() });
  assert.equal(earlySets, 1);
});

test('preload does not emit unhandled rejections for rejected pendingEarlyBrowse while preserving rejection to consumers', async () => {
  const unhandled = [];
  const onUnhandled = (reason) => unhandled.push(reason);
  process.on('unhandledRejection', onUnhandled);

  try {
    const { win } = createPreloadContext({ enableAdBlock: true });

    // Case 1: Original promise caught locally, wrapped window.pendingEarlyBrowse never awaited
    const ignoredError = new Error('early network abort');
    const localPromise = Promise.reject(ignoredError);
    localPromise.catch(() => {});
    win.pendingEarlyBrowse = localPromise;

    // Case 2: Consumer awaits window.pendingEarlyBrowse and still receives exact error
    const expectedError = new Error('early browse 503');
    win.pendingEarlyBrowse = Promise.reject(expectedError);
    await assert.rejects(() => win.pendingEarlyBrowse, expectedError);

    // Let microtasks flush
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.deepEqual(unhandled, []);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('preload catches filter exceptions without breaking JSON.parse and retries filtering after failure', () => {
  let failOnce = true;
  const win = {};
  const context = vm.createContext({
    ...filters,
    ...adFilters,
    stripAdditionalYouTubeAds(value) {
      if (failOnce) {
        failOnce = false;
        throw new Error('transient filter bug');
      }
      return adFilters.stripAdditionalYouTubeAds(value);
    },
    rememberChannel,
    installMediaDiagnostics,
    stripSponsoredQrCodePopups,
    HIDE_ENDSCREEN_CARDS_CONFIG_KEY,
    stripEndscreenCards,
    ENABLE_YOU_THERE_BLOCK_CONFIG_KEY,
    stripYouTherePrompts,
    configRead: (key) => key === 'enableAdBlock',
    document: { querySelector: () => null },
    window: win,
    console: { info() {}, log() {}, warn() {}, error() {} }
  });
  vm.runInContext(
    source.slice(source.indexOf('if (!window.__ytafPreloadExecuted)')),
    context
  );

  // Invalid JSON must still throw SyntaxError
  assert.throws(() => vm.runInContext('JSON.parse("{invalid")', context), {
    name: 'SyntaxError'
  });

  // Valid JSON succeeds even when filter throws, and object is NOT cached in WeakSet
  context.input = JSON.stringify(coldStartHomePayload());
  const parsed = vm.runInContext('JSON.parse(input)', context);
  const itemsAfterFailure =
    parsed.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer.content
      .sectionListRenderer.contents[0].shelfRenderer.content
      .horizontalListRenderer.items;
  assert.equal(itemsAfterFailure.length, 2);
  assert.equal(
    itemsAfterFailure[0].tileRenderer.contentType,
    'TILE_CONTENT_TYPE_VIDEO_AD'
  );

  // Assigning the same object to ytInitialData retries filtering now that the fault cleared
  win.ytInitialData = parsed;
  assert.deepEqual(
    JSON.parse(
      JSON.stringify(
        parsed.contents.tvBrowseRenderer.content.tvSurfaceContentRenderer
          .content.sectionListRenderer.contents[0].shelfRenderer.content
          .horizontalListRenderer.items
      )
    ),
    [normal]
  );
});


