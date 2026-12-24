export const OLED_BLACK_THEME_CONFIG_KEY = 'oledBlackTheme';
export const OLED_BLACK_THEME_CLASS = 'ytaf-oled-black';
export const OLED_PREVIEW_PLAYING_CLASS = 'ytaf-oled-preview-playing';

function isPlaybackPage(doc) {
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

function isPlayingVideoElement(node) {
  if (!node || node.paused || node.ended || node.error) {
    return false;
  }
  if (typeof node.getBoundingClientRect === 'function') {
    const rect = node.getBoundingClientRect();
    if (rect && !(rect.width > 0 && rect.height > 0)) {
      return false;
    }
  }
  return true;
}

function hasPlayingPreviewVideo(doc) {
  if (!doc || typeof doc.querySelectorAll !== 'function' || isPlaybackPage(doc)) {
    return false;
  }
  const videos = doc.querySelectorAll('video');
  for (let i = 0; i < videos.length; i += 1) {
    if (isPlayingVideoElement(videos[i])) {
      return true;
    }
  }
  return false;
}

export function applyOledBlackTheme(enabled, doc) {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
  const root = targetDoc && targetDoc.documentElement;
  if (!root || !root.classList) {
    return false;
  }

  const isEnabled = Boolean(enabled);
  if (isEnabled) {
    root.classList.add(OLED_BLACK_THEME_CLASS);
  } else {
    root.classList.remove(OLED_BLACK_THEME_CLASS);
    root.classList.remove(OLED_PREVIEW_PLAYING_CLASS);
  }

  return isEnabled;
}

export function syncOledPreviewState(enabled, doc) {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
  const root = targetDoc && targetDoc.documentElement;
  if (!root || !root.classList) {
    return false;
  }

  const previewPlaying = Boolean(enabled) && hasPlayingPreviewVideo(targetDoc);
  if (previewPlaying) {
    root.classList.add(OLED_PREVIEW_PLAYING_CLASS);
  } else {
    root.classList.remove(OLED_PREVIEW_PLAYING_CLASS);
  }

  return previewPlaying;
}


export const OLED_WATCH_PANEL_CLASS = 'ytaf-oled-watch-panel';
export const OLED_WATCH_BACKDROP_CLASS = 'ytaf-oled-watch-backdrop';

function isWatchPage(doc) {
  return Boolean(doc.body && doc.body.classList.contains('WEB_PAGE_TYPE_WATCH') &&
    !doc.body.classList.contains('WEB_PAGE_TYPE_SHORTS'));
}

// Only a visible, narrow right-hand panel enables the watch theme.
// Never paint transparent video surfaces or the fullscreen overlay.
export function isOledWatchPanel(panel, view) {
  if (!panel || !view || !view.innerWidth || !view.innerHeight ||
      typeof panel.getBoundingClientRect !== 'function' ||
      typeof view.getComputedStyle !== 'function' ||
      (panel.querySelector && panel.querySelector('video'))) return false;
  const rect = panel.getBoundingClientRect();
  const width = view.innerWidth;
  const height = view.innerHeight;
  if (rect.width < width * 0.15 || rect.width > width * 0.5 ||
      rect.left < width * 0.5 || rect.right < width * 0.9 ||
      rect.right > width * 1.02 || rect.height < height * 0.65 ||
      rect.top > height * 0.15 || rect.bottom < height * 0.8) return false;
  const style = view.getComputedStyle(panel);
  if (style.display === 'none' || style.visibility === 'hidden' ||
      style.visibility === 'collapse' || Number(style.opacity) === 0) return false;
  return style.backgroundColor === 'rgb(15, 15, 15)' ||
    (panel.classList.contains(OLED_WATCH_PANEL_CLASS) &&
      style.backgroundColor === 'rgb(0, 0, 0)');
}

function installWatchPanelTracking(doc) {
  const view = doc.defaultView;
  const marked = new Set();
  const backdrops = new Set();
  let observer = null;
  let frame = null;
  let enabled = false;

  function clear() {
    for (const panel of marked) panel.classList.remove(OLED_WATCH_PANEL_CLASS);
    marked.clear();
    for (const backdrop of backdrops) backdrop.classList.remove(OLED_WATCH_BACKDROP_CLASS);
    backdrops.clear();
  }

  function syncBackdrops(hasPanel) {
    const next = new Set();
    if (hasPanel) {
      // Only replace an existing opaque gray background, never introduce one
      // on a transparent video punch-through surface.
      for (const backdrop of doc.querySelectorAll('ytlr-app > ytlr-player-container')) {
        const color = view.getComputedStyle(backdrop).backgroundColor;
        if (color === 'rgb(15, 15, 15)' ||
            (backdrops.has(backdrop) && color === 'rgb(0, 0, 0)')) {
          next.add(backdrop);
        }
      }
    }
    for (const backdrop of backdrops) {
      if (!next.has(backdrop)) backdrop.classList.remove(OLED_WATCH_BACKDROP_CLASS);
    }
    for (const backdrop of next) {
      if (!backdrops.has(backdrop)) backdrop.classList.add(OLED_WATCH_BACKDROP_CLASS);
    }
    backdrops.clear();
    for (const backdrop of next) backdrops.add(backdrop);
  }

  function scan() {
    if (!enabled || !isWatchPage(doc) || !view) {
      clear();
      return;
    }
    const next = new Set();
    for (const panel of doc.querySelectorAll('ytlr-animated-overlay > div')) {
      if (isOledWatchPanel(panel, view)) next.add(panel);
    }
    for (const panel of marked) {
      if (!next.has(panel)) panel.classList.remove(OLED_WATCH_PANEL_CLASS);
    }
    for (const panel of next) {
      if (!marked.has(panel)) panel.classList.add(OLED_WATCH_PANEL_CLASS);
    }
    marked.clear();
    for (const panel of next) marked.add(panel);
    syncBackdrops(next.size > 0);
  }

  function schedule() {
    if (!enabled || (!isWatchPage(doc) && !marked.size) || frame !== null) return;
    if (!view || typeof view.requestAnimationFrame !== 'function') {
      scan();
      return;
    }
    frame = view.requestAnimationFrame(() => {
      frame = null;
      scan();
    });
  }

  function relevantMutation(record) {
    if (record.target === doc.body) return true;
    const target = record.target;
    if (target.closest && target.closest('ytlr-animated-overlay')) return true;
    if (marked.size && target.localName === 'ytlr-player-container') return true;
    if (record.type !== 'childList') return false;
    for (const nodes of [record.addedNodes, record.removedNodes]) {
      for (const node of nodes) {
        if (node.nodeType === 1 &&
            (node.localName === 'ytlr-animated-overlay' ||
              (marked.size && node.localName === 'ytlr-player-container') ||
              (node.querySelector && node.querySelector(marked.size
                ? 'ytlr-animated-overlay, ytlr-player-container' : 'ytlr-animated-overlay')))) return true;
      }
    }
    return false;
  }

  function setEnabled(value) {
    if (enabled === value) return;
    enabled = value;
    if (!enabled) {
      if (observer) observer.disconnect();
      observer = null;
      if (frame !== null && view) view.cancelAnimationFrame(frame);
      frame = null;
      if (view) view.removeEventListener('resize', schedule);
      if (view) {
        doc.removeEventListener('transitionend', schedule, true);
        doc.removeEventListener('animationend', schedule, true);
      }
      clear();
      return;
    }
    if (!view || !doc.documentElement) return;
    if (typeof view.MutationObserver === 'function') {
      observer = new view.MutationObserver((records) => {
        if ((!isWatchPage(doc) && !marked.size) || !records.some(relevantMutation)) return;
        schedule();
      });
      observer.observe(doc.documentElement, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'aria-hidden']
      });
    }
    view.addEventListener('resize', schedule);
    doc.addEventListener('transitionend', schedule, true);
    doc.addEventListener('animationend', schedule, true);
    scan();
  }
  return { setEnabled };
}

export function installOledBlackTheme(options) {
  const opts = options || {};
  const readConfig = opts.readConfig;
  const targetDoc =
    opts.doc || (typeof document !== 'undefined' ? document : null);

  if (typeof readConfig !== 'function' || !targetDoc) {
    return null;
  }

  const isThemeEnabled = () => Boolean(readConfig(OLED_BLACK_THEME_CONFIG_KEY));

  const watchPanels = installWatchPanelTracking(targetDoc);
  const sync = () => {
    const enabled = applyOledBlackTheme(isThemeEnabled(), targetDoc);
    syncOledPreviewState(enabled, targetDoc);
    watchPanels.setEnabled(enabled);
  };

  sync();

  const onConfigChanged = (event) => {
    if (
      event &&
      event.detail &&
      event.detail.key === OLED_BLACK_THEME_CONFIG_KEY
    ) {
      sync();
    }
  };

  const onVideoEvent = () => {
    if (!isThemeEnabled()) {
      return;
    }
    syncOledPreviewState(true, targetDoc);
  };

  const videoEvents = ['playing', 'pause', 'ended', 'emptied', 'error'];

  if (typeof targetDoc.addEventListener === 'function') {
    targetDoc.addEventListener('ytaf-config-changed', onConfigChanged, true);
    for (const eventName of videoEvents) {
      targetDoc.addEventListener(eventName, onVideoEvent, true);
    }
  }

  return {
    sync,
    dispose() {
      if (typeof targetDoc.removeEventListener === 'function') {
        targetDoc.removeEventListener(
          'ytaf-config-changed',
          onConfigChanged,
          true
        );
        for (const eventName of videoEvents) {
          targetDoc.removeEventListener(eventName, onVideoEvent, true);
        }
      }
      watchPanels.setEnabled(false);
      applyOledBlackTheme(false, targetDoc);
    }
  };
}
