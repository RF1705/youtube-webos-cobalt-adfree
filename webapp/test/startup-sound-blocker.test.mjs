import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {
  MUTE_STARTUP_SOUND_CONFIG_KEY,
  STORAGE_CONFIG_KEY,
  createSilentWavArrayBuffer,
  installStartupSoundBlocker,
  isStartupSoundUrl,
  readStoredMuteStartupSound
} from '../src/startup-sound-blocker.mjs';

const LOCALES = ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'ru'];
const REAL_CHIME_URL =
  'https://www.gstatic.com/ytlr/sound/YouTube_SonicBranding_BuckelUp_Federal_Mono_48kHz_16bit_-20LUFS_221210.wav';

function loadLocale(code) {
  const source = readFileSync(
    new URL(`../src/languages/${code}.js`, import.meta.url),
    'utf8'
  );
  const transformed = source.replace(
    /^\s*export\s+default\s+/m,
    'var __locale = '
  );
  const context = vm.createContext({});
  return vm.runInContext(`${transformed}\n__locale;`, context);
}

function loadConfigModule(initialStorage = {}) {
  const localStorage = { ...initialStorage };
  const docListeners = new Map();
  const winListeners = new Map();
  const makeTarget = (listeners) => ({
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, new Set());
      listeners.get(type).add(fn);
    },
    dispatchEvent(event) {
      const set = listeners.get(event.type);
      if (!set) return true;
      for (const fn of Array.from(set)) fn(event);
      return true;
    }
  });

  const doc = makeTarget(docListeners);
  const win = { localStorage, ...makeTarget(winListeners) };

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

function assertValidSilentWav(buffer) {
  assert.ok(buffer instanceof ArrayBuffer, 'expected an ArrayBuffer');
  assert.equal(buffer.byteLength, 46, 'expected 46-byte minimal WAV buffer');

  const view = new DataView(buffer);
  const readAscii = (offset, length) => {
    let out = '';
    for (let i = 0; i < length; i += 1) {
      out += String.fromCharCode(view.getUint8(offset + i));
    }
    return out;
  };

  assert.equal(readAscii(0, 4), 'RIFF');
  assert.equal(view.getUint32(4, true), 38);
  assert.equal(readAscii(8, 4), 'WAVE');
  assert.equal(readAscii(12, 4), 'fmt ');
  assert.equal(view.getUint32(16, true), 16);
  assert.equal(view.getUint16(20, true), 1); // PCM
  assert.equal(view.getUint16(22, true), 1); // mono
  assert.equal(view.getUint32(24, true), 48000); // 48kHz
  assert.equal(view.getUint32(28, true), 96000); // byte rate
  assert.equal(view.getUint16(32, true), 2); // block align
  assert.equal(view.getUint16(34, true), 16); // 16-bit
  assert.equal(readAscii(36, 4), 'data');
  assert.equal(view.getUint32(40, true), 2); // 1 sample * 2 bytes
  assert.equal(view.getInt16(44, true), 0); // silent sample
}

function createMockXhrClass({ dispatchTriggersOnHandler = false } = {}) {
  const nativeCalls = { open: [], send: [], abort: [] };

  class MockXMLHttpRequest {
    constructor() {
      this._listeners = new Map();
      this._nativeReadyState = 0;
      this._nativeStatus = 0;
      this._nativeStatusText = '';
      this._nativeResponse = null;
      this._nativeResponseText = '';
      this._nativeResponseURL = '';
      this.responseType = '';
      this.onreadystatechange = null;
      this.onload = null;
      this.onabort = null;
      this.onloadend = null;
    }

    get readyState() {
      return this._nativeReadyState;
    }
    get status() {
      return this._nativeStatus;
    }
    get statusText() {
      return this._nativeStatusText;
    }
    get response() {
      return this._nativeResponse;
    }
    get responseText() {
      return this._nativeResponseText;
    }
    get responseURL() {
      return this._nativeResponseURL;
    }

    open(method, url) {
      nativeCalls.open.push({ xhr: this, method, url });
      this._nativeReadyState = 1;
      this._nativeStatus = 0;
      this._nativeStatusText = '';
      this._nativeResponse = null;
      this._nativeResponseText = '';
      this._nativeResponseURL = String(url);
    }

    send(body) {
      nativeCalls.send.push({ xhr: this, body });
    }

    abort() {
      nativeCalls.abort.push({ xhr: this });
      this._nativeReadyState = 0;
      this._nativeStatus = 0;
      this._nativeStatusText = '';
    }

    getResponseHeader() {
      return 'native/header';
    }

    getAllResponseHeaders() {
      return 'x-native: true\r\n';
    }

    addEventListener(type, fn) {
      if (!this._listeners.has(type)) {
        this._listeners.set(type, []);
      }
      this._listeners.get(type).push(fn);
    }

    dispatchEvent(event) {
      if (dispatchTriggersOnHandler) {
        const handler = this['on' + event.type];
        if (typeof handler === 'function') {
          handler.call(this, event);
        }
      }
      const list = this._listeners.get(event.type) || [];
      for (const fn of list) {
        fn.call(this, event);
      }
      return true;
    }
  }

  return { MockXMLHttpRequest, nativeCalls };
}

function createWindowFixture({ dispatchTriggersOnHandler = false } = {}) {
  const { MockXMLHttpRequest, nativeCalls } = createMockXhrClass({
    dispatchTriggersOnHandler
  });
  const fetchCalls = [];
  const win = {
    XMLHttpRequest: MockXMLHttpRequest,
    fetch(input, init) {
      fetchCalls.push({ receiver: this, input, init });
      return Promise.resolve({ ok: true, status: 200, native: true });
    },
    Blob: globalThis.Blob,
    Response: globalThis.Response,
    Event: globalThis.Event,
    ProgressEvent: globalThis.ProgressEvent,
    setTimeout: globalThis.setTimeout,
    clearTimeout: globalThis.clearTimeout,
    localStorage: {}
  };
  return { win, nativeCalls, fetchCalls };
}

test('isStartupSoundUrl matches only gstatic.com /ytlr/sound/ sonicbranding assets', () => {
  const positiveUrls = [
    REAL_CHIME_URL,
    REAL_CHIME_URL.replace('https://', 'http://'),
    `${REAL_CHIME_URL}?v=2&foo=bar#hash`,
    'https://WWW.GSTATIC.COM/ytlr/sound/youtube_sonicbranding_test.wav',
    'https://gstatic.com/ytlr/sound/YouTube_SonicBranding.wav',
    '//www.gstatic.com/ytlr/sound/YouTube_SonicBranding_Alt.wav',
    new URL(REAL_CHIME_URL)
  ];

  for (const url of positiveUrls) {
    assert.equal(
      isStartupSoundUrl(url),
      true,
      `expected match for: ${String(url)}`
    );
  }

  const negativeUrls = [
    'https://www.gstatic.com/ytlr/sound/nav_move.wav',
    'https://www.gstatic.com/ytlr/sound/click.wav',
    'https://www.gstatic.com/ytlr/sound/back.wav',
    'https://www.gstatic.com/ytlr/sound/click.wav?ref=sonicbranding',
    'https://www.gstatic.com/ytlr/other/YouTube_SonicBranding.wav',
    'https://evilgstatic.com/ytlr/sound/YouTube_SonicBranding.wav',
    'https://rr1---sn-foo.googlevideo.com/videoplayback?mime=audio/webm',
    'https://gstatic.com.example.org/ytlr/sound/SonicBranding.wav',
    'https://gstatic.com@example.org/ytlr/sound/SonicBranding.wav',
    'https://example.org/ytlr/sound/SonicBranding.wav?host=gstatic.com',
    'ftp://www.gstatic.com/ytlr/sound/YouTube_SonicBranding.wav',
    'not-a-url',
    '',
    null,
    undefined,
    {}
  ];

  for (const url of negativeUrls) {
    assert.equal(
      isStartupSoundUrl(url),
      false,
      `expected non-match for: ${String(url)}`
    );
  }
});

test('createSilentWavArrayBuffer returns a fresh valid 46-byte 48kHz mono PCM WAV each call', () => {
  const first = createSilentWavArrayBuffer();
  const second = createSilentWavArrayBuffer();
  assert.notEqual(first, second, 'each call must return a fresh ArrayBuffer');
  assertValidSilentWav(first);
  assertValidSilentWav(second);
});

test('XHR interception returns silent WAV and fires readystatechange, load, loadend once when enabled', async () => {
  for (const dispatchTriggersOnHandler of [true, false]) {
    const { win, nativeCalls } = createWindowFixture({
      dispatchTriggersOnHandler
    });
    const controller = installStartupSoundBlocker(win, () => true);
    assert.ok(controller && controller.xhr && controller.fetch);

    const xhr = new win.XMLHttpRequest();
    xhr.open('GET', REAL_CHIME_URL, true);
    xhr.responseType = 'arraybuffer';

    const eventOrder = [];
    const onHandlerCounts = { readystatechange: 0, load: 0, loadend: 0 };

    await new Promise((resolve) => {
      xhr.addEventListener('readystatechange', () =>
        eventOrder.push('listener:readystatechange')
      );
      xhr.addEventListener('load', () => eventOrder.push('listener:load'));
      xhr.addEventListener('loadend', () => {
        eventOrder.push('listener:loadend');
        resolve();
      });
      xhr.onreadystatechange = () => {
        onHandlerCounts.readystatechange += 1;
        eventOrder.push('on:readystatechange');
      };
      xhr.onload = () => {
        onHandlerCounts.load += 1;
        eventOrder.push('on:load');
      };
      xhr.onloadend = () => {
        onHandlerCounts.loadend += 1;
        eventOrder.push('on:loadend');
      };

      xhr.send();
      assert.equal(eventOrder.length, 0, 'events must fire asynchronously');
    });

    assert.equal(nativeCalls.send.length, 0, 'network send must be bypassed');
    assert.equal(xhr.readyState, 4);
    assert.equal(xhr.status, 200);
    assert.equal(xhr.statusText, 'OK');
    assert.equal(xhr.responseURL, REAL_CHIME_URL);
    assert.equal(xhr.getResponseHeader('content-type'), 'audio/x-wav');
    assert.equal(xhr.getResponseHeader('Content-Type'), 'audio/x-wav');
    assert.equal(xhr.getResponseHeader('content-length'), '46');
    assert.equal(xhr.getResponseHeader('x-missing'), null);
    assert.match(xhr.getAllResponseHeaders(), /content-type:\s*audio\/x-wav/i);
    assertValidSilentWav(xhr.response);

    assert.deepEqual(onHandlerCounts, {
      readystatechange: 1,
      load: 1,
      loadend: 1
    });
    assert.ok(eventOrder.indexOf('on:readystatechange') < eventOrder.indexOf('on:load'));
    assert.ok(eventOrder.indexOf('on:load') < eventOrder.indexOf('on:loadend'));
    assert.equal(
      eventOrder.filter((e) => e === 'listener:loadend').length,
      1
    );
  }
});

test('XHR interception handles blob and text responseTypes', async () => {
  const { win, nativeCalls } = createWindowFixture();
  installStartupSoundBlocker(win, true);

  // Blob responseType
  const blobXhr = new win.XMLHttpRequest();
  blobXhr.open('GET', REAL_CHIME_URL, true);
  blobXhr.responseType = 'blob';
  await new Promise((resolve) => {
    blobXhr.onloadend = resolve;
    blobXhr.send();
  });
  assert.ok(blobXhr.response instanceof Blob);
  assert.equal(blobXhr.response.type, 'audio/x-wav');
  assertValidSilentWav(await blobXhr.response.arrayBuffer());

  // Default/text responseType
  const textXhr = new win.XMLHttpRequest();
  textXhr.open('GET', REAL_CHIME_URL, true);
  await new Promise((resolve) => {
    textXhr.onloadend = resolve;
    textXhr.send();
  });
  assert.equal(typeof textXhr.response, 'string');
  assert.equal(textXhr.responseText, textXhr.response);
  assert.equal(textXhr.response.length, 46);
  assert.equal(textXhr.response.slice(0, 4), 'RIFF');
  assert.equal(nativeCalls.send.length, 0);
});

const OVERRIDDEN_XHR_PROPS = [
  'readyState',
  'status',
  'statusText',
  'response',
  'responseText',
  'responseURL',
  'getResponseHeader',
  'getAllResponseHeaders',
  'abort'
];

test('XHR reuse after completed muted request restores prototype behavior and native abort', async () => {
  const { win, nativeCalls } = createWindowFixture();
  installStartupSoundBlocker(win, true);

  const xhr = new win.XMLHttpRequest();
  xhr.open('GET', REAL_CHIME_URL, true);
  xhr.responseType = 'arraybuffer';
  await new Promise((resolve) => {
    xhr.onloadend = resolve;
    xhr.send();
  });
  assert.equal(xhr.status, 200);
  assertValidSilentWav(xhr.response);

  // Reuse same XHR for a normal URL
  const normalUrl = 'https://www.youtube.com/api/stats/playback';
  xhr.open('GET', normalUrl, true);
  for (const prop of OVERRIDDEN_XHR_PROPS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(xhr, prop),
      false,
      `expected own override ${prop} to be removed on open()`
    );
  }
  assert.equal(xhr.readyState, 1);
  assert.equal(xhr.responseURL, normalUrl);

  xhr._nativeStatus = 204;
  xhr._nativeStatusText = 'No Content';
  xhr._nativeResponse = { native: true };
  xhr.send();

  assert.equal(nativeCalls.open.length, 2);
  assert.equal(nativeCalls.send.length, 1);
  assert.equal(xhr.status, 204);
  assert.equal(xhr.statusText, 'No Content');
  assert.deepEqual(xhr.response, { native: true });
  assert.equal(xhr.getResponseHeader('x-any'), 'native/header');
  assert.equal(xhr.getAllResponseHeaders(), 'x-native: true\r\n');

  xhr.abort();
  assert.equal(nativeCalls.abort.length, 1);
  assert.equal(xhr.readyState, 0);
});

test('XHR reuse interrupting a pending muted request cancels stale events and restores native behavior', async () => {
  const { win, nativeCalls } = createWindowFixture();
  installStartupSoundBlocker(win, true);

  const xhr = new win.XMLHttpRequest();
  const staleEvents = [];
  xhr.onreadystatechange = () => staleEvents.push('readystatechange');
  xhr.onload = () => staleEvents.push('load');
  xhr.onloadend = () => staleEvents.push('loadend');

  xhr.open('GET', REAL_CHIME_URL, true);
  xhr.responseType = 'arraybuffer';
  xhr.send();

  // Reuse BEFORE the synthetic async timer fires
  const normalUrl = 'https://www.gstatic.com/ytlr/sound/nav_move.wav';
  xhr.open('GET', normalUrl, true);
  for (const prop of OVERRIDDEN_XHR_PROPS) {
    assert.equal(
      Object.prototype.hasOwnProperty.call(xhr, prop),
      false,
      `expected own override ${prop} to be removed on interrupting open()`
    );
  }
  xhr._nativeStatus = 200;
  xhr._nativeResponse = 'native-sound';
  xhr.send();

  await new Promise((resolve) => setTimeout(resolve, 25));

  assert.deepEqual(staleEvents, []);
  assert.equal(nativeCalls.send.length, 1);
  assert.equal(xhr.status, 200);
  assert.equal(xhr.response, 'native-sound');
  assert.equal(xhr.responseURL, normalUrl);
  assert.equal(xhr.getResponseHeader('content-type'), 'native/header');
  xhr.abort();
  assert.equal(nativeCalls.abort.length, 1);
});

test('XHR abort() on pending muted request follows XHR spec without double-firing and allows reuse', async () => {
  for (const dispatchTriggersOnHandler of [true, false]) {
    const { win, nativeCalls } = createWindowFixture({
      dispatchTriggersOnHandler
    });
    installStartupSoundBlocker(win, true);

    const xhr = new win.XMLHttpRequest();
    const events = [];
    const snapshots = {};
    const onCounts = { readystatechange: 0, abort: 0, load: 0, loadend: 0 };

    const record = (name) => {
      events.push(name);
      snapshots[name] = {
        readyState: xhr.readyState,
        status: xhr.status,
        statusText: xhr.statusText,
        response: xhr.response,
        contentType: xhr.getResponseHeader('content-type'),
        allHeaders: xhr.getAllResponseHeaders()
      };
    };

    xhr.addEventListener('readystatechange', () => events.push('listener:readystatechange'));
    xhr.addEventListener('abort', () => events.push('listener:abort'));
    xhr.addEventListener('load', () => events.push('listener:load'));
    xhr.addEventListener('loadend', () => events.push('listener:loadend'));

    xhr.onreadystatechange = () => {
      onCounts.readystatechange += 1;
      record('on:readystatechange');
    };
    xhr.onabort = () => {
      onCounts.abort += 1;
      record('on:abort');
    };
    xhr.onload = () => {
      onCounts.load += 1;
      record('on:load');
    };
    xhr.onloadend = () => {
      onCounts.loadend += 1;
      record('on:loadend');
    };

    xhr.open('GET', REAL_CHIME_URL, true);
    xhr.responseType = 'arraybuffer';
    xhr.send();
    xhr.abort();

    // Immediately after abort(), state must reset to UNSENT (0)
    assert.equal(xhr.readyState, 0);
    assert.equal(xhr.status, 0);
    assert.equal(xhr.statusText, '');

    await new Promise((resolve) => setTimeout(resolve, 25));

    assert.deepEqual(onCounts, {
      readystatechange: 1,
      abort: 1,
      load: 0,
      loadend: 1
    });
    assert.equal(events.includes('listener:load'), false);
    assert.ok(events.indexOf('on:readystatechange') < events.indexOf('on:abort'));
    assert.ok(events.indexOf('on:abort') < events.indexOf('on:loadend'));

    for (const key of ['on:readystatechange', 'on:abort', 'on:loadend']) {
      assert.deepEqual(snapshots[key], {
        readyState: 4,
        status: 0,
        statusText: '',
        response: null,
        contentType: null,
        allHeaders: ''
      });
    }

    // Reuse after abort must restore native behavior
    xhr.open('GET', 'https://www.youtube.com/youtubei/v1/browse', true);
    xhr.send();
    assert.equal(nativeCalls.send.length, 1);
    assert.equal(xhr.getResponseHeader('x-any'), 'native/header');
  }
});

test('XHR abort() handles text empty response and post-DONE reset without spurious events', async () => {
  const { win, nativeCalls } = createWindowFixture();
  installStartupSoundBlocker(win, true);

  // Pending abort with text responseType exposes '' response/responseText
  const textXhr = new win.XMLHttpRequest();
  let abortedResponse;
  let abortedResponseText;
  textXhr.onabort = () => {
    abortedResponse = textXhr.response;
    abortedResponseText = textXhr.responseText;
  };
  textXhr.open('GET', REAL_CHIME_URL, true);
  textXhr.send();
  textXhr.abort();
  assert.equal(abortedResponse, '');
  assert.equal(abortedResponseText, '');
  assert.equal(textXhr.readyState, 0);

  // Abort after DONE resets to UNSENT without firing events
  const doneXhr = new win.XMLHttpRequest();
  doneXhr.open('GET', REAL_CHIME_URL, true);
  doneXhr.responseType = 'arraybuffer';
  await new Promise((resolve) => {
    doneXhr.onloadend = resolve;
    doneXhr.send();
  });
  assert.equal(doneXhr.readyState, 4);
  assert.equal(doneXhr.status, 200);

  const postDoneEvents = [];
  doneXhr.onreadystatechange = () => postDoneEvents.push('readystatechange');
  doneXhr.onabort = () => postDoneEvents.push('abort');
  doneXhr.onloadend = () => postDoneEvents.push('loadend');
  doneXhr.abort();

  assert.deepEqual(postDoneEvents, []);
  assert.equal(doneXhr.readyState, 0);
  assert.equal(doneXhr.status, 0);
  assert.equal(doneXhr.statusText, '');
  assert.equal(doneXhr.response, null);
  assert.equal(doneXhr.getResponseHeader('content-type'), null);
  assert.equal(doneXhr.getAllResponseHeaders(), '');

  doneXhr.open('GET', 'https://www.youtube.com/youtubei/v1/player', true);
  doneXhr.send();
  assert.equal(nativeCalls.send.length, 1);
});

test('non-matching fetch and XHR requests never read localStorage or invoke config reader', async () => {
  const { win, nativeCalls, fetchCalls } = createWindowFixture();
  let isEnabledCalls = 0;
  const controller = installStartupSoundBlocker(win, () => {
    isEnabledCalls += 1;
    return true;
  });

  const nonMatchingUrls = [
    'https://www.youtube.com/youtubei/v1/browse',
    'https://www.gstatic.com/ytlr/sound/click.wav',
    'https://rr1---sn-foo.googlevideo.com/videoplayback?mime=audio/webm'
  ];

  for (const url of nonMatchingUrls) {
    await win.fetch(url);
    await win.fetch(new URL(url));
    await win.fetch({ url });
    const xhr = new win.XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.send();
  }
  assert.equal(isEnabledCalls, 0);
  assert.equal(fetchCalls.length, nonMatchingUrls.length * 3);
  assert.equal(nativeCalls.send.length, nonMatchingUrls.length);

  // Matching URL consults predicate once per request
  await win.fetch(REAL_CHIME_URL);
  assert.equal(isEnabledCalls, 1);
  const matchingXhr = new win.XMLHttpRequest();
  matchingXhr.open('GET', REAL_CHIME_URL, true);
  matchingXhr.responseType = 'arraybuffer';
  matchingXhr.send();
  assert.equal(isEnabledCalls, 2);

  controller.uninstall();

  // Verify default localStorage.getItem fast-path as well
  let getItemCalls = 0;
  const { win: storageWin } = createWindowFixture();
  storageWin.localStorage = {
    getItem(key) {
      getItemCalls += 1;
      if (key === STORAGE_CONFIG_KEY) {
        return JSON.stringify({ [MUTE_STARTUP_SOUND_CONFIG_KEY]: true });
      }
      return null;
    }
  };
  installStartupSoundBlocker(storageWin);

  for (const url of nonMatchingUrls) {
    await storageWin.fetch(url);
    const xhr = new storageWin.XMLHttpRequest();
    xhr.open('GET', url, true);
    xhr.send();
  }
  assert.equal(getItemCalls, 0);

  await storageWin.fetch(REAL_CHIME_URL);
  assert.equal(getItemCalls, 1);
  const chimeXhr = new storageWin.XMLHttpRequest();
  chimeXhr.open('GET', REAL_CHIME_URL, true);
  chimeXhr.responseType = 'arraybuffer';
  chimeXhr.send();
  assert.equal(getItemCalls, 2);
});

test('XHR passes straight through when disabled or URL does not match, and reacts dynamically', () => {
  const { win, nativeCalls } = createWindowFixture();
  let muted = false;
  installStartupSoundBlocker(win, () => muted);

  // Disabled: startup chime goes through
  const disabledXhr = new win.XMLHttpRequest();
  disabledXhr.open('GET', REAL_CHIME_URL, true);
  disabledXhr.send();
  assert.equal(nativeCalls.send.length, 1);

  // Enabled: normal UI navigation sound still goes through
  muted = true;
  const navSoundXhr = new win.XMLHttpRequest();
  navSoundXhr.open('GET', 'https://www.gstatic.com/ytlr/sound/nav_move.wav', true);
  navSoundXhr.send();
  assert.equal(nativeCalls.send.length, 2);

  // Enabled: startup chime is intercepted
  const chimeXhr = new win.XMLHttpRequest();
  chimeXhr.open('GET', REAL_CHIME_URL, true);
  chimeXhr.responseType = 'arraybuffer';
  chimeXhr.send();
  assert.equal(nativeCalls.send.length, 2);

  // Disabled again: startup chime goes through
  muted = false;
  const restoredXhr = new win.XMLHttpRequest();
  restoredXhr.open('GET', REAL_CHIME_URL, true);
  restoredXhr.send();
  assert.equal(nativeCalls.send.length, 3);
});

test('fetch interception resolves silent WAV Response when enabled and passes through otherwise', async () => {
  const { win, fetchCalls } = createWindowFixture();
  let muted = false;
  installStartupSoundBlocker(win, () => muted);

  // Disabled pass-through
  const passDisabled = await win.fetch(REAL_CHIME_URL);
  assert.equal(passDisabled.native, true);
  assert.equal(fetchCalls.length, 1);

  // Enabled non-matching pass-through
  muted = true;
  const passNav = await win.fetch('https://www.gstatic.com/ytlr/sound/click.wav');
  assert.equal(passNav.native, true);
  assert.equal(fetchCalls.length, 2);

  // Enabled matching string, URL, and Request-like objects
  for (const input of [
    REAL_CHIME_URL,
    new URL(REAL_CHIME_URL),
    { url: REAL_CHIME_URL }
  ]) {
    const res = await win.fetch(input);
    assert.equal(res.status, 200);
    assert.equal(res.statusText, 'OK');
    assert.equal(res.headers.get('content-type'), 'audio/x-wav');
    assertValidSilentWav(await res.arrayBuffer());
  }
  assert.equal(fetchCalls.length, 2);
});

test('default installer reads localStorage dynamically and readStoredMuteStartupSound handles missing/invalid data', () => {
  const { win, nativeCalls } = createWindowFixture();
  assert.equal(readStoredMuteStartupSound(null), undefined);
  assert.equal(readStoredMuteStartupSound(win), undefined);

  win.localStorage[STORAGE_CONFIG_KEY] = '{invalid-json';
  assert.equal(readStoredMuteStartupSound(win), undefined);

  win.localStorage[STORAGE_CONFIG_KEY] = JSON.stringify({ enableAdBlock: true });
  assert.equal(readStoredMuteStartupSound(win), undefined);

  installStartupSoundBlocker(win);

  const offXhr = new win.XMLHttpRequest();
  offXhr.open('GET', REAL_CHIME_URL, true);
  offXhr.send();
  assert.equal(nativeCalls.send.length, 1);

  win.localStorage[STORAGE_CONFIG_KEY] = JSON.stringify({
    [MUTE_STARTUP_SOUND_CONFIG_KEY]: true
  });
  assert.equal(readStoredMuteStartupSound(win), true);

  const onXhr = new win.XMLHttpRequest();
  onXhr.open('GET', REAL_CHIME_URL, true);
  onXhr.responseType = 'arraybuffer';
  onXhr.send();
  assert.equal(nativeCalls.send.length, 1);
});

test('installStartupSoundBlocker is idempotent, restores originals on uninstall, and handles missing APIs', () => {
  const { win } = createWindowFixture();
  const origOpen = win.XMLHttpRequest.prototype.open;
  const origSend = win.XMLHttpRequest.prototype.send;
  const origFetch = win.fetch;

  const controller = installStartupSoundBlocker(win, () => true);
  assert.ok(controller);
  assert.equal(installStartupSoundBlocker(win, () => true), null);

  controller.uninstall();
  assert.equal(win.XMLHttpRequest.prototype.open, origOpen);
  assert.equal(win.XMLHttpRequest.prototype.send, origSend);
  assert.equal(win.fetch, origFetch);
  assert.equal(win.__ytafStartupSoundBlockerInstalled, false);

  assert.equal(installStartupSoundBlocker(null, () => true), null);
  assert.equal(installStartupSoundBlocker({}, () => true), null);
});

test('config defaults muteStartupSound to false, locales translate it, and UI/preload wire it', () => {
  const fresh = loadConfigModule();
  assert.equal(fresh.configRead(MUTE_STARTUP_SOUND_CONFIG_KEY), false);

  const legacy = loadConfigModule({
    [fresh.CONFIG_KEY]: JSON.stringify({ enableAdBlock: true })
  });
  assert.equal(legacy.configRead(MUTE_STARTUP_SOUND_CONFIG_KEY), false);

  fresh.configWrite(MUTE_STARTUP_SOUND_CONFIG_KEY, true);
  assert.equal(fresh.configRead(MUTE_STARTUP_SOUND_CONFIG_KEY), true);
  const reloaded = loadConfigModule(fresh.localStorage);
  assert.equal(reloaded.configRead(MUTE_STARTUP_SOUND_CONFIG_KEY), true);

  const enLocale = loadLocale('en');
  for (const code of LOCALES) {
    const locale = loadLocale(code);
    assert.equal(typeof locale.ui.muteStartupSound, 'string');
    assert.ok(locale.ui.muteStartupSound.trim().length > 0);
    if (code !== 'en') {
      assert.notEqual(
        locale.ui.muteStartupSound,
        enLocale.ui.muteStartupSound,
        `${code}.ui.muteStartupSound should be translated`
      );
    }
  }

  const uiSource = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8');
  const preloadSource = readFileSync(
    new URL('../src/adblock-preload.js', import.meta.url),
    'utf8'
  );
  assert.match(uiSource, /'__mute_startup_sound'/);
  assert.match(uiSource, /configRead\('muteStartupSound'\)/);
  assert.match(uiSource, /callbackConfig\('muteStartupSound'\)/);
  assert.match(preloadSource, /installStartupSoundBlocker\(/);
});
