import { normalizeBlueBindings } from './blue-bindings.mjs';

export const BUTTON_MAPPINGS_KEY = 'buttonMappings';
export const COLOR_KEYS = ['red', 'yellow', 'blue'];
export const COLOR_GESTURES = ['short', 'double', 'long'];
export const DIGIT_KEYS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];

export const NATIVE_ONLY_ACTION_IDS = ['visualizer', 'screen_off'];
export const WEBAPP_ACTION_IDS = [
  'play_pause',
  'refresh_page',
  'seek_backward_10',
  'seek_forward_10',
  'speed_down',
  'speed_up',
  'toggle_subtitles',
  'toggle_oled_theme',
  'sponsorblock_skip',
  'toggle_clock',
  'toggle_queue'
];

export const COLOR_ACTION_IDS = [
  'unassigned',
  ...NATIVE_ONLY_ACTION_IDS,
  ...WEBAPP_ACTION_IDS
];
export const DIGIT_ACTION_IDS = ['unassigned', ...WEBAPP_ACTION_IDS];

export const DEFAULT_BUTTON_MAPPINGS = {
  red: { short: 'unassigned', double: 'unassigned', long: 'unassigned' },
  yellow: { short: 'unassigned', double: 'unassigned', long: 'unassigned' },
  blue: { short: 'visualizer', double: 'screen_off', long: 'unassigned' },
  '0': 'toggle_subtitles',
  '1': 'speed_down',
  '2': 'unassigned',
  '3': 'speed_up',
  '4': 'unassigned',
  '5': 'unassigned',
  '6': 'unassigned',
  '7': 'unassigned',
  '8': 'unassigned',
  '9': 'unassigned'
};

const GESTURE_INDEX_TO_NAME = {
  1: 'short',
  2: 'double',
  3: 'long'
};

const GESTURE_NAME_TO_INDEX = {
  short: 1,
  double: 2,
  long: 3
};

const COLOR_KEY_CODES = {
  403: 'red',
  405: 'yellow',
  406: 'blue'
};

export function createDefaultButtonMappings() {
  return {
    red: { ...DEFAULT_BUTTON_MAPPINGS.red },
    yellow: { ...DEFAULT_BUTTON_MAPPINGS.yellow },
    blue: { ...DEFAULT_BUTTON_MAPPINGS.blue },
    '0': DEFAULT_BUTTON_MAPPINGS['0'],
    '1': DEFAULT_BUTTON_MAPPINGS['1'],
    '2': DEFAULT_BUTTON_MAPPINGS['2'],
    '3': DEFAULT_BUTTON_MAPPINGS['3'],
    '4': DEFAULT_BUTTON_MAPPINGS['4'],
    '5': DEFAULT_BUTTON_MAPPINGS['5'],
    '6': DEFAULT_BUTTON_MAPPINGS['6'],
    '7': DEFAULT_BUTTON_MAPPINGS['7'],
    '8': DEFAULT_BUTTON_MAPPINGS['8'],
    '9': DEFAULT_BUTTON_MAPPINGS['9']
  };
}

export function normalizeButtonMappings(value) {
  const result = createDefaultButtonMappings();
  if (!value || typeof value !== 'object') {
    return result;
  }

  for (const color of COLOR_KEYS) {
    const rawColor = value[color];
    if (rawColor && typeof rawColor === 'object') {
      for (const gesture of COLOR_GESTURES) {
        const candidate = rawColor[gesture];
        result[color][gesture] = COLOR_ACTION_IDS.includes(candidate)
          ? candidate
          : DEFAULT_BUTTON_MAPPINGS[color][gesture];
      }
    }
  }

  for (const digit of DIGIT_KEYS) {
    const candidate = value[digit];
    result[digit] = DIGIT_ACTION_IDS.includes(candidate)
      ? candidate
      : DEFAULT_BUTTON_MAPPINGS[digit];
  }

  return result;
}

export function migrateButtonMappings(storedMappings, legacyBlue) {
  if (storedMappings && typeof storedMappings === 'object') {
    return normalizeButtonMappings(storedMappings);
  }

  const migrated = createDefaultButtonMappings();
  if (
    legacyBlue &&
    typeof legacyBlue === 'object' &&
    (legacyBlue.visualizer !== undefined || legacyBlue.screenOff !== undefined)
  ) {
    const { visualizer, screenOff } = normalizeBlueBindings(legacyBlue);
    migrated.blue = {
      short: 'unassigned',
      double: 'unassigned',
      long: 'unassigned'
    };
    const visualizerGesture = GESTURE_INDEX_TO_NAME[visualizer];
    const screenOffGesture = GESTURE_INDEX_TO_NAME[screenOff];
    if (visualizerGesture) {
      migrated.blue[visualizerGesture] = 'visualizer';
    }
    if (screenOffGesture) {
      migrated.blue[screenOffGesture] = 'screen_off';
    }
  }

  return migrated;
}

export function actionToNativeColorMode(action) {
  if (action === 'visualizer') return 1;
  if (action === 'screen_off') return 2;
  if (WEBAPP_ACTION_IDS.includes(action)) return 3;
  return 0;
}

// 18-bit encoding matching starboard::shared::webos::YtafColorBindings():
// 3 colors (red=0, yellow=1, blue=2) x 3 gestures (short=0, double=1, long=2) x 2 bits.
export function encodeColorBindings(mappings) {
  const normalized = normalizeButtonMappings(mappings);
  let encoded = 0;
  for (let colorIndex = 0; colorIndex < COLOR_KEYS.length; colorIndex += 1) {
    const color = COLOR_KEYS[colorIndex];
    for (
      let gestureIndex = 0;
      gestureIndex < COLOR_GESTURES.length;
      gestureIndex += 1
    ) {
      const gesture = COLOR_GESTURES[gestureIndex];
      const mode = actionToNativeColorMode(normalized[color][gesture]);
      const shift = (colorIndex * 3 + gestureIndex) * 2;
      encoded |= mode << shift;
    }
  }
  return encoded;
}

function encodeLegacyBlueBindings(mappings) {
  const normalized = normalizeButtonMappings(mappings);
  let visualizer = 0;
  let screenOff = 0;
  for (const gesture of COLOR_GESTURES) {
    const action = normalized.blue[gesture];
    if (action === 'visualizer' && visualizer === 0) {
      visualizer = GESTURE_NAME_TO_INDEX[gesture];
    } else if (action === 'screen_off' && screenOff === 0) {
      screenOff = GESTURE_NAME_TO_INDEX[gesture];
    }
  }
  return visualizer + 4 * screenOff;
}

export function applyColorBindings(win, mappings) {
  const settings = win && win.h5vcc && win.h5vcc.settings;
  if (!settings || typeof settings.set !== 'function') {
    return { nativeColor: false, nativeBlue: false };
  }

  try {
    if (settings.set('Ytaf.ColorBindings', encodeColorBindings(mappings))) {
      return { nativeColor: true, nativeBlue: true };
    }
  } catch {
    // Fall back to legacy Ytaf.BlueBindings below.
  }

  try {
    if (settings.set('Ytaf.BlueBindings', encodeLegacyBlueBindings(mappings))) {
      return { nativeColor: false, nativeBlue: true };
    }
  } catch {
    // Runtime does not support configurable bindings.
  }

  return { nativeColor: false, nativeBlue: false };
}

export function parseNativeColorGestureEvent(evt) {
  if (!evt || !evt.ctrlKey || !evt.altKey) {
    return null;
  }
  const keyCode = evt.keyCode || evt.which || evt.charCode || 0;
  const color = COLOR_KEY_CODES[keyCode];
  if (!color) {
    return null;
  }
  if (!evt.shiftKey && !evt.metaKey) {
    return { color, gesture: 'short' };
  }
  if (evt.shiftKey && !evt.metaKey) {
    return { color, gesture: 'double' };
  }
  if (!evt.shiftKey && evt.metaKey) {
    return { color, gesture: 'long' };
  }
  return null;
}

export function parseRawColorKeyEvent(evt) {
  if (!evt || evt.ctrlKey || evt.altKey || evt.metaKey || evt.shiftKey) {
    return null;
  }
  const keyCode = evt.keyCode || evt.which || evt.charCode || 0;
  return COLOR_KEY_CODES[keyCode] || null;
}

export function parseDigitKeyEvent(evt) {
  if (!evt || evt.ctrlKey || evt.altKey || evt.metaKey) {
    return null;
  }
  if (typeof evt.key === 'string' && /^[0-9]$/.test(evt.key)) {
    return evt.key;
  }
  if (typeof evt.code === 'string') {
    const match = /^(?:Digit|Numpad)([0-9])$/.exec(evt.code);
    if (match) {
      return match[1];
    }
  }
  const keyCode = evt.keyCode || evt.which || evt.charCode || 0;
  if (keyCode >= 48 && keyCode <= 57) {
    return String(keyCode - 48);
  }
  return null;
}

const EDITABLE_SELECTOR =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="spinbutton"], [role="searchbox"]';
const SEARCH_KEYBOARD_SELECTOR =
  'ytlr-keyboard, ytlr-search-keyboard, ytlr-multi-mode-keyboard, ytlr-search-box, ytlr-search-container, ytlr-search-text-box, [role="search"]';
const MODAL_OR_KEYBOARD_SELECTOR =
  '[role="dialog"], [aria-modal="true"], ytlr-keyboard, ytlr-search-keyboard, ytlr-multi-mode-keyboard';

function matchesClosest(element, selector) {
  if (!element || typeof element.closest !== 'function') {
    return false;
  }
  return Boolean(element.closest(selector));
}

export function isDigitShortcutSuppressed(evt, doc, win) {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
  const targetWin = win || (typeof window !== 'undefined' ? window : null);

  if (
    matchesClosest(evt && evt.target, EDITABLE_SELECTOR) ||
    matchesClosest(targetDoc && targetDoc.activeElement, EDITABLE_SELECTOR)
  ) {
    return true;
  }

  if (
    matchesClosest(evt && evt.target, SEARCH_KEYBOARD_SELECTOR) ||
    matchesClosest(
      targetDoc && targetDoc.activeElement,
      SEARCH_KEYBOARD_SELECTOR
    )
  ) {
    return true;
  }

  if (
    targetDoc &&
    targetDoc.body &&
    targetDoc.body.classList &&
    typeof targetDoc.body.classList.contains === 'function' &&
    targetDoc.body.classList.contains('WEB_PAGE_TYPE_SEARCH')
  ) {
    return true;
  }

  const hash =
    targetWin && targetWin.location && typeof targetWin.location.hash === 'string'
      ? targetWin.location.hash
      : '';
  if (/^#\/?search(?:\b|[/?#]|$)/i.test(hash)) {
    return true;
  }

  if (targetDoc && typeof targetDoc.querySelectorAll === 'function') {
    const overlays = targetDoc.querySelectorAll(MODAL_OR_KEYBOARD_SELECTOR);
    const getStyle =
      targetWin && typeof targetWin.getComputedStyle === 'function'
        ? targetWin.getComputedStyle.bind(targetWin)
        : null;
    for (let i = 0; i < overlays.length; i += 1) {
      const node = overlays[i];
      if (!node) continue;
      if (
        typeof node.getAttribute === 'function' &&
        node.getAttribute('aria-hidden') === 'true'
      ) {
        continue;
      }
      const style = getStyle ? getStyle(node) : null;
      if (
        style &&
        (style.display === 'none' || style.visibility === 'hidden')
      ) {
        continue;
      }
      const rects =
        typeof node.getClientRects === 'function' ? node.getClientRects() : null;
      if (!rects || rects.length > 0) {
        return true;
      }
    }
  }

  return false;
}

export function getSelectableColorActions(color, nativeSupport) {
  if (nativeSupport && nativeSupport.nativeColor) {
    return COLOR_ACTION_IDS;
  }
  if (color === 'blue') {
    return ['unassigned', ...NATIVE_ONLY_ACTION_IDS];
  }
  return ['unassigned', ...WEBAPP_ACTION_IDS];
}

export const SOFT_REFRESH_PREVIEW_TEARDOWN_DELAY_MS = 80;

const pendingSoftRefreshWindows = new WeakSet();

function createSoftReloadCommandPayload() {
  return {
    clickTrackingParams: '',
    signalServiceEndpoint: {
      signal: 'CLIENT_SIGNAL',
      actions: [
        {
          clickTrackingParams: '',
          signalAction: {
            signal: 'SOFT_RELOAD_PAGE'
          },
          commandMetadata: {
            webCommandMetadata: {
              clientAction: true
            }
          }
        }
      ]
    }
  };
}

function hasVisibleBox(node) {
  if (!node || typeof node.getBoundingClientRect !== 'function') {
    return true;
  }
  try {
    const rect = node.getBoundingClientRect();
    return !rect || (rect.width > 0 && rect.height > 0);
  } catch {
    return true;
  }
}

function collectVideos(doc) {
  if (!doc) return [];
  if (typeof doc.querySelectorAll === 'function') {
    const list = doc.querySelectorAll('video');
    if (list && typeof list.length === 'number') {
      const result = [];
      for (let i = 0; i < list.length; i += 1) {
        const node = typeof list.item === 'function' ? list.item(i) : list[i];
        if (node) result.push(node);
      }
      return result;
    }
  }
  if (typeof doc.querySelector === 'function') {
    const single = doc.querySelector('video');
    return single ? [single] : [];
  }
  return [];
}

function collectDomPlayers(doc) {
  if (!doc) return [];
  const candidates = [];
  const add = (node) => {
    if (node && !candidates.includes(node)) {
      candidates.push(node);
    }
  };
  if (typeof doc.getElementById === 'function') {
    add(doc.getElementById('ytlr-player__player-container-player'));
    add(doc.getElementById('movie_player'));
  }
  if (typeof doc.querySelector === 'function') {
    add(doc.querySelector('.html5-video-player'));
  }
  return candidates;
}

function isPlayerActiveForPreview(player) {
  if (!player || typeof player.getPlayerState !== 'function') {
    return false;
  }
  try {
    const state = player.getPlayerState();
    // 1 = PLAYING, 3 = BUFFERING, 2 = PAUSED (only while player occupies a visible box).
    if (state === 1 || state === 3) {
      return true;
    }
    if (state === 2 && hasVisibleBox(player)) {
      return true;
    }
  } catch {
    // Ignore transient player state read errors.
  }
  return false;
}

function isVideoActiveForPreview(video) {
  if (!video || video.ended || video.error) {
    return false;
  }
  if (!video.paused) {
    return true;
  }
  return Number(video.readyState) > 0 && hasVisibleBox(video);
}

function stopPlayerObject(player) {
  if (!player || typeof player !== 'object') {
    return false;
  }
  let stopped = false;
  if (typeof player.stopVideo === 'function') {
    try {
      player.stopVideo();
      stopped = true;
    } catch {
      // Try cancelPlayback fallback below.
    }
  }
  if (typeof player.cancelPlayback === 'function') {
    try {
      player.cancelPlayback();
      stopped = true;
    } catch {
      // Ignore teardown errors on already-stopped players.
    }
  }
  return stopped;
}

export function stopInlinePreviewPlayback(doc, win) {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
  const targetWin = win || (typeof window !== 'undefined' ? window : null);

  const videos = collectVideos(targetDoc);
  const domPlayers = collectDomPlayers(targetDoc);

  const hasActiveVideo = videos.some(isVideoActiveForPreview);
  const hasActivePlayer = domPlayers.some(isPlayerActiveForPreview);
  if (!hasActiveVideo && !hasActivePlayer) {
    return false;
  }

  // Blur the focused tile first so YouTube's inline-preview controller sees focus leave.
  const activeElement = targetDoc && targetDoc.activeElement;
  if (
    activeElement &&
    activeElement !== targetDoc.body &&
    activeElement !== targetDoc.documentElement &&
    typeof activeElement.blur === 'function'
  ) {
    try {
      activeElement.blur();
    } catch {
      // Ignore blur errors on detached nodes.
    }
  }

  let stoppedViaPlayer = false;
  for (let i = 0; i < domPlayers.length; i += 1) {
    if (stopPlayerObject(domPlayers[i])) {
      stoppedViaPlayer = true;
    }
  }

  if (!stoppedViaPlayer) {
    const yttv = targetWin && targetWin._yttv;
    if (yttv && typeof yttv === 'object') {
      const keys = Object.keys(yttv);
      for (let i = 0; i < keys.length; i += 1) {
        const entry = yttv[keys[i]];
        if (stopPlayerObject(entry) || stopPlayerObject(entry && entry.instance)) {
          break;
        }
      }
    }
  }

  // Gently pause any still-running preview <video> without mutating video.src
  // (YouTube/Cobalt reuses the MSE <video> element across previews and Watch).
  for (let i = 0; i < videos.length; i += 1) {
    const video = videos[i];
    if (video && !video.paused && typeof video.pause === 'function') {
      try {
        video.pause();
      } catch {
        // Ignore media pause failures.
      }
    }
  }

  return true;
}

function dispatchSoftReloadCommand(targetDoc, targetWin) {
  const appRoot =
    targetDoc && typeof targetDoc.querySelector === 'function'
      ? targetDoc.querySelector('ytlr-app')
      : null;

  if (appRoot && typeof appRoot.dispatchEvent === 'function') {
    const CustomEventCtor =
      targetWin && typeof targetWin.CustomEvent === 'function'
        ? targetWin.CustomEvent
        : typeof CustomEvent === 'function'
          ? CustomEvent
          : null;
    if (CustomEventCtor) {
      try {
        appRoot.dispatchEvent(
          new CustomEventCtor('innertube-command', {
            bubbles: true,
            cancelable: false,
            composed: true,
            detail: createSoftReloadCommandPayload()
          })
        );
        return true;
      } catch {
        // Fall through to hard reload fallback below without also calling resolveCommand.
      }
    }
  } else {
    const yttv = targetWin && targetWin._yttv;
    if (yttv && typeof yttv === 'object') {
      const keys = Object.keys(yttv);
      for (let i = 0; i < keys.length; i += 1) {
        const entry = yttv[keys[i]];
        const instance = entry && entry.instance;
        if (instance && typeof instance.resolveCommand === 'function') {
          try {
            const result = instance.resolveCommand({
              signalAction: { signal: 'SOFT_RELOAD_PAGE' }
            });
            if (result !== false) {
              return true;
            }
          } catch {
            // Fall through to hard reload fallback below.
          }
          break;
        }
      }
    }
  }

  const loc = targetWin && targetWin.location;
  if (loc && typeof loc.reload === 'function') {
    loc.reload();
    return true;
  }
  if (loc && typeof loc.replace === 'function' && typeof loc.href === 'string') {
    loc.replace(loc.href);
    return true;
  }
  return false;
}

export function triggerSoftRefreshPage(doc, win, options = {}) {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
  const targetWin = win || (typeof window !== 'undefined' ? window : null);

  if (targetWin && typeof targetWin === 'object' && pendingSoftRefreshWindows.has(targetWin)) {
    return true;
  }

  const stoppedPreview = stopInlinePreviewPlayback(targetDoc, targetWin);
  if (!stoppedPreview) {
    return dispatchSoftReloadCommand(targetDoc, targetWin);
  }

  const delayMs =
    typeof options.teardownDelayMs === 'number'
      ? options.teardownDelayMs
      : SOFT_REFRESH_PREVIEW_TEARDOWN_DELAY_MS;
  const schedule =
    targetWin && typeof targetWin.setTimeout === 'function'
      ? targetWin.setTimeout.bind(targetWin)
      : typeof setTimeout === 'function'
        ? setTimeout
        : null;

  if (schedule && delayMs > 0) {
    if (targetWin && typeof targetWin === 'object') {
      pendingSoftRefreshWindows.add(targetWin);
    }
    try {
      schedule(() => {
        if (targetWin && typeof targetWin === 'object') {
          pendingSoftRefreshWindows.delete(targetWin);
        }
        if (
          typeof options.shouldContinue === 'function' &&
          !options.shouldContinue()
        ) {
          return;
        }
        dispatchSoftReloadCommand(targetDoc, targetWin);
      }, delayMs);
      return true;
    } catch {
      if (targetWin && typeof targetWin === 'object') {
        pendingSoftRefreshWindows.delete(targetWin);
      }
    }
  }

  return dispatchSoftReloadCommand(targetDoc, targetWin);
}
