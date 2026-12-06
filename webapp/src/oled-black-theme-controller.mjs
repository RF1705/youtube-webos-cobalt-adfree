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

export function installOledBlackTheme(options) {
  const opts = options || {};
  const readConfig = opts.readConfig;
  const targetDoc =
    opts.doc || (typeof document !== 'undefined' ? document : null);

  if (typeof readConfig !== 'function' || !targetDoc) {
    return null;
  }

  const isThemeEnabled = () => Boolean(readConfig(OLED_BLACK_THEME_CONFIG_KEY));

  const sync = () => {
    const enabled = applyOledBlackTheme(isThemeEnabled(), targetDoc);
    syncOledPreviewState(enabled, targetDoc);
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
      applyOledBlackTheme(false, targetDoc);
    }
  };
}
