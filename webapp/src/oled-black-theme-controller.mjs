export const OLED_BLACK_THEME_CONFIG_KEY = 'oledBlackTheme';
export const OLED_BLACK_THEME_CLASS = 'ytaf-oled-black';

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
  }

  return isEnabled;
}

export function installOledBlackTheme(options) {
  const opts = options || {};
  const readConfig = opts.readConfig;
  const targetDoc =
    opts.doc || (typeof document !== 'undefined' ? document : null);

  if (typeof readConfig !== 'function' || !targetDoc) {
    return null;
  }

  const sync = () =>
    applyOledBlackTheme(Boolean(readConfig(OLED_BLACK_THEME_CONFIG_KEY)), targetDoc);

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

  if (typeof targetDoc.addEventListener === 'function') {
    targetDoc.addEventListener('ytaf-config-changed', onConfigChanged, true);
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
      }
      applyOledBlackTheme(false, targetDoc);
    }
  };
}
