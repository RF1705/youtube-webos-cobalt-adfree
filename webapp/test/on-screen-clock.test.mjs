import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import {
  ON_SCREEN_CLOCK_CLASS,
  ON_SCREEN_CLOCK_FORMAT_KEY,
  ON_SCREEN_CLOCK_ID,
  ON_SCREEN_CLOCK_MODE_KEY,
  ON_SCREEN_CLOCK_POSITION_KEY,
  ON_SCREEN_CLOCK_STYLE_KEY,
  formatClockTime,
  getClockPixelShift,
  getDelayUntilNextMinute,
  installOnScreenClock,
  normalizeOnScreenClockFormat,
  normalizeOnScreenClockMode,
  normalizeOnScreenClockPosition,
  normalizeOnScreenClockStyle,
  shouldShowClock
} from '../src/on-screen-clock-controller.mjs';

function createMockElement(tagName, doc) {
  const classes = new Set();
  const attributes = new Map();
  const element = {
    tagName: String(tagName).toUpperCase(),
    id: '',
    textContent: '',
    style: {},
    parentNode: null,
    children: [],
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
    },
    setAttribute(name, value) {
      attributes.set(name, String(value));
    },
    getAttribute(name) {
      return attributes.get(name);
    },
    appendChild(child) {
      child.parentNode = element;
      element.children.push(child);
      if (child.id) {
        doc._byId.set(child.id, child);
      }
      return child;
    },
    removeChild(child) {
      element.children = element.children.filter((item) => item !== child);
      child.parentNode = null;
      if (child.id && doc._byId.get(child.id) === child) {
        doc._byId.delete(child.id);
      }
      return child;
    }
  };
  Object.defineProperty(element, 'id', {
    get() {
      return attributes.get('id') || '';
    },
    set(value) {
      const prev = attributes.get('id');
      if (prev && doc._byId.get(prev) === element) {
        doc._byId.delete(prev);
      }
      attributes.set('id', String(value));
      if (element.parentNode) {
        doc._byId.set(String(value), element);
      }
    }
  });
  return element;
}

function createClockHarness(initialConfig = {}, initialBodyClasses = ['WEB_PAGE_TYPE_BROWSE']) {
  const config = {
    [ON_SCREEN_CLOCK_MODE_KEY]: 'off',
    [ON_SCREEN_CLOCK_POSITION_KEY]: 'top-right',
    [ON_SCREEN_CLOCK_FORMAT_KEY]: '24h',
    ...initialConfig
  };
  const bodyClasses = new Set(initialBodyClasses);
  const listeners = new Map();
  const timers = new Map();
  const clearedTimers = [];
  const observers = [];
  let nextTimerId = 1;
  let currentDate = new Date(2026, 11, 19, 13, 9, 15, 250);

  const doc = {
    _byId: new Map(),
    body: {
      children: [],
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
      },
      appendChild(child) {
        child.parentNode = doc.body;
        doc.body.children.push(child);
        if (child.id) {
          doc._byId.set(child.id, child);
        }
        return child;
      },
      removeChild(child) {
        doc.body.children = doc.body.children.filter((item) => item !== child);
        child.parentNode = null;
        if (child.id && doc._byId.get(child.id) === child) {
          doc._byId.delete(child.id);
        }
        return child;
      }
    },
    createElement(tagName) {
      return createMockElement(tagName, doc);
    },
    getElementById(id) {
      return doc._byId.get(id) || null;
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
    dispatchConfigChange(key, value) {
      config[key] = value;
      const set = listeners.get('ytaf-config-changed');
      if (!set) return;
      const event = { type: 'ytaf-config-changed', detail: { key, value } };
      for (const fn of Array.from(set)) {
        fn(event);
      }
    }
  };

  class FakeMutationObserver {
    constructor(callback) {
      this.callback = callback;
      this.active = false;
      this.disconnected = false;
      this.target = null;
      this.options = null;
      observers.push(this);
    }
    observe(target, options) {
      this.target = target;
      this.options = options;
      this.active = true;
    }
    disconnect() {
      this.active = false;
      this.disconnected = true;
    }
    trigger() {
      if (this.active) {
        this.callback([{ type: 'attributes', attributeName: 'class' }]);
      }
    }
  }

  const controller = installOnScreenClock({
    readConfig: (key) => config[key],
    doc,
    now: () => currentDate,
    setTimeoutFn(fn, delay) {
      const id = nextTimerId++;
      timers.set(id, { fn, delay });
      return id;
    },
    clearTimeoutFn(id) {
      clearedTimers.push(id);
      timers.delete(id);
    },
    MutationObserverCtor: FakeMutationObserver
  });

  return {
    controller,
    doc,
    timers,
    clearedTimers,
    observers,
    getOverlay: () => doc.getElementById(ON_SCREEN_CLOCK_ID),
    setNow(date) {
      currentDate = date;
    },
    setBodyClasses(classes) {
      bodyClasses.clear();
      for (const cls of classes) {
        bodyClasses.add(cls);
      }
      for (const observer of observers) {
        if (observer.active) {
          observer.trigger();
        }
      }
    },
    activeObservers: () => observers.filter((o) => o.active),
    fireNextTimer() {
      const entry = timers.entries().next();
      if (entry.done) return null;
      const [id, timer] = entry.value;
      timers.delete(id);
      timer.fn();
      return timer.delay;
    },
    configListenerCount: () => (listeners.get('ytaf-config-changed') || new Set()).size
  };
}

test('normalizers accept valid values and fall back on invalid or undefined values', () => {
  assert.equal(normalizeOnScreenClockMode('off'), 'off');
  assert.equal(normalizeOnScreenClockMode('always'), 'always');
  assert.equal(normalizeOnScreenClockMode('menus'), 'menus');
  assert.equal(normalizeOnScreenClockMode('watch'), 'watch');
  assert.equal(normalizeOnScreenClockMode('invalid'), 'off');
  assert.equal(normalizeOnScreenClockMode(undefined), 'off');

  assert.equal(normalizeOnScreenClockPosition('top-right'), 'top-right');
  assert.equal(normalizeOnScreenClockPosition('top-left'), 'top-left');
  assert.equal(normalizeOnScreenClockPosition('bottom-left'), 'bottom-left');
  assert.equal(normalizeOnScreenClockPosition('bottom-right'), 'bottom-right');
  assert.equal(normalizeOnScreenClockPosition('center'), 'top-right');
  assert.equal(normalizeOnScreenClockPosition(null), 'top-right');

  assert.equal(normalizeOnScreenClockFormat('24h'), '24h');
  assert.equal(normalizeOnScreenClockFormat('12h'), '12h');
  assert.equal(normalizeOnScreenClockFormat('iso'), '24h');
  assert.equal(normalizeOnScreenClockFormat(undefined), '24h');

  assert.equal(normalizeOnScreenClockStyle('framed'), 'framed');
  assert.equal(normalizeOnScreenClockStyle('plain'), 'plain');
  assert.equal(normalizeOnScreenClockStyle('glass'), 'framed');
  assert.equal(normalizeOnScreenClockStyle(undefined), 'framed');
});

test('formatClockTime formats 24h and 12h edge times and rejects invalid dates', () => {
  const cases = [
    [new Date(2026, 0, 1, 0, 5, 0), '00:05', '12:05 AM'],
    [new Date(2026, 0, 1, 12, 0, 0), '12:00', '12:00 PM'],
    [new Date(2026, 0, 1, 13, 9, 0), '13:09', '1:09 PM'],
    [new Date(2026, 0, 1, 23, 59, 0), '23:59', '11:59 PM']
  ];

  for (const [date, expected24, expected12] of cases) {
    assert.equal(formatClockTime(date, '24h'), expected24);
    assert.equal(formatClockTime(date, '12h'), expected12);
    assert.equal(formatClockTime(date, 'unknown'), expected24);
  }

  assert.equal(formatClockTime(new Date(NaN), '24h'), '');
  assert.equal(formatClockTime(null, '12h'), '');
});

test('getClockPixelShift is deterministic, bounded within ±4px, and cycles across minutes', () => {
  const seen = new Set();
  for (let minute = 0; minute < 16; minute += 1) {
    const shift = getClockPixelShift(minute);
    assert.ok(shift.x >= -4 && shift.x <= 4, `x out of bounds: ${shift.x}`);
    assert.ok(shift.y >= -4 && shift.y <= 4, `y out of bounds: ${shift.y}`);
    assert.deepEqual(shift, getClockPixelShift(minute + 16));
    assert.deepEqual(shift, getClockPixelShift(new Date(minute * 60000)));
    seen.add(`${shift.x},${shift.y}`);
  }
  assert.ok(seen.size > 1, 'pixel shift must vary across consecutive minutes');

  const negative = getClockPixelShift(-1);
  assert.ok(negative.x >= -4 && negative.x <= 4);
  assert.ok(negative.y >= -4 && negative.y <= 4);
});

test('getDelayUntilNextMinute aligns to next minute boundary and clamps to >= 250ms', () => {
  assert.equal(getDelayUntilNextMinute(new Date(2026, 0, 1, 12, 0, 15, 250)), 44800);
  assert.equal(getDelayUntilNextMinute(new Date(2026, 0, 1, 12, 0, 0, 0)), 60050);
  assert.equal(getDelayUntilNextMinute(new Date(2026, 0, 1, 12, 0, 59, 950)), 250);
  assert.equal(getDelayUntilNextMinute(new Date(2026, 0, 1, 12, 0, 59, 999)), 250);
  assert.equal(getDelayUntilNextMinute(new Date(NaN)), 60000);
});

test('shouldShowClock applies visibility rules across off, always, menus, and watch', () => {
  const makeDoc = (classes) => ({
    body: { classList: { contains: (cls) => classes.includes(cls) } }
  });

  const browse = makeDoc(['WEB_PAGE_TYPE_BROWSE']);
  const watch = makeDoc(['WEB_PAGE_TYPE_WATCH']);
  const shorts = makeDoc(['WEB_PAGE_TYPE_SHORTS']);

  assert.equal(shouldShowClock('off', browse), false);
  assert.equal(shouldShowClock('off', watch), false);
  assert.equal(shouldShowClock('always', browse), true);
  assert.equal(shouldShowClock('always', watch), true);
  assert.equal(shouldShowClock('always', shorts), true);
  assert.equal(shouldShowClock('menus', browse), true);
  assert.equal(shouldShowClock('menus', watch), false);
  assert.equal(shouldShowClock('menus', shorts), false);
  assert.equal(shouldShowClock('watch', browse), false);
  assert.equal(shouldShowClock('watch', watch), true);
  assert.equal(shouldShowClock('watch', shorts), true);
});

test('controller starts idle when off with no DOM element, timer, or observer', () => {
  const h = createClockHarness({ [ON_SCREEN_CLOCK_MODE_KEY]: 'off' });
  assert.equal(h.getOverlay(), null);
  assert.equal(h.timers.size, 0);
  assert.equal(h.activeObservers().length, 0);
});

test('controller handles mode transitions, body class mutations, live updates, timer ticks, and cleanup', () => {
  const h = createClockHarness();
  const baseDate = new Date(2026, 11, 19, 13, 9, 15, 250);
  h.setNow(baseDate);

  // off -> always: shows immediately without MutationObserver.
  h.doc.dispatchConfigChange(ON_SCREEN_CLOCK_MODE_KEY, 'always');
  let overlay = h.getOverlay();
  assert.ok(overlay);
  assert.equal(overlay.textContent, '13:09');
  assert.ok(overlay.classList.contains(ON_SCREEN_CLOCK_CLASS));
  assert.ok(overlay.classList.contains(`${ON_SCREEN_CLOCK_CLASS}--top-right`));
  const shift0 = getClockPixelShift(baseDate);
  assert.equal(overlay.style.transform, `translate3d(${shift0.x}px, ${shift0.y}px, 0)`);
  assert.equal(overlay.getAttribute('aria-hidden'), 'true');
  assert.equal(h.activeObservers().length, 0);
  assert.equal(h.timers.size, 1);
  assert.equal(Array.from(h.timers.values())[0].delay, 44800);

  // Live position and format updates.
  h.doc.dispatchConfigChange(ON_SCREEN_CLOCK_POSITION_KEY, 'bottom-left');
  assert.ok(overlay.classList.contains(`${ON_SCREEN_CLOCK_CLASS}--bottom-left`));
  assert.ok(!overlay.classList.contains(`${ON_SCREEN_CLOCK_CLASS}--top-right`));

  h.doc.dispatchConfigChange(ON_SCREEN_CLOCK_FORMAT_KEY, '12h');
  assert.equal(overlay.textContent, '1:09 PM');

  // Default style is framed; live toggle to plain keeps pixel shift, position, and format.
  assert.ok(overlay.classList.contains(`${ON_SCREEN_CLOCK_CLASS}--framed`));
  assert.ok(!overlay.classList.contains(`${ON_SCREEN_CLOCK_CLASS}--plain`));
  h.doc.dispatchConfigChange(ON_SCREEN_CLOCK_STYLE_KEY, 'plain');
  assert.ok(overlay.classList.contains(`${ON_SCREEN_CLOCK_CLASS}--plain`));
  assert.ok(!overlay.classList.contains(`${ON_SCREEN_CLOCK_CLASS}--framed`));
  assert.ok(overlay.classList.contains(`${ON_SCREEN_CLOCK_CLASS}--bottom-left`));
  assert.equal(overlay.textContent, '1:09 PM');
  assert.equal(overlay.style.transform, `translate3d(${shift0.x}px, ${shift0.y}px, 0)`);
  h.doc.dispatchConfigChange(ON_SCREEN_CLOCK_STYLE_KEY, 'framed');
  assert.ok(overlay.classList.contains(`${ON_SCREEN_CLOCK_CLASS}--framed`));
  assert.ok(!overlay.classList.contains(`${ON_SCREEN_CLOCK_CLASS}--plain`));

  // Minute timer tick updates text and pixel shift and reschedules.
  const nextDate = new Date(2026, 11, 19, 13, 10, 0, 50);
  h.setNow(nextDate);
  h.fireNextTimer();
  assert.equal(overlay.textContent, '1:10 PM');
  const shift1 = getClockPixelShift(nextDate);
  assert.equal(overlay.style.transform, `translate3d(${shift1.x}px, ${shift1.y}px, 0)`);
  assert.equal(h.timers.size, 1);
  assert.equal(Array.from(h.timers.values())[0].delay, 60000);

  // always -> menus: attaches observer watching body class attribute.
  h.doc.dispatchConfigChange(ON_SCREEN_CLOCK_MODE_KEY, 'menus');
  assert.equal(h.activeObservers().length, 1);
  assert.deepEqual(h.activeObservers()[0].options, {
    attributes: true,
    attributeFilter: ['class']
  });
  assert.ok(h.getOverlay());

  // Browse -> Watch hides clock and cancels timer.
  h.setBodyClasses(['WEB_PAGE_TYPE_WATCH']);
  assert.equal(h.getOverlay(), null);
  assert.equal(h.timers.size, 0);

  // menus -> watch shows clock on Watch and Shorts, hides on Browse.
  h.doc.dispatchConfigChange(ON_SCREEN_CLOCK_MODE_KEY, 'watch');
  assert.ok(h.getOverlay());
  assert.equal(h.timers.size, 1);

  h.setBodyClasses(['WEB_PAGE_TYPE_SHORTS']);
  assert.ok(h.getOverlay());

  h.setBodyClasses(['WEB_PAGE_TYPE_BROWSE']);
  assert.equal(h.getOverlay(), null);
  assert.equal(h.timers.size, 0);

  // Re-show on Watch, then switch to off: cleans up overlay, timer, and observer.
  h.setBodyClasses(['WEB_PAGE_TYPE_WATCH']);
  assert.ok(h.getOverlay());
  assert.equal(h.timers.size, 1);
  assert.equal(h.activeObservers().length, 1);

  h.doc.dispatchConfigChange(ON_SCREEN_CLOCK_MODE_KEY, 'off');
  assert.equal(h.getOverlay(), null);
  assert.equal(h.timers.size, 0);
  assert.equal(h.activeObservers().length, 0);

  // dispose() removes config listener as well.
  assert.equal(h.configListenerCount(), 1);
  h.controller.dispose();
  assert.equal(h.configListenerCount(), 0);
});

test('config.js defines on-screen clock defaults and normalizes invalid style', () => {
  const source = readFileSync(new URL('../src/config.js', import.meta.url), 'utf8').replace(
    /export function /g,
    'function '
  );
  const context = vm.createContext({
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        this.detail = init?.detail;
      }
    },
    window: { localStorage: {}, dispatchEvent() {} },
    document: { dispatchEvent() {} },
    console: { info() {}, warn() {}, error() {} }
  });
  vm.runInContext(`${source}\nthis.__configRead = configRead;\nthis.__configWrite = configWrite;`, context);
  assert.equal(context.__configRead('onScreenClockMode'), 'off');
  assert.equal(context.__configRead('onScreenClockPosition'), 'top-right');
  assert.equal(context.__configRead('onScreenClockFormat'), '24h');
  assert.equal(context.__configRead('onScreenClockStyle'), 'framed');
  context.__configWrite('onScreenClockStyle', 'invalid');
  assert.equal(context.__configRead('onScreenClockStyle'), 'framed');
  context.__configWrite('onScreenClockStyle', 'plain');
  assert.equal(context.__configRead('onScreenClockStyle'), 'plain');

  const invalidContext = vm.createContext({
    window: {
      localStorage: {
        'ytaf-configuration-cobalt-adfree-v2': JSON.stringify({ onScreenClockStyle: 'neon' })
      },
      dispatchEvent() {}
    },
    document: { dispatchEvent() {} },
    console: { info() {}, warn() {}, error() {} }
  });
  vm.runInContext(`${source}\nthis.__configRead = configRead;`, invalidContext);
  assert.equal(invalidContext.__configRead('onScreenClockStyle'), 'framed');
});

test('on-screen-clock.css respects Cobalt constraints and adblock-main.js wires startup', () => {
  const css = readFileSync(new URL('../src/on-screen-clock.css', import.meta.url), 'utf8');
  assert.match(css, /position:\s*fixed/);
  assert.match(css, /z-index:\s*11000/);
  assert.match(css, /pointer-events:\s*none/);
  assert.match(css, /user-select:\s*none/);
  assert.match(css, /tabular-nums/);
  assert.doesNotMatch(css, /backdrop-filter/i);
  for (const pos of ['top-right', 'top-left', 'bottom-left', 'bottom-right']) {
    assert.match(css, new RegExp(`\\.ytaf-on-screen-clock--${pos}\\s*\\{`));
  }
  const plainMatch = css.match(/\.ytaf-on-screen-clock--plain\s*\{([^}]+)\}/);
  assert.ok(plainMatch, 'expected .ytaf-on-screen-clock--plain rule');
  assert.match(plainMatch[1], /background:\s*transparent/);
  assert.match(plainMatch[1], /border:\s*0/);
  assert.match(plainMatch[1], /padding:\s*0/);
  assert.match(plainMatch[1], /text-shadow:\s*0 1px 4px rgba\(0,\s*0,\s*0,\s*0\.92\)/);

  const mainSource = readFileSync(new URL('../src/adblock-main.js', import.meta.url), 'utf8');
  assert.match(mainSource, /import\s*\{\s*userScriptStartOnScreenClock\s*\}\s*from\s*'\.\/on-screen-clock\.js';/);
  assert.match(mainSource, /userScriptStartOnScreenClock\(\);/);
});
