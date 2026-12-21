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
    raw =
      typeof win.localStorage.getItem === 'function'
        ? win.localStorage.getItem(STORAGE_CONFIG_KEY)
        : win.localStorage[STORAGE_CONFIG_KEY];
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

  const lower = candidate.toLowerCase();
  if (
    lower.indexOf('sonicbranding') === -1 ||
    lower.indexOf('/ytlr/sound/') === -1 ||
    lower.indexOf('gstatic.com') === -1
  ) {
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

function setInstanceOverride(xhr, state, prop, value) {
  if (!state.overrides) {
    state.overrides = new Map();
  }
  if (!state.overrides.has(prop)) {
    let hadOwn;
    let descriptor;
    try {
      hadOwn = Object.prototype.hasOwnProperty.call(xhr, prop);
      descriptor = hadOwn ? Object.getOwnPropertyDescriptor(xhr, prop) : undefined;
    } catch (_) {
      hadOwn = false;
      descriptor = undefined;
    }
    state.overrides.set(prop, { hadOwn, descriptor });
  }
  defineReadOnlyValue(xhr, prop, value);
}

function restoreInstanceOverrides(xhr, state) {
  if (!state || !state.overrides) {
    return;
  }
  state.overrides.forEach((prev, prop) => {
    try {
      if (prev.hadOwn && prev.descriptor) {
        Object.defineProperty(xhr, prop, prev.descriptor);
      } else {
        delete xhr[prop];
      }
    } catch (_) {
      // Ignore restoration failures on locked host properties.
    }
  });
  state.overrides = null;
}

function getEmptyResponseForType(responseType) {
  return responseType === '' || responseType === 'text' ? '' : null;
}

function createXhrEvent(win, xhr, type, byteLength, lengthComputable = true) {
  const isProgress =
    type === 'load' || type === 'loadend' || type === 'abort';
  const computable = Boolean(lengthComputable);

  if (isProgress && win && typeof win.ProgressEvent === 'function') {
    try {
      return new win.ProgressEvent(type, {
        lengthComputable: computable,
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
      lengthComputable: computable,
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

function dispatchXhrEvent(win, xhr, type, byteLength, lengthComputable = true) {
  const event = createXhrEvent(win, xhr, type, byteLength, lengthComputable);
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

  const schedule =
    typeof win.setTimeout === 'function'
      ? (fn, delay) => win.setTimeout(fn, delay)
      : setTimeout;
  const cancelSchedule =
    typeof win.clearTimeout === 'function'
      ? (id) => win.clearTimeout(id)
      : clearTimeout;

  const cancelPendingTimer = (state) => {
    if (state.timerId !== null) {
      cancelSchedule(state.timerId);
      state.timerId = null;
    }
  };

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
          const existing = trackedRequests.get(this);
          if (existing) {
            cancelPendingTimer(existing);
            existing.generation += 1;
            restoreInstanceOverrides(this, existing);
            existing.phase = 'idle';
            existing.url = null;
          }

          const urlStr = extractUrlString(url);
          if (isStartupSoundUrl(urlStr)) {
            if (existing) {
              existing.url = urlStr;
            } else {
              trackedRequests.set(this, {
                url: urlStr,
                generation: 1,
                phase: 'idle',
                timerId: null,
                overrides: null
              });
            }
          } else if (existing) {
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
            const state = trackedRequests.get(this);
            if (!state || !state.url || !isStartupSoundUrl(state.url) || !shouldMute()) {
              return originalSend.apply(this, arguments);
            }

            const xhr = this;
            const targetUrl = state.url;
            cancelPendingTimer(state);
            const sendGen = (state.generation += 1);
            state.phase = 'pending';

            setInstanceOverride(xhr, state, 'abort', () => {
              if (state.phase === 'pending') {
                cancelPendingTimer(state);
                const abortGen = (state.generation += 1);
                state.phase = 'aborted';

                const responseType = xhr.responseType || '';
                const isText = responseType === '' || responseType === 'text';
                const emptyResp = getEmptyResponseForType(responseType);

                setInstanceOverride(xhr, state, 'readyState', 4);
                setInstanceOverride(xhr, state, 'status', 0);
                setInstanceOverride(xhr, state, 'statusText', '');
                setInstanceOverride(xhr, state, 'response', emptyResp);
                if (isText) {
                  setInstanceOverride(xhr, state, 'responseText', '');
                }
                setInstanceOverride(xhr, state, 'getResponseHeader', () => null);
                setInstanceOverride(xhr, state, 'getAllResponseHeaders', () => '');

                dispatchXhrEvent(win, xhr, 'readystatechange', 0, false);
                if (state.generation !== abortGen) {
                  return;
                }
                dispatchXhrEvent(win, xhr, 'abort', 0, false);
                if (state.generation !== abortGen) {
                  return;
                }
                dispatchXhrEvent(win, xhr, 'loadend', 0, false);
                if (state.generation !== abortGen) {
                  return;
                }

                state.phase = 'idle';
                state.url = null;
                setInstanceOverride(xhr, state, 'readyState', 0);
                setInstanceOverride(xhr, state, 'status', 0);
                setInstanceOverride(xhr, state, 'statusText', '');
              } else if (state.phase === 'done') {
                state.generation += 1;
                state.phase = 'idle';
                state.url = null;

                const responseType = xhr.responseType || '';
                const isText = responseType === '' || responseType === 'text';
                const emptyResp = getEmptyResponseForType(responseType);

                setInstanceOverride(xhr, state, 'readyState', 0);
                setInstanceOverride(xhr, state, 'status', 0);
                setInstanceOverride(xhr, state, 'statusText', '');
                setInstanceOverride(xhr, state, 'response', emptyResp);
                if (isText) {
                  setInstanceOverride(xhr, state, 'responseText', '');
                }
                setInstanceOverride(xhr, state, 'getResponseHeader', () => null);
                setInstanceOverride(xhr, state, 'getAllResponseHeaders', () => '');
              } else {
                setInstanceOverride(xhr, state, 'readyState', 0);
                setInstanceOverride(xhr, state, 'status', 0);
                setInstanceOverride(xhr, state, 'statusText', '');
              }
            });

            state.timerId = schedule(() => {
              state.timerId = null;
              if (state.generation !== sendGen || state.phase !== 'pending') {
                return;
              }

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

              setInstanceOverride(xhr, state, 'readyState', 4);
              setInstanceOverride(xhr, state, 'status', 200);
              setInstanceOverride(xhr, state, 'statusText', 'OK');
              setInstanceOverride(xhr, state, 'response', responseValue);
              setInstanceOverride(xhr, state, 'responseURL', targetUrl);
              if (textValue !== null) {
                setInstanceOverride(xhr, state, 'responseText', textValue);
              }
              setInstanceOverride(xhr, state, 'getResponseHeader', (name) => {
                const header = String(name || '').toLowerCase();
                if (header === 'content-type') {
                  return SILENT_WAV_CONTENT_TYPE;
                }
                if (header === 'content-length') {
                  return String(byteLength);
                }
                return null;
              });
              setInstanceOverride(
                xhr,
                state,
                'getAllResponseHeaders',
                () =>
                  'content-type: ' +
                  SILENT_WAV_CONTENT_TYPE +
                  '\r\ncontent-length: ' +
                  String(byteLength) +
                  '\r\n'
              );

              state.phase = 'done';

              dispatchXhrEvent(win, xhr, 'readystatechange', byteLength, true);
              if (state.generation !== sendGen) {
                return;
              }
              dispatchXhrEvent(win, xhr, 'load', byteLength, true);
              if (state.generation !== sendGen) {
                return;
              }
              dispatchXhrEvent(win, xhr, 'loadend', byteLength, true);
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
        if (!isStartupSoundUrl(urlStr) || !shouldMute()) {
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
