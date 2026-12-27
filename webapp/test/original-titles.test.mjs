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
      return sel === 'yt-formatted-string' ? [watchButtonTextEl, watchTitleEl] : [];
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

test('config.js defaults enableOriginalVideoTitles to false, locales cover all 28 languages, and UI/main wire it', async () => {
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
  assert.equal(langFiles.length, 28);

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

