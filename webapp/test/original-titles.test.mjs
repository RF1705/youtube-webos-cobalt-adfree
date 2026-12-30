import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import vm from 'node:vm';

import {
  ORIGINAL_VIDEO_TITLES_CONFIG_KEY,
  buildOembedUrl,
  createOembedClient,
  extractTileInfo,
  extractVideoIdFromUrl,
  extractWatchTitleEntries,
  installOriginalVideoTitles,
  isElementVisibleInViewport,
  parseRetryAfterMs
} from '../src/original-titles.mjs';
import {
  createOriginalTitlesResponseBridge,
  installOriginalTitlesPreload
} from '../src/original-titles-responses.mjs';

function createFakeClock(initialNow = 10000) {
  let current = initialNow;
  let nextId = 1;
  const timers = new Map();

  function setTimer(fn, ms) {
    const id = nextId++;
    timers.set(id, { fn, due: current + Math.max(0, Number(ms) || 0) });
    return id;
  }

  function clearTimer(id) {
    timers.delete(id);
  }

  function advance(ms) {
    const target = current + ms;
    while (true) {
      let earliestId = null;
      let earliest = null;
      for (const [id, entry] of timers.entries()) {
        if (entry.due <= target && (!earliest || entry.due < earliest.due)) {
          earliest = entry;
          earliestId = id;
        }
      }
      if (!earliest) {
        break;
      }
      timers.delete(earliestId);
      current = earliest.due;
      earliest.fn();
    }
    current = target;
  }

  return {
    now: () => current,
    setTimer,
    clearTimer,
    advance,
    pendingCount: () => timers.size
  };
}

function flushMicrotasks(ticks = 6) {
  let chain = Promise.resolve();
  for (let i = 0; i < ticks; i += 1) {
    chain = chain.then(() => {});
  }
  return chain;
}

function createTextNodeHost(initialText, { closestFn = null } = {}) {
  const textNode = { nodeType: 3, nodeValue: initialText, nextSibling: null };
  return {
    firstChild: textNode,
    isConnected: true,
    _textNode: textNode,
    get textContent() {
      return textNode.nodeValue;
    },
    set textContent(v) {
      textNode.nodeValue = String(v);
    },
    closest(sel) {
      return closestFn ? closestFn(sel) : null;
    }
  };
}

function createFakeTile({
  videoId,
  title,
  thumbUrl = `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`,
  rect = { top: 100, bottom: 300, left: 100, right: 400, width: 300, height: 200 },
  tag = 'ytlr-tile-renderer',
  useHref = false
}) {
  const titleEl = createTextNodeHost(title);
  const thumbEl = {
    style: {
      backgroundImage: useHref ? '' : `url("${thumbUrl}")`
    },
    querySelector() {
      return null;
    }
  };
  const linkEl = useHref
    ? {
        href: `https://www.youtube.com/watch?v=${videoId}`,
        textContent: title,
        getAttribute(name) {
          return name === 'href' ? this.href : null;
        }
      }
    : null;

  const tile = {
    localName: tag,
    tagName: tag.toUpperCase(),
    isConnected: true,
    _titleEl: titleEl,
    _thumbEl: thumbEl,
    _videoId: videoId,
    getBoundingClientRect() {
      return rect;
    },
    getAttribute() {
      return null;
    },
    querySelector(sel) {
      if (tag === 'yt-lockup-view-model') {
        if (sel === 'h3 yt-formatted-string') return titleEl;
        if (sel === 'ytlr-thumbnail-details') return useHref ? null : thumbEl;
        return null;
      }
      if (sel === 'ytlr-thumbnail-details') return thumbEl;
      if (sel === 'ytlr-tile-metadata-renderer yt-formatted-string') return titleEl;
      return null;
    },
    querySelectorAll(sel) {
      if (sel === 'a' && linkEl) return [linkEl];
      return [];
    }
  };
  return tile;
}

function createDomEnvironment({
  tiles = [],
  watchHosts = [],
  isWatch = false,
  hash = '',
  innerWidth = 1920,
  innerHeight = 1080,
  config = {}
} = {}) {
  const docListeners = new Map();
  const winListeners = new Map();
  const bodyClasses = new Set(isWatch ? ['WEB_PAGE_TYPE_WATCH'] : ['WEB_PAGE_TYPE_BROWSE']);
  let observerCount = 0;
  const activeObservers = [];

  class MockMutationObserver {
    constructor(cb) {
      this._cb = cb;
      this.connected = false;
      observerCount += 1;
    }
    observe() {
      this.connected = true;
      activeObservers.push(this);
    }
    disconnect() {
      this.connected = false;
      const idx = activeObservers.indexOf(this);
      if (idx >= 0) activeObservers.splice(idx, 1);
    }
    trigger(records) {
      if (this.connected) {
        this._cb(records);
      }
    }
  }

  const doc = {
    body: {
      classList: {
        contains: (cls) => bodyClasses.has(cls),
        add: (cls) => bodyClasses.add(cls),
        remove: (cls) => bodyClasses.delete(cls)
      }
    },
    documentElement: {},
    addEventListener(type, fn) {
      if (!docListeners.has(type)) docListeners.set(type, new Set());
      docListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      docListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of Array.from(docListeners.get(event.type) || [])) {
        fn(event);
      }
    },
    querySelectorAll(sel) {
      if (sel.includes('ytlr-tile-renderer')) return tiles;
      if (sel.includes('ytlr-video-title-tray')) return watchHosts;
      return [];
    },
    getElementById() {
      return null;
    }
  };

  const win = {
    innerWidth,
    innerHeight,
    location: { hash, href: `https://www.youtube.com/tv${hash}`, search: '' },
    MutationObserver: MockMutationObserver,
    addEventListener(type, fn) {
      if (!winListeners.has(type)) winListeners.set(type, new Set());
      winListeners.get(type).add(fn);
    },
    removeEventListener(type, fn) {
      winListeners.get(type)?.delete(fn);
    },
    dispatchEvent(event) {
      for (const fn of Array.from(winListeners.get(event.type) || [])) {
        fn(event);
      }
    }
  };

  doc.defaultView = win;

  const state = {
    enableOriginalVideoTitles: false,
    enableDeArrow: false,
    enableDeArrowTitles: true,
    ...config
  };

  function setConfig(key, value) {
    state[key] = value;
    doc.dispatchEvent({ type: 'ytaf-config-changed', detail: { key, value } });
  }

  return {
    doc,
    win,
    state,
    setConfig,
    tiles,
    watchHosts,
    docListeners,
    winListeners,
    getObserverCount: () => observerCount,
    getActiveObservers: () => activeObservers
  };
}

test('buildOembedUrl and parseRetryAfterMs handle valid and edge inputs', () => {
  assert.equal(
    buildOembedUrl('dQw4w9WgXcQ'),
    'https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ'
  );

  assert.equal(parseRetryAfterMs('5', 1000, 60000), 5000);
  assert.equal(parseRetryAfterMs('2.5', 1000, 60000), 2500);
  assert.equal(parseRetryAfterMs('0', 1000, 60000), 0);
  assert.equal(parseRetryAfterMs('999', 1000, 60000), 60000);
  assert.equal(parseRetryAfterMs('', 1000, 60000), null);
  assert.equal(parseRetryAfterMs('not-a-number', 1000, 60000), null);
  assert.equal(
    parseRetryAfterMs('Sun, 27 Dec 2026 21:00:10 GMT', Date.parse('Sun, 27 Dec 2026 21:00:00 GMT'), 60000),
    10000
  );
});

test('default disabled state performs zero fetches and attaches zero observers or extra listeners', () => {
  const tile = createFakeTile({ videoId: 'dQw4w9WgXcQ', title: 'Título Traduzido' });
  const env = createDomEnvironment({
    tiles: [tile],
    config: { enableOriginalVideoTitles: false }
  });
  let fetches = 0;

  const controller = installOriginalVideoTitles({
    readConfig: (k) => env.state[k],
    doc: env.doc,
    win: env.win,
    requestOembed() {
      fetches += 1;
      return { promise: Promise.resolve({ ok: true, status: 200, title: 'Original' }), abort() {} };
    }
  });

  assert.equal(controller.isEnabled(), false);
  assert.equal(fetches, 0);
  assert.equal(env.getObserverCount(), 0);
  assert.equal(env.getActiveObservers().length, 0);
  assert.equal(env.docListeners.get('keydown')?.size || 0, 0);
  assert.equal(env.winListeners.get('hashchange')?.size || 0, 0);
  assert.equal(env.win.__ytafOnDeArrowTitleUpdate, undefined);
  assert.equal(tile._titleEl.textContent, 'Título Traduzido');

  controller.dispose();
});

test('visible-first priority queue, concurrency cap, and priority upgrade work accurately', async () => {
  const clock = createFakeClock();
  const started = [];
  const deferreds = [];
  let inFlight = 0;
  let peakInFlight = 0;

  const client = createOembedClient({
    maxConcurrent: 2,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    requestOembed(_url, { videoId }) {
      started.push(videoId);
      inFlight += 1;
      peakInFlight = Math.max(peakInFlight, inFlight);
      let resolveReq;
      const promise = new Promise((resolve) => {
        resolveReq = (res) => {
          inFlight -= 1;
          resolve(res);
        };
      });
      deferreds.push({ videoId, resolveReq });
      return { promise, abort() {} };
    }
  });

  // Batch has off-screen items BEFORE visible items; visible items must run first.
  const resultsPromise = Promise.all(
    client.enqueueBatch([
      { videoId: 'offscreen01', visible: false },
      { videoId: 'offscreen02', visible: false },
      { videoId: 'visible0001', visible: true },
      { videoId: 'visible0002', visible: true },
      { videoId: 'visible0003', visible: true }
    ])
  );

  assert.deepEqual(started, ['visible0001', 'visible0002']);
  assert.equal(peakInFlight, 2);

  // Upgrade offscreen02 to visible while queued so it jumps ahead of offscreen01.
  const upgradedPromise = client.lookup('offscreen02', { visible: true });

  // Finish visible0001 -> visible0003 should start next.
  deferreds.shift().resolveReq({ ok: true, status: 200, title: 'Visible 1' });
  await flushMicrotasks();
  assert.deepEqual(started, ['visible0001', 'visible0002', 'visible0003']);
  assert.equal(peakInFlight, 2);

  // Finish visible0002 -> upgraded offscreen02 should start ahead of offscreen01!
  deferreds.shift().resolveReq({ ok: true, status: 200, title: 'Visible 2' });
  await flushMicrotasks();
  assert.deepEqual(started, ['visible0001', 'visible0002', 'visible0003', 'offscreen02']);

  // Finish remaining requests.
  while (deferreds.length) {
    const next = deferreds.shift();
    next.resolveReq({ ok: true, status: 200, title: `Title ${next.videoId}` });
    await flushMicrotasks();
  }

  assert.deepEqual(started, [
    'visible0001',
    'visible0002',
    'visible0003',
    'offscreen02',
    'offscreen01'
  ]);
  assert.equal(peakInFlight, 2);
  assert.equal(await upgradedPromise, 'Title offscreen02');
  const all = await resultsPromise;
  assert.equal(all[2], 'Visible 1');
  assert.equal(all[0], 'Title offscreen01');
});

test('in-flight deduplication, LRU cache hits, bounded eviction, and negative caching on 401/403/404', async () => {
  const clock = createFakeClock();
  const requests = [];
  const responses = {
    vid00000001: { ok: true, status: 200, title: 'Original One' },
    vid00000002: { ok: true, status: 200, title: 'Original Two' },
    vid00000003: { ok: true, status: 200, title: 'Original Three' },
    vid00000004: { ok: true, status: 200, title: 'Original Four' },
    vid40100000: { ok: false, status: 401 },
    vid40400000: { ok: false, status: 404 },
    vidEmpty000: { ok: true, status: 200, title: '   ' }
  };

  let holdFirst;
  const client = createOembedClient({
    maxConcurrent: 3,
    cacheLimit: 3,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    requestOembed(_url, { videoId }) {
      requests.push(videoId);
      if (videoId === 'vid00000001' && requests.length === 1) {
        return {
          promise: new Promise((resolve) => {
            holdFirst = () => resolve(responses[videoId]);
          }),
          abort() {}
        };
      }
      return { promise: Promise.resolve(responses[videoId]), abort() {} };
    }
  });

  // Concurrent lookups for the same videoId deduplicate into a single fetch.
  const p1a = client.lookup('vid00000001', { visible: true });
  const p1b = client.lookup('vid00000001', { visible: true });
  assert.equal(requests.filter((id) => id === 'vid00000001').length, 1);
  holdFirst();
  assert.deepEqual(await Promise.all([p1a, p1b]), ['Original One', 'Original One']);

  // Cache hit does not issue a second fetch.
  assert.equal(await client.lookup('vid00000001'), 'Original One');
  assert.equal(requests.length, 1);

  // Fill cache to limit (3), touch vid00000001 so vid00000002 becomes LRU, then insert vid00000004.
  assert.equal(await client.lookup('vid00000002'), 'Original Two');
  assert.equal(await client.lookup('vid00000003'), 'Original Three');
  assert.equal(await client.lookup('vid00000001'), 'Original One'); // promotes vid00000001
  assert.equal(await client.lookup('vid00000004'), 'Original Four'); // evicts vid00000002

  assert.equal(client.getStats().cacheSize, 3);
  assert.equal(client.getCached('vid00000002').hit, false);
  assert.equal(client.getCached('vid00000001').hit, true);

  // Negative caching on 401, 404, and empty title.
  assert.equal(await client.lookup('vid40100000'), null);
  assert.equal(await client.lookup('vid40400000'), null);
  assert.equal(await client.lookup('vidEmpty000'), null);
  const countAfterNegatives = requests.length;

  assert.equal(await client.lookup('vid40100000'), null);
  assert.equal(await client.lookup('vid40400000'), null);
  assert.equal(await client.lookup('vidEmpty000'), null);
  assert.equal(requests.length, countAfterNegatives, 'Negative outcomes must be cached without re-fetching');
});

test('HTTP 429 applies global exponential backoff, respects Retry-After, pauses queue, and re-queues item', async () => {
  const clock = createFakeClock(50000);
  const calls = [];
  let attemptA = 0;

  const client = createOembedClient({
    maxConcurrent: 2,
    baseBackoffMs: 2000,
    maxBackoffMs: 10000,
    maxRateLimitRetries: 3,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    requestOembed(_url, { videoId }) {
      calls.push({ videoId, at: clock.now() });
      if (videoId === 'rateLimit01') {
        attemptA += 1;
        if (attemptA === 1) {
          return { promise: Promise.resolve({ ok: false, status: 429, rateLimited: true }), abort() {} };
        }
        if (attemptA === 2) {
          return {
            promise: Promise.resolve({ ok: false, status: 429, rateLimited: true, retryAfter: '5' }),
            abort() {}
          };
        }
        return { promise: Promise.resolve({ ok: true, status: 200, title: 'Recovered Title' }), abort() {} };
      }
      return { promise: Promise.resolve({ ok: true, status: 200, title: 'Second Video' }), abort() {} };
    }
  });

  const pA = client.lookup('rateLimit01', { visible: true });
  await flushMicrotasks();
  assert.equal(calls.length, 1);
  assert.equal(client.getStats().cooldownUntil, 52000); // 1st 429 -> 2000ms exponential backoff

  // Enqueue another item during cooldown: must stay paused until cooldown lifts.
  const pB = client.lookup('queuedAfter', { visible: true });
  clock.advance(1500);
  await flushMicrotasks();
  assert.equal(calls.length, 1, 'Queue must remain paused during 429 cooldown');

  // Advance past 2000ms cooldown -> re-queued item + second item dispatch.
  clock.advance(500);
  await flushMicrotasks();
  assert.equal(calls.length, 3);
  assert.equal(await pB, 'Second Video');
  // 2nd 429 returned Retry-After: 5 -> cooldown extended by 5000ms to 57000.
  assert.equal(client.getStats().cooldownUntil, 57000);

  clock.advance(4999);
  await flushMicrotasks();
  assert.equal(calls.length, 3, 'Must wait full Retry-After window');

  clock.advance(1);
  await flushMicrotasks();
  assert.equal(await pA, 'Recovered Title');
  assert.equal(client.getStats().rateLimitAttempts, 0, 'Success resets backoff attempts');
});

test('transient 5xx / network errors perform at most one delayed retry without tight retry loops', async () => {
  const clock = createFakeClock(1000);
  const attempts = { recover500x: 0, fail500xxxx: 0 };

  const client = createOembedClient({
    transientRetryDelayMs: 3000,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer,
    requestOembed(_url, { videoId }) {
      attempts[videoId] += 1;
      if (videoId === 'recover500x' && attempts[videoId] === 2) {
        return { promise: Promise.resolve({ ok: true, status: 200, title: 'Recovered 500' }), abort() {} };
      }
      return { promise: Promise.resolve({ ok: false, status: 503, transient: true }), abort() {} };
    }
  });

  const pRecover = client.lookup('recover500x', { visible: true });
  const pFail = client.lookup('fail500xxxx', { visible: true });
  await flushMicrotasks();
  assert.equal(attempts.recover500x, 1);
  assert.equal(attempts.fail500xxxx, 1);

  // No retry before transientRetryDelayMs elapses.
  clock.advance(2999);
  await flushMicrotasks();
  assert.equal(attempts.recover500x, 1);
  assert.equal(attempts.fail500xxxx, 1);

  // Exactly one retry after cooldown.
  clock.advance(1);
  await flushMicrotasks();
  assert.equal(await pRecover, 'Recovered 500');
  assert.equal(await pFail, null);
  assert.equal(attempts.recover500x, 2);
  assert.equal(attempts.fail500xxxx, 2);

  // Subsequent lookup for permanently failed 5xx must not trigger a tight retry loop.
  assert.equal(await client.lookup('fail500xxxx', { visible: true }), null);
  assert.equal(attempts.fail500xxxx, 2);
});

test('DeArrow crowdsourced titles take precedence and skip /oembed; /oembed applies when DeArrow has no title or is off', async () => {
  const tileCrowd = createFakeTile({ videoId: 'crowd111111', title: 'DeArrow Clean Title' });
  const tilePendingToNone = createFakeTile({ videoId: 'none2222222', title: 'Título Traduzido' });
  const tilePendingToCrowd = createFakeTile({ videoId: 'crowd333333', title: 'Clickbait' });

  const env = createDomEnvironment({
    tiles: [tileCrowd, tilePendingToNone, tilePendingToCrowd],
    config: {
      enableOriginalVideoTitles: true,
      enableDeArrow: true,
      enableDeArrowTitles: true
    }
  });

  const deArrowStatusMap = new Map([
    ['crowd111111', 'crowdsourced'],
    ['none2222222', 'pending'],
    ['crowd333333', 'pending']
  ]);
  env.win.__ytafDeArrowTitleStatus = (id) => deArrowStatusMap.get(id) || 'none';

  const fetchedIds = [];
  const controller = installOriginalVideoTitles({
    readConfig: (k) => env.state[k],
    doc: env.doc,
    win: env.win,
    scanDebounceMs: 0,
    requestOembed(_url, { videoId }) {
      fetchedIds.push(videoId);
      return {
        promise: Promise.resolve({
          ok: true,
          status: 200,
          title: `Original ${videoId}`
        }),
        abort() {}
      };
    }
  });

  await flushMicrotasks();
  // crowd111111 is crowdsourced -> skipped; pending items wait for DeArrow resolution -> 0 fetches so far!
  assert.deepEqual(fetchedIds, []);
  assert.equal(tileCrowd._titleEl.textContent, 'DeArrow Clean Title');

  // DeArrow finishes resolving: none2222222 has no title, crowd333333 gets a crowdsourced title.
  deArrowStatusMap.set('none2222222', 'none');
  deArrowStatusMap.set('crowd333333', 'crowdsourced');
  tilePendingToCrowd._titleEl.textContent = 'DeArrow Winner';
  env.win.__ytafOnDeArrowTitleUpdate('none2222222');
  await flushMicrotasks();

  assert.deepEqual(fetchedIds, ['none2222222']);
  assert.equal(tilePendingToNone._titleEl.textContent, 'Original none2222222');
  assert.equal(tileCrowd._titleEl.textContent, 'DeArrow Clean Title');
  assert.equal(tilePendingToCrowd._titleEl.textContent, 'DeArrow Winner');

  // When DeArrow titles are turned OFF, /oembed now applies to the remaining tiles.
  env.setConfig('enableDeArrowTitles', false);
  await flushMicrotasks();
  assert.equal(tileCrowd._titleEl.textContent, 'Original crowd111111');
  assert.equal(tilePendingToCrowd._titleEl.textContent, 'Original crowd333333');

  controller.dispose();
});

test('DOM replacement preserves text node, supports yt-lockup-view-model & watch page, and restores cleanly on toggle-off', async () => {
  const tile = createFakeTile({
    videoId: 'tileVid0001',
    title: 'Título Traduzido TV'
  });
  const lockup = createFakeTile({
    videoId: 'lockup00002',
    title: 'Título Lockup Traduzido',
    tag: 'yt-lockup-view-model',
    useHref: true
  });
  const unchangedTile = createFakeTile({
    videoId: 'sameTitle03',
    title: 'Already Original'
  });
  const watchTitleEl = createTextNodeHost('Título Watch Traduzido');
  const watchButtonTextEl = createTextNodeHost('Like', {
    closestFn: (sel) => (sel.includes('ytlr-button') ? {} : null)
  });
  const watchHost = {
    querySelectorAll(sel) {
      return sel.includes('yt-formatted-string') ? [watchButtonTextEl, watchTitleEl] : [];
    }
  };

  const env = createDomEnvironment({
    tiles: [tile, lockup, unchangedTile],
    watchHosts: [watchHost],
    isWatch: true,
    hash: '#/watch?v=watchVid004',
    config: { enableOriginalVideoTitles: false }
  });

  let abortedCount = 0;
  let holdPendingResolve = null;

  const titles = {
    tileVid0001: 'Original TV Title',
    lockup00002: 'Original Lockup Title',
    sameTitle03: 'Already Original',
    watchVid004: 'Original Watch Title'
  };

  const fetched = [];
  const controller = installOriginalVideoTitles({
    readConfig: (k) => env.state[k],
    doc: env.doc,
    win: env.win,
    scanDebounceMs: 0,
    requestOembed(_url, { videoId }) {
      fetched.push(videoId);
      if (videoId === 'pending0005') {
        return {
          promise: new Promise((resolve) => {
            holdPendingResolve = resolve;
          }),
          abort() {
            abortedCount += 1;
          }
        };
      }
      return {
        promise: Promise.resolve({ ok: true, status: 200, title: titles[videoId] }),
        abort() {
          abortedCount += 1;
        }
      };
    }
  });

  assert.equal(fetched.length, 0);

  // Toggle ON live.
  env.setConfig('enableOriginalVideoTitles', true);
  await flushMicrotasks();

  assert.equal(tile._titleEl.textContent, 'Original TV Title');
  assert.equal(tile._titleEl.firstChild, tile._titleEl._textNode, 'Must preserve single text node');
  assert.equal(lockup._titleEl.textContent, 'Original Lockup Title');
  assert.equal(unchangedTile._titleEl.textContent, 'Already Original');
  assert.equal(watchTitleEl.textContent, 'Original Watch Title');
  assert.equal(watchButtonTextEl.textContent, 'Like', 'Must not overwrite button text in watch header');

  // Add a pending tile and simulate DeArrow taking over lockup before toggle-off.
  const pendingTile = createFakeTile({ videoId: 'pending0005', title: 'Pending Translated' });
  env.tiles.push(pendingTile);
  env.getActiveObservers()[0].trigger([{ target: env.doc.body }]);
  await flushMicrotasks();
  assert.ok(fetched.includes('pending0005'));

  // Simulate another feature (e.g. DeArrow or tile recycling) modifying lockup title.
  lockup._titleEl.textContent = 'External Title Override';

  // Toggle OFF: must abort pending XHR, disconnect observer, restore our rewritten nodes,
  // and NOT clobber lockup's externally overridden text.
  env.setConfig('enableOriginalVideoTitles', false);
  assert.equal(abortedCount, 1);
  assert.equal(env.getActiveObservers().length, 0);
  assert.equal(tile._titleEl.textContent, 'Título Traduzido TV');
  assert.equal(watchTitleEl.textContent, 'Título Watch Traduzido');
  assert.equal(lockup._titleEl.textContent, 'External Title Override');
  assert.equal(pendingTile._titleEl.textContent, 'Pending Translated');

  // Late resolution of aborted request must not touch DOM.
  if (holdPendingResolve) {
    holdPendingResolve({ ok: true, status: 200, title: 'Late Title' });
    await flushMicrotasks();
  }
  assert.equal(pendingTile._titleEl.textContent, 'Pending Translated');

  // Toggle back ON: cached titles apply immediately with zero extra fetches for them.
  const countBeforeReEnable = fetched.length;
  env.tiles.pop(); // remove pending0005
  env.setConfig('enableOriginalVideoTitles', true);
  await flushMicrotasks();
  assert.equal(fetched.length, countBeforeReEnable);
  assert.equal(tile._titleEl.textContent, 'Original TV Title');
  assert.equal(watchTitleEl.textContent, 'Original Watch Title');

  controller.dispose();
});

test('default XHR transport calls same-origin /oembed, handles Retry-After, and aborts cleanly', async () => {
  const clock = createFakeClock(2000);
  const xhrs = [];

  class MockXHR {
    constructor() {
      this.status = 0;
      this.responseText = '';
      this.headers = {};
      this.aborted = false;
      xhrs.push(this);
    }
    open(method, url) {
      this.method = method;
      this.url = url;
    }
    getResponseHeader(name) {
      return this.headers[String(name).toLowerCase()] ?? null;
    }
    send() {}
    abort() {
      this.aborted = true;
      if (this.onabort) this.onabort();
    }
  }

  const client = createOembedClient({
    win: { XMLHttpRequest: MockXHR },
    timeoutMs: 8000,
    now: clock.now,
    setTimer: clock.setTimer,
    clearTimer: clock.clearTimer
  });

  const p1 = client.lookup('dQw4w9WgXcQ', { visible: true });
  assert.equal(xhrs.length, 1);
  assert.equal(xhrs[0].method, 'GET');
  assert.equal(
    xhrs[0].url,
    'https://www.youtube.com/oembed?format=json&url=https%3A%2F%2Fwww.youtube.com%2Fwatch%3Fv%3DdQw4w9WgXcQ'
  );
  assert.equal(xhrs[0].timeout, 8000);

  xhrs[0].status = 200;
  xhrs[0].responseText = JSON.stringify({ title: 'Rick Astley - Never Gonna Give You Up' });
  xhrs[0].onload();
  assert.equal(await p1, 'Rick Astley - Never Gonna Give You Up');

  // Verify 429 Retry-After header parsing via XHR.
  const p2 = client.lookup('abcdefghijk', { visible: true });
  assert.equal(xhrs.length, 2);
  xhrs[1].status = 429;
  xhrs[1].headers['retry-after'] = '7';
  xhrs[1].onload();
  await flushMicrotasks();
  assert.equal(client.getStats().cooldownUntil, 9000);

  // Cancel pending drains and clears timers.
  client.cancelPending();
  assert.equal(await p2, null);
  assert.equal(clock.pendingCount(), 0);
});

test('extractVideoIdFromUrl, extractTileInfo, extractWatchTitleEntries, and isElementVisibleInViewport helpers', () => {
  assert.equal(
    extractVideoIdFromUrl('https://i.ytimg.com/vi_webp/dQw4w9WgXcQ/hqdefault.webp'),
    'dQw4w9WgXcQ'
  );
  assert.equal(
    extractVideoIdFromUrl('https://dearrow-thumb.ajay.app/api/v1/getThumbnail?videoID=abcdefghijk&time=5'),
    'abcdefghijk'
  );
  assert.equal(
    extractVideoIdFromUrl('blob:https://www.youtube.com/123', () => 'blobVid0001'),
    'blobVid0001'
  );

  const offscreenTile = createFakeTile({
    videoId: 'offscreen99',
    title: 'Off',
    rect: { top: 1400, bottom: 1600, left: 0, right: 300, width: 300, height: 200 }
  });
  assert.equal(isElementVisibleInViewport(offscreenTile, { innerWidth: 1920, innerHeight: 1080 }), false);
  assert.equal(extractTileInfo(offscreenTile)?.videoId, 'offscreen99');

  const env = createDomEnvironment({ isWatch: false, hash: '#/watch?v=dQw4w9WgXcQ' });
  assert.deepEqual(extractWatchTitleEntries(env.win, env.doc), []);
});

test('config.js defaults enableOriginalVideoTitles to false, locales cover all 29 languages, and UI/main wire it', async () => {
  const configSrc =
    readFileSync(new URL('../src/config.js', import.meta.url), 'utf8').replace(
      /export function /g,
      'function '
    ) + '\nthis.api = { configRead, configWrite };';
  const storage = {};
  const ctx = vm.createContext({
    window: { localStorage: storage, dispatchEvent() {} },
    document: { dispatchEvent() {} },
    CustomEvent: class {},
    console: { info() {}, warn() {}, error() {} }
  });
  vm.runInContext(`'use strict';\n${configSrc}`, ctx);

  assert.equal(ctx.api.configRead(ORIGINAL_VIDEO_TITLES_CONFIG_KEY), false);
  ctx.api.configWrite(ORIGINAL_VIDEO_TITLES_CONFIG_KEY, true);
  assert.equal(ctx.api.configRead(ORIGINAL_VIDEO_TITLES_CONFIG_KEY), true);
  assert.equal(
    JSON.parse(storage['ytaf-configuration-cobalt-adfree-v2']).enableOriginalVideoTitles,
    true
  );

  const uiSrc = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  assert.match(uiSrc, /registerSetting\('originalVideoTitles'/);
  assert.match(uiSrc, /__original_video_titles/);
  assert.match(uiSrc, /enableOriginalVideoTitles/);

  const mainSrc = readFileSync(new URL('../src/adblock-main.js', import.meta.url), 'utf8');
  assert.match(mainSrc, /installOriginalVideoTitles/);

  const langDir = new URL('../src/languages/', import.meta.url);
  const langFiles = readdirSync(langDir).filter(
    (f) => f.endsWith('.js') && f !== 'index.js'
  );
  assert.equal(langFiles.length, 29);

  const loaded = new Map();
  for (const file of langFiles) {
    const mod = await import(new URL(file, langDir));
    const code = file.slice(0, -3);
    const val = mod.default?.ui?.originalVideoTitles;
    assert.ok(typeof val === 'string' && val.trim().length > 0, `Missing translation in ${code}`);
    loaded.set(code, val);
  }
  assert.equal(loaded.get('en'), 'Original video titles');
  assert.equal(loaded.get('pt'), 'Títulos originais dos vídeos');
  assert.equal(loaded.get('pt-br'), 'Títulos originais dos vídeos');
});

test('real dearrow/index.js title-status hooks coordinate cleanly with installOriginalVideoTitles', async () => {
  const stripModuleSyntax = (code) =>
    code
      .replace(/^\s*import\s+[^;]+;\s*$/gm, '')
      .replace(/^\s*export\s+\{[^}]*\}\s+from\s+['"][^'"]+['"];\s*$/gm, '')
      .replace(/^\s*export\s+(?=(?:async\s+)?(?:function|const|let|var|class)\b)/gm, '');

  const tileCrowd = createFakeTile({ videoId: 'crowdVid001', title: 'Clickbait Crowd' });
  const tilePlain = createFakeTile({ videoId: 'plainVid002', title: 'Título Traduzido' });
  const env = createDomEnvironment({
    tiles: [tileCrowd, tilePlain],
    config: {
      enableDeArrow: true,
      enableDeArrowTitles: true,
      enableDeArrowThumbnails: false,
      enableOriginalVideoTitles: true
    }
  });

  class DeArrowXHR {
    open(_m, url) {
      this.url = url;
    }
    send() {
      setTimeout(() => {
        if (this.url.includes('crowdVid001')) {
          this.status = 200;
          this.responseText = JSON.stringify({
            titles: [{ title: 'Crowdsourced Clean Title', votes: 5 }],
            thumbnails: []
          });
        } else {
          this.status = 404;
          this.responseText = '{}';
        }
        if (this.onload) this.onload();
      }, 0);
    }
    abort() {}
  }

  const deArrowCtx = vm.createContext({
    window: env.win,
    document: env.doc,
    XMLHttpRequest: DeArrowXHR,
    Image: class {},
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
    console: { info() {}, log() {}, warn() {}, error() {}, debug() {} }
  });

  vm.runInContext(
    `
    const __aliases = { dearrowCrowdTitles: 'enableDeArrowTitles', dearrowCrowdThumbnails: 'enableDeArrowThumbnails' };
    const __fixed = { dearrowTitleFormatting: 'disable', dearrowCleanEmojis: false, dearrowThumbnailFallback: 'original', dearrowShowBadge: false, upgradeThumbnails: false };
    function configRead(key) {
      if (Object.prototype.hasOwnProperty.call(__fixed, key)) return __fixed[key];
      return window.__state[__aliases[key] || key];
    }
    function configAddChangeListener(key, cb) {
      if (Object.prototype.hasOwnProperty.call(__fixed, key)) return;
      document.addEventListener('ytaf-config-changed', (e) => {
        if (e.detail && e.detail.key === (__aliases[key] || key)) cb();
      });
    }
    `,
    deArrowCtx
  );
  env.win.__state = env.state;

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
  for (const file of files) {
    let code = stripModuleSyntax(readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8'));
    if (file === 'dearrow/constants.js') {
      code = code.replace('const SWEEP_DELAY = 300;', 'const SWEEP_DELAY = 10;');
    }
    vm.runInContext(code, deArrowCtx, { filename: file });
  }

  // Trigger DeArrow seeding of the two tiles (simulating an InnerTube browse response).
  deArrowCtx.applyDeArrow({
    contents: [
      { tileRenderer: { contentType: 'TILE_CONTENT_TYPE_VIDEO', contentId: 'crowdVid001' } },
      { tileRenderer: { contentType: 'TILE_CONTENT_TYPE_VIDEO', contentId: 'plainVid002' } }
    ]
  });

  const oembedFetches = [];
  const controller = installOriginalVideoTitles({
    readConfig: (k) => env.state[k],
    doc: env.doc,
    win: env.win,
    scanDebounceMs: 0,
    requestOembed(_url, { videoId }) {
      oembedFetches.push(videoId);
      return {
        promise: Promise.resolve({ ok: true, status: 200, title: `Original ${videoId}` }),
        abort() {}
      };
    }
  });

  await new Promise((r) => setTimeout(r, 60));

  assert.equal(tileCrowd._titleEl.textContent, 'Crowdsourced Clean Title');
  assert.equal(tilePlain._titleEl.textContent, 'Original plainVid002');
  assert.deepEqual(oembedFetches, ['plainVid002'], 'Must skip /oembed for DeArrow-handled video');

  controller.dispose();
});

test('Cobalt 25 Search yt-lockup-view-model extracts videoId from thumbnail image and mutates yt-core-attributed-string', async () => {
  const titleEl1 = createTextNodeHost("J'ai recréé des jeux vidéo dans la vraie vie !");
  const thumbImage1 = {
    style: {
      backgroundImage: 'url("https://i.ytimg.com/vi/0e3GPea1Tyg/hqdefault.jpg")'
    }
  };
  const lockup1 = {
    localName: 'yt-lockup-view-model',
    tagName: 'YT-LOCKUP-VIEW-MODEL',
    isConnected: true,
    getBoundingClientRect: () => ({ top: 100, bottom: 320, left: 60, right: 440, width: 380, height: 220 }),
    getAttribute: () => null,
    querySelector(sel) {
      if (sel === 'yt-lockup-metadata-view-model > yt-core-attributed-string') return titleEl1;
      if (sel === 'thumbnail image') return thumbImage1;
      return null;
    },
    querySelectorAll() {
      return [];
    }
  };

  // Second lockup where videoId comes from __instance.props.data.contentId before thumbnail paints.
  const titleEl2 = createTextNodeHost('Le dernier à quitter cette villa peut la garder');
  const lockup2 = {
    localName: 'yt-lockup-view-model',
    tagName: 'YT-LOCKUP-VIEW-MODEL',
    isConnected: true,
    __instance: {
      props: {
        data: {
          contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
          contentId: 'mrBeast0002'
        }
      }
    },
    getBoundingClientRect: () => ({ top: 100, bottom: 320, left: 480, right: 860, width: 380, height: 220 }),
    getAttribute: () => null,
    querySelector(sel) {
      if (sel === 'yt-lockup-metadata-view-model > yt-core-attributed-string') return titleEl2;
      return null;
    },
    querySelectorAll() {
      return [];
    }
  };

  const env = createDomEnvironment({
    tiles: [lockup1, lockup2],
    config: { enableOriginalVideoTitles: true }
  });

  const fetched = [];
  const controller = installOriginalVideoTitles({
    readConfig: (k) => env.state[k],
    doc: env.doc,
    win: env.win,
    scanDebounceMs: 0,
    requestOembed(_url, { videoId }) {
      fetched.push(videoId);
      const map = {
        '0e3GPea1Tyg': '$456,000 Squid Game In Real Life!',
        mrBeast0002: 'Last To Leave This House Keeps It'
      };
      return {
        promise: Promise.resolve({ ok: true, status: 200, title: map[videoId] }),
        abort() {}
      };
    }
  });

  await flushMicrotasks();
  assert.deepEqual(fetched, ['0e3GPea1Tyg', 'mrBeast0002']);
  assert.equal(titleEl1.textContent, '$456,000 Squid Game In Real Life!');
  assert.equal(titleEl1.firstChild, titleEl1._textNode, 'Must preserve single text node');
  assert.equal(titleEl2.textContent, 'Last To Leave This House Keeps It');

  // Toggle OFF restores French titles cleanly.
  env.setConfig('enableOriginalVideoTitles', false);
  assert.equal(titleEl1.textContent, "J'ai recréé des jeux vidéo dans la vraie vie !");
  assert.equal(titleEl2.textContent, 'Le dernier à quitter cette villa peut la garder');

  controller.dispose();
});

test('playlist and mix tiles are excluded by contentId/contentType guard even when thumbnail carries a videoId', () => {
  const playlistTile = createFakeTile({
    videoId: '0e3GPea1Tyg',
    title: 'My Favorite Playlist'
  });
  playlistTile.__instance = {
    props: {
      data: {
        contentId: 'PL1234567890abcdef'
      }
    }
  };
  assert.equal(extractTileInfo(playlistTile), null);

  const mixLockup = {
    localName: 'yt-lockup-view-model',
    tagName: 'YT-LOCKUP-VIEW-MODEL',
    __instance: {
      props: {
        data: {
          contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
          contentId: 'RD0e3GPea1Tyg'
        }
      }
    },
    getAttribute: () => null,
    querySelector(sel) {
      if (sel === 'yt-lockup-metadata-view-model > yt-core-attributed-string') {
        return createTextNodeHost('Mix - MrBeast');
      }
      if (sel === 'thumbnail image') {
        return { style: { backgroundImage: 'url("https://i.ytimg.com/vi/0e3GPea1Tyg/hqdefault.jpg")' } };
      }
      return null;
    },
    querySelectorAll: () => []
  };
  assert.equal(extractTileInfo(mixLockup), null);
});

test('array-like MutationObserver records and Cobalt 25 watch yt-core-attributed-string work cleanly', async () => {
  const watchChannelEl = createTextNodeHost('MrBeast', {
    closestFn: (sel) => (sel.includes('ytlr-channel-renderer') ? {} : null)
  });
  const watchFactoidEl = createTextNodeHost('100M views', {
    closestFn: (sel) => (sel.includes('ytlr-factoid-renderer') ? {} : null)
  });
  const watchTitleEl = createTextNodeHost('Titre Watch FR');
  const watchHost = {
    querySelectorAll(sel) {
      return sel.includes('yt-core-attributed-string')
        ? [watchChannelEl, watchFactoidEl, watchTitleEl]
        : [];
    }
  };

  const env = createDomEnvironment({
    tiles: [],
    watchHosts: [watchHost],
    isWatch: true,
    hash: '#/watch?v=watchC25001',
    config: { enableOriginalVideoTitles: true }
  });

  const fetched = [];
  const controller = installOriginalVideoTitles({
    readConfig: (k) => env.state[k],
    doc: env.doc,
    win: env.win,
    scanDebounceMs: 0,
    requestOembed(_url, { videoId }) {
      fetched.push(videoId);
      return {
        promise: Promise.resolve({ ok: true, status: 200, title: `Original ${videoId}` }),
        abort() {}
      };
    }
  });

  await flushMicrotasks();
  assert.equal(watchTitleEl.textContent, 'Original watchC25001');
  assert.equal(watchChannelEl.textContent, 'MrBeast');
  assert.equal(watchFactoidEl.textContent, '100M views');

  // Add a new Cobalt 25 lockup and deliver a non-Array array-like MutationRecordList.
  const lateTitleEl = createTextNodeHost('Titre Tardif');
  env.tiles.push({
    localName: 'yt-lockup-view-model',
    tagName: 'YT-LOCKUP-VIEW-MODEL',
    isConnected: true,
    getBoundingClientRect: () => ({ top: 100, bottom: 300, left: 0, right: 300, width: 300, height: 200 }),
    getAttribute: () => null,
    querySelector(sel) {
      if (sel === 'yt-lockup-metadata-view-model > yt-core-attributed-string') return lateTitleEl;
      if (sel === 'thumbnail image') {
        return { style: { backgroundImage: 'url("https://i.ytimg.com/vi/lateVid0001/hqdefault.jpg")' } };
      }
      return null;
    },
    querySelectorAll: () => []
  });

  const arrayLikeRecords = { 0: { target: env.doc.body }, length: 1 };
  assert.equal(Array.isArray(arrayLikeRecords), false);
  env.getActiveObservers()[0].trigger(arrayLikeRecords);
  await flushMicrotasks();

  assert.equal(lateTitleEl.textContent, 'Original lateVid0001');
  assert.deepEqual(fetched, ['watchC25001', 'lateVid0001']);

  controller.dispose();
});

test('InnerTube tileRenderer and lockupViewModel response patching respects opt-in, cache, DeArrow precedence, and unpatchResponses', async () => {
  const state = {
    enableOriginalVideoTitles: false,
    enableDeArrow: true,
    enableDeArrowTitles: true
  };
  const deArrowStatus = new Map([
    ['crowdResp01', 'crowdsourced'],
    ['tileResp002', 'none'],
    ['lockResp003', 'none']
  ]);

  const win = {
    __ytafDeArrowTitleStatus: (id) => deArrowStatus.get(id) || 'none'
  };

  const bridge = createOriginalTitlesResponseBridge({
    win,
    readConfig: (k) => state[k]
  });

  const makeBrowseResponse = () => ({
    contents: {
      sectionListRenderer: {
        contents: [
          {
            tileRenderer: {
              contentType: 'TILE_CONTENT_TYPE_VIDEO',
              contentId: 'tileResp002',
              metadata: {
                tileMetadataRenderer: {
                  title: { runs: [{ text: 'Titre ' }, { text: 'Tuile' }] }
                }
              }
            }
          },
          {
            lockupViewModel: {
              contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
              contentId: 'lockResp003',
              metadata: {
                lockupMetadataViewModel: {
                  title: { content: 'Titre Recherche Lockup' }
                }
              }
            }
          },
          {
            lockupViewModel: {
              contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
              contentId: 'crowdResp01',
              metadata: {
                lockupMetadataViewModel: {
                  title: { content: 'DeArrow Crowdsourced Title' }
                }
              }
            }
          },
          {
            lockupViewModel: {
              contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
              contentId: 'PLplaylist0001',
              metadata: {
                lockupMetadataViewModel: {
                  title: { content: 'Playlist Title' }
                }
              }
            }
          }
        ]
      }
    }
  });

  // 1. Disabled -> strictly zero work, zero tracked tiles, zero mutations.
  const disabledResp = makeBrowseResponse();
  assert.deepEqual(bridge.processResponse(disabledResp), []);
  assert.equal(bridge.getStats().trackedVideos, 0);
  assert.equal(
    disabledResp.contents.sectionListRenderer.contents[1].lockupViewModel.metadata
      .lockupMetadataViewModel.title.content,
    'Titre Recherche Lockup'
  );

  // 2. Enabled -> collects video tiles (skipping playlist) and patches once titles resolve.
  state.enableOriginalVideoTitles = true;
  const resp1 = makeBrowseResponse();
  const discovered = bridge.processResponse(resp1);
  assert.deepEqual(discovered, ['tileResp002', 'lockResp003', 'crowdResp01']);

  // Applying title for DeArrow-owned video is skipped.
  assert.equal(bridge.applyTitle('crowdResp01', 'Should Not Overwrite'), 0);
  assert.equal(
    resp1.contents.sectionListRenderer.contents[2].lockupViewModel.metadata
      .lockupMetadataViewModel.title.content,
    'DeArrow Crowdsourced Title'
  );

  // Applying titles for tileRenderer (runs) and lockupViewModel (content).
  assert.equal(bridge.applyTitle('tileResp002', 'Original Tile Title'), 1);
  assert.equal(bridge.applyTitle('lockResp003', 'Original Lockup Title'), 1);

  const tileTitle1 =
    resp1.contents.sectionListRenderer.contents[0].tileRenderer.metadata
      .tileMetadataRenderer.title;
  assert.equal(tileTitle1.simpleText, 'Original Tile Title');
  assert.equal(tileTitle1.runs, undefined);

  const lockupTitle1 =
    resp1.contents.sectionListRenderer.contents[1].lockupViewModel.metadata
      .lockupMetadataViewModel.title;
  assert.equal(lockupTitle1.content, 'Original Lockup Title');

  // 3. Newly parsed response gets cached titles applied IMMEDIATELY (zero flicker on back/nav).
  const resp2 = makeBrowseResponse();
  bridge.processResponse(resp2);
  assert.equal(
    resp2.contents.sectionListRenderer.contents[0].tileRenderer.metadata
      .tileMetadataRenderer.title.simpleText,
    'Original Tile Title'
  );
  assert.equal(
    resp2.contents.sectionListRenderer.contents[1].lockupViewModel.metadata
      .lockupMetadataViewModel.title.content,
    'Original Lockup Title'
  );
  assert.equal(
    resp2.contents.sectionListRenderer.contents[2].lockupViewModel.metadata
      .lockupMetadataViewModel.title.content,
    'DeArrow Crowdsourced Title'
  );

  // 4. unpatchResponses cleanly restores exact original runs/content on toggle-off.
  const restored = bridge.unpatchResponses();
  assert.equal(restored, 4);
  assert.equal(tileTitle1.simpleText, undefined);
  assert.deepEqual(tileTitle1.runs, [{ text: 'Titre ' }, { text: 'Tuile' }]);
  assert.equal(lockupTitle1.content, 'Titre Recherche Lockup');
  assert.equal(
    resp2.contents.sectionListRenderer.contents[1].lockupViewModel.metadata
      .lockupMetadataViewModel.title.content,
    'Titre Recherche Lockup'
  );
  assert.equal(bridge.getStats().trackedVideos, 0);

  // 5. End-to-end toggle-off via installOriginalVideoTitles calls bridge.unpatchResponses().
  const env = createDomEnvironment({
    tiles: [
      {
        localName: 'yt-lockup-view-model',
        tagName: 'YT-LOCKUP-VIEW-MODEL',
        isConnected: true,
        getBoundingClientRect: () => ({ top: 100, bottom: 300, left: 0, right: 300, width: 300, height: 200 }),
        getAttribute: () => null,
        querySelector(sel) {
          if (sel === 'yt-lockup-metadata-view-model > yt-core-attributed-string') {
            return createTextNodeHost('Titre Recherche Lockup');
          }
          if (sel === 'thumbnail image') {
            return { style: { backgroundImage: 'url("https://i.ytimg.com/vi/lockResp003/hqdefault.jpg")' } };
          }
          return null;
        },
        querySelectorAll: () => []
      }
    ],
    config: { enableOriginalVideoTitles: true }
  });
  const preloadBridge = installOriginalTitlesPreload(env.win, (k) => env.state[k]);
  const resp3 = makeBrowseResponse();
  env.win.__ytafOriginalTitlesResponse(resp3);

  const controller = installOriginalVideoTitles({
    readConfig: (k) => env.state[k],
    doc: env.doc,
    win: env.win,
    scanDebounceMs: 0,
    requestOembed: () => ({
      promise: Promise.resolve({ ok: true, status: 200, title: 'Original Lockup Live' }),
      abort() {}
    })
  });

  await flushMicrotasks();
  assert.equal(
    resp3.contents.sectionListRenderer.contents[1].lockupViewModel.metadata
      .lockupMetadataViewModel.title.content,
    'Original Lockup Live'
  );

  // Toggle OFF reverts both DOM and InnerTube response object!
  env.setConfig('enableOriginalVideoTitles', false);
  assert.equal(
    resp3.contents.sectionListRenderer.contents[1].lockupViewModel.metadata
      .lockupMetadataViewModel.title.content,
    'Titre Recherche Lockup'
  );
  assert.equal(preloadBridge.getStats().patchedTiles, 0);

  controller.dispose();

  // Verify adblock-preload.js wires installOriginalTitlesPreload and gates on enableOriginalVideoTitles.
  const preloadSrc = readFileSync(new URL('../src/adblock-preload.js', import.meta.url), 'utf8');
  assert.match(preloadSrc, /installOriginalTitlesPreload/);
  assert.match(preloadSrc, /configRead\('enableOriginalVideoTitles'\)/);
  assert.match(preloadSrc, /window\.__ytafOriginalTitlesResponse\(value\)/);
});

test('YouTube Shorts horizontal Search tiles (LOCKUP_CONTENT_TYPE_SHORT & TILE_CONTENT_TYPE_SHORTS) are translated back and restored on toggle-off', async () => {
  const searchShortTitle = createTextNodeHost("J'ai testé la danse de MrBeast");
  const searchShortLockup = {
    localName: 'yt-lockup-view-model',
    tagName: 'YT-LOCKUP-VIEW-MODEL',
    isConnected: true,
    __instance: {
      props: {
        data: {
          contentType: 'LOCKUP_CONTENT_TYPE_SHORT',
          contentId: 'shortSrch01'
        }
      }
    },
    getBoundingClientRect: () => ({ top: 120, bottom: 340, left: 80, right: 460, width: 380, height: 220 }),
    getAttribute: () => null,
    querySelector(sel) {
      if (sel === 'yt-lockup-metadata-view-model > yt-core-attributed-string') return searchShortTitle;
      if (sel === 'thumbnail image') {
        return { style: { backgroundImage: 'url("https://i.ytimg.com/vi/shortSrch01/hq2.jpg")' } };
      }
      return null;
    },
    querySelectorAll: () => []
  };

  const tileShortTitle = createTextNodeHost('Où est passé le chocolat blanc, MrBeast ?');
  const tileShort = {
    localName: 'ytlr-tile-renderer',
    tagName: 'YTLR-TILE-RENDERER',
    isConnected: true,
    __instance: {
      props: {
        data: {
          style: 'TILE_STYLE_YTLR_SHORTS',
          contentType: 'TILE_CONTENT_TYPE_SHORTS',
          contentId: 'shortTile02'
        }
      }
    },
    getBoundingClientRect: () => ({ top: 120, bottom: 340, left: 480, right: 860, width: 380, height: 220 }),
    getAttribute: () => null,
    querySelector(sel) {
      if (sel === 'ytlr-tile-metadata-renderer yt-formatted-string') return tileShortTitle;
      if (sel === 'ytlr-thumbnail-details') {
        return { style: { backgroundImage: 'url("https://i.ytimg.com/vi/shortTile02/oar2.jpg")' } };
      }
      return null;
    },
    querySelectorAll: () => []
  };

  // Playlist lockup next to Shorts must still be ignored.
  const playlistTitle = createTextNodeHost('Playlist Should Stay');
  const playlistLockup = {
    localName: 'yt-lockup-view-model',
    tagName: 'YT-LOCKUP-VIEW-MODEL',
    isConnected: true,
    __instance: {
      props: {
        data: {
          contentType: 'LOCKUP_CONTENT_TYPE_PLAYLIST',
          contentId: 'PLplaylist999'
        }
      }
    },
    getBoundingClientRect: () => ({ top: 120, bottom: 340, left: 900, right: 1280, width: 380, height: 220 }),
    getAttribute: () => null,
    querySelector(sel) {
      if (sel === 'yt-lockup-metadata-view-model > yt-core-attributed-string') return playlistTitle;
      if (sel === 'thumbnail image') {
        return { style: { backgroundImage: 'url("https://i.ytimg.com/vi/shortSrch01/hqdefault.jpg")' } };
      }
      return null;
    },
    querySelectorAll: () => []
  };

  const env = createDomEnvironment({
    tiles: [searchShortLockup, tileShort, playlistLockup],
    config: { enableOriginalVideoTitles: true }
  });

  const fetched = [];
  const controller = installOriginalVideoTitles({
    readConfig: (k) => env.state[k],
    doc: env.doc,
    win: env.win,
    scanDebounceMs: 0,
    requestOembed(_url, { videoId }) {
      fetched.push(videoId);
      const titles = {
        shortSrch01: 'I Tried The MrBeast Dance',
        shortTile02: 'Where Did White Chocolate Go, MrBeast?'
      };
      return {
        promise: Promise.resolve({ ok: true, status: 200, title: titles[videoId] }),
        abort() {}
      };
    }
  });

  await flushMicrotasks();
  assert.deepEqual(fetched, ['shortSrch01', 'shortTile02']);
  assert.equal(searchShortTitle.textContent, 'I Tried The MrBeast Dance');
  assert.equal(tileShortTitle.textContent, 'Where Did White Chocolate Go, MrBeast?');
  assert.equal(playlistTitle.textContent, 'Playlist Should Stay');

  env.setConfig('enableOriginalVideoTitles', false);
  assert.equal(searchShortTitle.textContent, "J'ai testé la danse de MrBeast");
  assert.equal(tileShortTitle.textContent, 'Où est passé le chocolat blanc, MrBeast ?');

  controller.dispose();
});

test('vertical Shorts shelf DOM elements (ytm-shorts-lockup-view-model, ytlr-reel-item-renderer, and Shorts player header) work cleanly', async () => {
  const shelfTitle1 = createTextNodeHost('Pierre-Feuille-Ciseaux : Trappes');
  const shelfTile1 = {
    localName: 'ytm-shorts-lockup-view-model',
    tagName: 'YTM-SHORTS-LOCKUP-VIEW-MODEL',
    isConnected: true,
    __instance: {
      props: {
        data: {
          entityId: 'shorts-shelf-item-Cpu37OcZkDs',
          onTap: {
            innertubeCommand: {
              reelWatchEndpoint: { videoId: 'Cpu37OcZkDs' }
            }
          }
        }
      }
    },
    getBoundingClientRect: () => ({ top: 150, bottom: 520, left: 60, right: 270, width: 210, height: 370 }),
    getAttribute: () => null,
    querySelector(sel) {
      if (sel === 'yt-core-attributed-string') return shelfTitle1;
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('yt-core-attributed-string')) return [shelfTitle1];
      return [];
    }
  };

  // Outer v2 wrapper sharing the same title element must be deduplicated cleanly.
  const shelfTile1Wrapper = {
    localName: 'ytm-shorts-lockup-view-model-v2',
    tagName: 'YTM-SHORTS-LOCKUP-VIEW-MODEL-V2',
    isConnected: true,
    getBoundingClientRect: () => ({ top: 150, bottom: 520, left: 60, right: 270, width: 210, height: 370 }),
    getAttribute: () => null,
    querySelector(sel) {
      if (sel === 'yt-core-attributed-string') return shelfTitle1;
      if (sel === 'thumbnail image') {
        return { style: { backgroundImage: 'url("https://i.ytimg.com/vi/Cpu37OcZkDs/oar2.jpg")' } };
      }
      return null;
    },
    querySelectorAll(sel) {
      if (sel.includes('yt-core-attributed-string')) return [shelfTitle1];
      return [];
    }
  };

  const reelTitle = createTextNodeHost('Devine le drapeau');
  const reelTile = {
    localName: 'ytlr-reel-item-renderer',
    tagName: 'YTLR-REEL-ITEM-RENDERER',
    isConnected: true,
    getBoundingClientRect: () => ({ top: 150, bottom: 520, left: 290, right: 500, width: 210, height: 370 }),
    getAttribute: () => null,
    querySelector(sel) {
      if (sel === 'yt-formatted-string') return reelTitle;
      if (sel === 'ytlr-thumbnail-details') {
        return { style: { backgroundImage: 'url("https://i.ytimg.com/vi/reelShort02/oar2.jpg")' } };
      }
      return null;
    },
    querySelectorAll: () => []
  };

  const shortsPlayerTitle = createTextNodeHost('Angry Birds dans la vraie vie');
  const shortsPlayerHeader = {
    querySelectorAll(sel) {
      return sel.includes('yt-core-attributed-string') ? [shortsPlayerTitle] : [];
    }
  };

  const env = createDomEnvironment({
    tiles: [shelfTile1Wrapper, shelfTile1, reelTile],
    watchHosts: [shortsPlayerHeader],
    isWatch: false,
    hash: '#/shorts/shortPlay03',
    config: { enableOriginalVideoTitles: true }
  });
  env.doc.body.classList.add('WEB_PAGE_TYPE_SHORTS');

  const fetched = [];
  const controller = installOriginalVideoTitles({
    readConfig: (k) => env.state[k],
    doc: env.doc,
    win: env.win,
    scanDebounceMs: 0,
    requestOembed(_url, { videoId }) {
      fetched.push(videoId);
      const map = {
        Cpu37OcZkDs: 'Rock Paper Scissors Trapdoors',
        reelShort02: 'Guess The Flag',
        shortPlay03: 'Angry Birds In Real Life'
      };
      return {
        promise: Promise.resolve({ ok: true, status: 200, title: map[videoId] }),
        abort() {}
      };
    }
  });

  await flushMicrotasks();
  assert.deepEqual(fetched, ['Cpu37OcZkDs', 'reelShort02', 'shortPlay03']);
  assert.equal(shelfTitle1.textContent, 'Rock Paper Scissors Trapdoors');
  assert.equal(reelTitle.textContent, 'Guess The Flag');
  assert.equal(shortsPlayerTitle.textContent, 'Angry Birds In Real Life');

  env.setConfig('enableOriginalVideoTitles', false);
  assert.equal(shelfTitle1.textContent, 'Pierre-Feuille-Ciseaux : Trappes');
  assert.equal(reelTitle.textContent, 'Devine le drapeau');
  assert.equal(shortsPlayerTitle.textContent, 'Angry Birds dans la vraie vie');

  controller.dispose();
});

test('InnerTube Shorts response patching handles lockupViewModel, tileRenderer, shortsLockupViewModel, and reelItemRenderer with clean unpatchResponses', () => {
  const state = {
    enableOriginalVideoTitles: false,
    enableDeArrow: true,
    enableDeArrowTitles: true
  };
  const deArrowStatus = new Map([['crowdShrt05', 'crowdsourced']]);
  const bridge = createOriginalTitlesResponseBridge({
    win: { __ytafDeArrowTitleStatus: (id) => deArrowStatus.get(id) || 'none' },
    readConfig: (k) => state[k]
  });

  const makeShortsResponse = () => ({
    contents: {
      sectionListRenderer: {
        contents: [
          {
            lockupViewModel: {
              contentType: 'LOCKUP_CONTENT_TYPE_SHORT',
              contentId: 'shortLvm001',
              metadata: {
                lockupMetadataViewModel: {
                  title: { content: 'Titre Short Lockup FR' }
                }
              }
            }
          },
          {
            tileRenderer: {
              style: 'TILE_STYLE_YTLR_SHORTS',
              contentType: 'TILE_CONTENT_TYPE_SHORTS',
              contentId: 'shortTil002',
              metadata: {
                tileMetadataRenderer: {
                  title: { simpleText: 'Titre Short Tile FR' }
                }
              }
            }
          },
          {
            shortsLockupViewModel: {
              entityId: 'shorts-shelf-item-Cpu37OcZkDs',
              onTap: {
                innertubeCommand: {
                  reelWatchEndpoint: { videoId: 'Cpu37OcZkDs' }
                }
              },
              overlayMetadata: {
                primaryText: { content: 'Pierre-Feuille-Ciseaux : Trappes' }
              }
            }
          },
          {
            reelItemRenderer: {
              videoId: 'shortRel004',
              headline: { simpleText: 'Devine le drapeau' }
            }
          },
          {
            shortsLockupViewModel: {
              onTap: {
                innertubeCommand: {
                  reelWatchEndpoint: { videoId: 'crowdShrt05' }
                }
              },
              overlayMetadata: {
                primaryText: { content: 'DeArrow Short Title' }
              }
            }
          },
          {
            tileRenderer: {
              contentType: 'TILE_CONTENT_TYPE_PLAYLIST',
              contentId: 'PLnotashort123',
              metadata: {
                tileMetadataRenderer: {
                  title: { simpleText: 'Playlist Untouched' }
                }
              }
            }
          }
        ]
      }
    }
  });

  // Disabled -> zero work.
  const disabled = makeShortsResponse();
  assert.deepEqual(bridge.processResponse(disabled), []);
  assert.equal(bridge.getStats().trackedVideos, 0);

  // Enabled -> discovers all 5 Shorts (excluding playlist).
  state.enableOriginalVideoTitles = true;
  const resp = makeShortsResponse();
  const ids = bridge.processResponse(resp);
  assert.deepEqual(ids, ['shortLvm001', 'shortTil002', 'Cpu37OcZkDs', 'shortRel004', 'crowdShrt05']);

  // Patch resolved titles (DeArrow crowdsourced Short is skipped).
  assert.equal(bridge.applyTitle('shortLvm001', 'Original Short Lockup'), 1);
  assert.equal(bridge.applyTitle('shortTil002', 'Original Short Tile'), 1);
  assert.equal(bridge.applyTitle('Cpu37OcZkDs', 'Rock Paper Scissors Trapdoors'), 1);
  assert.equal(bridge.applyTitle('shortRel004', 'Guess The Flag'), 1);
  assert.equal(bridge.applyTitle('crowdShrt05', 'Should Not Overwrite'), 0);

  const items = resp.contents.sectionListRenderer.contents;
  assert.equal(items[0].lockupViewModel.metadata.lockupMetadataViewModel.title.content, 'Original Short Lockup');
  assert.equal(items[1].tileRenderer.metadata.tileMetadataRenderer.title.simpleText, 'Original Short Tile');
  assert.equal(items[2].shortsLockupViewModel.overlayMetadata.primaryText.content, 'Rock Paper Scissors Trapdoors');
  assert.equal(items[3].reelItemRenderer.headline.simpleText, 'Guess The Flag');
  assert.equal(items[4].shortsLockupViewModel.overlayMetadata.primaryText.content, 'DeArrow Short Title');
  assert.equal(items[5].tileRenderer.metadata.tileMetadataRenderer.title.simpleText, 'Playlist Untouched');

  // Newly parsed response patches Shorts immediately from cache (zero flicker).
  const resp2 = makeShortsResponse();
  bridge.processResponse(resp2);
  const items2 = resp2.contents.sectionListRenderer.contents;
  assert.equal(items2[0].lockupViewModel.metadata.lockupMetadataViewModel.title.content, 'Original Short Lockup');
  assert.equal(items2[2].shortsLockupViewModel.overlayMetadata.primaryText.content, 'Rock Paper Scissors Trapdoors');
  assert.equal(items2[3].reelItemRenderer.headline.simpleText, 'Guess The Flag');

  // unpatchResponses cleanly restores every Shorts title back to original YouTube text.
  const restored = bridge.unpatchResponses();
  assert.equal(restored, 8);
  assert.equal(items[0].lockupViewModel.metadata.lockupMetadataViewModel.title.content, 'Titre Short Lockup FR');
  assert.equal(items[1].tileRenderer.metadata.tileMetadataRenderer.title.simpleText, 'Titre Short Tile FR');
  assert.equal(items[2].shortsLockupViewModel.overlayMetadata.primaryText.content, 'Pierre-Feuille-Ciseaux : Trappes');
  assert.equal(items[3].reelItemRenderer.headline.simpleText, 'Devine le drapeau');
  assert.equal(items[4].shortsLockupViewModel.overlayMetadata.primaryText.content, 'DeArrow Short Title');
});



