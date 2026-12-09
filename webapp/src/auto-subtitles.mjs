import { currentVideoId } from './quality-preference.mjs';

const POLL_MS = 500;
const MAX_POLLS = 20;

// Based on dawik's #173: one bounded activation window per playback session.
// Never issue a second toggle after an activation was dispatched (even if
// verification times out): a delayed first toggle could otherwise turn CC off.
export function installAutoSubtitles(win, getEnabled, access) {
  const doc = win?.document;
  if (!doc || win.__ytafAutoSubtitlesInstalled || typeof getEnabled !== 'function' ||
      !access || !/^(?:www\.)?youtube\.com$/i.test(win.location?.hostname || '') ||
      !/^\/tv(?:\/|$)/.test(win.location?.pathname || '')) return false;
  win.__ytafAutoSubtitlesInstalled = true;

  let session = null;
  let timer = null;
  let activating = false;
  const onPlayerPage = () => Boolean(doc.body &&
    (doc.body.classList.contains('WEB_PAGE_TYPE_WATCH') ||
     doc.body.classList.contains('WEB_PAGE_TYPE_SHORTS')));
  function routeId() {
    try { return currentVideoId(win); } catch (_) { return null; }
  }
  function stopTimer() {
    if (timer !== null) win.clearTimeout(timer);
    timer = null;
  }
  function reset() {
    stopTimer();
    session = null;
  }
  function finish(state) {
    state.done = true;
    stopTimer();
  }
  function schedule(state) {
    if (state.done || timer !== null) return;
    if (state.polls >= MAX_POLLS) {
      finish(state);
      return;
    }
    timer = win.setTimeout(() => {
      timer = null;
      attempt(state);
    }, POLL_MS);
  }
  function attempt(state) {
    if (state !== session || state.done) return;
    if (!getEnabled() || !onPlayerPage()) {
      reset();
      return;
    }
    const id = routeId();
    if (state.id && id !== state.id) {
      reset();
      return;
    }
    if (id && !state.id) state.id = id;
    state.polls++;
    try {
      const video = doc.querySelector('video');
      const player = access.getPlayer();
      const data = player && typeof player.getVideoData === 'function' ?
        player.getVideoData() : null;
      // The URL may point at the next video while the old player still
      // exists. Require agreement, including after a delayed initialization.
      if (!state.id || !video || video.readyState < 1 || video.ended ||
          !data || String(data.video_id || '') !== state.id) {
        schedule(state);
        return;
      }
      if (player.classList && player.classList.contains('ad-showing')) {
        schedule(state);
        return;
      }
      const result = access.read(player);
      if (result === 'on') {
        finish(state);
        return;
      }
      if (result === 'off' && !state.dispatched) {
        // Mark before invocation: an exception can occur after the actual
        // toggle. Verification may continue, but never click a second time.
        state.dispatched = true;
        activating = true;
        try {
          if (access.activate() === false) state.dispatched = false;
        } finally {
          activating = false;
        }
      }
    } catch (_) {
      // A torn-down player/button is transient. Retry reading only after
      // an ambiguous activation exception, not the toggle itself.
    }
    schedule(state);
  }
  function begin(event) {
    if (!getEnabled() || !onPlayerPage()) {
      reset();
      return;
    }
    const video = doc.querySelector('video');
    if (event && event.target && event.target !== video) return;
    if (!video || video.ended) return;
    const id = routeId();
    if (session && session.id && id && session.id !== id) reset();
    if (session) {
      if (!session.id && id) session.id = id;
      return; // pause/resume, quality reloads and duplicate media events
    }
    session = { id, polls: 0, dispatched: false, done: false };
    schedule(session);
  }
  function manual() {
    if (activating || !getEnabled() || !onPlayerPage()) return;
    const id = routeId();
    if (!session || (id && session.id && session.id !== id)) {
      reset();
      session = { id, polls: 0, dispatched: false, done: true };
    }
    finish(session);
  }
  win.__ytafCancelAutoSubtitles = manual;
  doc.addEventListener('playing', begin, true);
  doc.addEventListener('loadeddata', begin, true);
  doc.addEventListener('ended', (event) => {
    if (event.target === doc.querySelector('video')) reset();
  }, true);
  doc.addEventListener('click', (event) => {
    if (access.isCaptionTarget(event.target)) manual();
  }, true);
  doc.addEventListener('keydown', (event) => {
    if (event.repeat) return;
    const activation = event.key === 'Enter' || event.key === ' ' ||
      event.keyCode === 13 || event.keyCode === 32;
    if (activation && (access.isCaptionTarget(event.target) ||
        access.isCaptionTarget(doc.activeElement))) manual();
  }, true);
  function navigation() {
    if (!onPlayerPage() || (session && session.id && routeId() !== session.id)) reset();
    // Start only on actual media events, not while the previous video
    // remains mounted during a route transition.
  }
  win.addEventListener('hashchange', navigation);
  win.addEventListener('popstate', navigation);
  doc.addEventListener('ytaf-config-changed', (event) => {
    if (event?.detail?.key !== 'enableAutoSubtitles') return;
    reset();
    if (getEnabled()) begin();
  }, true);
  // Handle an already-playing video when the injected webapp starts late.
  const video = doc.querySelector('video');
  if (video && !video.paused && video.readyState >= 1) begin();
  return true;
}
