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
export const OLED_WATCH_PLAYER_MASK_CLASS = 'ytaf-oled-watch-player-mask';
export const OLED_WATCH_OVERFLOW_FADE_CLASS = 'ytaf-oled-watch-overflow-fade';
export const OLED_WATCH_OVERFLOW_FADE_GRADIENT =
  'linear-gradient(180deg, rgba(0, 0, 0, 0) 10.18%, rgba(0, 0, 0, 0.8) 36.79%, rgb(0, 0, 0) 74.7%)';

const WATCH_PLAYER_MASK_SELECTOR =
  'ytlr-player > div, ytlr-squeezeback-player-overlay > div';
const WATCH_OVERFLOW_FADE_SELECTOR =
  'ytlr-item-section-renderer > div[idomkey="overflow-fade"]';

function isWatchPage(doc) {
  return Boolean(doc.body && doc.body.classList.contains('WEB_PAGE_TYPE_WATCH') &&
    !doc.body.classList.contains('WEB_PAGE_TYPE_SHORTS'));
}

function getOledWatchPanelState(panel, view) {
  if (!panel || !view || !view.innerWidth || !view.innerHeight ||
      typeof panel.getBoundingClientRect !== 'function' ||
      typeof view.getComputedStyle !== 'function' ||
      (panel.querySelector && panel.querySelector('video'))) {
    return { paint: false, visible: false };
  }
  const rect = panel.getBoundingClientRect();
  const width = view.innerWidth;
  const height = view.innerHeight;
  // Accept both resting right-hand sidesheets and incoming submenus sliding in
  // from off-screen right (rect.right up to 1.6 * width), while still
  // rejecting fullscreen overlays and left-hand surfaces.
  if (rect.width < width * 0.15 || rect.width > width * 0.5 ||
      rect.left < width * 0.5 || rect.left > width * 1.05 ||
      rect.right < width * 0.9 || rect.right > width * 1.6 ||
      rect.height < height * 0.65 ||
      rect.top > height * 0.15 || rect.bottom < height * 0.8) {
    return { paint: false, visible: false };
  }
  const style = view.getComputedStyle(panel);
  if (style.display === 'none' || style.visibility === 'hidden' ||
      style.visibility === 'collapse') {
    return { paint: false, visible: false };
  }
  const matchesDarkSurface = style.backgroundColor === 'rgb(15, 15, 15)' ||
    (panel.classList && panel.classList.contains(OLED_WATCH_PANEL_CLASS) &&
      style.backgroundColor === 'rgb(0, 0, 0)');
  if (!matchesDarkSurface) {
    return { paint: false, visible: false };
  }
  const opacity = style.opacity === undefined || style.opacity === ''
    ? 1
    : Number(style.opacity);
  const visible = Number.isNaN(opacity) ? true : opacity > 0;
  return { paint: true, visible };
}

// Only a right-hand dark sidesheet (resting or sliding in) may be painted.
// Never paint transparent video surfaces or the fullscreen overlay.
export function isOledWatchPanel(panel, view) {
  return getOledWatchPanelState(panel, view).paint;
}

// Backdrop and minimized-player masks only activate once at least one
// right-hand sidesheet is actually visible (opacity > 0).
export function isVisibleOledWatchPanel(panel, view) {
  return getOledWatchPanelState(panel, view).visible;
}

export function isOledWatchPlayerMask(node, view, isMarked) {
  if (!node || !view || typeof view.getComputedStyle !== 'function') {
    return false;
  }
  if (typeof node.getAttribute === 'function' &&
      node.getAttribute('idomkey') === 'focus-ring') {
    return false;
  }
  const style = view.getComputedStyle(node);
  const shadow = style && typeof style.boxShadow === 'string'
    ? style.boxShadow
    : '';
  if (!shadow || shadow === 'none') {
    return false;
  }
  if (shadow.indexOf('rgb(15, 15, 15)') !== -1) {
    return true;
  }
  const alreadyMarked = Boolean(
    isMarked ||
    (node.classList && node.classList.contains(OLED_WATCH_PLAYER_MASK_CLASS))
  );
  return alreadyMarked && shadow.indexOf('rgb(0, 0, 0)') !== -1;
}

export function isOledWatchOverflowFade(node, view, isMarked) {
  if (!node || !view || typeof view.getComputedStyle !== 'function') {
    return false;
  }
  const style = view.getComputedStyle(node);
  const bgImage = style && typeof style.backgroundImage === 'string'
    ? style.backgroundImage
    : '';
  if (!bgImage || bgImage === 'none') {
    return false;
  }
  // Matches both standard CSS linear-gradient(...) and Cobalt 25's unwrapped
  // computed serialization (e.g. "3.141593rad, rgba(15, 15, 15, 0) ...").
  if (bgImage.indexOf('15, 15, 15') !== -1) {
    return true;
  }
  const alreadyMarked = Boolean(
    isMarked ||
    (node.classList && node.classList.contains(OLED_WATCH_OVERFLOW_FADE_CLASS))
  );
  return alreadyMarked && bgImage.indexOf('0, 0, 0') !== -1;
}

function hasAppliedOverflowFade(node, view) {
  if (!node || !node.style || typeof node.style.getPropertyValue !== 'function') {
    return false;
  }
  if (!node.classList || !node.classList.contains(OLED_WATCH_OVERFLOW_FADE_CLASS)) {
    return false;
  }
  const inlineValue = node.style.getPropertyValue('background-image');
  if (!inlineValue) {
    return false;
  }
  if (typeof node.style.getPropertyPriority === 'function' &&
      node.style.getPropertyPriority('background-image') !== 'important') {
    return false;
  }
  const style = view && typeof view.getComputedStyle === 'function'
    ? view.getComputedStyle(node)
    : null;
  const bgImage = style && typeof style.backgroundImage === 'string'
    ? style.backgroundImage
    : '';
  return bgImage.indexOf('15, 15, 15') === -1 && bgImage.indexOf('0, 0, 0') !== -1;
}

function applyOverflowFade(node) {
  if (node && node.style && typeof node.style.setProperty === 'function') {
    node.style.setProperty(
      'background-image',
      OLED_WATCH_OVERFLOW_FADE_GRADIENT,
      'important'
    );
  }
  if (node && node.classList) {
    node.classList.add(OLED_WATCH_OVERFLOW_FADE_CLASS);
  }
}

function clearOverflowFade(node) {
  if (node && node.style && typeof node.style.removeProperty === 'function') {
    node.style.removeProperty('background-image');
  }
  if (node && node.classList) {
    node.classList.remove(OLED_WATCH_OVERFLOW_FADE_CLASS);
  }
}

function installWatchPanelTracking(doc) {
  const view = doc.defaultView;
  const marked = new Set();
  const backdrops = new Set();
  const playerMasks = new Set();
  const overflowFades = new Set();
  let observer = null;
  let frame = null;
  let enabled = false;

  function clear() {
    for (const panel of marked) panel.classList.remove(OLED_WATCH_PANEL_CLASS);
    marked.clear();
    for (const backdrop of backdrops) backdrop.classList.remove(OLED_WATCH_BACKDROP_CLASS);
    backdrops.clear();
    for (const mask of playerMasks) mask.classList.remove(OLED_WATCH_PLAYER_MASK_CLASS);
    playerMasks.clear();
    for (const fade of overflowFades) clearOverflowFade(fade);
    overflowFades.clear();
  }

  function hasTrackedWatchNodes() {
    return Boolean(
      marked.size || backdrops.size || playerMasks.size || overflowFades.size
    );
  }

  function syncBackdrops(hasVisiblePanel) {
    const next = new Set();
    if (hasVisiblePanel) {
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

  function syncPlayerMasks(hasVisiblePanel) {
    const next = new Set();
    if (hasVisiblePanel) {
      // Only recolor transparent squeezeback corner masks that already paint a
      // dark-gray rgb(15, 15, 15) box-shadow; never touch focus-ring or
      // introduce a background-color over the hardware video plane.
      for (const mask of doc.querySelectorAll(WATCH_PLAYER_MASK_SELECTOR)) {
        if (isOledWatchPlayerMask(mask, view, playerMasks.has(mask))) {
          next.add(mask);
        }
      }
    }
    for (const mask of playerMasks) {
      if (!next.has(mask)) mask.classList.remove(OLED_WATCH_PLAYER_MASK_CLASS);
    }
    for (const mask of next) {
      if (!playerMasks.has(mask)) mask.classList.add(OLED_WATCH_PLAYER_MASK_CLASS);
    }
    playerMasks.clear();
    for (const mask of next) playerMasks.add(mask);
  }

  function syncOverflowFades(hasVisiblePanel) {
    const next = new Set();
    if (hasVisiblePanel) {
      // On Cobalt 25 TVHTML5, div[idomkey="overflow-fade"] ignores stylesheet
      // background-image overrides; set the explicit pure-black gradient inline
      // with !important and skip already-applied nodes to prevent observer loops.
      for (const panel of marked) {
        if (typeof panel.querySelectorAll !== 'function') continue;
        for (const fade of panel.querySelectorAll(WATCH_OVERFLOW_FADE_SELECTOR)) {
          if (isOledWatchOverflowFade(fade, view, overflowFades.has(fade))) {
            next.add(fade);
          }
        }
      }
    }
    for (const fade of overflowFades) {
      if (!next.has(fade)) clearOverflowFade(fade);
    }
    for (const fade of next) {
      if (!overflowFades.has(fade) || !hasAppliedOverflowFade(fade, view)) {
        applyOverflowFade(fade);
      }
    }
    overflowFades.clear();
    for (const fade of next) overflowFades.add(fade);
  }

  function scan() {
    if (!enabled || !isWatchPage(doc) || !view) {
      clear();
      return;
    }
    const next = new Set();
    let hasVisiblePanel = false;
    for (const panel of doc.querySelectorAll('ytlr-animated-overlay > div')) {
      const state = getOledWatchPanelState(panel, view);
      if (state.paint) {
        next.add(panel);
        if (state.visible) hasVisiblePanel = true;
      }
    }
    for (const panel of marked) {
      if (!next.has(panel)) panel.classList.remove(OLED_WATCH_PANEL_CLASS);
    }
    for (const panel of next) {
      if (!marked.has(panel)) panel.classList.add(OLED_WATCH_PANEL_CLASS);
    }
    marked.clear();
    for (const panel of next) marked.add(panel);
    syncBackdrops(hasVisiblePanel);
    syncPlayerMasks(hasVisiblePanel);
    syncOverflowFades(hasVisiblePanel);
  }

  function schedule() {
    if (!enabled ||
        (!isWatchPage(doc) && !hasTrackedWatchNodes()) ||
        frame !== null) {
      return;
    }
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
    if (record.type === 'attributes' &&
        overflowFades.has(target) &&
        hasAppliedOverflowFade(target, view)) {
      return false;
    }
    if (target.closest && target.closest('ytlr-animated-overlay')) return true;
    if (marked.size &&
        (target.localName === 'ytlr-player-container' ||
          target.localName === 'ytlr-player' ||
          target.localName === 'ytlr-squeezeback-player-overlay' ||
          (target.closest && target.closest('ytlr-player, ytlr-squeezeback-player-overlay')))) {
      return true;
    }
    if (record.type !== 'childList') return false;
    for (const nodes of [record.addedNodes, record.removedNodes]) {
      for (const node of nodes) {
        if (node.nodeType === 1 &&
            (node.localName === 'ytlr-animated-overlay' ||
              (marked.size &&
                (node.localName === 'ytlr-player-container' ||
                  node.localName === 'ytlr-player' ||
                  node.localName === 'ytlr-squeezeback-player-overlay')) ||
              (node.querySelector && node.querySelector(marked.size
                ? 'ytlr-animated-overlay, ytlr-player-container, ytlr-player, ytlr-squeezeback-player-overlay'
                : 'ytlr-animated-overlay')))) return true;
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
        doc.removeEventListener('transitionstart', schedule, true);
        doc.removeEventListener('transitionend', schedule, true);
        doc.removeEventListener('animationstart', schedule, true);
        doc.removeEventListener('animationend', schedule, true);
      }
      clear();
      return;
    }
    if (!view || !doc.documentElement) return;
    if (typeof view.MutationObserver === 'function') {
      observer = new view.MutationObserver((records) => {
        if ((!isWatchPage(doc) && !hasTrackedWatchNodes()) ||
            !records.some(relevantMutation)) return;
        schedule();
      });
      observer.observe(doc.documentElement, {
        subtree: true, childList: true, attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'aria-hidden']
      });
    }
    view.addEventListener('resize', schedule);
    doc.addEventListener('transitionstart', schedule, true);
    doc.addEventListener('transitionend', schedule, true);
    doc.addEventListener('animationstart', schedule, true);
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
