import { currentVideoId } from './quality-preference.mjs';

const POLL_MS = 500;
const MAX_POLLS = 20;
const OFF_SETTLE_POLLS = 6;

export const SUBTITLE_MODES = Object.freeze(['native', 'on', 'off']);

export function normalizeSubtitleMode(value, legacyEnabled) {
  if (value === 'native' || value === 'on' || value === 'off') {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? 'on' : 'native';
  }
  if (
    (value === undefined || value === null) &&
    typeof legacyEnabled === 'boolean'
  ) {
    return legacyEnabled ? 'on' : 'native';
  }
  return 'native';
}

// Based on dawik's #173: one bounded adjustment window per video.
// Never issue a second toggle after an activation was dispatched (even if
// verification times out): a delayed first toggle could otherwise flip CC back.
// Once a video reaches its settled target state or is manually overridden,
// latch that videoId so resume, seek, quality changes, or overlay hashchanges
// never revert it.
export function installAutoSubtitles(win, getMode, access) {
  const doc = win?.document;
  if (
    !doc ||
    win.__ytafAutoSubtitlesInstalled ||
    typeof getMode !== 'function' ||
    !access ||
    !/^(?:www\.)?youtube\.com$/i.test(win.location?.hostname || '') ||
    !/^\/tv(?:\/|$)/.test(win.location?.pathname || '')
  ) {
    return null;
  }
  win.__ytafAutoSubtitlesInstalled = true;

  let session = null;
  let latchedId = null;
  let timer = null;
  let activating = false;
  let disposed = false;
  let observedTracks = null;

  const onPlayerPage = () =>
    Boolean(
      doc.body &&
        (doc.body.classList.contains('WEB_PAGE_TYPE_WATCH') ||
          doc.body.classList.contains('WEB_PAGE_TYPE_SHORTS'))
    );

  function readMode() {
    try {
      return normalizeSubtitleMode(getMode());
    } catch (_) {
      return 'native';
    }
  }

  let lastMode = readMode();

  function routeId() {
    try {
      return currentVideoId(win);
    } catch (_) {
      return null;
    }
  }

  function playerVideoId(playerOverride) {
    try {
      const player = playerOverride || access.getPlayer();
      const data =
        player && typeof player.getVideoData === 'function'
          ? player.getVideoData()
          : null;
      const id = data && data.video_id ? String(data.video_id) : '';
      return id || null;
    } catch (_) {
      return null;
    }
  }

  // Prefer player.getVideoData().video_id, falling back to routeId().
  // During transitions where both exist and differ, follow whichever moved off
  // the previously settled video (or wait for the player to match the new route).
  function resolveVideoId(playerOverride) {
    const pId = playerVideoId(playerOverride);
    const rId = routeId();
    if (pId && rId && pId !== rId) {
      if (latchedId && rId === latchedId && pId !== latchedId) {
        return pId;
      }
      return rId;
    }
    return pId || rId || null;
  }

  function stopTimer() {
    if (timer !== null) win.clearTimeout(timer);
    timer = null;
  }

  function resetSession() {
    stopTimer();
    session = null;
  }

  function resetAll() {
    resetSession();
    latchedId = null;
  }

  function finish(state, id) {
    if (state) state.done = true;
    const latchTarget = id || (state && state.id) || null;
    if (latchTarget) latchedId = latchTarget;
    stopTimer();
  }

  function detachTextTracks() {
    if (
      observedTracks &&
      typeof observedTracks.removeEventListener === 'function'
    ) {
      try {
        observedTracks.removeEventListener('change', onTextTracksChange);
        observedTracks.removeEventListener('addtrack', onTextTracksChange);
      } catch (_) {
        // Ignore torn-down MediaElement TextTrackList errors.
      }
    }
    observedTracks = null;
  }

  function syncTextTracks(video) {
    const tracks = video && video.textTracks;
    if (!tracks || typeof tracks.addEventListener !== 'function') {
      if (!tracks) detachTextTracks();
      return;
    }
    if (tracks === observedTracks) return;
    detachTextTracks();
    try {
      tracks.addEventListener('change', onTextTracksChange);
      tracks.addEventListener('addtrack', onTextTracksChange);
      observedTracks = tracks;
    } catch (_) {
      observedTracks = null;
    }
  }

  function schedule(state) {
    if (disposed || state.done || timer !== null) return;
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
    if (disposed || state !== session || state.done) return;
    const mode = readMode();
    if (mode === 'native' || !onPlayerPage()) {
      resetSession();
      if (!onPlayerPage()) latchedId = null;
      return;
    }
    state.polls++;
    try {
      const video = doc.querySelector('video');
      syncTextTracks(video);
      const player = access.getPlayer();
      const pId = playerVideoId(player);
      const rId = routeId();

      if (
        state.id &&
        rId &&
        rId !== state.id &&
        rId !== state.ignoredRouteId &&
        !(pId === state.id && rId === latchedId)
      ) {
        resetAll();
        return;
      }

      if (!state.id) {
        const resolved = resolveVideoId(player);
        if (resolved) {
          if (resolved === latchedId) {
            finish(state, resolved);
            return;
          }
          state.id = resolved;
          if (pId === resolved && rId && rId !== resolved) {
            state.ignoredRouteId = rId;
          }
        }
      }

      // If the player switched to another video without a conflicting route,
      // re-arm for the new video rather than acting on stale state.
      if (pId && state.id && pId !== state.id && (!rId || rId === pId)) {
        resetSession();
        begin();
        return;
      }

      // The URL may point at the next video while the old player still
      // exists. Require agreement with state.id before reading or toggling.
      if (
        !state.id ||
        !video ||
        video.readyState < 1 ||
        video.ended ||
        !pId ||
        pId !== state.id
      ) {
        schedule(state);
        return;
      }
      if (player.classList && player.classList.contains('ad-showing')) {
        schedule(state);
        return;
      }

      const result = access.read(player);
      const desired = mode;
      const opposite = mode === 'on' ? 'off' : 'on';
      if (result === desired) {
        // In 'off' mode, captions often read 'off' transiently at video start
        // before YouTube hydrates persisted CC=ON state from the prior video.
        // Wait for the startup settle window unless we already actively turned
        // captions off on this video.
        if (mode === 'off' && !state.dispatched) {
          state.settledOffPolls = (state.settledOffPolls || 0) + 1;
          if (state.settledOffPolls < OFF_SETTLE_POLLS) {
            schedule(state);
            return;
          }
        }
        finish(state, state.id);
        return;
      }
      const canStageDeactivate =
        mode === 'off' &&
        typeof access.deactivate === 'function' &&
        !state.deactivateExhausted;
      if (result === opposite && (!state.dispatched || canStageDeactivate)) {
        // Mark and latch before invocation: an exception can occur after the
        // actual toggle. In 'on' mode never toggle twice; in 'off' mode allow
        // staged fallback to an untried method on a later poll tick if still on.
        const wasDispatched = state.dispatched;
        const previousLatch = latchedId;
        state.dispatched = true;
        latchedId = state.id;
        activating = true;
        try {
          const acted =
            mode === 'off' && typeof access.deactivate === 'function'
              ? access.deactivate(player, { tried: state.deactivateTried })
              : access.activate();
          if (acted === false) {
            if (!wasDispatched) {
              state.dispatched = false;
              latchedId = previousLatch;
            } else {
              state.deactivateExhausted = true;
            }
          }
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
    if (disposed) return;
    const mode = readMode();
    if (mode === 'native' || !onPlayerPage()) {
      resetSession();
      if (!onPlayerPage()) latchedId = null;
      return;
    }
    const video = doc.querySelector('video');
    if (event && event.target && event.target !== video) return;
    if (!video || video.ended) return;
    syncTextTracks(video);

    const pId = playerVideoId();
    const rId = routeId();
    const id = resolveVideoId();
    if (id && id === latchedId) {
      return;
    }
    if (session && session.id && id && session.id !== id) {
      resetSession();
    }
    if (session) {
      if (!session.id && id) session.id = id;
      return; // pause/resume, quality reloads and duplicate media events
    }
    session = {
      id,
      ignoredRouteId: pId && id === pId && rId && rId !== id ? rId : null,
      polls: 0,
      settledOffPolls: 0,
      dispatched: false,
      deactivateTried: new Set(),
      deactivateExhausted: false,
      done: false
    };
    schedule(session);
  }

  function manual() {
    if (disposed || activating || readMode() === 'native' || !onPlayerPage()) {
      return;
    }
    const id = resolveVideoId();
    if (id) latchedId = id;
    if (!session || (id && session.id && session.id !== id)) {
      resetSession();
      session = {
        id,
        ignoredRouteId: null,
        polls: 0,
        settledOffPolls: 0,
        dispatched: false,
        deactivateTried: new Set(),
        deactivateExhausted: true,
        done: true
      };
    } else if (!session.id && id) {
      session.id = id;
    }
    finish(session, id);
  }

  function onEnded(event) {
    if (disposed) return;
    if (event.target === doc.querySelector('video')) {
      resetAll();
    }
  }

  function onClick(event) {
    if (disposed) return;
    if (access.isCaptionTarget(event.target)) manual();
  }

  function onKeyDown(event) {
    if (disposed || event.repeat) return;
    const activation =
      event.key === 'Enter' ||
      event.key === ' ' ||
      event.keyCode === 13 ||
      event.keyCode === 32;
    if (!activation) return;
    if (
      access.isCaptionTarget(event.target) ||
      access.isCaptionTarget(doc.activeElement) ||
      (typeof access.isCaptionFocused === 'function' &&
        access.isCaptionFocused())
    ) {
      manual();
    }
  }

  function rearmIfReady() {
    if (readMode() === 'native' || !onPlayerPage()) return;
    const video = doc.querySelector('video');
    if (!video || video.paused || video.readyState < 1 || video.ended) return;
    const pId = playerVideoId();
    const rId = routeId();
    if (pId && pId !== latchedId && (!rId || rId === pId)) {
      begin();
    }
  }

  function navigation() {
    if (disposed) return;
    if (!onPlayerPage()) {
      resetAll();
      return;
    }
    const currentId = (session && session.id) || latchedId;
    const pId = playerVideoId();
    const rId = routeId();
    // Stay latched across overlay/controls/captions-menu hashchanges that
    // drop v= while the player is still on the same video_id.
    if (currentId) {
      if (rId && rId !== currentId) {
        resetAll();
      } else if (pId && pId !== currentId) {
        resetAll();
      } else {
        return;
      }
    }
    rearmIfReady();
  }

  function onNavigateFinish() {
    if (disposed) return;
    if (!onPlayerPage()) {
      resetAll();
      return;
    }
    const currentId = (session && session.id) || latchedId;
    const nextId = resolveVideoId();
    if (currentId && nextId && nextId !== currentId) {
      resetAll();
    }
    if (readMode() !== 'native') {
      const video = doc.querySelector('video');
      if (video && !video.ended && video.readyState >= 1) {
        begin();
      }
    }
  }

  function onTimeUpdate(event) {
    if (disposed || readMode() === 'native' || !onPlayerPage()) return;
    const pId = playerVideoId();
    if (!pId || pId === latchedId) return;
    if (session && session.id === pId) return;
    begin(event);
  }

  function onTextTracksChange() {
    if (disposed || activating || readMode() === 'native' || !onPlayerPage()) {
      return;
    }
    const pId = playerVideoId();
    if (pId && pId !== latchedId && (!session || session.id !== pId)) {
      begin();
      return;
    }
    if (session && !session.done && !session.dispatched && readMode() === 'off') {
      try {
        const player = access.getPlayer();
        if (access.read(player) === 'on') {
          stopTimer();
          attempt(session);
        }
      } catch (_) {
        // Defer to regular polling on transient player errors.
      }
    }
  }

  function onConfigChanged(event) {
    if (disposed) return;
    const key = event?.detail?.key;
    if (key !== 'subtitleMode' && key !== 'enableAutoSubtitles') return;
    const mode = readMode();
    if (mode === lastMode && (session || latchedId)) return;
    lastMode = mode;
    resetAll();
    if (mode !== 'native') begin();
  }

  win.__ytafCancelAutoSubtitles = manual;
  doc.addEventListener('playing', begin, true);
  doc.addEventListener('loadeddata', begin, true);
  doc.addEventListener('timeupdate', onTimeUpdate, true);
  doc.addEventListener('yt-navigate-finish', onNavigateFinish, true);
  doc.addEventListener('ended', onEnded, true);
  doc.addEventListener('click', onClick, true);
  doc.addEventListener('keydown', onKeyDown, true);
  doc.addEventListener('ytaf-config-changed', onConfigChanged, true);
  win.addEventListener('hashchange', navigation);
  win.addEventListener('popstate', navigation);

  const controller = {
    dispose() {
      if (disposed) return;
      disposed = true;
      detachTextTracks();
      resetAll();
      if (typeof doc.removeEventListener === 'function') {
        doc.removeEventListener('playing', begin, true);
        doc.removeEventListener('loadeddata', begin, true);
        doc.removeEventListener('timeupdate', onTimeUpdate, true);
        doc.removeEventListener('yt-navigate-finish', onNavigateFinish, true);
        doc.removeEventListener('ended', onEnded, true);
        doc.removeEventListener('click', onClick, true);
        doc.removeEventListener('keydown', onKeyDown, true);
        doc.removeEventListener('ytaf-config-changed', onConfigChanged, true);
      }
      if (typeof win.removeEventListener === 'function') {
        win.removeEventListener('hashchange', navigation);
        win.removeEventListener('popstate', navigation);
      }
      if (win.__ytafCancelAutoSubtitles === manual) {
        delete win.__ytafCancelAutoSubtitles;
      }
      if (win.__ytafAutoSubtitles === controller) {
        delete win.__ytafAutoSubtitles;
      }
      win.__ytafAutoSubtitlesInstalled = false;
    }
  };

  win.__ytafAutoSubtitles = controller;

  // Handle an already-playing video when the injected webapp starts late.
  const video = doc.querySelector('video');
  if (video) syncTextTracks(video);
  if (video && !video.paused && video.readyState >= 1) begin();
  return controller;
}
