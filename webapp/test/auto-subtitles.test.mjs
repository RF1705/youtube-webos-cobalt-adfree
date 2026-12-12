import assert from 'node:assert/strict';
import test from 'node:test';
import vm from 'node:vm';
import { readFileSync } from 'node:fs';
import { installAutoSubtitles } from '../src/auto-subtitles.mjs';

function target() {
  const listeners = new Map();
  return {
    addEventListener(type, fn) {
      if (!listeners.has(type)) listeners.set(type, []);
      listeners.get(type).push(fn);
    },
    emit(type, evt = {}) {
      for (const fn of listeners.get(type) || []) fn(evt);
    }
  };
}

function fixture(options = {}) {
  const jobs = new Map();
  let time = 0, seq = 0, clicks = 0, enabled = options.enabled ?? true;
  let caption = options.caption ?? 'unknown';
  let behavior = options.behavior || 'enable';
  let playerPage = true;
  const video = { readyState: 0, paused: true, ended: false };
  const player = { id: 'a', getVideoData() { return { video_id: this.id }; } };
  const doc = {
    ...target(), querySelector: (q) => q === 'video' ? video : null,
    body: { classList: { contains: (c) => playerPage && c === 'WEB_PAGE_TYPE_WATCH' } }
  };
  const win = {
    ...target(), document: doc,
    location: { hostname: 'www.youtube.com', pathname: '/tv', href: 'https://www.youtube.com/tv#/watch?v=a' },
    setTimeout(fn, delay) { jobs.set(++seq, { fn, at: time + delay }); return seq; },
    clearTimeout(id) { jobs.delete(id); }
  };
  const access = {
    getPlayer: () => player,
    read: () => caption,
    activate() {
      if (behavior === 'missing') return false;
      clicks++;
      if (behavior === 'throw') throw Error('after dispatch');
      if (behavior === 'enable') caption = 'on';
      return true;
    },
    isCaptionTarget: (el) => el === 'cc'
  };
  assert.equal(installAutoSubtitles(win, () => enabled, access), true);
  assert.equal(installAutoSubtitles(win, () => enabled, access), false);
  return {
    video, player, win, doc,
    clicks: () => clicks, pending: () => jobs.size,
    caption: (value) => { caption = value; }, behavior: (value) => { behavior = value; },
    play() { video.readyState = 4; video.paused = false; video.ended = false; doc.emit('playing', {target: video}); },
    route(id) { win.location.href = 'https://www.youtube.com/tv#/watch?v=' + id; win.emit('hashchange'); },
    leave() { playerPage = false; win.emit('hashchange'); },
    enter() { playerPage = true; },
    enable(value) { enabled = value; doc.emit('ytaf-config-changed', {detail: {key: 'enableAutoSubtitles'}}); },
    advance(ms) {
      const end = time + ms;
      for (;;) {
        const next = [...jobs.entries()].sort((a,b) => a[1].at - b[1].at)[0];
        if (!next || next[1].at > end) break;
        jobs.delete(next[0]); time = next[1].at; next[1].fn();
      }
      time = end;
    }
  };
}

test('disabled by default path does not poll; enable/disable changes apply immediately', () => {
  const f = fixture({enabled: false, caption: 'off'});
  f.play(); f.advance(10000); assert.equal(f.clicks(), 0);
  f.enable(true); f.advance(500); assert.equal(f.clicks(), 1);
  f.enable(false); assert.equal(f.pending(), 0);
});

test('waits for matching player id and explicit off state', () => {
  const f = fixture();
  f.player.id = 'old'; f.play(); f.advance(1000);
  f.caption('off'); f.advance(1000); assert.equal(f.clicks(), 0);
  f.player.id = 'a'; f.advance(500); assert.equal(f.clicks(), 1);
  f.advance(500); assert.equal(f.pending(), 0);
});

test('already on, unknown and unavailable subtitles do not toggle', () => {
  for (const caption of ['on', 'unknown']) {
    const f = fixture({caption}); f.play(); f.advance(15000);
    assert.equal(f.clicks(), 0); assert.equal(f.pending(), 0);
  }
});

test('delayed verification and exceptions never toggle twice', () => {
  for (const behavior of ['delayed','throw']) {
    const f = fixture({caption: 'off', behavior});
    f.play(); f.advance(4000); assert.equal(f.clicks(), 1);
    f.caption('on'); f.advance(500); assert.equal(f.pending(), 0);
    f.caption('off'); f.play(); f.advance(10000); assert.equal(f.clicks(), 1);
  }
});

test('a definitely unavailable activation can retry until ready', () => {
  const f = fixture({caption: 'off', behavior: 'missing'});
  f.play(); f.advance(1500); assert.equal(f.clicks(), 0);
  f.behavior('enable'); f.advance(1000); assert.equal(f.clicks(), 1);
  assert.equal(f.pending(), 0);
});

test('route switch cancels stale work and same video replay after ended re-arms', () => {
  const f = fixture({caption: 'off'});
  f.play(); f.route('b'); f.advance(1000); assert.equal(f.clicks(), 0);
  f.play(); f.advance(500); assert.equal(f.clicks(), 0);
  f.player.id = 'b'; f.advance(1000); assert.equal(f.clicks(), 1);
  f.caption('off'); f.play(); f.advance(1000); assert.equal(f.clicks(), 1);
  f.video.ended = true; f.doc.emit('ended', {target:f.video}); f.play();
  f.advance(1000); assert.equal(f.clicks(), 2);
});

test('manual shortcut and native caption interaction cancel pending work', () => {
  for (const manual of [f => f.win.__ytafCancelAutoSubtitles(),
    f => f.doc.emit('click', {target:'cc'}),
    f => f.doc.emit('keydown', {target:'cc',key:'Enter'})]) {
    const f = fixture({caption:'off'});
    f.play(); manual(f); f.advance(10000); assert.equal(f.clicks(),0);
    f.play(); f.advance(10000); assert.equal(f.clicks(),0);
    f.route('b'); f.player.id = 'b'; f.play(); f.advance(1000);
    assert.equal(f.clicks(),1);
  }
});

test('leaving the player cancels pending work', () => {
  const f = fixture({caption:'off'}); f.play(); f.leave(); f.advance(10000);
  assert.equal(f.clicks(),0); assert.equal(f.pending(),0);
  f.enter(); f.play(); f.advance(1000); assert.equal(f.clicks(),1);
});

test('shared caption adapter distinguishes unknown, off, and on', () => {
  const source = readFileSync(new URL('../src/subtitle-shortcut.js', import.meta.url), 'utf8')
    .replace(/export function /g, 'function ');
  const ctx = vm.createContext({});
  vm.runInContext(source, ctx);
  let aria = null, track, list, clicks = 0;
  const button = {
    hasAttribute: (key) => key === 'aria-pressed' && aria !== null,
    getAttribute: (key) => key === 'aria-pressed' ? aria : null,
    querySelector: () => null, click: () => clicks++
  };
  const doc = { querySelector: () => button };
  const player = {getOption: (_, key) => key === 'track' ? track : list};
  ctx.doc = doc;
  const access = vm.runInContext('createAutoSubtitleAccess(doc)', ctx);
  assert.equal(access.read(player), 'unknown');
  aria = 'mixed'; assert.equal(access.read(player), 'unknown');
  aria = 'false'; assert.equal(access.read(player), 'off');
  track = { languageCode: 'en' }; assert.equal(access.read(player), 'on');
  track = {}; aria = null; assert.equal(access.read(player), 'unknown');
  list = [{languageCode:'en'}]; assert.equal(access.read(player), 'off');
  assert.equal(access.activate(), true); assert.equal(clicks,1);
});
