import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import {
  VOICE_IME_HINT_DURATION_MS,
  installVoiceImeHint,
  parseVoiceImeSeq
} from '../src/voice-ime-hint.mjs';
import { DEEP_LINK_EVENT } from '../src/deep-link-hook.mjs';
import { LOCALES, loadLocale } from './language-helpers.mjs';

function createFakeDomAndWindow(initialDeviceInfo) {
  let nextTimerId = 1;
  const timeouts = new Map();
  const intervals = new Map();
  const docListeners = new Map();
  const winListeners = new Map();

  function addListener(map, type, fn) {
    if (!map.has(type)) map.set(type, new Set());
    map.get(type).add(fn);
  }
  function removeListener(map, type, fn) {
    const set = map.get(type);
    if (set) set.delete(fn);
  }
  function dispatch(map, type, event = {}) {
    const set = map.get(type);
    if (!set) return;
    for (const fn of Array.from(set)) fn(event);
  }

  function createElement(tag) {
    const classes = new Set();
    const attrs = new Map();
    const children = [];
    const el = {
      tagName: tag.toUpperCase(),
      parentNode: null,
      children,
      textContent: '',
      classList: {
        add: (c) => classes.add(c),
        remove: (c) => classes.delete(c),
        contains: (c) => classes.has(c)
      },
      setAttribute: (k, v) => attrs.set(k, String(v)),
      getAttribute: (k) => attrs.get(k) || null,
      appendChild(child) {
        child.parentNode = el;
        children.push(child);
        return child;
      },
      removeChild(child) {
        const idx = children.indexOf(child);
        if (idx >= 0) children.splice(idx, 1);
        child.parentNode = null;
        return child;
      }
    };
    return el;
  }

  const body = createElement('body');
  const doc = {
    body,
    createElement,
    querySelector(selector) {
      if (!selector.startsWith('.')) return null;
      const cls = selector.slice(1);
      const visit = (node) => {
        for (const child of node.children) {
          if (child.classList.contains(cls)) return child;
          const nested = visit(child);
          if (nested) return nested;
        }
        return null;
      };
      return visit(body);
    },
    addEventListener: (type, fn) => addListener(docListeners, type, fn),
    removeEventListener: (type, fn) => removeListener(docListeners, type, fn),
    dispatchEvent: (type, ev) => dispatch(docListeners, type, ev)
  };

  let deviceInfo = initialDeviceInfo;
  const win = {
    h5vcc:
      initialDeviceInfo === undefined
        ? undefined
        : {
            system: {
              get ytafDeviceInformation() {
                return deviceInfo;
              }
            }
          },
    setTimeout(fn, ms) {
      const id = nextTimerId++;
      timeouts.set(id, { fn, ms });
      return id;
    },
    clearTimeout(id) {
      timeouts.delete(id);
    },
    setInterval(fn, ms) {
      const id = nextTimerId++;
      intervals.set(id, { fn, ms });
      return id;
    },
    clearInterval(id) {
      intervals.delete(id);
    },
    addEventListener: (type, fn) => addListener(winListeners, type, fn),
    removeEventListener: (type, fn) => removeListener(winListeners, type, fn),
    dispatchEvent: (type, ev) => dispatch(winListeners, type, ev)
  };

  return {
    doc,
    win,
    timeouts,
    intervals,
    docListeners,
    winListeners,
    setDeviceInfo(next) {
      deviceInfo = next;
    },
    runTimeoutsByMs(ms) {
      const due = Array.from(timeouts.entries()).filter(([, t]) => t.ms === ms);
      for (const [id, t] of due) {
        timeouts.delete(id);
        t.fn();
      }
    }
  };
}

test('parseVoiceImeSeq handles missing, malformed, and valid payloads', () => {
  assert.equal(parseVoiceImeSeq(null), 0);
  assert.equal(parseVoiceImeSeq(''), 0);
  assert.equal(parseVoiceImeSeq('{"brand":"LG","model":"OLED42C4"}'), 0);
  assert.equal(parseVoiceImeSeq('{"voiceImeSeq":0}'), 0);
  assert.equal(parseVoiceImeSeq('{"voiceImeSeq":-3}'), 0);
  assert.equal(parseVoiceImeSeq('{"voiceImeSeq":"bad"}'), 0);
  assert.equal(parseVoiceImeSeq('not-json "voiceImeSeq"'), 0);
  assert.equal(parseVoiceImeSeq('{"brand":"LG","voiceImeSeq":1}'), 1);
  assert.equal(parseVoiceImeSeq('{"brand":"LG","voiceImeSeq":42}'), 42);
});

test('installVoiceImeHint exits cleanly without h5vcc device info', () => {
  const env = createFakeDomAndWindow(undefined);
  const handle = installVoiceImeHint(env.win, env.doc, {
    getMessage: () => 'hint'
  });
  assert.equal(handle, null);
  assert.equal(env.intervals.size, 0);
});

test('hint stays hidden while direct mic works and shows only when voiceImeSeq increments', () => {
  const env = createFakeDomAndWindow('{"brand":"LG","webos":"11.0.0"}');
  const handle = installVoiceImeHint(env.win, env.doc, {
    getMessage: () =>
      'Direct mic restricted on this TV — use the keyboard mic to search by voice.'
  });
  assert.ok(handle);
  assert.equal(env.intervals.size, 1);

  // Unchanged payload (direct mic working): never shows toast.
  assert.equal(handle.checkOnce(), false);
  assert.equal(handle.isVisible(), false);
  assert.equal(env.doc.querySelector('.ytaf-voice-ime-hint'), null);

  // Native LG IME fallback opens -> voiceImeSeq advances to 1.
  env.setDeviceInfo('{"brand":"LG","webos":"11.0.0","voiceImeSeq":1}');
  assert.equal(handle.checkOnce(), true);
  assert.equal(handle.isVisible(), true);

  const container = env.doc.querySelector('.ytaf-voice-ime-hint-container');
  const pill = env.doc.querySelector('.ytaf-voice-ime-hint');
  assert.ok(container);
  assert.ok(pill);
  assert.equal(pill.getAttribute('role'), 'status');
  assert.match(pill.textContent, /keyboard mic/);
  assert.equal(pill.classList.contains('ytaf-voice-ime-hint-hidden'), true);

  // Reveal transition removes hidden class.
  env.runTimeoutsByMs(50);
  assert.equal(pill.classList.contains('ytaf-voice-ime-hint-hidden'), false);

  // Polling again with same seq does not re-trigger.
  assert.equal(handle.checkOnce(), false);

  // Auto-dismiss after ~6 s hides and removes pill cleanly.
  env.runTimeoutsByMs(VOICE_IME_HINT_DURATION_MS);
  assert.equal(pill.classList.contains('ytaf-voice-ime-hint-hidden'), true);
  env.runTimeoutsByMs(300);
  assert.equal(handle.isVisible(), false);
  assert.equal(env.doc.querySelector('.ytaf-voice-ime-hint'), null);

  handle.stop();
  assert.equal(env.intervals.size, 0);
});

test('hint does not flash on reload if voiceImeSeq is already non-zero, and replaces without stacking', () => {
  const env = createFakeDomAndWindow('{"brand":"LG","voiceImeSeq":3}');
  const handle = installVoiceImeHint(env.win, env.doc, {
    getMessage: () => 'Hint text'
  });
  assert.equal(handle.checkOnce(), false);
  assert.equal(handle.isVisible(), false);

  env.setDeviceInfo('{"brand":"LG","voiceImeSeq":4}');
  assert.equal(handle.checkOnce(), true);
  env.setDeviceInfo('{"brand":"LG","voiceImeSeq":5}');
  assert.equal(handle.checkOnce(), true);

  const container = env.doc.querySelector('.ytaf-voice-ime-hint-container');
  assert.equal(container.children.length, 1);

  handle.stop();
});

test('hint dismisses early on voice search deep link, hashchange, and popstate', () => {
  const triggers = [
    (env) => env.doc.dispatchEvent(DEEP_LINK_EVENT, { detail: { link: 'https://www.youtube.com/tv?vq=test' } }),
    (env) => env.win.dispatchEvent('hashchange'),
    (env) => env.win.dispatchEvent('popstate')
  ];

  for (const trigger of triggers) {
    const env = createFakeDomAndWindow('{"brand":"LG"}');
    const handle = installVoiceImeHint(env.win, env.doc, {
      getMessage: () => 'Hint text'
    });
    env.setDeviceInfo('{"brand":"LG","voiceImeSeq":1}');
    assert.equal(handle.checkOnce(), true);
    env.runTimeoutsByMs(50);

    const pill = env.doc.querySelector('.ytaf-voice-ime-hint');
    assert.equal(pill.classList.contains('ytaf-voice-ime-hint-hidden'), false);

    trigger(env);
    assert.equal(pill.classList.contains('ytaf-voice-ime-hint-hidden'), true);
    env.runTimeoutsByMs(300);
    assert.equal(handle.isVisible(), false);
    assert.equal(env.docListeners.get(DEEP_LINK_EVENT)?.size || 0, 0);
    assert.equal(env.winListeners.get('hashchange')?.size || 0, 0);
    assert.equal(env.winListeners.get('popstate')?.size || 0, 0);
    handle.stop();
  }
});

test('all 28 locales define voiceImeFallbackHint and CSS positions it top-right', () => {
  assert.equal(LOCALES.length, 28);
  for (const code of LOCALES) {
    const bundle = loadLocale(code);
    const value = bundle && bundle.ui && bundle.ui.voiceImeFallbackHint;
    assert.equal(typeof value, 'string', `${code} missing ui.voiceImeFallbackHint`);
    assert.ok(value.trim().length > 10, `${code} empty ui.voiceImeFallbackHint`);
  }
  assert.equal(
    loadLocale('en').ui.voiceImeFallbackHint,
    'Direct mic restricted on this TV — use the keyboard mic to search by voice.'
  );
  assert.equal(
    loadLocale('pt').ui.voiceImeFallbackHint,
    'Microfone direto restrito nesta TV — use o microfone do teclado para falar.'
  );
  assert.equal(
    loadLocale('pt-br').ui.voiceImeFallbackHint,
    'Microfone direto restrito nesta TV — use o microfone do teclado para falar.'
  );

  const uiCss = readFileSync(new URL('../src/ui.css', import.meta.url), 'utf8');
  assert.match(uiCss, /\.ytaf-voice-ime-hint-container\s*\{[^}]*top:/s);
  assert.match(uiCss, /\.ytaf-voice-ime-hint-container\s*\{[^}]*right:/s);
  assert.match(uiCss, /\.ytaf-voice-ime-hint-container\s*\{[^}]*pointer-events:\s*none/s);

  const oledCss = readFileSync(
    new URL('../src/oled-black-theme.css', import.meta.url),
    'utf8'
  );
  assert.match(oledCss, /html\.ytaf-oled-black\s+\.ytaf-voice-ime-hint/);
});
