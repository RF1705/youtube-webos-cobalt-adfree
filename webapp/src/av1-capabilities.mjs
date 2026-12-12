export const DISABLE_AV1_CONFIG_KEY = 'disableAv1';

const AV1_MEDIA_TYPE_PATTERN = /^\s*video\/av1(?:\s*;|\s*$)/i;
const CODECS_PARAM_PATTERN =
  /\bcodecs\s*=\s*(?:"([^"]*)"|'([^']*)'|([^;\s]+))/i;
const AV1_CODEC_TOKEN_PATTERN = /^av0?1(?:\.|$)/i;

export function isAv1CodecType(type) {
  if (typeof type !== 'string' || !type) {
    return false;
  }

  if (AV1_MEDIA_TYPE_PATTERN.test(type)) {
    return true;
  }

  const codecsMatch = CODECS_PARAM_PATTERN.exec(type);
  if (!codecsMatch) {
    return false;
  }

  const rawCodecs = codecsMatch[1] || codecsMatch[2] || codecsMatch[3] || '';
  return rawCodecs
    .split(',')
    .some((token) => AV1_CODEC_TOKEN_PATTERN.test(token.trim()));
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
  let installed = false;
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

export function installAv1Capabilities(win, isDisabled) {
  if (!win || win.__ytafAv1CapabilitiesInstalled) {
    return null;
  }

  const shouldDisableAv1 =
    typeof isDisabled === 'function'
      ? () => {
          try {
            return Boolean(isDisabled());
          } catch (_) {
            return false;
          }
        }
      : () => Boolean(isDisabled);

  const restorers = [];

  const restoreMediaSource = wrapMethod(
    win.MediaSource,
    'isTypeSupported',
    (original) =>
      function isTypeSupported(type) {
        if (shouldDisableAv1() && isAv1CodecType(type)) {
          return false;
        }
        return original.apply(this, arguments);
      }
  );
  if (restoreMediaSource) {
    restorers.push(restoreMediaSource);
  }

  const mediaCapabilities = win.navigator && win.navigator.mediaCapabilities;
  const restoreDecodingInfo = wrapMethod(
    mediaCapabilities,
    'decodingInfo',
    (original) =>
      function decodingInfo(config) {
        if (
          shouldDisableAv1() &&
          config &&
          typeof config === 'object' &&
          config.video &&
          isAv1CodecType(config.video.contentType)
        ) {
          return Promise.resolve({
            supported: false,
            smooth: false,
            powerEfficient: false
          });
        }
        return original.apply(this, arguments);
      }
  );
  if (restoreDecodingInfo) {
    restorers.push(restoreDecodingInfo);
  }

  const mediaProto =
    win.HTMLMediaElement && win.HTMLMediaElement.prototype;
  const restoreCanPlayType = wrapMethod(
    mediaProto,
    'canPlayType',
    (original) =>
      function canPlayType(type) {
        if (shouldDisableAv1() && isAv1CodecType(type)) {
          return '';
        }
        return original.apply(this, arguments);
      }
  );
  if (restoreCanPlayType) {
    restorers.push(restoreCanPlayType);
  }

  if (restorers.length === 0) {
    return null;
  }

  win.__ytafAv1CapabilitiesInstalled = true;

  return {
    mediaSource: Boolean(restoreMediaSource),
    mediaCapabilities: Boolean(restoreDecodingInfo),
    canPlayType: Boolean(restoreCanPlayType),
    uninstall() {
      while (restorers.length > 0) {
        restorers.pop()();
      }
      win.__ytafAv1CapabilitiesInstalled = false;
    }
  };
}
