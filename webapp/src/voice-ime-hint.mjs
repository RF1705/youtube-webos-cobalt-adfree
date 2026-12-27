// Top-right hint notification shown only when native LG IME voice fallback
// opens after direct microphone capture is blocked on webOS (Issue #214).

import { DEEP_LINK_EVENT } from './deep-link-hook.mjs';

export const VOICE_IME_HINT_POLL_MS = 350;
export const VOICE_IME_HINT_DURATION_MS = 6000;
export const VOICE_IME_HINT_FADE_MS = 300;
export const VOICE_IME_HINT_REVEAL_MS = 50;

const MAX_DEVICE_INFO_BYTES = 65536;
const CONTAINER_CLASS = 'ytaf-voice-ime-hint-container';
const PILL_CLASS = 'ytaf-voice-ime-hint';
const HIDDEN_CLASS = 'ytaf-voice-ime-hint-hidden';

export function parseVoiceImeSeq(raw) {
  if (typeof raw !== 'string') return 0;
  if (raw.length === 0 || raw.length > MAX_DEVICE_INFO_BYTES) return 0;
  // Fast path: skip JSON.parse completely while direct mic works or no
  // fallback has ever opened in this process.
  if (raw.indexOf('"voiceImeSeq"') === -1) return 0;
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      return 0;
    }
    const seq = Number(parsed.voiceImeSeq);
    return Number.isSafeInteger(seq) && seq > 0 ? seq : 0;
  } catch (_) {
    return 0;
  }
}

function readRawDeviceInfo(win) {
  try {
    const raw = win && win.h5vcc && win.h5vcc.system && win.h5vcc.system.ytafDeviceInformation;
    return typeof raw === 'string' ? raw : null;
  } catch (_) {
    return null;
  }
}

export function createVoiceImeHintPresenter(
  doc,
  win,
  {
    durationMs = VOICE_IME_HINT_DURATION_MS,
    fadeMs = VOICE_IME_HINT_FADE_MS,
    revealMs = VOICE_IME_HINT_REVEAL_MS
  } = {}
) {
  let activePill = null;
  let revealTimer = null;
  let hideTimer = null;
  let removeTimer = null;
  let listenersAttached = false;

  const setTimer = (fn, ms) =>
    win && typeof win.setTimeout === 'function' ? win.setTimeout(fn, ms) : null;
  const clearTimer = (id) => {
    if (id !== null && win && typeof win.clearTimeout === 'function') {
      win.clearTimeout(id);
    }
  };

  function clearAllTimers() {
    clearTimer(revealTimer);
    clearTimer(hideTimer);
    clearTimer(removeTimer);
    revealTimer = null;
    hideTimer = null;
    removeTimer = null;
  }

  function onEarlyDismiss() {
    dismiss();
  }

  function attachEarlyDismissListeners() {
    if (listenersAttached) return;
    listenersAttached = true;
    if (doc && typeof doc.addEventListener === 'function') {
      doc.addEventListener(DEEP_LINK_EVENT, onEarlyDismiss);
    }
    if (win && typeof win.addEventListener === 'function') {
      win.addEventListener('hashchange', onEarlyDismiss);
      win.addEventListener('popstate', onEarlyDismiss);
    }
  }

  function detachEarlyDismissListeners() {
    if (!listenersAttached) return;
    listenersAttached = false;
    if (doc && typeof doc.removeEventListener === 'function') {
      doc.removeEventListener(DEEP_LINK_EVENT, onEarlyDismiss);
    }
    if (win && typeof win.removeEventListener === 'function') {
      win.removeEventListener('hashchange', onEarlyDismiss);
      win.removeEventListener('popstate', onEarlyDismiss);
    }
  }

  function ensureContainer() {
    if (!doc || !doc.body || typeof doc.createElement !== 'function') {
      return null;
    }
    let container =
      typeof doc.querySelector === 'function'
        ? doc.querySelector('.' + CONTAINER_CLASS)
        : null;
    if (!container) {
      container = doc.createElement('div');
      container.classList.add(CONTAINER_CLASS);
      doc.body.appendChild(container);
    }
    return container;
  }

  function removePillNow(pill) {
    if (pill && pill.parentNode && typeof pill.parentNode.removeChild === 'function') {
      pill.parentNode.removeChild(pill);
    }
    if (activePill === pill) {
      activePill = null;
    }
  }

  function dismiss() {
    clearAllTimers();
    detachEarlyDismissListeners();
    const pill = activePill;
    if (!pill) return false;
    pill.classList.add(HIDDEN_CLASS);
    removeTimer = setTimer(() => {
      removeTimer = null;
      removePillNow(pill);
    }, fadeMs);
    if (removeTimer === null) {
      removePillNow(pill);
    }
    return true;
  }

  function show(message) {
    const clean = typeof message === 'string' ? message.trim() : '';
    if (!clean) return false;
    const container = ensureContainer();
    if (!container) return false;

    clearAllTimers();
    if (activePill) {
      removePillNow(activePill);
    }

    const pill = doc.createElement('div');
    pill.classList.add(PILL_CLASS);
    pill.classList.add(HIDDEN_CLASS);
    if (typeof pill.setAttribute === 'function') {
      pill.setAttribute('role', 'status');
      pill.setAttribute('aria-live', 'polite');
    }
    pill.textContent = clean;
    container.appendChild(pill);
    activePill = pill;

    attachEarlyDismissListeners();

    revealTimer = setTimer(() => {
      revealTimer = null;
      if (activePill === pill) {
        pill.classList.remove(HIDDEN_CLASS);
      }
    }, revealMs);
    if (revealTimer === null) {
      pill.classList.remove(HIDDEN_CLASS);
    }

    hideTimer = setTimer(() => {
      hideTimer = null;
      dismiss();
    }, durationMs);
    return true;
  }

  function destroy() {
    clearAllTimers();
    detachEarlyDismissListeners();
    if (activePill) {
      removePillNow(activePill);
    }
  }

  return {
    show,
    dismiss,
    destroy,
    isVisible: () => activePill !== null
  };
}

export function installVoiceImeHint(
  win,
  doc,
  {
    getMessage,
    pollIntervalMs = VOICE_IME_HINT_POLL_MS,
    durationMs = VOICE_IME_HINT_DURATION_MS,
    fadeMs = VOICE_IME_HINT_FADE_MS,
    revealMs = VOICE_IME_HINT_REVEAL_MS
  } = {}
) {
  if (!win || !doc || typeof getMessage !== 'function') return null;
  const initialRaw = readRawDeviceInfo(win);
  // Exit cleanly on runtimes without native device info exposure.
  if (initialRaw === null) return null;

  const presenter = createVoiceImeHintPresenter(doc, win, {
    durationMs,
    fadeMs,
    revealMs
  });

  let lastRaw = initialRaw;
  let lastSeenSeq = parseVoiceImeSeq(initialRaw);

  function checkOnce() {
    const raw = readRawDeviceInfo(win);
    if (!raw || raw === lastRaw) return false;
    lastRaw = raw;
    const seq = parseVoiceImeSeq(raw);
    if (seq <= lastSeenSeq) return false;
    lastSeenSeq = seq;
    try {
      return presenter.show(getMessage());
    } catch (_) {
      return false;
    }
  }

  const intervalId =
    typeof win.setInterval === 'function'
      ? win.setInterval(checkOnce, pollIntervalMs)
      : null;

  return {
    checkOnce,
    dismiss: presenter.dismiss,
    isVisible: presenter.isVisible,
    stop() {
      if (intervalId !== null && typeof win.clearInterval === 'function') {
        win.clearInterval(intervalId);
      }
      presenter.destroy();
    }
  };
}
