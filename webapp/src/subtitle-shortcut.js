let pendingToggle = false;

function isEditableTarget(target) {
  if (!target) return false;

  const tagName = (target.tagName || '').toUpperCase();
  return (
    tagName === 'INPUT' ||
    tagName === 'TEXTAREA' ||
    tagName === 'SELECT' ||
    target.isContentEditable === true
  );
}

function isPlayerPage() {
  const body = document.body;
  if (!body) return false;

  return (
    body.classList.contains('WEB_PAGE_TYPE_WATCH') ||
    body.classList.contains('WEB_PAGE_TYPE_SHORTS')
  );
}

function getPlayer(doc = document) {
  return (
    doc.getElementById('ytlr-player__player-container-player') ||
    doc.querySelector('.html5-video-player')
  );
}

function isTrackEnabled(track) {
  return !!(
    track &&
    (track.languageCode || track.vssId)
  );
}

function getCaptionsButton(doc = document) {
  const selectors = [
    'ytlr-captions-button yt-button-container',
    'ytlr-captions-button ytlr-button',
    '[idomkey="TRANSPORT_CONTROLS_BUTTON_TYPE_CAPTIONS"] yt-button-container',
    '[idomkey="TRANSPORT_CONTROLS_BUTTON_TYPE_CAPTIONS"] ytlr-button',
    'ytlr-captions-button'
  ];

  for (let index = 0; index < selectors.length; index += 1) {
    const button = doc.querySelector(selectors[index]);
    if (button) return button;
  }

  return null;
}

function getPressedState(button) {
  const stateElement =
    (button.hasAttribute('aria-pressed') && button) ||
    button.querySelector('[aria-pressed]');

  if (!stateElement) return null;
  const value = stateElement.getAttribute('aria-pressed');
  return value === 'true' ? true : value === 'false' ? false : null;
}

function activateCaptionsButton(button) {
  const instance = button.__instance;
  if (instance && typeof instance.onSelect === 'function') {
    instance.onSelect({
      type: 'click',
      target: button,
      currentTarget: button,
      bubbles: true,
      cancelable: true,
      preventDefault: () => {},
      stopPropagation: () => {}
    });
    return true;
  }

  if (typeof button.click !== 'function') return false;
  button.click();
  return true;
}

function toggleViaButton(player, notify) {
  const button = getCaptionsButton();
  if (!button) return false;

  try {
    if (!activateCaptionsButton(button)) return false;

    setTimeout(() => {
      let isEnabled = null;

      if (player && typeof player.getOption === 'function') {
        try {
          isEnabled = isTrackEnabled(
            player.getOption('captions', 'track')
          );
        } catch (error) {
          console.warn('[ytaf] Could not read subtitle state:', error);
        }
      }

      if (isEnabled === null) {
        isEnabled = getPressedState(button);
      }

      if (isEnabled !== null) {
        notify(isEnabled ? 'on' : 'off');
      }
    }, 250);
    return true;
  } catch (error) {
    console.warn('[ytaf] Subtitle shortcut button fallback failed:', error);
    return false;
  }
}

function toggleWhenButtonIsReady(player, notify) {
  if (toggleViaButton(player, notify)) return true;
  if (pendingToggle) return true;

  pendingToggle = true;
  let attempts = 0;
  const maxAttempts = 15;

  const retry = () => {
    attempts += 1;

    if (toggleViaButton(player, notify)) {
      pendingToggle = false;
      return;
    }

    if (attempts < maxAttempts) {
      setTimeout(retry, 100);
      return;
    }

    pendingToggle = false;
    notify('unavailable');
  };

  setTimeout(retry, 100);
  return true;
}

// Share the actual caption-button activation path with the manual shortcut.
// An empty/missing player track alone is not proof that captions are off.
export function createAutoSubtitleAccess(doc) {
  function readTextTracks() {
    try {
      const video = typeof doc.querySelector === 'function' ?
        doc.querySelector('video') : null;
      const tracks = video && video.textTracks;
      if (!tracks || typeof tracks.length !== 'number') return 'unknown';
      let hasCaptionTrack = false;
      for (let i = 0; i < tracks.length; i += 1) {
        const track = tracks[i];
        if (!track) continue;
        const kind = String(track.kind || '').toLowerCase();
        if (kind && kind !== 'captions' && kind !== 'subtitles') continue;
        hasCaptionTrack = true;
        if (track.mode === 'showing') return 'on';
      }
      return hasCaptionTrack ? 'off' : 'unknown';
    } catch (_) {
      return 'unknown';
    }
  }
  function disableTextTracks() {
    let disabledAny = false;
    try {
      const video = typeof doc.querySelector === 'function' ?
        doc.querySelector('video') : null;
      const tracks = video && video.textTracks;
      if (!tracks || typeof tracks.length !== 'number') return false;
      for (let i = 0; i < tracks.length; i += 1) {
        const track = tracks[i];
        if (!track) continue;
        const kind = String(track.kind || '').toLowerCase();
        if (kind && kind !== 'captions' && kind !== 'subtitles') continue;
        if (track.mode === 'showing') {
          track.mode = 'disabled';
          disabledAny = true;
        }
      }
    } catch (_) {
      // Ignore transient video/textTracks teardown errors.
    }
    return disabledAny;
  }
  function read(player) {
    const button = getCaptionsButton(doc);
    let knownOff = false;
    try {
      if (player && typeof player.getOption === 'function') {
        const track = player.getOption('captions', 'track');
        if (isTrackEnabled(track)) return 'on';
        const list = player.getOption('captions', 'tracklist');
        knownOff = Boolean(track && typeof track === 'object' &&
          Object.keys(track).length === 0 && Array.isArray(list) && list.length);
      }
    } catch (_) {
      // Player API can throw during initialization; fall back to tracks/ARIA.
    }
    const tracksState = readTextTracks();
    if (tracksState === 'on') return 'on';
    const pressed = button ? getPressedState(button) : null;
    if (pressed === true) return 'on';
    if (knownOff) return 'off';
    if (button && pressed === false) return 'off';
    if (tracksState === 'off') return 'off';
    return 'unknown';
  }
  function deactivate(playerOverride, options) {
    const player = playerOverride || getPlayer(doc);
    const button = getCaptionsButton(doc);
    const buttonUsable = Boolean(
      button && !button.hasAttribute('disabled') &&
      button.getAttribute('aria-disabled') !== 'true'
    );
    const pressed = button ? getPressedState(button) : null;
    const tried = options && options.tried && typeof options.tried.has === 'function' ?
      options.tried : null;
    const hasTried = (method) => Boolean(tried && tried.has(method));
    const markTried = (method) => {
      if (tried && typeof tried.add === 'function') tried.add(method);
    };

    // Stage 1: When the CC button is mounted and explicitly pressed, click it
    // and return immediately so async player updates can settle before any
    // fallback runs on a subsequent poll tick.
    if (buttonUsable && pressed === true && !hasTried('button')) {
      markTried('button');
      if (activateCaptionsButton(button)) return 'button';
    }

    // Stage 2: Idempotent player API disable works even when TVHTML5 controls
    // are hidden, without unloading the captions module so users can re-enable
    // subtitles immediately afterwards.
    if (player && typeof player.setOption === 'function' && !hasTried('playerApi')) {
      markTried('playerApi');
      try {
        player.setOption('captions', 'track', {});
        return 'playerApi';
      } catch (_) {
        // Fall through to textTracks / button fallback on failure.
      }
    }

    // Stage 3: Disable any showing native <video> textTracks directly.
    if (!hasTried('textTracks') && disableTextTracks()) {
      markTried('textTracks');
      return 'textTracks';
    }

    // Stage 4: Button fallback if neither player API nor textTracks acted.
    if (buttonUsable && !hasTried('button')) {
      markTried('button');
      if (activateCaptionsButton(button)) return 'button';
    }

    return false;
  }
  function isCaptionTarget(target) {
    // Cobalt's internal onSelect may be reached through OK instead of a click.
    for (let node = target; node && node !== doc; node = node.parentElement) {
      const tag = String(node.tagName || '').toLowerCase();
      const idomkey = typeof node.getAttribute === 'function' ?
        String(node.getAttribute('idomkey') || '') : '';
      if (tag === 'ytlr-captions-button' ||
          tag.indexOf('ytlr-caption') === 0 ||
          idomkey === 'TRANSPORT_CONTROLS_BUTTON_TYPE_CAPTIONS' ||
          /caption/i.test(idomkey)) return true;
    }
    return false;
  }
  function isElementVisible(el) {
    if (!el) return false;
    const view = doc && doc.defaultView;
    for (let node = el; node && node !== doc; node = node.parentElement) {
      if (node.hidden === true) return false;
      if (typeof node.hasAttribute === 'function' && node.hasAttribute('hidden')) {
        return false;
      }
      if (typeof node.getAttribute === 'function' &&
          node.getAttribute('aria-hidden') === 'true') {
        return false;
      }
      if (node.style) {
        if (node.style.display === 'none' ||
            node.style.visibility === 'hidden' ||
            node.style.visibility === 'collapse') {
          return false;
        }
        if (node.style.opacity === '0' || node.style.opacity === 0) {
          return false;
        }
      }
      if (view && typeof view.getComputedStyle === 'function') {
        try {
          const cs = view.getComputedStyle(node);
          if (cs) {
            if (cs.display === 'none' ||
                cs.visibility === 'hidden' ||
                cs.visibility === 'collapse') {
              return false;
            }
            if (cs.opacity !== '' && cs.opacity !== undefined &&
                Number(cs.opacity) === 0) {
              return false;
            }
          }
        } catch (_) {
          // Ignore partial mocks where getComputedStyle rejects fake nodes.
        }
      }
    }
    if (typeof el.getBoundingClientRect === 'function') {
      try {
        const rect = el.getBoundingClientRect();
        if (rect && (rect.width <= 0 || rect.height <= 0)) return false;
      } catch (_) {
        // Ignore transient layout errors.
      }
    }
    return true;
  }
  function hasFocusMarker(el) {
    if (!el) return false;
    if (typeof el.getAttribute === 'function') {
      if (el.getAttribute('aria-selected') === 'true') return true;
      const focusedAttr = el.getAttribute('focused');
      if (focusedAttr !== null && focusedAttr !== undefined &&
          focusedAttr !== 'false') return true;
    }
    const cls = String(el.className || '');
    return /\bfocused\b|--focused\b/i.test(cls);
  }
  function hasVisibleFocusedDescendant(root) {
    if (typeof root.querySelectorAll === 'function') {
      const items = root.querySelectorAll(
        '[aria-selected="true"], [focused], .focused, [class*="--focused"]'
      );
      if (items && typeof items.length === 'number') {
        for (let i = 0; i < items.length; i += 1) {
          if (hasFocusMarker(items[i]) && isElementVisible(items[i])) return true;
        }
      }
      return false;
    }
    if (typeof root.querySelector === 'function') {
      const item = root.querySelector(
        '[aria-selected="true"], [focused], .focused, [class*="--focused"]'
      );
      if (item && hasFocusMarker(item) && isElementVisible(item)) return true;
    }
    return false;
  }
  function hasFocusedNonCaptionControl() {
    if (typeof doc.querySelectorAll !== 'function') return false;
    const focusedNodes = doc.querySelectorAll(
      '[focused], .focused, [class*="--focused"]'
    );
    if (!focusedNodes || typeof focusedNodes.length !== 'number') return false;
    for (let i = 0; i < focusedNodes.length; i += 1) {
      const node = focusedNodes[i];
      if (node && hasFocusMarker(node) && isElementVisible(node) &&
          !isCaptionTarget(node)) {
        return true;
      }
    }
    return false;
  }
  return {
    getPlayer: () => getPlayer(doc),
    read,
    activate() {
      const button = getCaptionsButton(doc);
      if (!button || button.hasAttribute('disabled') ||
          button.getAttribute('aria-disabled') === 'true') return false;
      return activateCaptionsButton(button);
    },
    deactivate,
    isCaptionTarget,
    isCaptionFocused() {
      try {
        const active = doc.activeElement;
        const hasSpecificActive = Boolean(
          active && active !== doc.body && active !== doc.documentElement
        );
        if (hasSpecificActive) {
          return isCaptionTarget(active) && isElementVisible(active);
        }

        if (hasFocusedNonCaptionControl()) return false;

        const button = getCaptionsButton(doc);
        if (button && isElementVisible(button)) {
          if (hasFocusMarker(button)) return true;
          for (let node = button.parentElement; node && node !== doc;
               node = node.parentElement) {
            const tag = String(node.tagName || '').toLowerCase();
            if (tag === 'ytlr-captions-button' ||
                (typeof node.getAttribute === 'function' &&
                 node.getAttribute('idomkey') === 'TRANSPORT_CONTROLS_BUTTON_TYPE_CAPTIONS')) {
              if (hasFocusMarker(node) && isElementVisible(node)) return true;
              break;
            }
          }
          if (hasVisibleFocusedDescendant(button)) return true;
        }

        const sidesheetSelector =
          'ytlr-captions-menu, ytlr-captions-options, ytlr-captions-settings-view, ytlr-animated-overlay [idomkey*="CAPTION"]';
        const candidates = [];
        if (typeof doc.querySelectorAll === 'function') {
          const matched = doc.querySelectorAll(sidesheetSelector);
          if (matched && typeof matched.length === 'number') {
            for (let i = 0; i < matched.length; i += 1) {
              candidates.push(matched[i]);
            }
          }
        } else if (typeof doc.querySelector === 'function') {
          const single = doc.querySelector(sidesheetSelector);
          if (single) candidates.push(single);
        }

        for (let i = 0; i < candidates.length; i += 1) {
          const menu = candidates[i];
          if (!menu || !isCaptionTarget(menu) || !isElementVisible(menu)) {
            continue;
          }
          if (hasFocusMarker(menu) || hasVisibleFocusedDescendant(menu)) {
            return true;
          }
        }
      } catch (_) {
        // Ignore partial DOM mocks or transient teardown errors.
      }
      return false;
    }
  };
}

export function isSubtitleShortcut(evt) {
  if (!evt || evt.type !== 'keydown' || evt.repeat) return false;
  if (isEditableTarget(evt.target) || !isPlayerPage()) return false;

  return (
    evt.key === '0' ||
    evt.code === 'Digit0' ||
    evt.keyCode === 48 ||
    evt.which === 48
  );
}

export function toggleSubtitles(notify) {
  const showNotification =
    typeof notify === 'function' ? notify : () => {};

  if (!document.querySelector('video')) return false;

  // A manual shortcut takes precedence over any pending automatic attempt.
  if (typeof window !== 'undefined' && typeof window.__ytafCancelAutoSubtitles === 'function') {
    window.__ytafCancelAutoSubtitles();
  }
  const player = getPlayer();
  return toggleWhenButtonIsReady(player, showNotification);
}
