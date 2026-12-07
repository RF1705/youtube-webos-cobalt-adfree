import { HIDE_ENDSCREEN_CARDS_CONFIG_KEY } from './endscreen-cards-block.mjs';

export { HIDE_ENDSCREEN_CARDS_CONFIG_KEY };
export const HIDE_ENDSCREEN_CARDS_CLASS = 'ytaf-hide-endscreen-cards';

export function applyHideEndscreenCards(enabled, doc) {
  const targetDoc = doc || (typeof document !== 'undefined' ? document : null);
  const root = targetDoc && targetDoc.documentElement;
  if (!root || !root.classList) {
    return false;
  }

  const isEnabled = Boolean(enabled);
  if (isEnabled) {
    root.classList.add(HIDE_ENDSCREEN_CARDS_CLASS);
  } else {
    root.classList.remove(HIDE_ENDSCREEN_CARDS_CLASS);
  }

  return isEnabled;
}

export function installHideEndscreenCards(options) {
  const opts = options || {};
  const readConfig = opts.readConfig;
  const targetDoc =
    opts.doc || (typeof document !== 'undefined' ? document : null);

  if (typeof readConfig !== 'function' || !targetDoc) {
    return null;
  }

  const sync = () => {
    applyHideEndscreenCards(
      Boolean(readConfig(HIDE_ENDSCREEN_CARDS_CONFIG_KEY)),
      targetDoc
    );
  };

  sync();

  const onConfigChanged = (event) => {
    if (
      event &&
      event.detail &&
      event.detail.key === HIDE_ENDSCREEN_CARDS_CONFIG_KEY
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
      applyHideEndscreenCards(false, targetDoc);
    }
  };
}
