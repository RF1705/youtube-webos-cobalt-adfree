import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {
  VISUALIZER_AUTO_START_KEY,
  VISUALIZER_AUTO_START_OPTIONS,
  installVisualizerAutoStart,
  isNativeBackgroundOverlayActive,
  isPlaybackWatchPage,
  isSettingsOverlayOpen,
  isVideoActivelyPlaying,
  normalizeVisualizerAutoStartMinutes,
  requestNativeVisualizerStart
} from '../src/visualizer-auto-start-controller.mjs';

const LOCALES = ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'ru'];

function loadConfigModule(initialRaw = undefined) {
  const listeners = [];
  const storage = {};
  if (initialRaw !== undefined) {
    storage['ytaf-configuration-cobalt-adfree-v2'] = initialRaw;
  }
  const source = readFileSync(new URL('../src/config.js', import.meta.url), 'utf8')
    .replace(/export\s+function\s+/g, 'function ');
  const context = vm.createContext({
    window: {
      localStorage: storage,
      dispatchEvent(evt) {
        listeners.push(['window', evt]);
      }
    },
    document: {
      dispatchEvent(evt) {
        listeners.push(['document', evt]);
      },
      createEvent() {
        return {
          initEvent(type) {
            this.type = type;
          }
        };
      }
    },
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init && init.detail;
      }
    },
    console: { info() {}, warn() {}, error() {} }
  });
  vm.runInContext(source, context);
  return {
    configRead: (key) => context.configRead(key),
    configWrite: (key, value) => context.configWrite(key, value),
    storage,
    listeners
  };
}

function createHarness(options = {}) {
  const config = {
    [VISUALIZER_AUTO_START_KEY]:
      options.minutes !== undefined ? options.minutes : 0
  };
  const bodyClasses = new Set(
    options.bodyClasses !== undefined
      ? options.bodyClasses
      : ['WEB_PAGE_TYPE_WATCH']
  );
  const docListeners = new Map();
  const winListeners = new Map();
  const videoListeners = new Map();
  const timers = new Map();
  const clearedTimers = [];
  const observers = [];
  const startCalls = [];
  let overlayActive = Boolean(options.overlayActive);
  let nextTimerId = 1;
  let nowMs = options.initialNowMs || 0;
  let videoQueryCount = 0;
  let setTimeoutCount = 0;
  let clearTimeoutCount = 0;

  const uiContainer = {
    isConnected: true,
    style: {
      display: options.menuOpen ? 'block' : 'none',
      visibility: options.menuOpen ? 'visible' : 'hidden'
    }
  };

  function makeVideo(overrides = {}) {
    const v = {
      isConnected: true,
      paused: false,
      ended: false,
      readyState: 4,
      playbackRate: 1,
      currentSrc: 'https://www.youtube.com/watch?v=abc',
      src: '',
      addEventListener(type, fn) {
        const list = videoListeners.get(type) || [];
        list.push(fn);
        videoListeners.set(type, list);
      },
      removeEventListener(type, fn) {
        const list = videoListeners.get(type) || [];
        videoListeners.set(
          type,
          list.filter((item) => item !== fn)
        );
      },
      ...overrides
    };
    return v;
  }

  let videos = options.videos !== undefined ? options.videos : [makeVideo()];

  const doc = {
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
    querySelector(selector) {
      if (selector === '.ytaf-ui-container') {
        return options.hasUiContainer === false ? null : uiContainer;
      }
      if (selector === 'video') {
        videoQueryCount += 1;
        return videos[0] || null;
      }
      return null;
    },
    querySelectorAll(selector) {
      if (selector === 'video') {
        videoQueryCount += 1;
        return videos;
      }
      return [];
    },
    addEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      list.push(fn);
      docListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = docListeners.get(type) || [];
      docListeners.set(
        type,
        list.filter((item) => item !== fn)
      );
    }
  };

  const win = {
    location: { href: options.href || 'https://www.youtube.com/tv#/watch?v=abc' },
    h5vcc: options.h5vcc,
    addEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      list.push(fn);
      winListeners.set(type, list);
    },
    removeEventListener(type, fn) {
      const list = winListeners.get(type) || [];
      winListeners.set(
        type,
        list.filter((item) => item !== fn)
      );
    }
  };

  class MockMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.target = null;
      this.disconnected = false;
      observers.push(this);
    }
    observe(target, init) {
      this.target = target;
      this.init = init;
    }
    disconnect() {
      this.disconnected = true;
    }
    trigger() {
      if (!this.disconnected) {
        this.callback();
      }
    }
  }

  const controller = installVisualizerAutoStart({
    readConfig: (key) => config[key],
    doc,
    win,
    now: () => nowMs,
    setTimeoutFn(fn, delay) {
      setTimeoutCount += 1;
      const id = nextTimerId++;
      timers.set(id, { fn, delay, fireAt: nowMs + delay });
      return id;
    },
    clearTimeoutFn(id) {
      clearTimeoutCount += 1;
      clearedTimers.push(id);
      timers.delete(id);
    },
    MutationObserverCtor: MockMutationObserver,
    isOverlayActive: options.useNativeBridge ? undefined : () => overlayActive,
    startVisualizer: options.useNativeBridge
      ? undefined
      : () => {
          startCalls.push(nowMs);
          return options.startReturn !== undefined ? options.startReturn : true;
        }
  });

  function emitDoc(type, event = {}) {
    const list = docListeners.get(type) || [];
    for (const fn of [...list]) {
      fn({ type, ...event });
    }
  }

  function emitWin(type, event = {}) {
    const list = winListeners.get(type) || [];
    for (const fn of [...list]) {
      fn({ type, ...event });
    }
  }

  function emitVideo(type, event = {}) {
    const list = videoListeners.get(type) || [];
    for (const fn of [...list]) {
      fn({ type, ...event });
    }
  }

  function fireNextTimer() {
    const entry = timers.entries().next();
    assert.ok(!entry.done, 'expected a scheduled timer');
    const [id, timer] = entry.value;
    timers.delete(id);
    nowMs = Math.max(nowMs, timer.fireAt);
    timer.fn();
    return timer.delay;
  }

  return {
    controller,
    config,
    bodyClasses,
    uiContainer,
    doc,
    win,
    timers,
    clearedTimers,
    observers,
    startCalls,
    docListeners,
    winListeners,
    videoListeners,
    makeVideo,
    getNow: () => nowMs,
    advance(ms) {
      nowMs += ms;
    },
    getCounters: () => ({
      videoQueryCount,
      setTimeoutCount,
      clearTimeoutCount
    }),
    resetCounters() {
      videoQueryCount = 0;
      setTimeoutCount = 0;
      clearTimeoutCount = 0;
    },
    getVideo: () => videos[0],
    setVideos(next) {
      videos = next;
    },
    setOverlayActive(val) {
      overlayActive = val;
    },
    setConfig(minutes) {
      config[VISUALIZER_AUTO_START_KEY] = minutes;
      emitDoc('ytaf-config-changed', {
        detail: { key: VISUALIZER_AUTO_START_KEY, value: minutes }
      });
    },
    emitDoc,
    emitWin,
    emitVideo,
    fireNextTimer
  };
}

test('normalizeVisualizerAutoStartMinutes allows only 0/15/30/45/60', () => {
  assert.deepEqual(VISUALIZER_AUTO_START_OPTIONS, [0, 15, 30, 45, 60]);
  for (const valid of [0, 15, 30, 45, 60]) {
    assert.equal(normalizeVisualizerAutoStartMinutes(valid), valid);
  }
  for (const invalid of [-5, -1, 1, 10, 20, 999, '15', null, undefined, NaN, true, {}]) {
    assert.equal(normalizeVisualizerAutoStartMinutes(invalid), 0);
  }
});

test('config.js defaults visualizerAutoStartMinutes to 0 and normalizes invalid persisted values', () => {
  const fresh = loadConfigModule();
  assert.equal(fresh.configRead(VISUALIZER_AUTO_START_KEY), 0);

  for (const bad of [-5, 10, '15', null, 999]) {
    const raw = JSON.stringify({ [VISUALIZER_AUTO_START_KEY]: bad });
    const mod = loadConfigModule(raw);
    assert.equal(mod.configRead(VISUALIZER_AUTO_START_KEY), 0);
  }

  const writer = loadConfigModule();
  writer.configWrite(VISUALIZER_AUTO_START_KEY, 45);
  assert.equal(writer.configRead(VISUALIZER_AUTO_START_KEY), 45);
  assert.equal(
    JSON.parse(writer.storage['ytaf-configuration-cobalt-adfree-v2'])[
      VISUALIZER_AUTO_START_KEY
    ],
    45
  );

  writer.configWrite(VISUALIZER_AUTO_START_KEY, 22);
  assert.equal(writer.configRead(VISUALIZER_AUTO_START_KEY), 0);
  assert.equal(writer.listeners.at(-1)[1].detail.value, 0);
});

test('native bridge helpers safely handle missing/throwing h5vcc and pass exact arguments', () => {
  const calls = [];
  const win = {
    h5vcc: {
      settings: {
        set(name, value) {
          calls.push([name, value]);
          return name === 'Ytaf.BackgroundOverlayActive' ? true : true;
        }
      }
    }
  };
  assert.equal(isNativeBackgroundOverlayActive(win), true);
  assert.equal(requestNativeVisualizerStart(win), true);
  assert.deepEqual(calls, [
    ['Ytaf.BackgroundOverlayActive', 0],
    ['Ytaf.StartVisualizer', 1]
  ]);

  assert.equal(isNativeBackgroundOverlayActive({}), false);
  assert.equal(requestNativeVisualizerStart({}), false);
  assert.equal(
    isNativeBackgroundOverlayActive({
      h5vcc: { settings: { set() { throw new Error('boom'); } } }
    }),
    false
  );
  assert.equal(
    requestNativeVisualizerStart({
      h5vcc: { settings: { set() { throw new Error('boom'); } } }
    }),
    false
  );
});

test('helper predicates identify watch page, open settings overlay, and active playback', () => {
  const watchDoc = { body: { classList: { contains: (c) => c === 'WEB_PAGE_TYPE_WATCH' } } };
  const shortsDoc = { body: { classList: { contains: (c) => c === 'WEB_PAGE_TYPE_SHORTS' } } };
  const browseDoc = { body: { classList: { contains: (c) => c === 'WEB_PAGE_TYPE_BROWSE' } } };
  assert.equal(isPlaybackWatchPage(watchDoc), true);
  assert.equal(isPlaybackWatchPage(shortsDoc), true);
  assert.equal(isPlaybackWatchPage(browseDoc), false);

  assert.equal(
    isSettingsOverlayOpen({ querySelector: () => ({ style: { display: 'block', visibility: 'visible' } }) }),
    true
  );
  assert.equal(
    isSettingsOverlayOpen({ querySelector: () => ({ style: { display: 'none', visibility: 'hidden' } }) }),
    false
  );
  assert.equal(isSettingsOverlayOpen({ querySelector: () => null }), false);

  assert.equal(isVideoActivelyPlaying({ paused: false, ended: false, readyState: 4, playbackRate: 1 }), true);
  assert.equal(isVideoActivelyPlaying({ paused: true, ended: false, readyState: 4, playbackRate: 1 }), false);
  assert.equal(isVideoActivelyPlaying({ paused: false, ended: true, readyState: 4, playbackRate: 1 }), false);
  assert.equal(isVideoActivelyPlaying({ paused: false, ended: false, readyState: 1, playbackRate: 1 }), false);
  assert.equal(isVideoActivelyPlaying({ paused: false, ended: false, readyState: 4, playbackRate: 0 }), false);
});

test('timer fires only during active playback on watch/shorts pages and triggers native start once', () => {
  const off = createHarness({ minutes: 0 });
  assert.equal(off.timers.size, 0);

  const calls = [];
  const h = createHarness({
    minutes: 15,
    useNativeBridge: true,
    h5vcc: {
      settings: {
        set(name, value) {
          calls.push([name, value]);
          return name === 'Ytaf.StartVisualizer';
        }
      }
    }
  });
  assert.equal(h.timers.size, 1);
  const delay = h.fireNextTimer();
  assert.equal(delay, 15 * 60 * 1000);
  assert.deepEqual(calls, [
    ['Ytaf.BackgroundOverlayActive', 0],
    ['Ytaf.BackgroundOverlayActive', 0],
    ['Ytaf.StartVisualizer', 1]
  ]);
  assert.equal(h.timers.size, 0);
  // Repeated sync during same playback must not spam activation.
  assert.equal(h.controller.sync(), false);
  assert.equal(h.timers.size, 0);
  assert.equal(calls.filter(([name]) => name === 'Ytaf.StartVisualizer').length, 1);

  const shorts = createHarness({
    minutes: 30,
    bodyClasses: ['WEB_PAGE_TYPE_SHORTS']
  });
  assert.equal(shorts.timers.size, 1);
  assert.equal(shorts.fireNextTimer(), 30 * 60 * 1000);
  assert.equal(shorts.startCalls.length, 1);
});

test('any user activity lazily extends the countdown to the full configured interval', () => {
  const timeoutMs = 15 * 60 * 1000;
  for (const eventName of [
    'keydown',
    'keyup',
    'mousemove',
    'pointermove',
    'mousedown',
    'pointerdown',
    'click',
    'wheel'
  ]) {
    const h = createHarness({ minutes: 15 });
    const initialId = Array.from(h.timers.keys())[0];
    h.resetCounters();
    h.advance(4 * 60 * 1000);
    h.emitDoc(eventName);

    // No eager timer churn or DOM video query during active countdown.
    assert.deepEqual(h.getCounters(), {
      videoQueryCount: 0,
      setTimeoutCount: 0,
      clearTimeoutCount: 0
    });
    assert.equal(Array.from(h.timers.keys())[0], initialId);

    // Initial timer fires at 15 min: must reschedule for remaining 4 min, not start.
    h.fireNextTimer();
    assert.equal(h.startCalls.length, 0, `${eventName} must prevent early start`);
    assert.equal(h.timers.size, 1);
    const rescheduledDelay = Array.from(h.timers.values())[0].delay;
    assert.equal(rescheduledDelay, 4 * 60 * 1000, `${eventName} remaining delay`);

    // Rescheduled timer fires at exact 19 min deadline (4 min after activity).
    h.fireNextTimer();
    assert.deepEqual(h.startCalls, [4 * 60 * 1000 + timeoutMs]);
  }
});

test('rapid burst of mousemove and pointermove causes zero video queries and zero timer churn', () => {
  const h = createHarness({ minutes: 15 });
  assert.equal(h.timers.size, 1);
  const initialId = Array.from(h.timers.keys())[0];
  h.resetCounters();

  for (let i = 0; i < 100; i += 1) {
    h.advance(50);
    h.emitDoc('mousemove');
    h.advance(50);
    h.emitDoc('pointermove');
  }

  assert.deepEqual(h.getCounters(), {
    videoQueryCount: 0,
    setTimeoutCount: 0,
    clearTimeoutCount: 0
  });
  assert.equal(h.timers.size, 1);
  assert.equal(Array.from(h.timers.keys())[0], initialId);
});

test('lazy deadline extension fires at exact extended time and re-queries when cached video disconnects', () => {
  const timeoutMs = 15 * 60 * 1000;
  const h = createHarness({ minutes: 15 });
  assert.equal(h.getNow(), 0);
  h.resetCounters();

  // Activity at t = 5 min and t = 6 min.
  h.advance(5 * 60 * 1000);
  h.emitDoc('pointermove');
  h.advance(1 * 60 * 1000);
  h.emitDoc('keydown');
  assert.deepEqual(h.getCounters(), {
    videoQueryCount: 0,
    setTimeoutCount: 0,
    clearTimeoutCount: 0
  });

  // Initial 15 min timer fires at t = 15 min -> 9 min elapsed since t = 6 min, 6 min left.
  h.fireNextTimer();
  assert.equal(h.getNow(), timeoutMs);
  assert.equal(h.startCalls.length, 0);
  assert.deepEqual(h.getCounters(), {
    videoQueryCount: 0,
    setTimeoutCount: 1,
    clearTimeoutCount: 0
  });
  assert.equal(Array.from(h.timers.values())[0].delay, 6 * 60 * 1000);

  // Rescheduled timer fires at exact t = 21 min.
  h.fireNextTimer();
  assert.equal(h.getNow(), 21 * 60 * 1000);
  assert.deepEqual(h.startCalls, [21 * 60 * 1000]);

  // If cached video disconnects, lifecycle sync re-queries DOM for replacement video.
  const replacement = h.makeVideo({
    currentSrc: 'https://www.youtube.com/watch?v=replacement'
  });
  h.getVideo().isConnected = false;
  h.setVideos([replacement]);
  h.resetCounters();
  h.emitDoc('keydown');
  assert.equal(h.getCounters().videoQueryCount, 1);
  assert.equal(h.timers.size, 1);
  assert.equal(Array.from(h.timers.values())[0].delay, timeoutMs);
});

test('user activity after attemptLocked unlocks using cached video without spamming', () => {
  const timeoutMs = 15 * 60 * 1000;
  const h = createHarness({ minutes: 15, startReturn: false });

  h.fireNextTimer();
  assert.equal(h.startCalls.length, 1);
  assert.equal(h.timers.size, 0);

  // Without user activity, sync/playing stays locked.
  h.controller.sync();
  h.emitVideo('playing');
  assert.equal(h.timers.size, 0);

  // User activity unlocks and arms a single countdown using cached connected video.
  h.resetCounters();
  h.advance(1000);
  h.emitDoc('pointermove');
  assert.deepEqual(h.getCounters(), {
    videoQueryCount: 0,
    setTimeoutCount: 1,
    clearTimeoutCount: 0
  });
  assert.equal(h.timers.size, 1);
  assert.equal(Array.from(h.timers.values())[0].delay, timeoutMs);

  // Follow-up burst of pointer moves causes zero extra DOM queries or timer churn.
  h.resetCounters();
  for (let i = 0; i < 50; i += 1) {
    h.advance(40);
    h.emitDoc('pointermove');
  }
  assert.deepEqual(h.getCounters(), {
    videoQueryCount: 0,
    setTimeoutCount: 0,
    clearTimeoutCount: 0
  });
  assert.equal(h.startCalls.length, 1);
});

test('pause, ended, non-watch screens, open Green menu, and active overlay suspend/reset countdown', () => {
  const h = createHarness({ minutes: 45 });
  assert.equal(h.timers.size, 1);

  // Pause suspends/cancels timer.
  h.getVideo().paused = true;
  h.emitVideo('pause');
  assert.equal(h.timers.size, 0);
  h.getVideo().paused = false;
  h.emitVideo('playing');
  assert.equal(h.timers.size, 1);

  // Ended suspends/cancels timer.
  h.getVideo().ended = true;
  h.emitVideo('ended');
  assert.equal(h.timers.size, 0);
  h.getVideo().ended = false;
  h.emitVideo('playing');
  assert.equal(h.timers.size, 1);

  // Leaving watch page cancels timer.
  h.bodyClasses.delete('WEB_PAGE_TYPE_WATCH');
  h.bodyClasses.add('WEB_PAGE_TYPE_BROWSE');
  h.observers[0].trigger();
  assert.equal(h.timers.size, 0);
  h.bodyClasses.delete('WEB_PAGE_TYPE_BROWSE');
  h.bodyClasses.add('WEB_PAGE_TYPE_WATCH');
  h.observers[0].trigger();
  assert.equal(h.timers.size, 1);

  // Opening Green settings overlay cancels timer.
  h.uiContainer.style.display = 'block';
  h.uiContainer.style.visibility = 'visible';
  h.emitDoc('ytaf-ui-visibility-changed', { detail: { open: true } });
  assert.equal(h.timers.size, 0);
  h.uiContainer.style.display = 'none';
  h.uiContainer.style.visibility = 'hidden';
  h.emitDoc('ytaf-ui-visibility-changed', { detail: { open: false } });
  assert.equal(h.timers.size, 1);

  // Active native overlay or Screen Off prevents countdown and triggering.
  h.setOverlayActive(true);
  h.controller.sync();
  assert.equal(h.timers.size, 0);
  h.setOverlayActive(false);
  h.controller.sync();
  assert.equal(h.timers.size, 1);

  // If overlay becomes active right before timeout fires, do not trigger.
  h.setOverlayActive(true);
  h.fireNextTimer();
  assert.equal(h.startCalls.length, 0);
});

test('live setting changes reschedule or cancel immediately without restart', () => {
  const h = createHarness({ minutes: 0 });
  assert.equal(h.timers.size, 0);

  h.setConfig(15);
  assert.equal(h.timers.size, 1);
  assert.equal(Array.from(h.timers.values())[0].delay, 15 * 60 * 1000);

  h.setConfig(60);
  assert.equal(h.timers.size, 1);
  assert.equal(Array.from(h.timers.values())[0].delay, 60 * 60 * 1000);

  h.setConfig(0);
  assert.equal(h.timers.size, 0);
});

test('declined or unavailable native activation does not spam until playback changes or user acts', () => {
  const h = createHarness({ minutes: 15, startReturn: false });
  h.fireNextTimer();
  assert.equal(h.startCalls.length, 1);
  assert.equal(h.timers.size, 0);

  // Subsequent syncs do not retry.
  h.controller.sync();
  h.emitVideo('playing');
  assert.equal(h.timers.size, 0);
  assert.equal(h.startCalls.length, 1);

  // New video src re-arms the cycle.
  h.getVideo().currentSrc = 'https://www.youtube.com/watch?v=next';
  h.controller.sync();
  assert.equal(h.timers.size, 1);
  h.fireNextTimer();
  assert.equal(h.startCalls.length, 2);
  assert.equal(h.timers.size, 0);

  // User activity also re-arms the cycle.
  h.emitDoc('keydown');
  assert.equal(h.timers.size, 1);

  h.controller.dispose();
  assert.equal(h.timers.size, 0);
});

test('all 9 locales define non-empty visualizer auto-start translations with {minutes}', () => {
  const enSource = readFileSync(new URL('../src/languages/en.js', import.meta.url), 'utf8');
  const load = (code) => {
    const source = readFileSync(new URL(`../src/languages/${code}.js`, import.meta.url), 'utf8')
      .replace(/^\s*export\s+default\s+/m, 'var __locale = ');
    return vm.runInContext(`${source}\n__locale;`, vm.createContext({}));
  };
  const en = load('en');
  assert.ok(enSource.includes('visualizerAutoStart'));
  for (const code of LOCALES) {
    const locale = load(code);
    for (const key of [
      'visualizerAutoStart',
      'visualizerAutoStartOff',
      'visualizerAutoStartMinutes'
    ]) {
      assert.equal(typeof locale.ui[key], 'string', `${code}.ui.${key}`);
      assert.ok(locale.ui[key].trim().length > 0, `${code}.ui.${key} non-empty`);
    }
    assert.ok(
      locale.ui.visualizerAutoStartMinutes.includes('{minutes}'),
      `${code}.ui.visualizerAutoStartMinutes must include {minutes}`
    );
    if (code !== 'en') {
      assert.notEqual(
        locale.ui.visualizerAutoStart,
        en.ui.visualizerAutoStart,
        `${code}.ui.visualizerAutoStart should be translated`
      );
    }
  }
});
