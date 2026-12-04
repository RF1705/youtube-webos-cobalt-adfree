// A shared link (webOS relaunch with a contentTarget) reaches a running app as
// a Cobalt deep link: h5vcc.runtime.onDeepLink fires, the page stays visible,
// and no DOM event tells our scripts about it. Wrap the listeners YouTube
// registers there so each incoming link is announced as a 'ytaf-deep-link'
// DOM event before YouTube handles it.
//
// No listener of our own is added: Cobalt stashes a link while no listener is
// registered and hands it to YouTube's startup code later; an early listener
// of ours would take that link away from YouTube.

export const DEEP_LINK_EVENT = 'ytaf-deep-link';

function announce(doc, link) {
  let event;
  try {
    event = new CustomEvent(DEEP_LINK_EVENT, { detail: { link } });
  } catch (err) {
    event = doc.createEvent('CustomEvent');
    event.initCustomEvent(DEEP_LINK_EVENT, false, false, { link });
  }
  doc.dispatchEvent(event);
}

export function wrapDeepLinkListeners(target, doc) {
  if (!target || typeof target.addListener !== 'function') return false;
  if (target.__ytafDeepLinkWrapped) return true;

  const originalAdd = target.addListener;
  const originalRemove =
    typeof target.removeListener === 'function' ? target.removeListener : null;
  const wrappers = new Map();

  try {
    target.addListener = function addListener(listener) {
      if (typeof listener !== 'function') {
        return originalAdd.apply(this, arguments);
      }
      let wrapped = wrappers.get(listener);
      if (!wrapped) {
        wrapped = function ytafDeepLinkListener(link) {
          try {
            announce(doc, link);
          } catch (err) {
            console.warn('[ytaf] Deep link announcement failed:', err);
          }
          return listener.apply(this, arguments);
        };
        wrappers.set(listener, wrapped);
      }
      return originalAdd.call(this, wrapped);
    };
    if (originalRemove) {
      target.removeListener = function removeListener(listener) {
        return originalRemove.call(this, wrappers.get(listener) || listener);
      };
    }
    target.__ytafDeepLinkWrapped = true;
    return true;
  } catch (err) {
    console.warn('[ytaf] Could not hook h5vcc deep links:', err);
    return false;
  }
}

function tryInstall(win) {
  try {
    const runtime = win.h5vcc && win.h5vcc.runtime;
    return Boolean(
      runtime && wrapDeepLinkListeners(runtime.onDeepLink, win.document)
    );
  } catch (err) {
    console.warn('[ytaf] h5vcc.runtime is not accessible:', err);
    return false;
  }
}

// The early preload runs right after Cobalt creates the window, but Cobalt
// injects window.h5vcc in a task it posts for afterwards. A zero-delay timer
// set now runs after that task and long before YouTube's scripts arrive from
// the network, so retry briefly until h5vcc is there.
export function installDeepLinkHook(win, retryMs = 25, giveUpMs = 30000) {
  if (tryInstall(win)) return true;
  if (typeof win.setTimeout !== 'function') return false;

  const deadline = Date.now() + giveUpMs;
  const retry = () => {
    if (tryInstall(win)) {
      console.info('[ytaf] Deep link hook installed');
      return;
    }
    if (Date.now() < deadline) win.setTimeout(retry, retryMs);
  };
  win.setTimeout(retry, 0);
  return false;
}
