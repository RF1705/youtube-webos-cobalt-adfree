export const ON_SCREEN_CLOCK_MODE_KEY = 'onScreenClockMode';
export const ON_SCREEN_CLOCK_LAST_ACTIVE_MODE_KEY =
  'onScreenClockLastActiveMode';
export const ON_SCREEN_CLOCK_POSITION_KEY = 'onScreenClockPosition';
export const ON_SCREEN_CLOCK_FORMAT_KEY = 'onScreenClockFormat';
export const ON_SCREEN_CLOCK_STYLE_KEY = 'onScreenClockStyle';
export const ON_SCREEN_CLOCK_ID = 'ytaf-on-screen-clock';
export const ON_SCREEN_CLOCK_CLASS = 'ytaf-on-screen-clock';
export const ON_SCREEN_CLOCK_MODES = ['off', 'always', 'menus', 'watch'];
export const ON_SCREEN_CLOCK_ACTIVE_MODES = ['always', 'menus', 'watch'];
export const ON_SCREEN_CLOCK_POSITIONS = [
  'top-right',
  'top-left',
  'bottom-left',
  'bottom-right'
];
export const ON_SCREEN_CLOCK_FORMATS = ['24h', '12h'];
export const ON_SCREEN_CLOCK_STYLES = ['framed', 'plain'];

const CLOCK_CONFIG_KEYS = [
  ON_SCREEN_CLOCK_MODE_KEY,
  ON_SCREEN_CLOCK_POSITION_KEY,
  ON_SCREEN_CLOCK_FORMAT_KEY,
  ON_SCREEN_CLOCK_STYLE_KEY
];

const PIXEL_SHIFT_OFFSETS = [
  [0, 0],
  [2, 0],
  [4, 1],
  [3, 3],
  [1, 4],
  [-1, 4],
  [-3, 3],
  [-4, 1],
  [-4, -1],
  [-3, -3],
  [-1, -4],
  [1, -4],
  [3, -3],
  [4, -1],
  [2, -2],
  [-2, 2]
];

function padTwo(value) {
  return value < 10 ? `0${value}` : String(value);
}

export function normalizeOnScreenClockMode(value) {
  return ON_SCREEN_CLOCK_MODES.includes(value) ? value : 'off';
}

export function normalizeOnScreenClockActiveMode(value) {
  return ON_SCREEN_CLOCK_ACTIVE_MODES.includes(value) ? value : 'always';
}

export function normalizeOnScreenClockPosition(value) {
  return ON_SCREEN_CLOCK_POSITIONS.includes(value) ? value : 'top-right';
}

export function normalizeOnScreenClockFormat(value) {
  return ON_SCREEN_CLOCK_FORMATS.includes(value) ? value : '24h';
}

export function normalizeOnScreenClockStyle(value) {
  return ON_SCREEN_CLOCK_STYLES.includes(value) ? value : 'framed';
}

export function formatClockTime(date, format = '24h') {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return '';
  }

  const normalizedFormat = normalizeOnScreenClockFormat(format);
  const hours = date.getHours();
  const minutes = date.getMinutes();
  const mm = padTwo(minutes);

  if (normalizedFormat === '12h') {
    const period = hours >= 12 ? 'PM' : 'AM';
    const hour12 = hours % 12 || 12;
    return `${hour12}:${mm} ${period}`;
  }

  return `${padTwo(hours)}:${mm}`;
}

export function getClockPixelShift(dateOrEpochMinute) {
  const epochMinute =
    dateOrEpochMinute instanceof Date
      ? Math.floor(dateOrEpochMinute.getTime() / 60000)
      : Math.floor(Number(dateOrEpochMinute) || 0);
  const len = PIXEL_SHIFT_OFFSETS.length;
  const index = ((epochMinute % len) + len) % len;
  const offset = PIXEL_SHIFT_OFFSETS[index];
  return { x: offset[0], y: offset[1] };
}

export function getDelayUntilNextMinute(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return 60000;
  }

  const raw = (60 - date.getSeconds()) * 1000 - date.getMilliseconds() + 50;
  return Math.max(250, raw);
}

export function isPlaybackPage(doc) {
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

export function shouldShowClock(mode, doc) {
  const normalizedMode = normalizeOnScreenClockMode(mode);
  if (normalizedMode === 'off') {
    return false;
  }
  if (normalizedMode === 'always') {
    return true;
  }
  if (normalizedMode === 'menus') {
    return !isPlaybackPage(doc);
  }
  return isPlaybackPage(doc);
}

export function installOnScreenClock(options) {
  const opts = options || {};
  const readConfig = opts.readConfig;
  const targetDoc =
    opts.doc || (typeof document !== 'undefined' ? document : null);
  const targetWin =
    opts.win || (typeof window !== 'undefined' ? window : null);

  if (typeof readConfig !== 'function' || !targetDoc) {
    return null;
  }

  const getNow = typeof opts.now === 'function' ? opts.now : () => new Date();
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

  let overlayEl = null;
  let timerId = null;
  let observer = null;
  let observingBody = null;
  let disposed = false;

  const clearTimer = () => {
    if (timerId !== null) {
      cancelTimeout(timerId);
      timerId = null;
    }
  };

  const disconnectObserver = () => {
    if (observer) {
      observer.disconnect();
      observer = null;
      observingBody = null;
    }
  };

  const removeOverlay = () => {
    if (overlayEl && overlayEl.parentNode) {
      overlayEl.parentNode.removeChild(overlayEl);
    }
    overlayEl = null;
  };

  const ensureOverlay = () => {
    if (overlayEl) {
      return overlayEl;
    }
    if (typeof targetDoc.getElementById === 'function') {
      const existing = targetDoc.getElementById(ON_SCREEN_CLOCK_ID);
      if (existing) {
        overlayEl = existing;
        return overlayEl;
      }
    }
    const element = targetDoc.createElement('div');
    element.id = ON_SCREEN_CLOCK_ID;
    element.classList.add(ON_SCREEN_CLOCK_CLASS);
    element.setAttribute('aria-hidden', 'true');
    const mountTarget = targetDoc.body || targetDoc.documentElement;
    if (mountTarget && typeof mountTarget.appendChild === 'function') {
      mountTarget.appendChild(element);
    }
    overlayEl = element;
    return overlayEl;
  };

  const updatePositionClass = (element, position) => {
    for (let i = 0; i < ON_SCREEN_CLOCK_POSITIONS.length; i += 1) {
      const candidate = ON_SCREEN_CLOCK_POSITIONS[i];
      const className = `${ON_SCREEN_CLOCK_CLASS}--${candidate}`;
      if (candidate === position) {
        element.classList.add(className);
      } else {
        element.classList.remove(className);
      }
    }
  };

  const updateStyleClass = (element, style) => {
    for (let i = 0; i < ON_SCREEN_CLOCK_STYLES.length; i += 1) {
      const candidate = ON_SCREEN_CLOCK_STYLES[i];
      const className = `${ON_SCREEN_CLOCK_CLASS}--${candidate}`;
      if (candidate === style) {
        element.classList.add(className);
      } else {
        element.classList.remove(className);
      }
    }
  };

  const syncObserver = (mode) => {
    const needsObserver = mode === 'menus' || mode === 'watch';
    const body = targetDoc.body;
    if (!needsObserver || !body || !ObserverCtor) {
      disconnectObserver();
      return;
    }
    if (observer && observingBody === body) {
      return;
    }
    disconnectObserver();
    observer = new ObserverCtor(() => {
      if (!disposed) {
        sync();
      }
    });
    observer.observe(body, {
      attributes: true,
      attributeFilter: ['class']
    });
    observingBody = body;
  };

  const sync = () => {
    if (disposed) {
      return false;
    }

    const mode = normalizeOnScreenClockMode(
      readConfig(ON_SCREEN_CLOCK_MODE_KEY)
    );
    const position = normalizeOnScreenClockPosition(
      readConfig(ON_SCREEN_CLOCK_POSITION_KEY)
    );
    const format = normalizeOnScreenClockFormat(
      readConfig(ON_SCREEN_CLOCK_FORMAT_KEY)
    );
    const style = normalizeOnScreenClockStyle(
      readConfig(ON_SCREEN_CLOCK_STYLE_KEY)
    );

    if (mode === 'off') {
      clearTimer();
      disconnectObserver();
      removeOverlay();
      return false;
    }

    syncObserver(mode);

    if (!shouldShowClock(mode, targetDoc)) {
      clearTimer();
      removeOverlay();
      return false;
    }

    const element = ensureOverlay();
    updatePositionClass(element, position);
    updateStyleClass(element, style);

    const currentDate = getNow();
    element.textContent = formatClockTime(currentDate, format);
    const shift = getClockPixelShift(currentDate);
    element.style.transform = `translate3d(${shift.x}px, ${shift.y}px, 0)`;

    clearTimer();
    timerId = scheduleTimeout(() => {
      timerId = null;
      if (!disposed) {
        sync();
      }
    }, getDelayUntilNextMinute(currentDate));

    return true;
  };

  const onConfigChanged = (event) => {
    if (
      event &&
      event.detail &&
      CLOCK_CONFIG_KEYS.includes(event.detail.key)
    ) {
      sync();
    }
  };

  sync();

  if (typeof targetDoc.addEventListener === 'function') {
    targetDoc.addEventListener('ytaf-config-changed', onConfigChanged, true);
  }

  return {
    sync,
    dispose() {
      disposed = true;
      if (typeof targetDoc.removeEventListener === 'function') {
        targetDoc.removeEventListener(
          'ytaf-config-changed',
          onConfigChanged,
          true
        );
      }
      clearTimer();
      disconnectObserver();
      removeOverlay();
    }
  };
}
