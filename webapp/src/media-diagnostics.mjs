// Temporary, read-only media diagnostics for issue #202. Never log URLs,
// response bodies, identifiers, cookies, or authentication fields.
const PREFIX = '[YTAF media]';
const MAX_LINES = 500;
const MAX_EME_LINES = 180; // Keep EME evidence even after many format probes.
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
const INIT_DATA_TYPES = new Set(['cenc', 'keyids', 'webm']);
const SESSION_TYPES = new Set(['temporary', 'persistent-license', 'persistent-usage-record']);
const REQUIREMENTS = new Set(['required', 'optional', 'not-allowed']);
const ENCRYPTION_SCHEMES = new Set(['cenc', 'cbcs', 'cbcs-1-9', 'cens', 'cbc1']);

function allowlistValue(value, allowed) {
  if (value === undefined || value === null) return null;
  return allowed.has(value) ? value : 'unknown';
}

function allowlistArray(value, allowed) {
  if (!Array.isArray(value)) return null;
  return value.slice(0, 8).map((item) => allowlistValue(item, allowed));
}

function describeConfiguration(config) {
  if (!config || typeof config !== 'object') return null;
  const capabilities = (value) => Array.isArray(value) ? value.slice(0, 8).map((cap) => ({
    mime: safeMime(cap?.contentType) || null,
    robustness: allowlistValue(cap?.robustness, ROBUSTNESS),
    encryptionScheme: allowlistValue(cap?.encryptionScheme, ENCRYPTION_SCHEMES)
  })) : null;
  // null means the member was absent. In particular older Cobalt IDL does
  // not expose several standard EME configuration dictionary members.
  return {
    initDataTypes: allowlistArray(config.initDataTypes, INIT_DATA_TYPES),
    sessionTypes: allowlistArray(config.sessionTypes, SESSION_TYPES),
    distinctiveIdentifier: allowlistValue(config.distinctiveIdentifier, REQUIREMENTS),
    persistentState: allowlistValue(config.persistentState, REQUIREMENTS),
    audioCapabilities: capabilities(config.audioCapabilities),
    videoCapabilities: capabilities(config.videoCapabilities)
  };
}

function sizeOf(value) {
  const size = value?.byteLength;
  return Number.isSafeInteger(size) && size >= 0 ? size : null;
}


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
  const seenEme = new Set();
  // The player is polled, so the same response keeps coming back.
  const inspected = typeof WeakSet === 'function' ? new WeakSet() : null;
  function emit(event, data) {
    try {
      const line = PREFIX + ' ' + event + ' ' + JSON.stringify(data);
      // The Cobalt Gold native diagnostic bridge rejects lines over 1024
      // bytes. Configuration details are emitted separately per capability.
      if (line.length > 1024) return;
      const isEme = event.indexOf('eme-') === 0;
      const bucket = isEme ? seenEme : seen;
      if (bucket.has(line) || bucket.size >= (isEme ? MAX_EME_LINES : MAX_LINES)) return;
      bucket.add(line);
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
          if (inspected && data && typeof data === 'object') {
            if (inspected.has(data)) continue;
            inspected.add(data);
          }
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

  // Observe the page's actual EME calls, not synthetic license requests. The
  // original promises, synchronous returns and exceptions are preserved.
  // Cobalt bindings can expose methods on an instance or its prototype.
  // Local counters only. Never log native session IDs or retain EME objects.
  let nextCall = 0;
  let nextObject = 0;
  const objectNumbers = new WeakMap();
  function objectNumber(object) {
    if (!object || (typeof object !== 'object' && typeof object !== 'function')) return null;
    if (!objectNumbers.has(object)) objectNumbers.set(object, ++nextObject);
    return objectNumbers.get(object);
  }
  const emeSystems = new WeakMap();
  const emeWrapped = new WeakMap();
  const selectedReads = new WeakSet();

  function logConfiguration(event, system, config, index = 0) {
    const described = describeConfiguration(config);
    if (!described) {
      emit(event, { keySystem: system, index, configuration: null });
      return;
    }
    const { audioCapabilities, videoCapabilities, ...summary } = described;
    emit(event, { keySystem: system, index, configuration: {
      ...summary, audioCapabilityCount: audioCapabilities?.length ?? null,
      videoCapabilityCount: videoCapabilities?.length ?? null
    } });
    for (const [kind, capabilities] of [['audio', audioCapabilities], ['video', videoCapabilities]]) {
      for (const [capabilityIndex, capability] of (capabilities || []).entries()) {
        emit(event + '-capability', { keySystem: system, index, kind, capabilityIndex, ...capability });
      }
    }
  }

  function systemFor(object) {
    try {
      return emeSystems.get(object) || 'unknown';
    } catch (_) { return 'unknown'; }
  }

  function rememberSystem(object, system) {
    if (object && (typeof object === 'object' || typeof object === 'function')) {
      emeSystems.set(object, system);
    }
  }

  function wrapEmeMethod(object, name, makeWrapper) {
    try {
      if (!object || typeof object[name] !== 'function') return false;
      let owner = object;
      while (owner && !Object.prototype.hasOwnProperty.call(owner, name)) {
        owner = Object.getPrototypeOf(owner);
      }
      for (const target of [owner, object]) {
        if (!target || target === Object.prototype) continue;
        let names = emeWrapped.get(target);
        if (names?.has(name)) return true;
        if (!wrap(target, name, makeWrapper)) continue;
        if (!names) {
          names = new Set();
          emeWrapped.set(target, names);
        }
        names.add(name);
        return true;
      }
    } catch (_) { /* Diagnostics are best effort. */ }
    return false;
  }

  function observeMethod(object, name, event, details, onValue, getSystem) {
    return wrapEmeMethod(object, name, (original) => function (...args) {
      let system = 'unknown';
      const callId = ++nextCall;
      const objectId = objectNumber(this);
      try {
        system = getSystem ? getSystem(args) : systemFor(this);
        emit(event, { keySystem: system, callId, objectId, phase: 'call', ...(details ? details(args) : {}) });
      } catch (_) { /* Never prevent the call. */ }

      const failed = (error) => emit(event, {
        keySystem: system, callId, objectId, phase: 'result', accepted: false,
        error: EME_ERRORS.has(error?.name) ? error.name : 'unknown'
      });
      const fulfilled = (value) => {
        try {
          const info = onValue ? onValue(value, system) : undefined;
          emit(event, { keySystem: system, callId, objectId, phase: 'result', accepted: true, ...info });
        } catch (_) { /* Do not alter promise results. */ }
      };

      let result;
      try {
        result = original.apply(this, args);
      } catch (error) {
        try { failed(error); } catch (_) { /* Preserve original exception. */ }
        throw error;
      }
      try {
        if (result && typeof result.then === 'function') {
          result.then(fulfilled, (error) => {
            try { failed(error); } catch (_) { /* Preserve original exception. */ }
          });
        } else fulfilled(result);
      } catch (_) { /* Preserve original result. */ }
      return result;
    });
  }

  function observeSession(session, system) {
    rememberSystem(session, system);
    const generateRequest = observeMethod(session, 'generateRequest', 'eme-generate-request',
      (args) => ({ initDataType: allowlistValue(args[0], INIT_DATA_TYPES), bytes: sizeOf(args[1]) }));
    const update = observeMethod(session, 'update', 'eme-update',
      (args) => ({ bytes: sizeOf(args[0]) }));
    return { generateRequest, update };
  }

  function observeKeys(keys, system) {
    rememberSystem(keys, system);
    const createSession = observeMethod(keys, 'createSession', 'eme-create-session',
      (args) => ({ sessionType: allowlistValue(args[0] ?? 'temporary', SESSION_TYPES) }),
      (session, selectedSystem) => ({ sessionObject: objectNumber(session), hooks: observeSession(session, selectedSystem) }));
    const setServerCertificate = observeMethod(keys, 'setServerCertificate', 'eme-certificate',
      (args) => ({ bytes: sizeOf(args[0]) }));
    return { createSession, setServerCertificate };
  }

  function observeAccess(access, system) {
    rememberSystem(access, system);
    // Read the selected configuration once, before hooking the page's method.
    // This is a read-only EME operation and logs only known enums/MIME fields.
    try {
      if (typeof access?.getConfiguration === 'function' && !selectedReads.has(access)) {
        selectedReads.add(access);
        logConfiguration('eme-selected-configuration', system, access.getConfiguration());
      }
    } catch (_) { /* No selected configuration available. */ }
    const getConfiguration = observeMethod(access, 'getConfiguration', 'eme-get-configuration',
      null, (config, selectedSystem) => {
        logConfiguration('eme-get-configuration-detail', selectedSystem, config);
      });
    const createMediaKeys = observeMethod(access, 'createMediaKeys', 'eme-create-keys',
      null, (keys, selectedSystem) => ({ keysObject: objectNumber(keys), hooks: observeKeys(keys, selectedSystem) }));
    emit('eme-access-hooks', { keySystem: system, getConfiguration, createMediaKeys });
  }

  const setMediaKeys = observeMethod(win.HTMLMediaElement?.prototype, 'setMediaKeys',
    'eme-set-keys', (args) => ({ attached: args[0] !== null, keysObject: objectNumber(args[0]) }), null,
    (args) => systemFor(args[0]));

  // Do not change support results or request licenses ourselves.
  const keySystemAccess = wrap(win.navigator, 'requestMediaKeySystemAccess', (original) =>
    function (keySystem, configurations) {
      const system = KEY_SYSTEMS.has(keySystem) ? keySystem : 'unknown';
      try {
        emit('eme-request', { keySystem: system, robustness: emeConfiguration(configurations) });
        if (Array.isArray(configurations)) {
          for (const [index, config] of configurations.slice(0, 8).entries()) {
            logConfiguration('eme-request-configuration', system, config, index);
          }
        }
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
          result.then((access) => {
            emit('eme-result', { keySystem: system, accepted: true });
            try { observeAccess(access, system); } catch (_) { /* Preserve original result. */ }
          },
            (error) => emit('eme-result', { keySystem: system, accepted: false,
              error: EME_ERRORS.has(error?.name) ? error.name : 'unknown' }));
        }
      } catch (_) { /* Preserve original result. */ }
      return result;
    });

  emit('Diagnostics initialized', { isTypeSupported, canPlayType, addSourceBuffer, decodingInfo,
    keySystemAccess, setMediaKeys, mediaKeysAvailable: typeof win.MediaKeys === 'function' });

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
