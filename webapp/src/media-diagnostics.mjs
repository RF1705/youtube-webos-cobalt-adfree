// Temporary, read-only media diagnostics for issue #202. Never log URLs,
// response bodies, identifiers, cookies, or authentication fields.
const PREFIX = '[YTAF media]';
const MAX_LINES = 500;
const MAX_FORMATS = 100;
const NUMERIC_FIELDS = ['width', 'height', 'framerate', 'fps', 'bitrate',
  'channels', 'audioSampleRate', 'audioChannels'];

function safeToken(value) {
  return typeof value === 'string' && /^[a-zA-Z0-9._-]{1,80}$/.test(value)
    ? value : undefined;
}

function safeMime(value) {
  if (typeof value !== 'string') return undefined;
  const type = /^\s*((?:video|audio)\/[a-zA-Z0-9.+-]{1,40})(?:\s*;|\s*$)/i.exec(value);
  if (!type) return undefined;
  const result = { type: type[1] };
  const codecs = /(?:^|;)\s*codecs\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;]*))/i.exec(value);
  if (codecs) {
    const tokens = (codecs[1] || codecs[2] || codecs[3] || '').split(',')
      .map((token) => safeToken(token.trim()));
    if (tokens.length <= 8 && tokens.every(Boolean)) result.codecs = tokens;
  }
  for (const field of NUMERIC_FIELDS) {
    const match = new RegExp('(?:^|;)\\s*' + field +
      '\\s*=\\s*([0-9]+(?:\\.[0-9]+)?)\\s*(?:;|$)', 'i').exec(value);
    if (match && Number.isFinite(Number(match[1]))) result[field] = Number(match[1]);
  }
  return result;
}

function numericFields(value, fields) {
  const result = {};
  if (!value || typeof value !== 'object') return result;
  for (const field of fields) {
    const raw = value[field];
    if ((typeof raw === 'number' || (typeof raw === 'string' &&
        /^[0-9]+(?:\.[0-9]+)?$/.test(raw))) && Number.isFinite(Number(raw))) {
      result[field] = Number(raw);
    }
  }
  return result;
}


// Only report known key-system and DRM-family names. Arbitrary strings, license
// URLs, PSSH data, session identifiers and credentials must never be logged.
const KEY_SYSTEMS = new Set(['com.widevine.alpha', 'com.microsoft.playready',
  'com.microsoft.playready.recommendation', 'org.w3.clearkey',
  'com.apple.fps', 'com.apple.fps.1_0']);
const DRM_FAMILIES = new Set(['DRM_FAMILY_WIDEVINE', 'DRM_FAMILY_PLAYREADY',
  'DRM_FAMILY_FAIRPLAY', 'DRM_FAMILY_CLEARKEY', 'WIDEVINE', 'PLAYREADY',
  'FAIRPLAY', 'CLEARKEY']);
const ROBUSTNESS = new Set(['', 'SW_SECURE_CRYPTO', 'SW_SECURE_DECODE',
  'HW_SECURE_CRYPTO', 'HW_SECURE_DECODE', 'HW_SECURE_ALL', '150', '2000', '3000']);
const EME_ERRORS = new Set(['NotSupportedError', 'SecurityError', 'TypeError',
  'InvalidStateError', 'NotAllowedError', 'QuotaExceededError']);

function drmMetadata(format) {
  const values = Array.isArray(format.drmFamilies) ? format.drmFamilies : [];
  return {
    hasDrmFamilies: Object.prototype.hasOwnProperty.call(format, 'drmFamilies'),
    drmFamilyCount: values.length,
    drmFamilies: [...new Set(values.slice(0, 16).map((value) =>
      DRM_FAMILIES.has(value) ? value : 'unknown'))]
  };
}

function emeConfiguration(configs) {
  const robustness = [];
  if (Array.isArray(configs)) {
    for (const config of configs.slice(0, 16)) {
      for (const type of ['audioCapabilities', 'videoCapabilities']) {
        const capabilities = config?.[type];
        if (!Array.isArray(capabilities)) continue;
        for (const cap of capabilities.slice(0, 16)) {
          if (typeof cap?.robustness === 'string') {
            robustness.push(ROBUSTNESS.has(cap.robustness) ? cap.robustness : 'unknown');
          }
        }
      }
    }
  }
  return [...new Set(robustness)];
}

function describeFormat(format) {
  if (!format || typeof format !== 'object') return null;
  const mime = safeMime(format.mimeType);
  if (!mime) return null;
  return { ...mime, ...numericFields(format, ['itag', ...NUMERIC_FIELDS]), ...drmMetadata(format) };
}

export function installMediaDiagnostics(win, log = (line) => {
  if (typeof win?.ytafMediaDiagnosticLog === 'function') {
    win.ytafMediaDiagnosticLog(line);
  } else {
    console.info(line);
  }
}) {
  if (!win) return null;
  const seen = new Set();
  function emit(event, data) {
    try {
      const line = PREFIX + ' ' + event + ' ' + JSON.stringify(data);
      if (seen.has(line) || seen.size >= MAX_LINES) return;
      seen.add(line);
      log(line);
    } catch (_) {
      // Diagnostics must never affect playback.
    }
  }

  function captureResponse(value) {
    try {
      // Inspect only known player-response containers, not arbitrary fields.
      const candidates = Array.isArray(value) ? value.slice(0, 10) : [value];
      for (const candidate of candidates) {
        for (const response of [candidate, candidate?.playerResponse,
          candidate?.response?.playerResponse, candidate?.response]) {
          if (!response || typeof response !== 'object' ||
              (!response.playabilityStatus && !response.streamingData)) continue;
          const status = safeToken(response.playabilityStatus?.status);
          const data = response.streamingData;
          const formats = Array.isArray(data?.formats) ? data.formats : [];
          const adaptive = Array.isArray(data?.adaptiveFormats) ? data.adaptiveFormats : [];
          emit('player-response', {
            status: status || 'unknown',
            formats: formats.length,
            adaptiveFormats: adaptive.length,
            hasStreamingData: Boolean(data),
            hasServerAbr: Boolean(data?.serverAbrStreamingUrl),
            drmFormats: formats.filter((format) => Array.isArray(format?.drmFamilies) && format.drmFamilies.length > 0).length,
            drmAdaptiveFormats: adaptive.filter((format) => Array.isArray(format?.drmFamilies) && format.drmFamilies.length > 0).length
          });
          for (const [kind, items] of [['format', formats], ['adaptive-format', adaptive]]) {
            for (const item of items.slice(0, MAX_FORMATS)) {
              const metadata = describeFormat(item);
              if (metadata) emit(kind, metadata);
            }
          }
        }
      }
    } catch (_) { /* Diagnostics are best effort. */ }
  }

  function wrap(target, name, create) {
    try {
      const original = target?.[name];
      if (typeof original !== 'function') return false;
      const wrapped = create(original);
      target[name] = wrapped;
      if (target[name] !== wrapped) return false;
      return true;
    } catch (_) { return false; }
  }

  function logMime(event, mime, extra) {
    try {
      const metadata = safeMime(mime);
      if (metadata) emit(event, { ...metadata, ...extra });
    } catch (_) { /* Diagnostics are best effort. */ }
  }

  const isTypeSupported = wrap(win.MediaSource, 'isTypeSupported', (original) =>
    function (mime) {
      const result = original.apply(this, arguments);
      logMime('isTypeSupported', mime, { supported: result === true });
      return result;
    });

  const canPlayType = wrap(win.HTMLMediaElement?.prototype, 'canPlayType', (original) =>
    function (mime) {
      const result = original.apply(this, arguments);
      logMime('canPlayType', mime, { result: result === 'probably' || result === 'maybe' ? result : '' });
      return result;
    });

  const addSourceBuffer = wrap(win.MediaSource?.prototype, 'addSourceBuffer', (original) =>
    function (mime) {
      try {
        const result = original.apply(this, arguments);
        logMime('addSourceBuffer', mime, { accepted: true });
        return result;
      } catch (error) {
        logMime('addSourceBuffer', mime, { accepted: false });
        throw error;
      }
    });

  const decodingInfo = wrap(win.navigator?.mediaCapabilities, 'decodingInfo', (original) =>
    function (config) {
      const result = original.apply(this, arguments);
      try {
        if (result && typeof result.then === 'function') {
          result.then((info) => {
            try {
              for (const kind of ['video', 'audio']) {
                const media = config?.[kind];
                logMime('decodingInfo', media?.contentType, {
                  ...numericFields(media, NUMERIC_FIELDS),
                  supported: info?.supported === true,
                  smooth: info?.smooth === true,
                  powerEfficient: info?.powerEfficient === true
                });
              }
            } catch (_) { /* Diagnostics are best effort. */ }
          }, () => {});
        }
      } catch (_) { /* Diagnostics are best effort. */ }
      return result;
    });

  // Observe the player's real EME negotiation without making requests,
  // changing support results, touching licenses or creating a DRM session.
  const keySystemAccess = wrap(win.navigator, 'requestMediaKeySystemAccess', (original) =>
    function (keySystem, configurations) {
      const system = KEY_SYSTEMS.has(keySystem) ? keySystem : 'unknown';
      try {
        emit('eme-request', { keySystem: system, robustness: emeConfiguration(configurations) });
      } catch (_) { /* Diagnostics are best effort. */ }
      let result;
      try {
        result = original.apply(this, arguments);
      } catch (error) {
        try {
          emit('eme-result', { keySystem: system, accepted: false,
            error: EME_ERRORS.has(error?.name) ? error.name : 'unknown' });
        } catch (_) { /* Preserve original exception. */ }
        throw error;
      }
      try {
        if (result && typeof result.then === 'function') {
          result.then(() => emit('eme-result', { keySystem: system, accepted: true }),
            (error) => emit('eme-result', { keySystem: system, accepted: false,
              error: EME_ERRORS.has(error?.name) ? error.name : 'unknown' }));
        }
      } catch (_) { /* Preserve original result. */ }
      return result;
    });

  emit('Diagnostics initialized', { isTypeSupported, canPlayType, addSourceBuffer, decodingInfo,
    keySystemAccess, mediaKeysAvailable: typeof win.MediaKeys === 'function' });

  // Fallback for player responses parsed internally instead of via JSON.parse.
  function inspectPlayer() {
    try {
      captureResponse(win.ytInitialPlayerResponse);
      const player = win.document?.getElementById('ytlr-player__player-container-player');
      if (typeof player?.getPlayerResponse === 'function') captureResponse(player.getPlayerResponse());
    } catch (_) { /* Diagnostics are best effort. */ }
  }
  inspectPlayer();
  if (typeof win.setInterval === 'function') win.setInterval(inspectPlayer, 1500);
  return { captureResponse };
}
