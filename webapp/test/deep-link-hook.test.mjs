import test from 'node:test';
import assert from 'node:assert/strict';

import {
  DEEP_LINK_EVENT,
  installDeepLinkHook,
  wrapDeepLinkListeners
} from '../src/deep-link-hook.mjs';

function fakeEventTarget() {
  const listeners = [];
  return {
    listeners,
    addListener(fn) {
      listeners.push(fn);
    },
    removeListener(fn) {
      const i = listeners.indexOf(fn);
      if (i >= 0) listeners.splice(i, 1);
    },
    fire(link) {
      listeners.forEach((fn) => fn(link));
    }
  };
}

function fakeDocument(log) {
  return {
    dispatchEvent(event) {
      log.push(['event', event.type, event.detail.link]);
    }
  };
}

test('announces each deep link before the page listener runs', () => {
  const log = [];
  const target = fakeEventTarget();
  assert.equal(wrapDeepLinkListeners(target, fakeDocument(log)), true);

  target.addListener((link) => log.push(['youtube', link]));
  target.fire('https://www.youtube.com/watch?v=abc');

  assert.deepEqual(log, [
    ['event', DEEP_LINK_EVENT, 'https://www.youtube.com/watch?v=abc'],
    ['youtube', 'https://www.youtube.com/watch?v=abc']
  ]);
});

test('adds no listener of its own and wraps only once', () => {
  const target = fakeEventTarget();
  const doc = fakeDocument([]);
  wrapDeepLinkListeners(target, doc);
  wrapDeepLinkListeners(target, doc);
  assert.equal(target.listeners.length, 0);

  const listener = () => {};
  target.addListener(listener);
  assert.equal(target.listeners.length, 1);
});

test('removeListener removes the wrapped listener', () => {
  const target = fakeEventTarget();
  wrapDeepLinkListeners(target, fakeDocument([]));
  const listener = () => {};
  target.addListener(listener);
  target.removeListener(listener);
  assert.equal(target.listeners.length, 0);
});

test('a failing announcement never blocks the page listener', () => {
  const target = fakeEventTarget();
  const seen = [];
  const doc = {
    dispatchEvent() {
      throw new Error('boom');
    }
  };
  const warn = console.warn;
  console.warn = () => {};
  try {
    wrapDeepLinkListeners(target, doc);
    target.addListener((link) => seen.push(link));
    target.fire('x');
  } finally {
    console.warn = warn;
  }
  assert.deepEqual(seen, ['x']);
});

test('installDeepLinkHook is a no-op without h5vcc or timers', () => {
  assert.equal(installDeepLinkHook({ document: fakeDocument([]) }), false);
});

test('installDeepLinkHook waits for h5vcc injected after the preload', () => {
  const timers = [];
  const win = {
    document: fakeDocument([]),
    setTimeout(fn) {
      timers.push(fn);
    }
  };
  const info = console.info;
  console.info = () => {};
  try {
    assert.equal(installDeepLinkHook(win), false);
    assert.equal(timers.length, 1);

    timers.shift()();
    assert.equal(timers.length, 1, 'keeps retrying while h5vcc is missing');

    const onDeepLink = fakeEventTarget();
    win.h5vcc = { runtime: { onDeepLink } };
    timers.shift()();
    assert.equal(timers.length, 0, 'stops once installed');
    assert.equal(onDeepLink.__ytafDeepLinkWrapped, true);
  } finally {
    console.info = info;
  }
});
