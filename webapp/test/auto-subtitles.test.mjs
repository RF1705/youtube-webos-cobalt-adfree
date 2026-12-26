import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import {
  installAutoSubtitles,
  normalizeSubtitleMode
} from '../src/auto-subtitles.mjs';

const LOCALES = ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl', 'pt', 'ru'];
const NEW_I18N_KEYS = [
  'subtitleMode',
  'subtitleModeNative',
  'subtitleModeOn',
  'subtitleModeOff'
];

function target() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    removeEventListener(type, fn) {
      const list = listeners.get(type);
      if (!list) return;
      const idx = list.indexOf(fn);
      if (idx !== -1) list.splice(idx, 1);
      if (list.length === 0) listeners.delete(type);
    },
    listenerCount(type) {
      if (type) return (listeners.get(type) || []).length;
      let total = 0;
      for (const list of listeners.values()) total += list.length;
      return total;
    },
    emit(type, evt = {}) {
      for (const fn of [...(listeners.get(type) || [])]) fn(evt);
    }
  };
}

function fixture(options = {}) {
  const jobs = new Map();
  let time = 0;
  let seq = 0;
  let clicks = 0;
  let mode =
    options.mode !== undefined
      ? options.mode
      : options.enabled !== undefined
        ? options.enabled
        : 'on';
  let caption = options.caption ?? 'unknown';
  let behavior = options.behavior || 'toggle';
  let playerPage = true;
  let captionFocused = Boolean(options.captionFocused);
  const video = { readyState: 0, paused: true, ended: false };
  const player = {
    id: options.playerId ?? 'a',
    getVideoData() {
      return this.id ? { video_id: this.id } : {};
    }
  };
  const doc = {
    ...target(),
    activeElement: null,
    querySelector: (q) => (q === 'video' ? video : null),
    body: {
      classList: {
        contains: (c) => playerPage && c === 'WEB_PAGE_TYPE_WATCH'
      }
    }
  };
  const win = {
    ...target(),
    document: doc,
    location: {
      hostname: 'www.youtube.com',
      pathname: '/tv',
      href: options.href ?? 'https://www.youtube.com/tv#/watch?v=a'
    },
    setTimeout(fn, delay) {
      jobs.set(++seq, { fn, at: time + delay });
      return seq;
    },
    clearTimeout(id) {
      jobs.delete(id);
    }
  };
  const access = {
    getPlayer: () => player,
    read: () => caption,
    activate() {
      if (behavior === 'missing') return false;
      clicks++;
      if (behavior === 'throw') throw Error('after dispatch');
      if (behavior === 'enable') {
        caption = 'on';
      } else if (behavior === 'disable') {
        caption = 'off';
      } else if (behavior === 'toggle') {
        if (caption === 'off') caption = 'on';
        else if (caption === 'on') caption = 'off';
      }
      return true;
    },
    isCaptionTarget: (el) => el === 'cc' || el === 'sidesheet',
    isCaptionFocused: () => captionFocused
  };
  const controller = installAutoSubtitles(win, () => mode, access);
  assert.ok(controller && typeof controller.dispose === 'function');
  assert.equal(installAutoSubtitles(win, () => mode, access), null);
  return {
    controller,
    video,
    player,
    win,
    doc,
    clicks: () => clicks,
    pending: () => jobs.size,
    getCaption: () => caption,
    caption(value) {
      caption = value;
    },
    captionFocused(value) {
      captionFocused = Boolean(value);
    },
    behavior(value) {
      behavior = value;
    },
    play() {
      video.readyState = 4;
      video.paused = false;
      video.ended = false;
      doc.emit('playing', { target: video });
    },
    loadeddata() {
      video.readyState = 4;
      video.ended = false;
      doc.emit('loadeddata', { target: video });
    },
    route(id) {
      win.location.href = 'https://www.youtube.com/tv#/watch?v=' + id;
      win.emit('hashchange');
    },
    overlayHash(hash = '#/watch', eventType = 'hashchange') {
      win.location.href = 'https://www.youtube.com/tv' + hash;
      win.emit(eventType);
    },
    leave() {
      playerPage = false;
      win.emit('hashchange');
    },
    enter() {
      playerPage = true;
    },
    setMode(value, key = 'subtitleMode') {
      mode = value;
      doc.emit('ytaf-config-changed', { detail: { key, value } });
    },
    enable(value) {
      mode = value;
      doc.emit('ytaf-config-changed', {
        detail: { key: 'enableAutoSubtitles', value }
      });
    },
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const next = [...jobs.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        jobs.delete(next[0]);
        time = next[1].at;
        next[1].fn();
      }
      time = end;
    }
  };
}

function loadConfigModule(initialStored = null) {
  const storage = {};
  if (initialStored !== null) {
    storage['ytaf-configuration-cobalt-adfree-v2'] =
      typeof initialStored === 'string'
        ? initialStored
        : JSON.stringify(initialStored);
  }
  const dispatched = [];
  const docTarget = {
    dispatchEvent(event) {
      dispatched.push({ target: 'document', detail: event.detail });
    }
  };
  const winTarget = {
    localStorage: storage,
    dispatchEvent(event) {
      dispatched.push({ target: 'window', detail: event.detail });
    }
  };
  const source = readFileSync(
    new URL('../src/config.js', import.meta.url),
    'utf8'
  ).replace(/export function /g, 'function ');
  const ctx = vm.createContext({
    window: winTarget,
    document: docTarget,
    console: { info() {}, warn() {}, error() {} },
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    }
  });
  vm.runInContext(source, ctx);
  return {
    configRead: ctx.configRead,
    configWrite: ctx.configWrite,
    storage,
    dispatched,
    readStored: () =>
      JSON.parse(storage['ytaf-configuration-cobalt-adfree-v2'] || '{}')
  };
}

test('normalizeSubtitleMode handles 3-state values, booleans, legacy fallback, and invalid values', () => {
  assert.equal(normalizeSubtitleMode('native'), 'native');
  assert.equal(normalizeSubtitleMode('on'), 'on');
  assert.equal(normalizeSubtitleMode('off'), 'off');
  assert.equal(normalizeSubtitleMode(true), 'on');
  assert.equal(normalizeSubtitleMode(false), 'native');
  assert.equal(normalizeSubtitleMode(undefined, true), 'on');
  assert.equal(normalizeSubtitleMode(undefined, false), 'native');
  assert.equal(normalizeSubtitleMode(undefined, undefined), 'native');
  assert.equal(normalizeSubtitleMode('bogus'), 'native');
});

test('config.js defaults subtitleMode to native and losslessly migrates legacy boolean configs', () => {
  const fresh = loadConfigModule();
  assert.equal(fresh.configRead('subtitleMode'), 'native');
  assert.equal(fresh.configRead('enableAutoSubtitles'), false);

  const legacyFalse = loadConfigModule({ enableAutoSubtitles: false });
  assert.equal(legacyFalse.configRead('subtitleMode'), 'native');
  assert.equal(legacyFalse.configRead('enableAutoSubtitles'), false);

  const legacyTrue = loadConfigModule({ enableAutoSubtitles: true });
  assert.equal(legacyTrue.configRead('subtitleMode'), 'on');
  assert.equal(legacyTrue.configRead('enableAutoSubtitles'), true);

  const persistedOff = loadConfigModule({
    subtitleMode: 'off',
    enableAutoSubtitles: false
  });
  assert.equal(persistedOff.configRead('subtitleMode'), 'off');
  assert.equal(persistedOff.configRead('enableAutoSubtitles'), false);

  const invalidMode = loadConfigModule({
    subtitleMode: 'unexpected',
    enableAutoSubtitles: true
  });
  assert.equal(invalidMode.configRead('subtitleMode'), 'native');
  assert.equal(invalidMode.configRead('enableAutoSubtitles'), false);

  fresh.configWrite('subtitleMode', 'on');
  assert.equal(fresh.configRead('subtitleMode'), 'on');
  assert.equal(fresh.configRead('enableAutoSubtitles'), true);
  assert.equal(fresh.readStored().subtitleMode, 'on');
  assert.equal(fresh.readStored().enableAutoSubtitles, true);

  fresh.configWrite('subtitleMode', 'off');
  assert.equal(fresh.configRead('subtitleMode'), 'off');
  assert.equal(fresh.configRead('enableAutoSubtitles'), false);
  // Legacy false write does not clobber explicit 'off'.
  fresh.configWrite('enableAutoSubtitles', false);
  assert.equal(fresh.configRead('subtitleMode'), 'off');

  fresh.configWrite('subtitleMode', 'native');
  assert.equal(fresh.configRead('subtitleMode'), 'native');
  assert.equal(fresh.configRead('enableAutoSubtitles'), false);
});

test('mode native is a complete no-op regardless of initial caption state', () => {
  for (const caption of ['off', 'on', 'unknown']) {
    const f = fixture({ mode: 'native', caption });
    f.play();
    f.loadeddata();
    f.advance(15000);
    assert.equal(f.clicks(), 0);
    assert.equal(f.pending(), 0);
    assert.equal(f.getCaption(), caption);
  }
});

test('disabled by default path does not poll; enable/disable changes apply immediately', () => {
  const f = fixture({ enabled: false, caption: 'off' });
  f.play();
  f.advance(10000);
  assert.equal(f.clicks(), 0);
  f.enable(true);
  f.advance(500);
  assert.equal(f.clicks(), 1);
  f.enable(false);
  assert.equal(f.pending(), 0);
});

test('waits for matching player id and explicit off state', () => {
  const f = fixture({ mode: 'on' });
  f.player.id = 'old';
  f.play();
  f.advance(1000);
  f.caption('off');
  f.advance(1000);
  assert.equal(f.clicks(), 0);
  f.player.id = 'a';
  f.advance(500);
  assert.equal(f.clicks(), 1);
  f.advance(500);
  assert.equal(f.pending(), 0);
});

test('already on, unknown and unavailable subtitles do not toggle in on mode', () => {
  for (const caption of ['on', 'unknown']) {
    const f = fixture({ mode: 'on', caption });
    f.play();
    f.advance(15000);
    assert.equal(f.clicks(), 0);
    assert.equal(f.pending(), 0);
  }
});

test('delayed verification and exceptions never toggle twice', () => {
  for (const behavior of ['delayed', 'throw']) {
    const f = fixture({ mode: 'on', caption: 'off', behavior });
    f.play();
    f.advance(4000);
    assert.equal(f.clicks(), 1);
    f.caption('on');
    f.advance(500);
    assert.equal(f.pending(), 0);
    f.caption('off');
    f.play();
    f.advance(10000);
    assert.equal(f.clicks(), 1);
  }
});

test('a definitely unavailable activation can retry until ready', () => {
  const f = fixture({ mode: 'on', caption: 'off', behavior: 'missing' });
  f.play();
  f.advance(1500);
  assert.equal(f.clicks(), 0);
  f.behavior('enable');
  f.advance(1000);
  assert.equal(f.clicks(), 1);
  assert.equal(f.pending(), 0);
});

test('mode on: hashchange/popstate losing v= and playing/loadeddata resume never revert manual turn-off', () => {
  const f = fixture({ mode: 'on', caption: 'off' });
  f.play();
  f.advance(1000);
  assert.equal(f.clicks(), 1);
  assert.equal(f.getCaption(), 'on');
  assert.equal(f.pending(), 0);

  // User opens overlay/captions menu (hash loses v=), turns subtitles OFF, and resumes.
  f.overlayHash('#/watch', 'hashchange');
  f.overlayHash('#/overlay/captions', 'popstate');
  f.caption('off');
  f.loadeddata();
  f.play();
  f.advance(10000);
  assert.equal(f.clicks(), 1);
  assert.equal(f.getCaption(), 'off');

  // Even when hash later returns to #/watch?v=a and quality reloads / seeks fire, stay OFF.
  f.overlayHash('#/watch?v=a', 'hashchange');
  f.loadeddata();
  f.play();
  f.advance(10000);
  assert.equal(f.clicks(), 1);
  assert.equal(f.getCaption(), 'off');

  // Navigating to a new video ID properly re-arms auto-enable.
  f.route('b');
  f.player.id = 'b';
  f.play();
  f.advance(1000);
  assert.equal(f.clicks(), 2);
  assert.equal(f.getCaption(), 'on');
});

test('mode on: virtual-focus remote OK and Captions sidesheet turn-off stay OFF during and after polling', () => {
  // 1) Virtual-focus remote OK during initial polling window (event.target is body).
  const f1 = fixture({ mode: 'on', caption: 'off', captionFocused: true });
  f1.play();
  f1.doc.emit('keydown', { target: f1.doc.body, key: 'Enter', keyCode: 13 });
  f1.advance(10000);
  assert.equal(f1.clicks(), 0);
  f1.overlayHash('#/watch');
  f1.play();
  f1.advance(10000);
  assert.equal(f1.clicks(), 0);
  f1.route('b');
  f1.player.id = 'b';
  f1.captionFocused(false);
  f1.play();
  f1.advance(1000);
  assert.equal(f1.clicks(), 1);

  // 2) Captions sidesheet click/OK cancels pending work and latches video.
  const f2 = fixture({ mode: 'on', caption: 'off' });
  f2.play();
  f2.doc.emit('click', { target: 'sidesheet' });
  f2.advance(10000);
  assert.equal(f2.clicks(), 0);
  f2.play();
  f2.advance(10000);
  assert.equal(f2.clicks(), 0);

  // 3) Pre-existing ON captions get latched so subsequent silent turn-off stays OFF.
  const f3 = fixture({ mode: 'on', caption: 'on' });
  f3.play();
  f3.advance(500);
  assert.equal(f3.clicks(), 0);
  assert.equal(f3.pending(), 0);
  f3.overlayHash('#/watch');
  f3.caption('off');
  f3.loadeddata();
  f3.play();
  f3.advance(10000);
  assert.equal(f3.clicks(), 0);
  assert.equal(f3.getCaption(), 'off');

  // New video without v= in URL still re-arms from player.getVideoData().video_id.
  f3.player.id = 'c';
  f3.play();
  f3.advance(1000);
  assert.equal(f3.clicks(), 1);
  assert.equal(f3.getCaption(), 'on');
});

test('mode off: disables YouTube auto-enabled captions once; manual turn-ON sticks across pause/resume/seek/hashchange', () => {
  const f = fixture({ mode: 'off', caption: 'on' });
  f.play();
  f.advance(1000);
  assert.equal(f.clicks(), 1);
  assert.equal(f.getCaption(), 'off');
  assert.equal(f.pending(), 0);

  // User manually turns subtitles ON via shortcut (or CC UI).
  f.win.__ytafCancelAutoSubtitles();
  f.caption('on');
  // Pause/resume, seek, quality reload, and overlay hashchange losing v= must keep captions ON.
  f.overlayHash('#/watch', 'hashchange');
  f.overlayHash('#/watch?v=a&t=42', 'popstate');
  f.loadeddata();
  f.play();
  f.advance(10000);
  assert.equal(f.clicks(), 1);
  assert.equal(f.getCaption(), 'on');

  // Navigating to a new video re-arms mode 'off' and disables auto-enabled captions once.
  f.route('b');
  f.player.id = 'b';
  f.caption('on');
  f.play();
  f.advance(1000);
  assert.equal(f.clicks(), 2);
  assert.equal(f.getCaption(), 'off');
});

test('mode off: pre-existing off captions wait through startup settle window before latching, and manual CC UI turn-ON stays ON', () => {
  // 1) Manual turn-ON during startup settle window cancels immediately and stays ON.
  const f1 = fixture({ mode: 'off', caption: 'off' });
  f1.play();
  f1.advance(500);
  assert.equal(f1.clicks(), 0);
  assert.equal(f1.pending(), 1);
  f1.doc.emit('click', { target: 'cc' });
  assert.equal(f1.pending(), 0);
  f1.caption('on');
  f1.overlayHash('#/watch');
  f1.loadeddata();
  f1.play();
  f1.advance(10000);
  assert.equal(f1.clicks(), 0);
  assert.equal(f1.getCaption(), 'on');

  // 2) After startup settle window completes cleanly without captions appearing,
  // Video B latches so even a silent manual turn-ON sticks across pause/resume/seek/hashchange.
  const f2 = fixture({ mode: 'off', caption: 'off' });
  f2.play();
  f2.advance(2500);
  assert.equal(f2.clicks(), 0);
  assert.equal(f2.pending(), 1);
  f2.advance(500);
  assert.equal(f2.clicks(), 0);
  assert.equal(f2.pending(), 0);
  f2.caption('on');
  f2.overlayHash('#/watch', 'hashchange');
  f2.overlayHash('#/watch?v=a&t=90', 'popstate');
  f2.loadeddata();
  f2.play();
  f2.advance(10000);
  assert.equal(f2.clicks(), 0);
  assert.equal(f2.getCaption(), 'on');
});

test('mode off: Video A manually enabled -> Video B transiently reads off then hydrates to on -> turned OFF and subsequent manual turn-ON sticks', () => {
  const f = fixture({ mode: 'off', caption: 'off' });
  // Video A starts and user manually enables subtitles via shortcut.
  f.play();
  f.win.__ytafCancelAutoSubtitles();
  f.caption('on');
  f.advance(5000);
  assert.equal(f.clicks(), 0);
  assert.equal(f.getCaption(), 'on');

  // Navigate to Video B via Next / Autoplay: captions transiently read 'off'
  // for 2 ticks (1000ms) while YouTube hydrates persisted CC=ON from Video A.
  f.route('b');
  f.player.id = 'b';
  f.caption('off');
  f.play();
  f.advance(1000);
  assert.equal(f.clicks(), 0);
  assert.equal(f.pending(), 1);

  // YouTube restores persisted CC=ON on Video B 1-2 ticks later.
  f.caption('on');
  f.advance(500);
  assert.equal(f.clicks(), 1);
  assert.equal(f.getCaption(), 'off');
  // Verification poll sees 'off' after dispatch and immediately latches Video B.
  f.advance(500);
  assert.equal(f.pending(), 0);

  // Manually turning captions ON during Video B still sticks across pause/resume/seek/hashchange.
  f.caption('on');
  f.overlayHash('#/watch', 'hashchange');
  f.overlayHash('#/watch?v=b&t=35', 'popstate');
  f.loadeddata();
  f.play();
  f.advance(10000);
  assert.equal(f.clicks(), 1);
  assert.equal(f.getCaption(), 'on');
});

test('mode off: Video A -> Video B re-arms via timeupdate and yt-navigate-finish even if playing fired before video_id updated', () => {
  // 1) playing fires while player.id & hash are still 'a'; later player.id flips to 'b'
  //    and timeupdate fires (hash still stale on 'a').
  const f1 = fixture({ mode: 'off', caption: 'on' });
  f1.play();
  f1.win.__ytafCancelAutoSubtitles();
  f1.advance(2000);
  assert.equal(f1.clicks(), 0);
  assert.equal(f1.getCaption(), 'on');

  // playing fires prematurely before player.id/hash update -> ignored because 'a' is latched.
  f1.play();
  f1.advance(1000);
  assert.equal(f1.clicks(), 0);

  // Player transitions to Video B while hash stays stale; timeupdate re-arms Video B.
  f1.player.id = 'b';
  f1.doc.emit('timeupdate', { target: f1.video });
  f1.advance(1000);
  assert.equal(f1.clicks(), 1);
  assert.equal(f1.getCaption(), 'off');
  assert.equal(f1.pending(), 0);

  // Manual turn-ON in Video B sticks even while hash remains stale.
  f1.caption('on');
  f1.doc.emit('timeupdate', { target: f1.video });
  f1.play();
  f1.advance(5000);
  assert.equal(f1.clicks(), 1);
  assert.equal(f1.getCaption(), 'on');

  // 2) yt-navigate-finish re-arms Video B when playing already happened.
  const f2 = fixture({ mode: 'off', caption: 'on' });
  f2.play();
  f2.win.__ytafCancelAutoSubtitles();
  f2.advance(2000);
  assert.equal(f2.clicks(), 0);
  f2.player.id = 'b';
  f2.win.location.href = 'https://www.youtube.com/tv#/watch?v=b';
  f2.doc.emit('yt-navigate-finish', {});
  f2.advance(1000);
  assert.equal(f2.clicks(), 1);
  assert.equal(f2.getCaption(), 'off');
});

test('mode off with hidden controls bar: detects and disables captions via player API and video.textTracks end-to-end', () => {
  const source = readFileSync(
    new URL('../src/subtitle-shortcut.js', import.meta.url),
    'utf8'
  ).replace(/export function /g, 'function ');
  const ctx = vm.createContext({});
  vm.runInContext(source, ctx);

  function createHiddenControlsHarness({
    supportsSetOption = true,
    setOptionClearsTrack = true,
    supportsUnloadModule = true,
    initialTrack = null,
    initialTextTrackMode = 'disabled'
  } = {}) {
    const jobs = new Map();
    let time = 0;
    let seq = 0;
    let playerTrack = initialTrack;
    const setOptionCalls = [];
    const unloadCalls = [];
    const captionTrack = { kind: 'captions', mode: initialTextTrackMode };
    const textTracks = Object.assign([captionTrack], target());
    const video = { readyState: 4, paused: false, ended: false, textTracks };
    const player = {
      id: 'a',
      getVideoData() {
        return { video_id: this.id };
      },
      getOption(_, key) {
        if (key === 'track') return playerTrack;
        if (key === 'tracklist') return [{ languageCode: 'en' }];
        return null;
      },
      ...(supportsSetOption
        ? {
            setOption(mod, key, val) {
              setOptionCalls.push([mod, key, val]);
              if (setOptionClearsTrack && mod === 'captions' && key === 'track') {
                playerTrack = val;
              }
            }
          }
        : {}),
      ...(supportsUnloadModule
        ? {
            unloadModule(mod) {
              unloadCalls.push(mod);
              if (mod === 'captions') playerTrack = {};
            }
          }
        : {})
    };
    const doc = {
      ...target(),
      activeElement: null,
      body: {
        classList: { contains: (c) => c === 'WEB_PAGE_TYPE_WATCH' }
      },
      getElementById: (id) =>
        id === 'ytlr-player__player-container-player' ? player : null,
      // No ytlr-captions-button in DOM (controls bar hidden)!
      querySelector: (q) => (q === 'video' ? video : null)
    };
    const win = {
      ...target(),
      document: doc,
      location: {
        hostname: 'www.youtube.com',
        pathname: '/tv',
        href: 'https://www.youtube.com/tv#/watch?v=a'
      },
      setTimeout(fn, delay) {
        jobs.set(++seq, { fn, at: time + delay });
        return seq;
      },
      clearTimeout(id) {
        jobs.delete(id);
      }
    };
    ctx.doc = doc;
    const access = vm.runInContext('createAutoSubtitleAccess(doc)', ctx);
    const controller = installAutoSubtitles(win, () => 'off', access);
    assert.ok(controller);
    const advance = (ms) => {
      const end = time + ms;
      for (;;) {
        const next = [...jobs.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        jobs.delete(next[0]);
        time = next[1].at;
        next[1].fn();
      }
      time = end;
    };
    return {
      win,
      doc,
      video,
      player,
      textTracks,
      captionTrack,
      access,
      controller,
      setOptionCalls,
      unloadCalls,
      setPlayerTrack: (val) => {
        playerTrack = val;
      },
      pending: () => jobs.size,
      advance
    };
  }

  // Case 1: Video A manually ON -> Video B with hidden controls & player API track -> disabled via setOption.
  const h1 = createHiddenControlsHarness({ initialTrack: { languageCode: 'en' } });
  h1.win.__ytafCancelAutoSubtitles();
  h1.advance(2000);
  assert.equal(h1.setOptionCalls.length, 0);

  // Switch to Video B with controls hidden: starts transiently empty then hydrates to 'en'.
  h1.setPlayerTrack({});
  h1.player.id = 'b';
  h1.win.location.href = 'https://www.youtube.com/tv#/watch?v=b';
  h1.win.emit('hashchange');
  h1.doc.emit('playing', { target: h1.video });
  h1.advance(1000);
  assert.equal(h1.setOptionCalls.length, 0);

  h1.setPlayerTrack({ languageCode: 'en' });
  h1.advance(500);
  assert.equal(h1.setOptionCalls.length, 1);
  assert.equal(h1.setOptionCalls[0][0], 'captions');
  assert.equal(h1.setOptionCalls[0][1], 'track');
  assert.deepEqual(Object.keys(h1.setOptionCalls[0][2]), []);
  assert.equal(h1.access.read(h1.player), 'off');
  h1.advance(500);
  assert.equal(h1.pending(), 0);

  // Manual turn-ON in Video B sticks.
  h1.setPlayerTrack({ languageCode: 'en' });
  h1.doc.emit('playing', { target: h1.video });
  h1.advance(5000);
  assert.equal(h1.setOptionCalls.length, 1);
  h1.controller.dispose();
  assert.equal(h1.textTracks.listenerCount(), 0);

  // Case 2: Hidden controls, no player.setOption/unloadModule, active track ONLY on video.textTracks.
  const h2 = createHiddenControlsHarness({
    supportsSetOption: false,
    supportsUnloadModule: false,
    initialTrack: null,
    initialTextTrackMode: 'disabled'
  });
  h2.win.__ytafCancelAutoSubtitles();
  h2.captionTrack.mode = 'showing';
  h2.advance(2000);
  assert.equal(h2.captionTrack.mode, 'showing');

  // Navigate to Video B: track starts disabled, then flips to showing and emits textTracks 'change'.
  h2.captionTrack.mode = 'disabled';
  h2.player.id = 'b';
  h2.win.location.href = 'https://www.youtube.com/tv#/watch?v=b';
  h2.win.emit('hashchange');
  h2.doc.emit('playing', { target: h2.video });
  h2.advance(500);
  assert.equal(h2.captionTrack.mode, 'disabled');
  h2.captionTrack.mode = 'showing';
  h2.textTracks.emit('change');
  assert.equal(h2.captionTrack.mode, 'disabled');
  assert.equal(h2.access.read(h2.player), 'off');
  h2.advance(500);
  assert.equal(h2.pending(), 0);
  h2.controller.dispose();

  // Case 3: Hidden controls where setOption does not clear track -> escalates to textTracks on next poll tick, never calling unloadModule.
  const h3 = createHiddenControlsHarness({
    supportsSetOption: true,
    setOptionClearsTrack: false,
    supportsUnloadModule: true,
    initialTrack: null,
    initialTextTrackMode: 'showing'
  });
  h3.advance(500);
  assert.equal(h3.setOptionCalls.length, 1);
  assert.equal(h3.unloadCalls.length, 0);
  assert.equal(h3.captionTrack.mode, 'showing');
  h3.advance(500);
  assert.equal(h3.setOptionCalls.length, 1);
  assert.equal(h3.unloadCalls.length, 0);
  assert.equal(h3.captionTrack.mode, 'disabled');
  assert.equal(h3.access.read(h3.player), 'off');
  h3.advance(500);
  assert.equal(h3.pending(), 0);
  h3.controller.dispose();
});

test('mode off: async CC button deactivation returns without calling setOption or unloadModule and allows immediate manual re-enable', () => {
  const source = readFileSync(
    new URL('../src/subtitle-shortcut.js', import.meta.url),
    'utf8'
  ).replace(/export function /g, 'function ');
  const ctx = vm.createContext({});
  vm.runInContext(source, ctx);

  const jobs = new Map();
  let time = 0;
  let seq = 0;
  let ariaPressed = 'true';
  let playerTrack = { languageCode: 'en' };
  let buttonClicks = 0;
  const setOptionCalls = [];
  const unloadCalls = [];
  const captionTrack = { kind: 'captions', mode: 'showing' };
  const textTracks = Object.assign([captionTrack], target());
  const video = { readyState: 4, paused: false, ended: false, textTracks };

  const scheduleJob = (fn, delay) => {
    jobs.set(++seq, { fn, at: time + delay });
    return seq;
  };
  const advance = (ms) => {
    const end = time + ms;
    for (;;) {
      const next = [...jobs.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      jobs.delete(next[0]);
      time = next[1].at;
      next[1].fn();
    }
    time = end;
  };

  const button = {
    tagName: 'YTLR-CAPTIONS-BUTTON',
    parentElement: null,
    hasAttribute: (k) => k === 'aria-pressed',
    getAttribute: (k) => (k === 'aria-pressed' ? ariaPressed : null),
    querySelector: () => null,
    click() {
      buttonClicks++;
      const nextOn = ariaPressed !== 'true';
      // Simulate asynchronous TVHTML5 update 100ms after click.
      scheduleJob(() => {
        ariaPressed = nextOn ? 'true' : 'false';
        playerTrack = nextOn ? { languageCode: 'en' } : {};
        captionTrack.mode = nextOn ? 'showing' : 'disabled';
      }, 100);
    }
  };
  const player = {
    getVideoData: () => ({ video_id: 'async-vid' }),
    getOption: (_, key) =>
      key === 'track' ? playerTrack : [{ languageCode: 'en' }],
    setOption(mod, key, val) {
      setOptionCalls.push([mod, key, val]);
    },
    unloadModule(mod) {
      unloadCalls.push(mod);
    }
  };
  const doc = {
    ...target(),
    activeElement: null,
    body: { classList: { contains: (c) => c === 'WEB_PAGE_TYPE_WATCH' } },
    getElementById: (id) =>
      id === 'ytlr-player__player-container-player' ? player : null,
    querySelector: (q) => (q === 'video' ? video : button)
  };
  const win = {
    ...target(),
    document: doc,
    location: {
      hostname: 'www.youtube.com',
      pathname: '/tv',
      href: 'https://www.youtube.com/tv#/watch?v=async-vid'
    },
    setTimeout: scheduleJob,
    clearTimeout(id) {
      jobs.delete(id);
    }
  };
  ctx.doc = doc;
  const access = vm.runInContext('createAutoSubtitleAccess(doc)', ctx);
  const controller = installAutoSubtitles(win, () => 'off', access);
  assert.ok(controller);

  // Tick 1 (500ms): clicks CC button and returns immediately without touching setOption/unloadModule/textTracks.
  advance(500);
  assert.equal(buttonClicks, 1);
  assert.equal(setOptionCalls.length, 0);
  assert.equal(unloadCalls.length, 0);
  assert.equal(captionTrack.mode, 'showing');

  // At 600ms async button update completes; at 1000ms verification poll sees 'off' and latches.
  advance(500);
  assert.equal(access.read(player), 'off');
  assert.equal(setOptionCalls.length, 0);
  assert.equal(unloadCalls.length, 0);
  assert.equal(jobs.size, 0);

  // User immediately re-enables CC via button click -> works cleanly and sticks.
  doc.emit('click', { target: button });
  button.click();
  advance(200);
  assert.equal(access.read(player), 'on');
  doc.emit('playing', { target: video });
  advance(5000);
  assert.equal(access.read(player), 'on');
  assert.equal(buttonClicks, 2);
  assert.equal(setOptionCalls.length, 0);
  assert.equal(unloadCalls.length, 0);
  controller.dispose();
});

test('mode off: staged fallback escalates across poll ticks (button -> setOption -> textTracks) without unloadModule', () => {
  const source = readFileSync(
    new URL('../src/subtitle-shortcut.js', import.meta.url),
    'utf8'
  ).replace(/export function /g, 'function ');
  const ctx = vm.createContext({});
  vm.runInContext(source, ctx);

  const jobs = new Map();
  let time = 0;
  let seq = 0;
  let ariaPressed = 'true';
  let playerTrack = { languageCode: 'en' };
  let buttonClicks = 0;
  const setOptionCalls = [];
  const unloadCalls = [];
  const captionTrack = { kind: 'captions', mode: 'showing' };
  const textTracks = Object.assign([captionTrack], target());
  const video = { readyState: 4, paused: false, ended: false, textTracks };

  const button = {
    tagName: 'YTLR-CAPTIONS-BUTTON',
    parentElement: null,
    hasAttribute: (k) => k === 'aria-pressed',
    getAttribute: (k) => (k === 'aria-pressed' ? ariaPressed : null),
    querySelector: () => null,
    click() {
      // Simulate a stale/ignored button click that does not turn captions off.
      buttonClicks++;
    }
  };
  const player = {
    getVideoData: () => ({ video_id: 'staged-vid' }),
    getOption: (_, key) =>
      key === 'track' ? playerTrack : [{ languageCode: 'en' }],
    setOption(mod, key, val) {
      setOptionCalls.push([mod, key, val]);
      // Clears player track & ARIA, leaving only video.textTracks showing to test Stage 3.
      playerTrack = val;
      ariaPressed = 'false';
    },
    unloadModule(mod) {
      unloadCalls.push(mod);
    }
  };
  const doc = {
    ...target(),
    activeElement: null,
    body: { classList: { contains: (c) => c === 'WEB_PAGE_TYPE_WATCH' } },
    getElementById: (id) =>
      id === 'ytlr-player__player-container-player' ? player : null,
    querySelector: (q) => (q === 'video' ? video : button)
  };
  const win = {
    ...target(),
    document: doc,
    location: {
      hostname: 'www.youtube.com',
      pathname: '/tv',
      href: 'https://www.youtube.com/tv#/watch?v=staged-vid'
    },
    setTimeout(fn, delay) {
      jobs.set(++seq, { fn, at: time + delay });
      return seq;
    },
    clearTimeout(id) {
      jobs.delete(id);
    }
  };
  const advance = (ms) => {
    const end = time + ms;
    for (;;) {
      const next = [...jobs.entries()].sort((a, b) => a[1].at - b[1].at)[0];
      if (!next || next[1].at > end) break;
      jobs.delete(next[0]);
      time = next[1].at;
      next[1].fn();
    }
    time = end;
  };

  ctx.doc = doc;
  const access = vm.runInContext('createAutoSubtitleAccess(doc)', ctx);
  const controller = installAutoSubtitles(win, () => 'off', access);
  assert.ok(controller);

  // Tick 1 (500ms): Stage 1 clicks button only; setOption & textTracks untouched.
  advance(500);
  assert.equal(buttonClicks, 1);
  assert.equal(setOptionCalls.length, 0);
  assert.equal(unloadCalls.length, 0);
  assert.equal(captionTrack.mode, 'showing');

  // Tick 2 (1000ms): Still 'on' -> Stage 2 calls setOption once; button NOT clicked again.
  advance(500);
  assert.equal(buttonClicks, 1);
  assert.equal(setOptionCalls.length, 1);
  assert.equal(unloadCalls.length, 0);
  assert.equal(captionTrack.mode, 'showing');

  // Tick 3 (1500ms): textTracks still 'showing' -> Stage 3 disables textTracks.
  advance(500);
  assert.equal(buttonClicks, 1);
  assert.equal(setOptionCalls.length, 1);
  assert.equal(unloadCalls.length, 0);
  assert.equal(captionTrack.mode, 'disabled');
  assert.equal(access.read(player), 'off');

  // Tick 4 (2000ms): Verified 'off' -> latches cleanly; subsequent manual turn-ON sticks.
  advance(500);
  assert.equal(jobs.size, 0);
  playerTrack = { languageCode: 'en' };
  ariaPressed = 'true';
  captionTrack.mode = 'showing';
  doc.emit('playing', { target: video });
  advance(5000);
  assert.equal(buttonClicks, 1);
  assert.equal(setOptionCalls.length, 1);
  assert.equal(unloadCalls.length, 0);
  assert.equal(access.read(player), 'on');
  controller.dispose();
});

test('mode off: manual cancellation during initial polling keeps captions ON until next video', () => {
  for (const manual of [
    (f) => f.win.__ytafCancelAutoSubtitles(),
    (f) => f.doc.emit('click', { target: 'cc' }),
    (f) => f.doc.emit('keydown', { target: 'cc', key: 'Enter' })
  ]) {
    const f = fixture({ mode: 'off', caption: 'on' });
    f.play();
    manual(f);
    f.advance(10000);
    assert.equal(f.clicks(), 0);
    assert.equal(f.getCaption(), 'on');
    f.play();
    f.advance(10000);
    assert.equal(f.clicks(), 0);
    f.route('b');
    f.player.id = 'b';
    f.play();
    f.advance(1000);
    assert.equal(f.clicks(), 1);
    assert.equal(f.getCaption(), 'off');
  }
});

test('route switch cancels stale work and same video replay after ended re-arms', () => {
  const f = fixture({ mode: 'on', caption: 'off' });
  f.play();
  f.route('b');
  f.advance(1000);
  assert.equal(f.clicks(), 0);
  f.play();
  f.advance(500);
  assert.equal(f.clicks(), 0);
  f.player.id = 'b';
  f.advance(1000);
  assert.equal(f.clicks(), 1);
  f.caption('off');
  f.play();
  f.advance(1000);
  assert.equal(f.clicks(), 1);
  f.video.ended = true;
  f.doc.emit('ended', { target: f.video });
  f.play();
  f.advance(1000);
  assert.equal(f.clicks(), 2);
});

test('manual shortcut and native caption interaction cancel pending work', () => {
  for (const manual of [
    (f) => f.win.__ytafCancelAutoSubtitles(),
    (f) => f.doc.emit('click', { target: 'cc' }),
    (f) => f.doc.emit('keydown', { target: 'cc', key: 'Enter' })
  ]) {
    const f = fixture({ mode: 'on', caption: 'off' });
    f.play();
    manual(f);
    f.advance(10000);
    assert.equal(f.clicks(), 0);
    f.play();
    f.advance(10000);
    assert.equal(f.clicks(), 0);
    f.route('b');
    f.player.id = 'b';
    f.play();
    f.advance(1000);
    assert.equal(f.clicks(), 1);
  }
});

test('leaving the player cancels pending work', () => {
  const f = fixture({ mode: 'on', caption: 'off' });
  f.play();
  f.leave();
  f.advance(10000);
  assert.equal(f.clicks(), 0);
  assert.equal(f.pending(), 0);
  f.enter();
  f.play();
  f.advance(1000);
  assert.equal(f.clicks(), 1);
});

test('dispose cleans up all listeners, timers, and window globals', () => {
  const f = fixture({ mode: 'on', caption: 'off' });
  f.play();
  assert.equal(f.pending(), 1);
  assert.ok(f.doc.listenerCount() > 0);
  assert.ok(f.win.listenerCount() > 0);
  assert.equal(f.win.__ytafAutoSubtitlesInstalled, true);
  assert.equal(typeof f.win.__ytafCancelAutoSubtitles, 'function');

  f.controller.dispose();
  // Calling dispose twice is safely idempotent.
  f.controller.dispose();

  assert.equal(f.pending(), 0);
  assert.equal(f.doc.listenerCount(), 0);
  assert.equal(f.win.listenerCount(), 0);
  assert.equal(f.win.__ytafAutoSubtitlesInstalled, false);
  assert.equal(f.win.__ytafCancelAutoSubtitles, undefined);
  assert.equal(f.win.__ytafAutoSubtitles, undefined);

  // Subsequent media/config events do nothing.
  f.play();
  f.setMode('off');
  f.advance(10000);
  assert.equal(f.clicks(), 0);
  assert.equal(f.pending(), 0);
});

test('shared caption adapter distinguishes unknown, off, on, sidesheet targets, and virtual focus', () => {
  const source = readFileSync(
    new URL('../src/subtitle-shortcut.js', import.meta.url),
    'utf8'
  ).replace(/export function /g, 'function ');
  const ctx = vm.createContext({});
  vm.runInContext(source, ctx);
  let aria = null;
  let track;
  let list;
  let clicks = 0;
  let focused = false;
  let sidesheet = null;
  const button = {
    tagName: 'YT-BUTTON-CONTAINER',
    get className() {
      return focused ? 'ytlr-button--focused' : '';
    },
    hasAttribute: (key) => key === 'aria-pressed' && aria !== null,
    getAttribute: (key) => (key === 'aria-pressed' ? aria : null),
    querySelector: () => null,
    click: () => clicks++
  };
  const doc = {
    querySelector: (selector) => {
      if (selector.includes('ytlr-captions-menu')) return sidesheet;
      return button;
    }
  };
  const player = {
    getOption: (_, key) => (key === 'track' ? track : list)
  };
  ctx.doc = doc;
  const access = vm.runInContext('createAutoSubtitleAccess(doc)', ctx);
  assert.equal(access.read(player), 'unknown');
  aria = 'mixed';
  assert.equal(access.read(player), 'unknown');
  aria = 'false';
  assert.equal(access.read(player), 'off');
  track = { languageCode: 'en' };
  assert.equal(access.read(player), 'on');
  track = {};
  aria = null;
  assert.equal(access.read(player), 'unknown');
  list = [{ languageCode: 'en' }];
  assert.equal(access.read(player), 'off');
  assert.equal(access.activate(), true);
  assert.equal(clicks, 1);

  assert.equal(access.isCaptionFocused(), false);
  focused = true;
  assert.equal(access.isCaptionFocused(), true);
  focused = false;
  sidesheet = {
    tagName: 'YTLR-CAPTIONS-MENU',
    parentElement: null,
    getAttribute: () => null
  };
  assert.equal(access.isCaptionTarget(sidesheet), true);
  // Mere DOM presence without active/virtual focus must not report focused.
  assert.equal(access.isCaptionFocused(), false);
  sidesheet.className = 'ytlr-button--focused';
  assert.equal(access.isCaptionFocused(), true);
  sidesheet.hidden = true;
  assert.equal(access.isCaptionFocused(), false);
  const sidesheetItem = {
    tagName: 'YTLR-BUTTON',
    parentElement: {
      tagName: 'DIV',
      getAttribute: (k) => (k === 'idomkey' ? 'CAPTIONS_TRACK_ITEM' : null),
      parentElement: null
    },
    getAttribute: () => null
  };
  assert.equal(access.isCaptionTarget(sidesheetItem), true);
});

test('isCaptionFocused ignores hidden captions menus and non-caption Play/Pause focus during startup, while visible focused captions menu cancels', () => {
  const source = readFileSync(
    new URL('../src/subtitle-shortcut.js', import.meta.url),
    'utf8'
  ).replace(/export function /g, 'function ');
  const ctx = vm.createContext({});
  vm.runInContext(source, ctx);

  function createMenuFocusHarness({
    mode = 'on',
    initialCaptionOn = false,
    menuHiddenProps = {},
    ancestorStyle = {},
    computedStyleForMenu = null,
    menuRect = { width: 320, height: 480 },
    menuItemFocused = true,
    playPauseVirtualFocus = true,
    nativeActiveElement = 'body'
  } = {}) {
    const jobs = new Map();
    let time = 0;
    let seq = 0;
    let ariaPressed = initialCaptionOn ? 'true' : 'false';
    let playerTrack = initialCaptionOn ? { languageCode: 'en' } : {};
    let buttonClicks = 0;
    const setOptionCalls = [];

    const overlayAncestor = {
      tagName: 'YTLR-ANIMATED-OVERLAY',
      parentElement: null,
      style: ancestorStyle,
      hasAttribute: () => false,
      getAttribute: () => null
    };
    const menuItem = {
      tagName: 'YTLR-BUTTON',
      parentElement: null,
      className: menuItemFocused ? 'ytlr-button--focused' : '',
      hasAttribute: (k) => k === 'aria-selected' && menuItemFocused,
      getAttribute: (k) =>
        k === 'aria-selected' && menuItemFocused ? 'true' : null
    };
    const captionsMenu = {
      tagName: 'YTLR-CAPTIONS-MENU',
      parentElement: overlayAncestor,
      hidden: Boolean(menuHiddenProps.hidden),
      style: menuHiddenProps.style || {},
      className: '',
      hasAttribute: (k) =>
        k === 'hidden' && Boolean(menuHiddenProps.hiddenAttr),
      getAttribute: (k) =>
        k === 'aria-hidden' ? menuHiddenProps.ariaHidden ?? null : null,
      getBoundingClientRect: () => menuRect,
      querySelectorAll: () => (menuItemFocused ? [menuItem] : []),
      querySelector: () => (menuItemFocused ? menuItem : null)
    };
    menuItem.parentElement = captionsMenu;

    const playPauseButton = {
      tagName: 'YTLR-PLAY-PAUSE-BUTTON',
      parentElement: null,
      className: playPauseVirtualFocus ? 'ytlr-button--focused' : '',
      hasAttribute: () => false,
      getAttribute: (k) =>
        k === 'idomkey' ? 'TRANSPORT_CONTROLS_BUTTON_TYPE_PLAY_PAUSE' : null,
      getBoundingClientRect: () => ({ width: 64, height: 64 })
    };

    const ccButton = {
      tagName: 'YTLR-CAPTIONS-BUTTON',
      parentElement: null,
      className: '',
      hasAttribute: (k) => k === 'aria-pressed',
      getAttribute: (k) => (k === 'aria-pressed' ? ariaPressed : null),
      getBoundingClientRect: () => ({ width: 64, height: 64 }),
      querySelector: () => null,
      click() {
        buttonClicks++;
        const nextOn = ariaPressed !== 'true';
        ariaPressed = nextOn ? 'true' : 'false';
        playerTrack = nextOn ? { languageCode: 'en' } : {};
      }
    };

    const video = { readyState: 4, paused: false, ended: false };
    const player = {
      getVideoData: () => ({ video_id: 'menu-vid' }),
      getOption: (_, key) =>
        key === 'track' ? playerTrack : [{ languageCode: 'en' }],
      setOption(mod, key, val) {
        setOptionCalls.push([mod, key, val]);
        playerTrack = val;
        ariaPressed = 'false';
      }
    };
    const body = {
      tagName: 'BODY',
      classList: { contains: (c) => c === 'WEB_PAGE_TYPE_WATCH' }
    };
    const doc = {
      ...target(),
      body,
      activeElement:
        nativeActiveElement === 'playPause'
          ? playPauseButton
          : nativeActiveElement === 'menuItem'
            ? menuItem
            : body,
      defaultView: {
        getComputedStyle(node) {
          if (node === captionsMenu && computedStyleForMenu) {
            return computedStyleForMenu;
          }
          return { display: 'block', visibility: 'visible', opacity: '1' };
        }
      },
      getElementById: (id) =>
        id === 'ytlr-player__player-container-player' ? player : null,
      querySelector(sel) {
        if (sel === 'video') return video;
        if (sel.includes('ytlr-captions-menu')) return captionsMenu;
        if (sel.includes('ytlr-captions-button')) return ccButton;
        return null;
      },
      querySelectorAll(sel) {
        if (sel.includes('ytlr-captions-menu')) return [captionsMenu];
        if (sel.includes('--focused')) {
          const list = [];
          if (playPauseVirtualFocus) list.push(playPauseButton);
          if (menuItemFocused) list.push(menuItem);
          return list;
        }
        return [];
      }
    };
    const win = {
      ...target(),
      document: doc,
      location: {
        hostname: 'www.youtube.com',
        pathname: '/tv',
        href: 'https://www.youtube.com/tv#/watch?v=menu-vid'
      },
      setTimeout(fn, delay) {
        jobs.set(++seq, { fn, at: time + delay });
        return seq;
      },
      clearTimeout(id) {
        jobs.delete(id);
      }
    };
    const advance = (ms) => {
      const end = time + ms;
      for (;;) {
        const next = [...jobs.entries()].sort((a, b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        jobs.delete(next[0]);
        time = next[1].at;
        next[1].fn();
      }
      time = end;
    };

    ctx.doc = doc;
    const access = vm.runInContext('createAutoSubtitleAccess(doc)', ctx);
    const controller = installAutoSubtitles(win, () => mode, access);
    assert.ok(controller);
    return {
      access,
      controller,
      doc,
      body,
      player,
      advance,
      buttonClicks: () => buttonClicks,
      setOptionCalls
    };
  }

  // Every hidden representation of captionsMenu must return isCaptionFocused() === false.
  const hiddenCases = [
    { menuHiddenProps: { hidden: true } },
    { menuHiddenProps: { hiddenAttr: true } },
    { menuHiddenProps: { ariaHidden: 'true' } },
    { menuHiddenProps: { style: { display: 'none' } } },
    { menuHiddenProps: { style: { visibility: 'hidden' } } },
    { menuHiddenProps: { style: { opacity: '0' } } },
    { ancestorStyle: { display: 'none' } },
    { ancestorStyle: { opacity: '0' } },
    { computedStyleForMenu: { display: 'none', visibility: 'visible', opacity: '1' } },
    { computedStyleForMenu: { display: 'block', visibility: 'hidden', opacity: '1' } },
    { computedStyleForMenu: { display: 'block', visibility: 'visible', opacity: '0' } },
    { menuRect: { width: 0, height: 0 } }
  ];

  for (const hiddenCase of hiddenCases) {
    // Hidden menu + Play/Pause virtual focus -> pressing OK during startup does NOT cancel 'on' mode.
    const hOn = createMenuFocusHarness({
      mode: 'on',
      initialCaptionOn: false,
      playPauseVirtualFocus: true,
      ...hiddenCase
    });
    assert.equal(hOn.access.isCaptionFocused(), false);
    hOn.doc.emit('keydown', { target: hOn.body, key: 'Enter', keyCode: 13 });
    hOn.advance(1000);
    assert.equal(hOn.buttonClicks(), 1);
    assert.equal(hOn.access.read(hOn.player), 'on');
    hOn.controller.dispose();

    // Hidden menu + Play/Pause virtual focus -> pressing OK during startup does NOT cancel 'off' mode.
    const hOff = createMenuFocusHarness({
      mode: 'off',
      initialCaptionOn: true,
      playPauseVirtualFocus: true,
      ...hiddenCase
    });
    assert.equal(hOff.access.isCaptionFocused(), false);
    hOff.doc.emit('keydown', { target: hOff.body, key: 'Enter', keyCode: 13 });
    hOff.advance(1000);
    assert.equal(hOff.buttonClicks(), 1);
    assert.equal(hOff.access.read(hOff.player), 'off');
    hOff.controller.dispose();
  }

  // Native activeElement on Play/Pause also returns false even if menu is visible.
  const hNativePlayPause = createMenuFocusHarness({
    mode: 'on',
    initialCaptionOn: false,
    playPauseVirtualFocus: true,
    nativeActiveElement: 'playPause'
  });
  assert.equal(hNativePlayPause.access.isCaptionFocused(), false);
  hNativePlayPause.doc.emit('keydown', {
    target: hNativePlayPause.body,
    key: 'Enter',
    keyCode: 13
  });
  hNativePlayPause.advance(1000);
  assert.equal(hNativePlayPause.buttonClicks(), 1);
  hNativePlayPause.controller.dispose();

  // Visible, actively focused captions menu (virtual focus, Play/Pause NOT focused) DOES cancel startup.
  const hVisibleVirtual = createMenuFocusHarness({
    mode: 'on',
    initialCaptionOn: false,
    playPauseVirtualFocus: false,
    menuItemFocused: true,
    nativeActiveElement: 'body'
  });
  assert.equal(hVisibleVirtual.access.isCaptionFocused(), true);
  hVisibleVirtual.doc.emit('keydown', {
    target: hVisibleVirtual.body,
    key: 'Enter',
    keyCode: 13
  });
  hVisibleVirtual.advance(5000);
  assert.equal(hVisibleVirtual.buttonClicks(), 0);
  hVisibleVirtual.controller.dispose();

  // Visible captions menu with native activeElement inside it DOES cancel startup in 'off' mode too.
  const hVisibleNative = createMenuFocusHarness({
    mode: 'off',
    initialCaptionOn: true,
    playPauseVirtualFocus: false,
    menuItemFocused: true,
    nativeActiveElement: 'menuItem'
  });
  assert.equal(hVisibleNative.access.isCaptionFocused(), true);
  hVisibleNative.doc.emit('keydown', {
    target: hVisibleNative.body,
    key: 'Enter',
    keyCode: 13
  });
  hVisibleNative.advance(5000);
  assert.equal(hVisibleNative.buttonClicks(), 0);
  assert.equal(hVisibleNative.setOptionCalls.length, 0);
  hVisibleNative.controller.dispose();
});

test('all 9 locale files define non-empty subtitleMode i18n keys', () => {
  for (const code of LOCALES) {
    const source = readFileSync(
      new URL(`../src/languages/${code}.js`, import.meta.url),
      'utf8'
    ).replace('export default', 'const locale =');
    const ctx = vm.createContext({});
    const locale = vm.runInContext(`${source}\nlocale;`, ctx);
    for (const key of NEW_I18N_KEYS) {
      const val = locale?.ui?.[key];
      assert.equal(
        typeof val,
        'string',
        `expected ${code}.js ui.${key} to be a string`
      );
      assert.ok(
        val.trim().length > 0,
        `expected ${code}.js ui.${key} to be non-empty`
      );
      assert.ok(
        val.trim().length <= 28,
        `expected ${code}.js ui.${key} ("${val}") to stay concise for .choice-value`
      );
    }
  }
});

test('ui.js wires 3-state choiceTools selector for subtitles and syncs subtitleMode + enableAutoSubtitles', () => {
  const uiSource = readFileSync(
    new URL('../src/ui.js', import.meta.url),
    'utf8'
  );
  const match = uiSource.match(
    /const rawSubtitleMode = configRead\('subtitleMode'\);[\s\S]*?registerSetting\('autoSubtitles',[\s\S]*?\n  \);/
  );
  assert.ok(match, 'expected autoSubtitles choiceTools block in ui.js');

  const choiceSource = readFileSync(
    new URL('../src/choiceTools.js', import.meta.url),
    'utf8'
  )
    .replace("import './choiceTools.css';", '')
    .replace('export const choiceTools', 'const choiceTools');

  const enSource = readFileSync(
    new URL('../src/languages/en.js', import.meta.url),
    'utf8'
  ).replace('export default', 'const enLocale =');

  const elementsById = new Map();
  const createElement = (tag) => {
    const classes = new Set();
    const el = {
      tagName: tag.toUpperCase(),
      children: [],
      dataset: {},
      classList: {
        add: (...c) => c.forEach((x) => classes.add(x)),
        remove: (...c) => c.forEach((x) => classes.delete(x)),
        contains: (x) => classes.has(x)
      },
      appendChild(child) {
        child.parentElement = this;
        this.children.push(child);
        return child;
      },
      addEventListener() {}
    };
    let id = '';
    Object.defineProperty(el, 'id', {
      get: () => id,
      set(val) {
        id = val;
        elementsById.set('#' + val, el);
      }
    });
    return el;
  };

  const cfg = { enableAutoSubtitles: true };
  let registered = null;
  const ctx = vm.createContext({
    document: {
      createElement,
      querySelector: (sel) => elementsById.get(sel) || null
    },
    Date,
    configRead: (key) => cfg[key],
    configWrite: (key, val) => {
      cfg[key] = val;
    },
    registerSetting: (name, el) => {
      registered = { name, el };
    }
  });
  const enLocale = vm.runInContext(`${enSource}\nenLocale;`, ctx);
  ctx.text = (k) => enLocale.ui[k];
  vm.runInContext(choiceSource, ctx);
  vm.runInContext(match[0], ctx);

  assert.equal(registered.name, 'autoSubtitles');
  const control = elementsById.get('#__auto_subtitles');
  assert.ok(control);
  // Legacy enableAutoSubtitles: true migrates initial selection to 'on' ("Always on").
  assert.equal(control.textContent, 'Always on');

  vm.runInContext("choiceTools.cycle('__auto_subtitles');", ctx);
  assert.equal(control.textContent, 'Always off');
  assert.equal(cfg.subtitleMode, 'off');
  assert.equal(cfg.enableAutoSubtitles, false);

  vm.runInContext("choiceTools.cycle('__auto_subtitles');", ctx);
  assert.equal(control.textContent, 'Default (YouTube)');
  assert.equal(cfg.subtitleMode, 'native');
  assert.equal(cfg.enableAutoSubtitles, false);

  vm.runInContext("choiceTools.cycle('__auto_subtitles');", ctx);
  assert.equal(control.textContent, 'Always on');
  assert.equal(cfg.subtitleMode, 'on');
  assert.equal(cfg.enableAutoSubtitles, true);
});
