export const VISUALIZER_AUTO_START_KEY = 'visualizerAutoStartMinutes';
export const VISUALIZER_AUTO_START_OPTIONS = [0, 15, 30, 45, 60];

const USER_ACTIVITY_EVENTS = [
  'keydown',
  'keyup',
  'mousemove',
  'pointermove',
  'mousedown',
  'pointerdown',
  'click',
  'wheel'
];

const MEDIA_STATE_EVENTS = [
  'play',
  'playing',
  'pause',
  'ended',
  'emptied',
  'abort',
  'loadstart'
];

export function normalizeVisualizerAutoStartMinutes(value) {
  return VISUALIZER_AUTO_START_OPTIONS.includes(value) ? value : 0;
}

export function isNativeBackgroundOverlayActive(win) {
  try {
    const settings = win && win.h5vcc && win.h5vcc.settings;
    return Boolean(
      settings &&
        typeof settings.set === 'function' &&
        settings.set('Ytaf.BackgroundOverlayActive', 0)
    );
  } catch {
    return false;
  }
}

export function requestNativeVisualizerStart(win) {
  try {
    const settings = win && win.h5vcc && win.h5vcc.settings;
    return Boolean(
      settings &&
        typeof settings.set === 'function' &&
        settings.set('Ytaf.StartVisualizer', 1)
    );
  } catch {
    return false;
  }
}

export function isPlaybackWatchPage(doc) {
  const body = doc && doc.body;
  const classList = body && body.classList;
  if (!classList || typeof classList.contains !== 'function') {
    return false;
  }
  return (
    classList.contains('WEB_PAGE_TYPE_WATCH') ||
    classList.contains('WEB_PAGE_TYPE_SHORTS')
  );
}

export function isSettingsOverlayOpen(doc) {
  if (!doc || typeof doc.querySelector !== 'function') {
    return false;
  }
  const container = doc.querySelector('.ytaf-ui-container');
  if (!container || !container.style) {
    return false;
  }
  return (
    container.style.display !== 'none' &&
    container.style.visibility !== 'hidden'
  );
}

export function isVideoActivelyPlaying(video) {
  return Boolean(
    video &&
      !video.paused &&
      !video.ended &&
      (typeof video.readyState !== 'number' || video.readyState >= 2) &&
      (typeof video.playbackRate !== 'number' || video.playbackRate > 0)
  );
}

function findActiveVideo(doc) {
  if (!doc) {
    return null;
  }
  if (typeof doc.querySelectorAll === 'function') {
    const videos = Array.from(doc.querySelectorAll('video'));
    if (videos.length > 0) {
      return videos.find((video) => isVideoActivelyPlaying(video)) || videos[0];
    }
  }
  if (typeof doc.querySelector === 'function') {
    return doc.querySelector('video') || null;
  }
  return null;
}

function getPlaybackKey(video, win) {
  const src = video ? String(video.currentSrc || video.src || '') : '';
  const href =
    win && win.location && typeof win.location.href === 'string'
      ? win.location.href
      : '';
  return { video: video || null, src, href };
}

function isSamePlaybackKey(a, b) {
  if (!a || !b) {
    return false;
  }
  return a.video === b.video && a.src === b.src && a.href === b.href;
}

export function installVisualizerAutoStart(options) {
  const opts = options || {};
  const readConfig = opts.readConfig;
  const targetDoc =
    opts.doc || (typeof document !== 'undefined' ? document : null);
  const targetWin =
    opts.win || (typeof window !== 'undefined' ? window : null);

  if (typeof readConfig !== 'function' || !targetDoc) {
    return null;
  }

  const scheduleTimeout =
    opts.setTimeoutFn ||
    (targetWin && typeof targetWin.setTimeout === 'function'
      ? targetWin.setTimeout.bind(targetWin)
      : setTimeout);
  const cancelTimeout =
    opts.clearTimeoutFn ||
    (targetWin && typeof targetWin.clearTimeout === 'function'
      ? targetWin.clearTimeout.bind(targetWin)
      : clearTimeout);
  const ObserverCtor =
    opts.MutationObserverCtor ||
    (targetWin && targetWin.MutationObserver) ||
    (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
  const isOverlayActive =
    typeof opts.isOverlayActive === 'function'
      ? opts.isOverlayActive
      : () => isNativeBackgroundOverlayActive(targetWin);
  const startVisualizer =
    typeof opts.startVisualizer === 'function'
      ? opts.startVisualizer
      : () => requestNativeVisualizerStart(targetWin);

  let timerId = null;
  let scheduledMinutes = 0;
  let attemptLocked = false;
  let attachedVideo = null;
  let lastPlaybackKey = null;
  let bodyObserver = null;
  let observingBody = null;
  let uiObserver = null;
  let observingUi = null;
  let disposed = false;

  const clearTimer = () => {
    if (timerId !== null) {
      cancelTimeout(timerId);
      timerId = null;
      scheduledMinutes = 0;
    }
  };

  const resetAttempt = () => {
    clearTimer();
    attemptLocked = false;
  };

  const detachVideo = () => {
    if (attachedVideo && typeof attachedVideo.removeEventListener === 'function') {
      for (const eventName of MEDIA_STATE_EVENTS) {
        attachedVideo.removeEventListener(eventName, onMediaEvent, true);
      }
    }
    attachedVideo = null;
  };

  const attachVideo = (video) => {
    if (attachedVideo === video) {
      return;
    }
    detachVideo();
    attachedVideo = video || null;
    if (attachedVideo && typeof attachedVideo.addEventListener === 'function') {
      for (const eventName of MEDIA_STATE_EVENTS) {
        attachedVideo.addEventListener(eventName, onMediaEvent, true);
      }
    }
  };

  const disconnectBodyObserver = () => {
    if (bodyObserver) {
      bodyObserver.disconnect();
      bodyObserver = null;
      observingBody = null;
    }
  };

  const disconnectUiObserver = () => {
    if (uiObserver) {
      uiObserver.disconnect();
      uiObserver = null;
      observingUi = null;
    }
  };

  const syncUiObserver = () => {
    const container =
      typeof targetDoc.querySelector === 'function'
        ? targetDoc.querySelector('.ytaf-ui-container')
        : null;
    if (!container || !ObserverCtor) {
      disconnectUiObserver();
      return;
    }
    if (uiObserver && observingUi === container) {
      return;
    }
    disconnectUiObserver();
    uiObserver = new ObserverCtor(() => {
      if (!disposed) {
        sync();
      }
    });
    uiObserver.observe(container, {
      attributes: true,
      attributeFilter: ['style']
    });
    observingUi = container;
  };

  const syncBodyObserver = () => {
    const body = targetDoc.body;
    if (!body || !ObserverCtor) {
      disconnectBodyObserver();
      return;
    }
    if (bodyObserver && observingBody === body) {
      return;
    }
    disconnectBodyObserver();
    bodyObserver = new ObserverCtor(() => {
      if (!disposed) {
        sync();
      }
    });
    bodyObserver.observe(body, {
      attributes: true,
      attributeFilter: ['class'],
      childList: true
    });
    observingBody = body;
  };

  const isEligible = (video) =>
    isPlaybackWatchPage(targetDoc) &&
    !isSettingsOverlayOpen(targetDoc) &&
    isVideoActivelyPlaying(video);

  const onTimerExpired = () => {
    timerId = null;
    const expiredMinutes = scheduledMinutes;
    scheduledMinutes = 0;
    if (disposed || expiredMinutes <= 0) {
      return;
    }
    const minutes = normalizeVisualizerAutoStartMinutes(
      readConfig(VISUALIZER_AUTO_START_KEY)
    );
    if (minutes <= 0) {
      attemptLocked = false;
      return;
    }
    const video = findActiveVideo(targetDoc);
    if (!isEligible(video)) {
      attemptLocked = false;
      return;
    }
    if (isOverlayActive()) {
      attemptLocked = true;
      return;
    }
    attemptLocked = true;
    startVisualizer();
  };

  function onMediaEvent(event) {
    if (disposed) {
      return;
    }
    const type = event && event.type;
    if (
      type === 'loadstart' ||
      type === 'emptied' ||
      type === 'ended' ||
      type === 'abort' ||
      type === 'pause'
    ) {
      resetAttempt();
      return;
    }
    sync();
  }

  const onUserActivity = () => {
    if (disposed) {
      return;
    }
    sync({ reset: true });
  };

  const onConfigChanged = (event) => {
    if (
      !disposed &&
      event &&
      event.detail &&
      event.detail.key === VISUALIZER_AUTO_START_KEY
    ) {
      sync({ reset: true });
    }
  };

  const onUiVisibilityChanged = () => {
    if (!disposed) {
      sync();
    }
  };

  const onNavigation = () => {
    if (!disposed) {
      sync({ reset: true });
    }
  };

  function sync(syncOptions) {
    if (disposed) {
      return false;
    }
    const reset = Boolean(syncOptions && syncOptions.reset);
    if (reset) {
      resetAttempt();
    }

    const minutes = normalizeVisualizerAutoStartMinutes(
      readConfig(VISUALIZER_AUTO_START_KEY)
    );
    if (minutes <= 0) {
      resetAttempt();
      detachVideo();
      disconnectUiObserver();
      disconnectBodyObserver();
      return false;
    }

    syncBodyObserver();
    syncUiObserver();

    const video = findActiveVideo(targetDoc);
    attachVideo(video);

    const nextKey = getPlaybackKey(video, targetWin);
    if (!isSamePlaybackKey(lastPlaybackKey, nextKey)) {
      lastPlaybackKey = nextKey;
      resetAttempt();
    }

    if (!isEligible(video)) {
      resetAttempt();
      return false;
    }

    if (isOverlayActive()) {
      clearTimer();
      return false;
    }

    if (attemptLocked) {
      clearTimer();
      return false;
    }

    if (timerId !== null && scheduledMinutes === minutes) {
      return true;
    }

    clearTimer();
    scheduledMinutes = minutes;
    timerId = scheduleTimeout(onTimerExpired, minutes * 60 * 1000);
    return true;
  }

  if (typeof targetDoc.addEventListener === 'function') {
    for (const eventName of USER_ACTIVITY_EVENTS) {
      targetDoc.addEventListener(eventName, onUserActivity, true);
    }
    for (const eventName of MEDIA_STATE_EVENTS) {
      targetDoc.addEventListener(eventName, onMediaEvent, true);
    }
    targetDoc.addEventListener('ytaf-config-changed', onConfigChanged, true);
    targetDoc.addEventListener(
      'ytaf-ui-visibility-changed',
      onUiVisibilityChanged,
      true
    );
  }
  if (targetWin && typeof targetWin.addEventListener === 'function') {
    targetWin.addEventListener('hashchange', onNavigation, true);
    targetWin.addEventListener('popstate', onNavigation, true);
  }

  sync();

  return {
    sync,
    dispose() {
      disposed = true;
      if (typeof targetDoc.removeEventListener === 'function') {
        for (const eventName of USER_ACTIVITY_EVENTS) {
          targetDoc.removeEventListener(eventName, onUserActivity, true);
        }
        for (const eventName of MEDIA_STATE_EVENTS) {
          targetDoc.removeEventListener(eventName, onMediaEvent, true);
        }
        targetDoc.removeEventListener(
          'ytaf-config-changed',
          onConfigChanged,
          true
        );
        targetDoc.removeEventListener(
          'ytaf-ui-visibility-changed',
          onUiVisibilityChanged,
          true
        );
      }
      if (targetWin && typeof targetWin.removeEventListener === 'function') {
        targetWin.removeEventListener('hashchange', onNavigation, true);
        targetWin.removeEventListener('popstate', onNavigation, true);
      }
      clearTimer();
      detachVideo();
      disconnectUiObserver();
      disconnectBodyObserver();
    }
  };
}
