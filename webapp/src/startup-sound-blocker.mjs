export const MUTE_STARTUP_SOUND_CONFIG_KEY = 'muteStartupSound';
export const STORAGE_CONFIG_KEY = 'ytaf-configuration-cobalt-adfree-v2';

const nativeJsonParse = JSON.parse;
const SILENT_WAV_CONTENT_TYPE = 'audio/x-wav';
const SILENT_WAV_BYTE_LENGTH = 46;

export function readStoredMuteStartupSound(win) {
  if (!win || !win.localStorage) {
    return undefined;
  }

  let raw;
  try {
    raw = win.localStorage[STORAGE_CONFIG_KEY];
  } catch (_) {
    return undefined;
  }

  if (typeof raw !== 'string' || !raw) {
    return undefined;
  }

  let parsed;
  try {
    parsed = nativeJsonParse.call(JSON, raw);
  } catch (_) {
    return undefined;
  }

  if (
    parsed &&
    typeof parsed === 'object' &&
    Object.prototype.hasOwnProperty.call(parsed, MUTE_STARTUP_SOUND_CONFIG_KEY)
  ) {
    return Boolean(parsed[MUTE_STARTUP_SOUND_CONFIG_KEY]);
  }

  return undefined;
}

function extractUrlString(input) {
  if (typeof input === 'string') {
    return input.trim();
  }
  if (input && typeof input === 'object') {
    if (typeof input.href === 'string') {
      return input.href.trim();
    }
    if (typeof input.url === 'string') {
      return input.url.trim();
    }
  }
  return '';
}

export function isStartupSoundUrl(url) {
  let candidate;
  if (typeof url === 'string') {
    candidate = url.trim();
  } else if (url && typeof url === 'object' && typeof url.href === 'string') {
    candidate = url.href.trim();
  } else {
    return false;
  }

  if (!candidate) {
    return false;
  }

  if (candidate.indexOf('//') === 0) {
    candidate = 'https:' + candidate;
  }

  let parsed;
  try {
    parsed = new URL(candidate);
  } catch (_) {
    return false;
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return false;
  }

  const hostname = parsed.hostname.toLowerCase();
  if (hostname !== 'gstatic.com' && !hostname.endsWith('.gstatic.com')) {
    return false;
  }

  const pathname = parsed.pathname.toLowerCase();
  if (!pathname.startsWith('/ytlr/sound/')) {
    return false;
  }

  const filename = pathname.slice(pathname.lastIndexOf('/') + 1);
  return filename.indexOf('sonicbranding') !== -1;
}

function writeAscii(view, offset, text) {
  for (let i = 0; i < text.length; i += 1) {
    view.setUint8(offset + i, text.charCodeAt(i));
  }
}

export function createSilentWavArrayBuffer() {
  const buffer = new ArrayBuffer(SILENT_WAV_BYTE_LENGTH);
  const view = new DataView(buffer);

  // RIFF header
  writeAscii(view, 0, 'RIFF');
  view.setUint32(4, SILENT_WAV_BYTE_LENGTH - 8, true);
  writeAscii(view, 8, 'WAVE');

  // fmt subchunk (PCM, mono, 48kHz, 16-bit)
  writeAscii(view, 12, 'fmt ');
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 48000, true);
  view.setUint32(28, 96000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);

  // data subchunk (1 silent 16-bit sample)
  writeAscii(view, 36, 'data');
  view.setUint32(40, 2, true);
  view.setInt16(44, 0, true);

  return buffer;
}

function arrayBufferToBinaryString(buffer) {
  const bytes = new Uint8Array(buffer);
  let result = '';
  for (let i = 0; i < bytes.length; i += 1) {
    result += String.fromCharCode(bytes[i]);
  }
  return result;
}

function wrapMethod(target, prop, createWrapper) {
  if (!target) {
    return null;
  }

  let original;
  try {
    original = target[prop];
  } catch (_) {
    return null;
  }

  if (typeof original !== 'function') {
    return null;
  }

  const wrapper = createWrapper(original);
  let installed;
  let usedDefineProperty = false;
  let previousDescriptor;

  try {
    previousDescriptor = Object.getOwnPropertyDescriptor(target, prop);
  } catch (_) {
    previousDescriptor = undefined;
  }

  try {
    target[prop] = wrapper;
    installed = target[prop] === wrapper;
  } catch (_) {
    installed = false;
  }

  if (!installed && (!previousDescriptor || previousDescriptor.configurable)) {
    try {
      Object.defineProperty(target, prop, {
        configurable: true,
        enumerable: previousDescriptor ? previousDescriptor.enumerable : false,
        writable: true,
        value: wrapper
      });
      installed = target[prop] === wrapper;
      usedDefineProperty = installed;
    } catch (_) {
      installed = false;
    }
  }

  if (!installed) {
    return null;
  }

  return () => {
    try {
      if (usedDefineProperty) {
        if (previousDescriptor) {
          Object.defineProperty(target, prop, previousDescriptor);
        } else {
          delete target[prop];
        }
      } else {
        target[prop] = original;
      }
    } catch (_) {
      // Ignore restoration failures on locked host objects.
    }
  };
}

function defineReadOnlyValue(target, prop, value) {
  try {
    Object.defineProperty(target, prop, {
      configurable: true,
      enumerable: true,
      value
    });
  } catch (_) {
    try {
      target[prop] = value;
    } catch (__) {
      // Ignore locked host properties.
    }
  }
}

function createXhrEvent(win, xhr, type, byteLength) {
  const isProgress = type === 'load' || type === 'loadend';

  if (isProgress && win && typeof win.ProgressEvent === 'function') {
    try {
      return new win.ProgressEvent(type, {
        lengthComputable: true,
        loaded: byteLength,
        total: byteLength
      });
    } catch (_) {
      // Fall through to generic Event.
    }
  }

  if (win && typeof win.Event === 'function') {
    try {
      return new win.Event(type);
    } catch (_) {
      // Fall through to createEvent.
    }
  }

  if (win && win.document && typeof win.document.createEvent === 'function') {
    try {
      const evt = win.document.createEvent('Event');
      evt.initEvent(type, false, false);
      return evt;
    } catch (_) {
      // Fall through to plain object.
    }
  }

  if (isProgress) {
    return {
      type,
      target: xhr,
      currentTarget: xhr,
      lengthComputable: true,
      loaded: byteLength,
      total: byteLength
    };
  }

  return {
    type,
    target: xhr,
    currentTarget: xhr
  };
}

function dispatchXhrEvent(win, xhr, type, byteLength) {
  const event = createXhrEvent(win, xhr, type, byteLength);
  const handlerProp = 'on' + type;
  const originalHandler =
    typeof xhr[handlerProp] === 'function' ? xhr[handlerProp] : null;

  if (typeof xhr.dispatchEvent === 'function') {
    if (!originalHandler) {
      xhr.dispatchEvent(event);
      return;
    }

    let calledByDispatch = false;
    const probe = function () {
      calledByDispatch = true;
      return originalHandler.apply(this, arguments);
    };

    try {
      xhr[handlerProp] = probe;
      xhr.dispatchEvent(event);
    } finally {
      if (xhr[handlerProp] === probe) {
        xhr[handlerProp] = originalHandler;
      }
    }

    if (!calledByDispatch) {
      originalHandler.call(xhr, event);
    }
    return;
  }

  if (originalHandler) {
    originalHandler.call(xhr, event);
  }
}

function createResponseHeaders(byteLength) {
  const contentLength = String(byteLength);
  const entries = {
    'content-type': SILENT_WAV_CONTENT_TYPE,
    'content-length': contentLength
  };
  return {
    get(name) {
      const key = String(name || '').toLowerCase();
      return Object.prototype.hasOwnProperty.call(entries, key)
        ? entries[key]
        : null;
    },
    has(name) {
      const key = String(name || '').toLowerCase();
      return Object.prototype.hasOwnProperty.call(entries, key);
    }
  };
}

function createSilentResponse(win, url) {
  const wavBuffer = createSilentWavArrayBuffer();
  const byteLength = wavBuffer.byteLength;

  if (win && typeof win.Response === 'function') {
    try {
      return new win.Response(wavBuffer, {
        status: 200,
        statusText: 'OK',
        headers: {
          'content-type': SILENT_WAV_CONTENT_TYPE,
          'content-length': String(byteLength)
        }
      });
    } catch (_) {
      // Fall through to lightweight Response-compatible object.
    }
  }

  return {
    ok: true,
    status: 200,
    statusText: 'OK',
    url: url || '',
    headers: createResponseHeaders(byteLength),
    arrayBuffer() {
      return Promise.resolve(wavBuffer.slice(0));
    },
    blob() {
      if (win && typeof win.Blob === 'function') {
        return Promise.resolve(
          new win.Blob([wavBuffer.slice(0)], { type: SILENT_WAV_CONTENT_TYPE })
        );
      }
      return Promise.resolve(null);
    },
    text() {
      return Promise.resolve(arrayBufferToBinaryString(wavBuffer));
    },
    clone() {
      return createSilentResponse(win, url);
    }
  };
}

export function installStartupSoundBlocker(win, isEnabled) {
  if (!win || win.__ytafStartupSoundBlockerInstalled) {
    return null;
  }

  const shouldMute =
    typeof isEnabled === 'function'
      ? () => {
          try {
            return Boolean(isEnabled());
          } catch (_) {
            return false;
          }
        }
      : typeof isEnabled === 'boolean'
        ? () => isEnabled
        : () => Boolean(readStoredMuteStartupSound(win));

  const restorers = [];
  let restoreXhr = null;

  const xhrProto = win.XMLHttpRequest && win.XMLHttpRequest.prototype;
  if (xhrProto) {
    const trackedRequests = new WeakMap();

    const restoreOpen = wrapMethod(
      xhrProto,
      'open',
      (originalOpen) =>
        function open(method, url) {
          const urlStr = extractUrlString(url);
          if (isStartupSoundUrl(urlStr)) {
            trackedRequests.set(this, {
              url: urlStr,
              aborted: false,
              timerId: null
            });
          } else {
            trackedRequests.delete(this);
          }
          return originalOpen.apply(this, arguments);
        }
    );

    if (restoreOpen) {
      const restoreSend = wrapMethod(
        xhrProto,
        'send',
        (originalSend) =>
          function send() {
            const tracked = trackedRequests.get(this);
            if (!tracked || !shouldMute() || !isStartupSoundUrl(tracked.url)) {
              return originalSend.apply(this, arguments);
            }

            const xhr = this;
            const wavBuffer = createSilentWavArrayBuffer();
            const byteLength = wavBuffer.byteLength;
            const responseType = xhr.responseType || '';
            let responseValue = wavBuffer;
            let textValue = null;

            if (responseType === 'blob') {
              responseValue =
                typeof win.Blob === 'function'
                  ? new win.Blob([wavBuffer], { type: SILENT_WAV_CONTENT_TYPE })
                  : wavBuffer;
            } else if (responseType === '' || responseType === 'text') {
              textValue = arrayBufferToBinaryString(wavBuffer);
              responseValue = textValue;
            }

            const schedule =
              typeof win.setTimeout === 'function'
                ? (fn, delay) => win.setTimeout(fn, delay)
                : setTimeout;
            const cancelSchedule =
              typeof win.clearTimeout === 'function'
                ? (id) => win.clearTimeout(id)
                : clearTimeout;

            defineReadOnlyValue(xhr, 'readyState', 4);
            defineReadOnlyValue(xhr, 'status', 200);
            defineReadOnlyValue(xhr, 'statusText', 'OK');
            defineReadOnlyValue(xhr, 'response', responseValue);
            defineReadOnlyValue(xhr, 'responseURL', tracked.url);
            if (textValue !== null) {
              defineReadOnlyValue(xhr, 'responseText', textValue);
            }
            defineReadOnlyValue(xhr, 'getResponseHeader', (name) => {
              const header = String(name || '').toLowerCase();
              if (header === 'content-type') {
                return SILENT_WAV_CONTENT_TYPE;
              }
              if (header === 'content-length') {
                return String(byteLength);
              }
              return null;
            });
            defineReadOnlyValue(
              xhr,
              'getAllResponseHeaders',
              () =>
                'content-type: ' +
                SILENT_WAV_CONTENT_TYPE +
                '\r\ncontent-length: ' +
                String(byteLength) +
                '\r\n'
            );
            defineReadOnlyValue(xhr, 'abort', () => {
              tracked.aborted = true;
              if (tracked.timerId !== null) {
                cancelSchedule(tracked.timerId);
                tracked.timerId = null;
              }
            });

            tracked.aborted = false;
            tracked.timerId = schedule(() => {
              tracked.timerId = null;
              if (tracked.aborted) {
                return;
              }
              dispatchXhrEvent(win, xhr, 'readystatechange', byteLength);
              if (tracked.aborted) {
                return;
              }
              dispatchXhrEvent(win, xhr, 'load', byteLength);
              if (tracked.aborted) {
                return;
              }
              dispatchXhrEvent(win, xhr, 'loadend', byteLength);
            }, 0);
          }
      );

      if (restoreSend) {
        restoreXhr = () => {
          restoreSend();
          restoreOpen();
        };
        restorers.push(restoreXhr);
      } else {
        restoreOpen();
      }
    }
  }

  const restoreFetch = wrapMethod(
    win,
    'fetch',
    (originalFetch) =>
      function fetch(input) {
        const urlStr = extractUrlString(input);
        if (!shouldMute() || !isStartupSoundUrl(urlStr)) {
          return originalFetch.apply(this, arguments);
        }
        return Promise.resolve(createSilentResponse(win, urlStr));
      }
  );
  if (restoreFetch) {
    restorers.push(restoreFetch);
  }

  if (restorers.length === 0) {
    return null;
  }

  win.__ytafStartupSoundBlockerInstalled = true;

  return {
    xhr: Boolean(restoreXhr),
    fetch: Boolean(restoreFetch),
    uninstall() {
      while (restorers.length > 0) {
        restorers.pop()();
      }
      win.__ytafStartupSoundBlockerInstalled = false;
    }
  };
}
