export const ORIGINAL_VIDEO_TITLES_CONFIG_KEY = 'enableOriginalVideoTitles';

export const DEFAULT_MAX_CONCURRENT = 3;
export const DEFAULT_FETCH_TIMEOUT_MS = 8000;
export const DEFAULT_CACHE_LIMIT = 1000;
export const DEFAULT_BASE_BACKOFF_MS = 2000;
export const DEFAULT_MAX_BACKOFF_MS = 60000;
export const DEFAULT_TRANSIENT_RETRY_DELAY_MS = 3000;
export const DEFAULT_MAX_RATE_LIMIT_RETRIES = 3;
export const DEFAULT_SCAN_DEBOUNCE_MS = 120;

const VIDEO_ID_EXACT_RE = /^[A-Za-z0-9_-]{11}$/;
const VIDEO_ID_IN_URL_RE =
  /(?:\/vi(?:_webp)?\/|\/shorts\/|[?&;#](?:v|videoID)=)([A-Za-z0-9_-]{11})(?=[/?&#.;]|$)/;
const BACKGROUND_URL_RE = /url\(["']?([^"')]+)["']?\)/;
const OEMBED_ENDPOINT = 'https://www.youtube.com/oembed?format=json&url=';
const WATCH_URL_PREFIX = 'https://www.youtube.com/watch?v=';

export function isValidVideoId(id) {
  return typeof id === 'string' && VIDEO_ID_EXACT_RE.test(id);
}

export function buildOembedUrl(videoId) {
  return OEMBED_ENDPOINT + encodeURIComponent(WATCH_URL_PREFIX + videoId);
}

export function parseRetryAfterMs(
  headerValue,
  nowMs = Date.now(),
  maxBackoffMs = DEFAULT_MAX_BACKOFF_MS
) {
  if (headerValue === null || headerValue === undefined) {
    return null;
  }
  const trimmed = String(headerValue).trim();
  if (!trimmed) {
    return null;
  }

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) {
      return null;
    }
    return Math.min(Math.max(0, Math.round(seconds * 1000)), maxBackoffMs);
  }

  const timestamp = Date.parse(trimmed);
  if (Number.isFinite(timestamp)) {
    return Math.min(Math.max(0, timestamp - nowMs), maxBackoffMs);
  }

  return null;
}

export function extractVideoIdFromUrl(url, thumbOwnerFn) {
  if (!url) {
    return null;
  }
  const str = String(url);
  if (typeof thumbOwnerFn === 'function') {
    try {
      const owned = thumbOwnerFn(str);
      if (isValidVideoId(owned)) {
        return owned;
      }
    } catch (err) {
      // Ignore owner lookup failures.
    }
  }
  const match = VIDEO_ID_IN_URL_RE.exec(str);
  return match && isValidVideoId(match[1]) ? match[1] : null;
}

function getAttr(el, name) {
  if (!el || typeof el.getAttribute !== 'function') {
    return '';
  }
  try {
    return el.getAttribute(name) || '';
  } catch (err) {
    return '';
  }
}

function extractBackgroundUrl(el) {
  const bg = el && el.style ? el.style.backgroundImage : '';
  if (!bg) {
    return '';
  }
  const match = BACKGROUND_URL_RE.exec(bg);
  return match ? match[1] : bg;
}

function extractVideoIdFromThumbContainer(thumbEl, thumbOwnerFn) {
  if (!thumbEl) {
    return null;
  }
  const bgUrl = extractBackgroundUrl(thumbEl);
  if (bgUrl) {
    const fromBg = extractVideoIdFromUrl(bgUrl, thumbOwnerFn);
    if (fromBg) {
      return fromBg;
    }
  }
  const directSrc = thumbEl.src || getAttr(thumbEl, 'src') || getAttr(thumbEl, 'href') || '';
  if (directSrc) {
    const fromDirect = extractVideoIdFromUrl(directSrc, thumbOwnerFn);
    if (fromDirect) {
      return fromDirect;
    }
  }
  if (typeof thumbEl.querySelector === 'function') {
    const img = thumbEl.querySelector('img');
    const src = (img && (img.src || getAttr(img, 'src'))) || '';
    if (src) {
      const fromImg = extractVideoIdFromUrl(src, thumbOwnerFn);
      if (fromImg) {
        return fromImg;
      }
    }
  }
  return null;
}

const ALLOWED_VIDEO_CONTENT_TYPES = new Set([
  'TILE_CONTENT_TYPE_VIDEO',
  'TILE_CONTENT_TYPE_SHORTS',
  'TILE_CONTENT_TYPE_SHORT',
  'LOCKUP_CONTENT_TYPE_VIDEO',
  'LOCKUP_CONTENT_TYPE_SHORT',
  'LOCKUP_CONTENT_TYPE_SHORTS'
]);

const SHORTS_ENTITY_ID_RE = /(?:^|-)([A-Za-z0-9_-]{11})$/;

const TILE_CONTAINER_SELECTOR =
  'ytlr-tile-renderer, yt-lockup-view-model, ytm-shorts-lockup-view-model, ytm-shorts-lockup-view-model-v2, yt-shorts-lockup-view-model, ytlr-reel-item-renderer';

function extractEndpointVideoId(endpoint) {
  if (!endpoint || typeof endpoint !== 'object') {
    return null;
  }
  const direct =
    endpoint.reelWatchEndpoint?.videoId ||
    endpoint.watchEndpoint?.videoId ||
    endpoint.innertubeCommand?.reelWatchEndpoint?.videoId ||
    endpoint.innertubeCommand?.watchEndpoint?.videoId;
  return isValidVideoId(direct) ? direct : null;
}

function inspectRendererData(data) {
  if (!data || typeof data !== 'object') {
    return { decided: false, videoId: null };
  }
  const contentType = data.contentType;
  if (contentType && !ALLOWED_VIDEO_CONTENT_TYPES.has(contentType)) {
    return { decided: true, videoId: null };
  }
  const contentId = data.contentId;
  if (contentId !== undefined && contentId !== null && contentId !== '') {
    return {
      decided: true,
      videoId: isValidVideoId(contentId) ? contentId : null
    };
  }
  if (isValidVideoId(data.videoId)) {
    return { decided: true, videoId: data.videoId };
  }
  const fromEndpoint =
    extractEndpointVideoId(data.onTap) ||
    extractEndpointVideoId(data.rendererContext?.commandContext?.onTap) ||
    extractEndpointVideoId(data.onSelectCommand) ||
    extractEndpointVideoId(data.navigationEndpoint);
  if (fromEndpoint) {
    return { decided: true, videoId: fromEndpoint };
  }
  if (typeof data.entityId === 'string') {
    const match = SHORTS_ENTITY_ID_RE.exec(data.entityId);
    if (match && isValidVideoId(match[1])) {
      return { decided: true, videoId: match[1] };
    }
  }
  return { decided: false, videoId: null };
}

export function extractVideoIdFromElement(container, thumbOwnerFn) {
  if (!container) {
    return null;
  }

  // 0. Guard playlists/mixes via attached component/renderer data: a playlist or mix
  // displays one video's thumbnail URL under a playlist title. If a contentId or
  // contentType is present, only valid 11-char video or Short entries are eligible.
  try {
    const instData =
      container.__instance &&
      container.__instance.props &&
      container.__instance.props.data;
    const fromInstance = inspectRendererData(instData);
    if (fromInstance.decided) {
      return fromInstance.videoId;
    }
  } catch (err) {
    // Ignore non-readable host properties.
  }

  try {
    const attachedData = container.data || container.__data;
    const fromAttached = inspectRendererData(attachedData);
    if (fromAttached.decided) {
      return fromAttached.videoId;
    }
  } catch (err) {
    // Ignore non-readable host properties.
  }

  // 1. Primary YouTube TV thumbnail containers:
  //    - ytlr-thumbnail-details (ytlr-tile-renderer on Cobalt 23 & 25)
  //    - thumbnail image / thumbnail (yt-lockup-view-model & Shorts lockups on Cobalt 25)
  if (typeof container.querySelector === 'function') {
    const thumbEl = container.querySelector('ytlr-thumbnail-details');
    const fromThumb = extractVideoIdFromThumbContainer(thumbEl, thumbOwnerFn);
    if (fromThumb) {
      return fromThumb;
    }

    const lockupThumbEl = container.querySelector('thumbnail image');
    const fromLockupThumb = extractVideoIdFromThumbContainer(
      lockupThumbEl,
      thumbOwnerFn
    );
    if (fromLockupThumb) {
      return fromLockupThumb;
    }

    const bareThumbEl = container.querySelector('thumbnail');
    const fromBareThumb = extractVideoIdFromThumbContainer(
      bareThumbEl,
      thumbOwnerFn
    );
    if (fromBareThumb) {
      return fromBareThumb;
    }
  }

  // 2. Explicit data attribute if present.
  const dataId =
    getAttr(container, 'data-video-id') ||
    (container.dataset && container.dataset.videoId) ||
    '';
  if (isValidVideoId(dataId)) {
    return dataId;
  }

  // 3. Fallback custom <image>, <a>, or <img> tags inside the tile/lockup (tag-only, Cobalt 23 safe).
  if (typeof container.querySelectorAll === 'function') {
    const customImages = container.querySelectorAll('image');
    for (let i = 0; i < customImages.length; i += 1) {
      const fromCustomImg = extractVideoIdFromThumbContainer(
        customImages[i],
        thumbOwnerFn
      );
      if (fromCustomImg) {
        return fromCustomImg;
      }
    }
    const links = container.querySelectorAll('a');
    for (let i = 0; i < links.length; i += 1) {
      const href = getAttr(links[i], 'href') || links[i].href || '';
      const fromHref = extractVideoIdFromUrl(href, thumbOwnerFn);
      if (fromHref) {
        return fromHref;
      }
    }
    const imgs = container.querySelectorAll('img');
    for (let i = 0; i < imgs.length; i += 1) {
      const src = imgs[i].src || getAttr(imgs[i], 'src') || '';
      const fromSrc = extractVideoIdFromUrl(src, thumbOwnerFn);
      if (fromSrc) {
        return fromSrc;
      }
    }
  }

  return null;
}

function isInsideThumbnailSubtree(el) {
  if (!el || typeof el.closest !== 'function') {
    return false;
  }
  try {
    return Boolean(
      el.closest(
        'thumbnail, ytlr-thumbnail-details, yt-thumbnail-view-model, yt-thumbnail-overlay-badge-view-model'
      )
    );
  } catch (err) {
    return false;
  }
}

function findFirstNonThumbnailText(container, selector) {
  if (!container || typeof container.querySelectorAll !== 'function') {
    return null;
  }
  const nodes = container.querySelectorAll(selector);
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i];
    if (
      node &&
      !isInsideThumbnailSubtree(node) &&
      String(node.textContent || '').trim()
    ) {
      return node;
    }
  }
  return null;
}

function findTileTitleElement(container) {
  if (!container || typeof container.querySelector !== 'function') {
    return null;
  }

  const tag = String(container.localName || container.tagName || '').toLowerCase();

  if (
    tag === 'ytm-shorts-lockup-view-model' ||
    tag === 'ytm-shorts-lockup-view-model-v2' ||
    tag === 'yt-shorts-lockup-view-model'
  ) {
    return (
      container.querySelector('h3 yt-core-attributed-string') ||
      container.querySelector('h3 yt-formatted-string') ||
      container.querySelector('h3 a') ||
      container.querySelector('h3') ||
      container.querySelector(
        'yt-lockup-metadata-view-model > yt-core-attributed-string'
      ) ||
      findFirstNonThumbnailText(
        container,
        'yt-core-attributed-string, yt-formatted-string'
      ) ||
      container.querySelector('yt-core-attributed-string') ||
      container.querySelector('yt-formatted-string')
    );
  }

  if (tag === 'ytlr-reel-item-renderer') {
    return (
      container.querySelector('ytlr-tile-metadata-renderer yt-formatted-string') ||
      container.querySelector('yt-formatted-string') ||
      container.querySelector('yt-core-attributed-string')
    );
  }

  if (tag === 'yt-lockup-view-model') {
    // Cobalt 25 YouTube TV Search & lockup rows (both regular videos and Shorts)
    // render the title as a direct yt-core-attributed-string child of
    // yt-lockup-metadata-view-model.
    const lockupTitle =
      container.querySelector(
        'yt-lockup-metadata-view-model > yt-core-attributed-string'
      ) ||
      container.querySelector(
        'yt-lockup-metadata-view-model yt-core-attributed-string'
      ) ||
      container.querySelector('h3 yt-formatted-string') ||
      container.querySelector('h3 a') ||
      container.querySelector('h3') ||
      container.querySelector('ytlr-tile-metadata-renderer yt-formatted-string') ||
      findFirstNonThumbnailText(container, 'yt-core-attributed-string');
    if (lockupTitle) {
      return lockupTitle;
    }
    if (typeof container.querySelectorAll === 'function') {
      const links = container.querySelectorAll('a');
      for (let i = 0; i < links.length; i += 1) {
        const href = getAttr(links[i], 'href') || links[i].href || '';
        const text = String(links[i].textContent || '').trim();
        if (text && extractVideoIdFromUrl(href)) {
          return links[i];
        }
      }
    }
    return null;
  }

  return (
    container.querySelector('ytlr-tile-metadata-renderer yt-formatted-string') ||
    container.querySelector(
      'ytlr-tile-metadata-renderer yt-core-attributed-string'
    ) ||
    container.querySelector(
      'yt-lockup-metadata-view-model > yt-core-attributed-string'
    )
  );
}

export function extractTileInfo(container, thumbOwnerFn) {
  if (!container) {
    return null;
  }
  const titleEl = findTileTitleElement(container);
  if (!titleEl) {
    return null;
  }
  const videoId = extractVideoIdFromElement(container, thumbOwnerFn);
  if (!videoId) {
    return null;
  }
  return { videoId, titleEl, container };
}

function isWatchPage(doc) {
  const classes = doc && doc.body && doc.body.classList;
  if (!classes || typeof classes.contains !== 'function') {
    return false;
  }
  return (
    classes.contains('WEB_PAGE_TYPE_WATCH') ||
    classes.contains('WEB_PAGE_TYPE_SHORTS')
  );
}

export function getActiveWatchVideoId(win, doc) {
  if (!isWatchPage(doc)) {
    return null;
  }
  const loc = win && win.location;
  const candidates = loc ? [loc.hash, loc.href, loc.search] : [];
  for (let i = 0; i < candidates.length; i += 1) {
    const id = extractVideoIdFromUrl(candidates[i]);
    if (id) {
      return id;
    }
  }
  try {
    const player =
      doc && typeof doc.getElementById === 'function'
        ? doc.getElementById('ytlr-player__player-container-player')
        : null;
    const playerVideoId =
      player && typeof player.getVideoData === 'function'
        ? player.getVideoData()?.video_id
        : null;
    if (isValidVideoId(playerVideoId)) {
      return playerVideoId;
    }
  } catch (err) {
    // Ignore player access errors.
  }
  const initialId = win?.ytInitialPlayerResponse?.videoDetails?.videoId;
  return isValidVideoId(initialId) ? initialId : null;
}

function isInsideDisallowedWatchSubtree(el) {
  if (!el || typeof el.closest !== 'function') {
    return false;
  }
  try {
    return Boolean(
      el.closest(
        'ytlr-video-owner-renderer, ytlr-channel-renderer, ytlr-button, button, yt-button-container, ytlr-factoid-renderer'
      )
    );
  } catch (err) {
    return false;
  }
}

export function extractWatchTitleEntries(win, doc) {
  const videoId = getActiveWatchVideoId(win, doc);
  if (!videoId || !doc || typeof doc.querySelectorAll !== 'function') {
    return [];
  }
  const entries = [];
  const seen = new Set();

  const hosts = doc.querySelectorAll(
    'ytlr-video-title-tray, ytlr-video-description-header-renderer, ytlr-reel-player-header-renderer'
  );
  for (let i = 0; i < hosts.length; i += 1) {
    const host = hosts[i];
    if (!host || typeof host.querySelectorAll !== 'function') {
      continue;
    }
    const strings = host.querySelectorAll(
      'yt-formatted-string, yt-core-attributed-string'
    );
    for (let j = 0; j < strings.length; j += 1) {
      const candidate = strings[j];
      if (
        !candidate ||
        seen.has(candidate) ||
        isInsideDisallowedWatchSubtree(candidate)
      ) {
        continue;
      }
      if (String(candidate.textContent || '').trim()) {
        seen.add(candidate);
        entries.push({
          videoId,
          titleEl: candidate,
          container: host,
          isWatch: true
        });
        break;
      }
    }
  }

  return entries;
}

export function isElementVisibleInViewport(el, win) {
  if (!el) {
    return false;
  }
  if (typeof el.getBoundingClientRect !== 'function') {
    return true;
  }
  try {
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return false;
    }
    const vw = (win && Number(win.innerWidth)) || 1920;
    const vh = (win && Number(win.innerHeight)) || 1080;
    return rect.bottom > 0 && rect.top < vh && rect.right > 0 && rect.left < vw;
  } catch (err) {
    return false;
  }
}

function defaultRequestOembed({
  win,
  url,
  timeoutMs,
  maxBackoffMs,
  now,
  setTimer,
  clearTimer
}) {
  if (!win || typeof win.XMLHttpRequest !== 'function') {
    return {
      promise: Promise.resolve({
        ok: false,
        status: 0,
        transient: true,
        reason: 'no-xhr'
      }),
      abort() {}
    };
  }

  const xhr = new win.XMLHttpRequest();
  let settled = false;
  let watchdog = null;

  let resolvePromise;
  const promise = new Promise((resolve) => {
    resolvePromise = resolve;
  });

  function finish(result) {
    if (settled) {
      return;
    }
    settled = true;
    if (watchdog !== null) {
      clearTimer(watchdog);
      watchdog = null;
    }
    resolvePromise(result);
  }

  watchdog = setTimer(() => {
    watchdog = null;
    try {
      xhr.abort();
    } catch (err) {
      // Ignore abort errors on Cobalt XHR implementations.
    }
    finish({ ok: false, status: 0, transient: true, reason: 'timeout' });
  }, timeoutMs + 250);

  try {
    xhr.open('GET', url, true);
    xhr.timeout = timeoutMs;
    xhr.onload = () => {
      const status = Number(xhr.status) || 0;
      if (status >= 200 && status < 300) {
        try {
          const parsed = JSON.parse(xhr.responseText || '{}');
          const title =
            parsed && typeof parsed.title === 'string'
              ? parsed.title.trim()
              : '';
          if (title) {
            finish({ ok: true, status, title, authorUrl: parsed.author_url });
          } else {
            finish({
              ok: false,
              status,
              permanent: true,
              reason: 'missing-title'
            });
          }
        } catch (err) {
          finish({
            ok: false,
            status,
            transient: true,
            reason: 'invalid-json'
          });
        }
        return;
      }

      if (status === 429) {
        let retryHeader = null;
        try {
          if (typeof xhr.getResponseHeader === 'function') {
            retryHeader = xhr.getResponseHeader('Retry-After');
          }
        } catch (err) {
          retryHeader = null;
        }
        finish({
          ok: false,
          status: 429,
          rateLimited: true,
          retryAfterMs: parseRetryAfterMs(retryHeader, now(), maxBackoffMs),
          reason: 'http-429'
        });
        return;
      }

      if (
        status === 400 ||
        status === 401 ||
        status === 403 ||
        status === 404
      ) {
        finish({
          ok: false,
          status,
          permanent: true,
          reason: 'http-' + status
        });
        return;
      }

      if (status >= 500 || status === 0) {
        finish({
          ok: false,
          status,
          transient: true,
          reason: 'http-' + status
        });
        return;
      }

      finish({
        ok: false,
        status,
        permanent: true,
        reason: 'http-' + status
      });
    };
    xhr.onerror = () =>
      finish({ ok: false, status: 0, transient: true, reason: 'network-error' });
    xhr.ontimeout = () =>
      finish({ ok: false, status: 0, transient: true, reason: 'timeout' });
    xhr.onabort = () =>
      finish({ ok: false, status: 0, aborted: true, reason: 'aborted' });
    xhr.send();
  } catch (err) {
    finish({ ok: false, status: 0, transient: true, reason: 'send-failed' });
  }

  return {
    promise,
    abort() {
      if (settled) {
        return;
      }
      if (watchdog !== null) {
        clearTimer(watchdog);
        watchdog = null;
      }
      try {
        xhr.abort();
      } catch (err) {
        // Ignore abort errors.
      }
      finish({ ok: false, status: 0, aborted: true, reason: 'aborted' });
    }
  };
}

export function createOembedClient(options) {
  const opts = options || {};
  const win = opts.win || (typeof window !== 'undefined' ? window : null);
  const isEnabled =
    typeof opts.isEnabled === 'function' ? opts.isEnabled : () => true;
  const maxConcurrent = Math.max(
    1,
    Number(opts.maxConcurrent) || DEFAULT_MAX_CONCURRENT
  );
  const timeoutMs = Math.max(
    100,
    Number(opts.timeoutMs) || DEFAULT_FETCH_TIMEOUT_MS
  );
  const cacheLimit = Math.max(1, Number(opts.cacheLimit) || DEFAULT_CACHE_LIMIT);
  const baseBackoffMs = Math.max(
    1,
    Number(opts.baseBackoffMs) || DEFAULT_BASE_BACKOFF_MS
  );
  const maxBackoffMs = Math.max(
    baseBackoffMs,
    Number(opts.maxBackoffMs) || DEFAULT_MAX_BACKOFF_MS
  );
  const transientRetryDelayMs = Math.max(
    1,
    Number(opts.transientRetryDelayMs) || DEFAULT_TRANSIENT_RETRY_DELAY_MS
  );
  const maxRateLimitRetries = Math.max(
    0,
    opts.maxRateLimitRetries !== undefined
      ? Number(opts.maxRateLimitRetries)
      : DEFAULT_MAX_RATE_LIMIT_RETRIES
  );
  const now = typeof opts.now === 'function' ? opts.now : () => Date.now();
  const setTimer =
    typeof opts.setTimer === 'function'
      ? opts.setTimer
      : (fn, ms) => setTimeout(fn, ms);
  const clearTimer =
    typeof opts.clearTimer === 'function'
      ? opts.clearTimer
      : (id) => clearTimeout(id);
  const requestOembed =
    typeof opts.requestOembed === 'function'
      ? opts.requestOembed
      : (url) =>
          defaultRequestOembed({
            win,
            url,
            timeoutMs,
            maxBackoffMs,
            now,
            setTimer,
            clearTimer
          });

  const cache = new Map();
  const pending = new Map();
  const queue = [];
  const activeAborts = new Set();

  let activeCount = 0;
  let nextOrder = 0;
  let generation = 0;
  let cooldownUntil = 0;
  let cooldownTimer = null;
  let rateLimitAttempts = 0;

  function getCached(videoId) {
    if (!cache.has(videoId)) {
      return { hit: false, title: null };
    }
    const entry = cache.get(videoId);
    // Promote on read for LRU eviction.
    cache.delete(videoId);
    cache.set(videoId, entry);
    return { hit: true, title: entry.title };
  }

  function setCache(videoId, entry) {
    if (cache.has(videoId)) {
      cache.delete(videoId);
    }
    cache.set(videoId, entry);
    while (cache.size > cacheLimit) {
      const oldestKey = cache.keys().next().value;
      cache.delete(oldestKey);
    }
  }

  function clearCooldownTimer() {
    if (cooldownTimer !== null) {
      clearTimer(cooldownTimer);
      cooldownTimer = null;
    }
  }

  function scheduleCooldownWakeup(delayMs) {
    clearCooldownTimer();
    const waitMs = Math.max(1, Math.ceil(delayMs));
    const gen = generation;
    cooldownTimer = setTimer(() => {
      cooldownTimer = null;
      if (gen !== generation || !isEnabled()) {
        return;
      }
      pump();
    }, waitMs);
  }

  function finishPending(videoId, title) {
    const item = pending.get(videoId);
    if (!item) {
      return;
    }
    if (item.retryTimer !== null) {
      clearTimer(item.retryTimer);
      item.retryTimer = null;
    }
    pending.delete(videoId);
    item.resolve(title);
  }

  function dequeueNext() {
    if (!queue.length) {
      return null;
    }
    let bestIdx = 0;
    for (let i = 1; i < queue.length; i += 1) {
      const candidate = queue[i];
      const best = queue[bestIdx];
      if (candidate.visible !== best.visible) {
        if (candidate.visible) {
          bestIdx = i;
        }
      } else if (candidate.order < best.order) {
        bestIdx = i;
      }
    }
    const item = queue.splice(bestIdx, 1)[0];
    item.queued = false;
    return item;
  }

  function startRequest(item) {
    const reqGen = generation;
    const url = buildOembedUrl(item.videoId);
    let handle;
    try {
      handle = requestOembed(url, {
        videoId: item.videoId,
        timeoutMs
      });
    } catch (err) {
      handle = {
        promise: Promise.resolve({
          ok: false,
          status: 0,
          transient: true,
          reason: 'request-threw'
        }),
        abort() {}
      };
    }

    const promise =
      handle && typeof handle.then === 'function'
        ? handle
        : handle && handle.promise && typeof handle.promise.then === 'function'
          ? handle.promise
          : Promise.resolve(handle);
    const abortFn =
      handle && typeof handle.abort === 'function' ? handle.abort : null;

    if (abortFn) {
      activeAborts.add(abortFn);
      item.abort = abortFn;
    }

    promise.then(
      (rawResult) => {
        if (abortFn) {
          activeAborts.delete(abortFn);
        }
        item.abort = null;
        activeCount = Math.max(0, activeCount - 1);

        const result = rawResult && typeof rawResult === 'object' ? rawResult : {};

        if (reqGen !== generation || !isEnabled() || result.aborted) {
          finishPending(item.videoId, null);
          return;
        }

        if (result.ok && typeof result.title === 'string' && result.title.trim()) {
          const title = opts.authorUrlOnly
            ? (typeof result.authorUrl === 'string' ? result.authorUrl : null)
            : result.title.trim();
          rateLimitAttempts = 0;
          setCache(item.videoId, { title, status: 'ok' });
          finishPending(item.videoId, title);
          pump();
          return;
        }

        if (result.rateLimited || result.status === 429) {
          rateLimitAttempts += 1;
          const expDelay = Math.min(
            baseBackoffMs * Math.pow(2, rateLimitAttempts - 1),
            maxBackoffMs
          );
          let delayMs = expDelay;
          if (
            typeof result.retryAfterMs === 'number' &&
            Number.isFinite(result.retryAfterMs)
          ) {
            delayMs = Math.min(Math.max(0, result.retryAfterMs), maxBackoffMs);
          } else if (
            result.retryAfter !== undefined &&
            result.retryAfter !== null
          ) {
            const parsedHeader = parseRetryAfterMs(
              result.retryAfter,
              now(),
              maxBackoffMs
            );
            if (parsedHeader !== null) {
              delayMs = parsedHeader;
            }
          }

          const targetCooldown = now() + delayMs;
          if (targetCooldown > cooldownUntil) {
            cooldownUntil = targetCooldown;
          }
          scheduleCooldownWakeup(cooldownUntil - now());

          if (item.rateLimitRetries < maxRateLimitRetries) {
            item.rateLimitRetries += 1;
            if (pending.get(item.videoId) === item && !item.queued) {
              item.queued = true;
              queue.push(item);
            }
          } else {
            finishPending(item.videoId, null);
          }
          return;
        }

        const status = Number(result.status) || 0;
        const isPermanent =
          Boolean(result.permanent) ||
          status === 400 ||
          status === 401 ||
          status === 403 ||
          status === 404 ||
          (result.ok && (!result.title || !String(result.title).trim()));

        if (isPermanent) {
          setCache(item.videoId, { title: null, status: 'negative' });
          finishPending(item.videoId, null);
          pump();
          return;
        }

        // Transient error (HTTP >= 500, timeout, network error): allow one delayed retry.
        if (item.transientRetries < 1) {
          item.transientRetries += 1;
          item.retryTimer = setTimer(() => {
            item.retryTimer = null;
            if (reqGen !== generation || !isEnabled()) {
              finishPending(item.videoId, null);
              return;
            }
            if (pending.get(item.videoId) === item && !item.queued) {
              item.queued = true;
              queue.push(item);
              pump();
            }
          }, transientRetryDelayMs);
          pump();
          return;
        }

        setCache(item.videoId, { title: null, status: 'negative' });
        finishPending(item.videoId, null);
        pump();
      },
      () => {
        if (abortFn) {
          activeAborts.delete(abortFn);
        }
        item.abort = null;
        activeCount = Math.max(0, activeCount - 1);

        if (reqGen !== generation || !isEnabled()) {
          finishPending(item.videoId, null);
          return;
        }

        if (item.transientRetries < 1) {
          item.transientRetries += 1;
          item.retryTimer = setTimer(() => {
            item.retryTimer = null;
            if (reqGen !== generation || !isEnabled()) {
              finishPending(item.videoId, null);
              return;
            }
            if (pending.get(item.videoId) === item && !item.queued) {
              item.queued = true;
              queue.push(item);
              pump();
            }
          }, transientRetryDelayMs);
          pump();
          return;
        }

        setCache(item.videoId, { title: null, status: 'negative' });
        finishPending(item.videoId, null);
        pump();
      }
    );
  }

  function pump() {
    if (!isEnabled() || !queue.length) {
      return;
    }
    const nowMs = now();
    if (nowMs < cooldownUntil) {
      if (cooldownTimer === null) {
        scheduleCooldownWakeup(cooldownUntil - nowMs);
      }
      return;
    }
    while (activeCount < maxConcurrent && queue.length && isEnabled()) {
      if (now() < cooldownUntil) {
        if (cooldownTimer === null) {
          scheduleCooldownWakeup(cooldownUntil - now());
        }
        break;
      }
      const next = dequeueNext();
      if (!next) {
        break;
      }
      if (pending.get(next.videoId) !== next) {
        continue;
      }
      activeCount += 1;
      startRequest(next);
    }
  }

  function enqueueItem(videoId, visible) {
    if (!isValidVideoId(videoId) || !isEnabled()) {
      return Promise.resolve(null);
    }
    const cached = getCached(videoId);
    if (cached.hit) {
      return Promise.resolve(cached.title);
    }
    const existing = pending.get(videoId);
    if (existing) {
      if (visible && !existing.visible) {
        existing.visible = true;
        existing.order = nextOrder;
        nextOrder += 1;
      }
      return existing.promise;
    }

    let resolveItem;
    const promise = new Promise((resolve) => {
      resolveItem = resolve;
    });

    const item = {
      videoId,
      visible: Boolean(visible),
      order: nextOrder,
      promise,
      resolve: resolveItem,
      transientRetries: 0,
      rateLimitRetries: 0,
      abort: null,
      retryTimer: null,
      queued: true
    };
    nextOrder += 1;
    pending.set(videoId, item);
    queue.push(item);
    return promise;
  }

  function lookup(videoId, lookupOptions) {
    const visible = Boolean(lookupOptions && lookupOptions.visible);
    const promise = enqueueItem(videoId, visible);
    pump();
    return promise;
  }

  function enqueueBatch(entries) {
    if (!Array.isArray(entries) || !entries.length || !isEnabled()) {
      return [];
    }
    const promises = entries.map((entry) =>
      enqueueItem(entry.videoId, Boolean(entry.visible))
    );
    pump();
    return promises;
  }

  function cancelPending() {
    generation += 1;
    clearCooldownTimer();
    cooldownUntil = 0;
    rateLimitAttempts = 0;
    queue.length = 0;

    const aborts = Array.from(activeAborts);
    activeAborts.clear();
    for (let i = 0; i < aborts.length; i += 1) {
      try {
        aborts[i]();
      } catch (err) {
        // Ignore abort errors.
      }
    }

    const pendingItems = Array.from(pending.values());
    pending.clear();
    for (let i = 0; i < pendingItems.length; i += 1) {
      const item = pendingItems[i];
      if (item.retryTimer !== null) {
        clearTimer(item.retryTimer);
        item.retryTimer = null;
      }
      item.resolve(null);
    }
    activeCount = 0;
  }

  function clearCache() {
    cache.clear();
  }

  function getStats() {
    return {
      cacheSize: cache.size,
      pendingCount: pending.size,
      activeCount,
      queueLength: queue.length,
      cooldownUntil,
      rateLimitAttempts
    };
  }

  return {
    lookup,
    enqueueBatch,
    getCached,
    cancelPending,
    clearCache,
    getStats
  };
}

function setNodeText(el, text) {
  const first = el.firstChild;
  if (first && first.nodeType === 3 && !first.nextSibling) {
    first.nodeValue = text;
  } else {
    el.textContent = text;
  }
}

export function installOriginalVideoTitles(options) {
  const opts = options || {};
  const readConfig = opts.readConfig;
  const targetDoc =
    opts.doc || (typeof document !== 'undefined' ? document : null);
  const targetWin =
    opts.win ||
    (targetDoc && targetDoc.defaultView) ||
    (typeof window !== 'undefined' ? window : null);

  if (typeof readConfig !== 'function' || !targetDoc) {
    return null;
  }

  const setTimer =
    typeof opts.setTimer === 'function'
      ? opts.setTimer
      : (fn, ms) => setTimeout(fn, ms);
  const clearTimer =
    typeof opts.clearTimer === 'function'
      ? opts.clearTimer
      : (id) => clearTimeout(id);
  const requestFrame =
    typeof opts.requestFrame === 'function'
      ? opts.requestFrame
      : targetWin && typeof targetWin.requestAnimationFrame === 'function'
        ? (fn) => targetWin.requestAnimationFrame(fn)
        : null;
  const cancelFrame =
    typeof opts.cancelFrame === 'function'
      ? opts.cancelFrame
      : targetWin && typeof targetWin.cancelAnimationFrame === 'function'
        ? (id) => targetWin.cancelAnimationFrame(id)
        : null;
  const scanDebounceMs =
    opts.scanDebounceMs !== undefined
      ? Math.max(0, Number(opts.scanDebounceMs))
      : DEFAULT_SCAN_DEBOUNCE_MS;

  let enabled = false;
  let activeGeneration = 0;
  let observer = null;
  let scanTimer = null;
  let scanFrame = null;
  let previousDeArrowUpdateHook = null;
  let deArrowHookAttached = false;

  // titleEl -> { videoId, fallbackTitle, appliedTitle }
  const trackedNodes = new Map();
  const selfMutatedNodes = new Set();

  const client = createOembedClient({
    win: targetWin,
    isEnabled: () => enabled,
    maxConcurrent: opts.maxConcurrent,
    timeoutMs: opts.timeoutMs,
    cacheLimit: opts.cacheLimit,
    baseBackoffMs: opts.baseBackoffMs,
    maxBackoffMs: opts.maxBackoffMs,
    transientRetryDelayMs: opts.transientRetryDelayMs,
    maxRateLimitRetries: opts.maxRateLimitRetries,
    now: opts.now,
    setTimer,
    clearTimer,
    requestOembed: opts.requestOembed
  });

  function getThumbOwnerFn() {
    if (typeof opts.getDeArrowThumbOwner === 'function') {
      return opts.getDeArrowThumbOwner;
    }
    if (targetWin && typeof targetWin.__ytafDeArrowThumbOwner === 'function') {
      return targetWin.__ytafDeArrowThumbOwner;
    }
    return null;
  }

  function getDeArrowStatus(videoId) {
    if (typeof opts.getDeArrowStatus === 'function') {
      return opts.getDeArrowStatus(videoId);
    }
    if (!readConfig('enableDeArrow') || !readConfig('enableDeArrowTitles')) {
      return 'inactive';
    }
    if (targetWin && typeof targetWin.__ytafDeArrowTitleStatus === 'function') {
      try {
        return targetWin.__ytafDeArrowTitleStatus(videoId);
      } catch (err) {
        return 'unknown';
      }
    }
    return 'unknown';
  }

  function writeTextSafely(el, text) {
    if (!el || el.textContent === text) {
      return false;
    }
    selfMutatedNodes.add(el);
    setNodeText(el, text);
    Promise.resolve().then(() => {
      selfMutatedNodes.delete(el);
    });
    return true;
  }

  function pruneDisconnectedNodes() {
    trackedNodes.forEach((_rec, el) => {
      if (el && el.isConnected === false) {
        trackedNodes.delete(el);
      }
    });
  }

  function applyOriginalTitle(titleEl, videoId, originalTitle) {
    if (!enabled || !titleEl || !originalTitle) {
      return false;
    }
    const currentText = String(titleEl.textContent || '');
    const existing = trackedNodes.get(titleEl);

    if (existing && existing.videoId === videoId) {
      if (currentText === originalTitle) {
        existing.appliedTitle = originalTitle;
        return false;
      }
      // If YouTube refreshed the node back to a non-applied title, preserve it as fallback.
      if (currentText !== existing.appliedTitle) {
        existing.fallbackTitle = currentText;
      }
      if (existing.fallbackTitle === originalTitle) {
        return false;
      }
      existing.appliedTitle = originalTitle;
      return writeTextSafely(titleEl, originalTitle);
    }

    if (currentText === originalTitle) {
      return false;
    }

    trackedNodes.set(titleEl, {
      videoId,
      fallbackTitle: currentText,
      appliedTitle: originalTitle
    });
    return writeTextSafely(titleEl, originalTitle);
  }

  function restoreAllTitles() {
    trackedNodes.forEach((rec, titleEl) => {
      if (!titleEl) {
        return;
      }
      // Only revert nodes that still display the title we applied (avoid clobbering
      // DeArrow titles or tiles recycled by YouTube for another video).
      if (titleEl.textContent === rec.appliedTitle) {
        writeTextSafely(titleEl, rec.fallbackTitle);
      }
    });
    trackedNodes.clear();
  }

  function clearScheduledScan() {
    if (scanTimer !== null) {
      clearTimer(scanTimer);
      scanTimer = null;
    }
    if (scanFrame !== null && cancelFrame) {
      cancelFrame(scanFrame);
      scanFrame = null;
    }
  }

  function stillMatchesEntry(entry, thumbOwnerFn) {
    if (!entry || !entry.titleEl) {
      return false;
    }
    if (entry.titleEl.isConnected === false) {
      return false;
    }
    if (entry.isWatch) {
      return getActiveWatchVideoId(targetWin, targetDoc) === entry.videoId;
    }
    if (entry.container) {
      const current = extractTileInfo(entry.container, thumbOwnerFn);
      if (current && current.videoId !== entry.videoId) {
        return false;
      }
    }
    return true;
  }

  function getResponseBridge() {
    if (opts.responseBridge && typeof opts.responseBridge === 'object') {
      return opts.responseBridge;
    }
    if (
      targetWin &&
      targetWin.__ytafOriginalTitlesBridge &&
      typeof targetWin.__ytafOriginalTitlesBridge === 'object'
    ) {
      return targetWin.__ytafOriginalTitlesBridge;
    }
    return null;
  }

  function applyTitleToResponses(videoId, title) {
    const bridge = getResponseBridge();
    if (bridge && typeof bridge.applyTitle === 'function') {
      try {
        bridge.applyTitle(videoId, title);
      } catch (err) {
        // Ignore bridge errors.
      }
    }
  }

  function unpatchResponseBridge() {
    const bridge = getResponseBridge();
    if (bridge && typeof bridge.unpatchResponses === 'function') {
      try {
        bridge.unpatchResponses();
      } catch (err) {
        // Ignore bridge errors.
      }
    }
  }

  function scan() {
    if (!enabled) {
      return;
    }
    pruneDisconnectedNodes();

    const thumbOwnerFn = getThumbOwnerFn();
    const candidates = [];
    const seenTitleEls = new Set();

    if (typeof targetDoc.querySelectorAll === 'function') {
      const tiles = targetDoc.querySelectorAll(TILE_CONTAINER_SELECTOR);
      for (let i = 0; i < tiles.length; i += 1) {
        const info = extractTileInfo(tiles[i], thumbOwnerFn);
        if (info && !seenTitleEls.has(info.titleEl)) {
          seenTitleEls.add(info.titleEl);
          candidates.push(info);
        }
      }
    }

    const watchEntries = extractWatchTitleEntries(targetWin, targetDoc);
    for (let i = 0; i < watchEntries.length; i += 1) {
      if (!seenTitleEls.has(watchEntries[i].titleEl)) {
        seenTitleEls.add(watchEntries[i].titleEl);
        candidates.push(watchEntries[i]);
      }
    }

    if (!candidates.length) {
      return;
    }

    const toFetch = [];
    const runGeneration = activeGeneration;

    for (let i = 0; i < candidates.length; i += 1) {
      const entry = candidates[i];
      const deArrowStatus = getDeArrowStatus(entry.videoId);

      if (deArrowStatus === 'crowdsourced') {
        const rec = trackedNodes.get(entry.titleEl);
        if (rec && rec.videoId === entry.videoId) {
          trackedNodes.delete(entry.titleEl);
        }
        continue;
      }

      if (deArrowStatus === 'pending') {
        continue;
      }

      const cached = client.getCached(entry.videoId);
      if (cached.hit) {
        if (cached.title) {
          applyTitleToResponses(entry.videoId, cached.title);
          applyOriginalTitle(entry.titleEl, entry.videoId, cached.title);
        }
        continue;
      }

      const visible =
        Boolean(entry.isWatch) ||
        isElementVisibleInViewport(entry.container || entry.titleEl, targetWin);
      toFetch.push({
        entry,
        videoId: entry.videoId,
        visible,
        index: i
      });
    }

    if (!toFetch.length) {
      return;
    }

    // Prioritize visible tiles ahead of off-screen tiles while keeping DOM order within each group.
    toFetch.sort((a, b) => {
      if (a.visible !== b.visible) {
        return a.visible ? -1 : 1;
      }
      return a.index - b.index;
    });

    const promises = client.enqueueBatch(toFetch);
    for (let i = 0; i < toFetch.length; i += 1) {
      const item = toFetch[i];
      const promise = promises[i];
      if (!promise || typeof promise.then !== 'function') {
        continue;
      }
      promise.then((title) => {
        if (!enabled || runGeneration !== activeGeneration || !title) {
          return;
        }
        const status = getDeArrowStatus(item.videoId);
        if (status === 'crowdsourced' || status === 'pending') {
          return;
        }
        applyTitleToResponses(item.videoId, title);
        if (!stillMatchesEntry(item.entry, getThumbOwnerFn())) {
          return;
        }
        applyOriginalTitle(item.entry.titleEl, item.videoId, title);
      });
    }
  }

  function scheduleScan() {
    if (!enabled || scanTimer !== null || scanFrame !== null) {
      return;
    }
    const run = () => {
      scanTimer = null;
      scanFrame = null;
      scan();
    };
    if (scanDebounceMs > 0) {
      scanTimer = setTimer(() => {
        scanTimer = null;
        if (!enabled) {
          return;
        }
        if (requestFrame) {
          scanFrame = requestFrame(run);
        } else {
          scan();
        }
      }, scanDebounceMs);
    } else if (requestFrame) {
      scanFrame = requestFrame(run);
    } else {
      scan();
    }
  }

  function isOwnSettingsContainer(node) {
    if (!node || typeof node.closest !== 'function') {
      return false;
    }
    try {
      return Boolean(node.closest('.ytaf-ui-container'));
    } catch (err) {
      return false;
    }
  }

  function handleMutations(records) {
    if (!enabled || !records || !records.length) {
      return;
    }
    for (let i = 0; i < records.length; i += 1) {
      const record = records[i];
      if (!record || !record.target) {
        continue;
      }
      if (selfMutatedNodes.has(record.target)) {
        continue;
      }
      if (isOwnSettingsContainer(record.target)) {
        continue;
      }
      scheduleScan();
      return;
    }
  }

  function handleKeydown() {
    if (enabled) {
      scheduleScan();
    }
  }

  function handleHashChange() {
    if (enabled) {
      scheduleScan();
    }
  }

  function handleDeArrowUpdate(videoId) {
    if (typeof previousDeArrowUpdateHook === 'function') {
      try {
        previousDeArrowUpdateHook(videoId);
      } catch (err) {
        // Ignore chained listener errors.
      }
    }
    if (enabled) {
      scheduleScan();
    }
  }

  function handleResponseUpdate() {
    if (enabled) {
      scheduleScan();
    }
  }

  function attachRuntime() {
    const root = targetDoc.body || targetDoc.documentElement;
    const MutationObs =
      (targetWin && targetWin.MutationObserver) ||
      (typeof MutationObserver === 'function' ? MutationObserver : null);

    if (MutationObs && root && !observer) {
      observer = new MutationObs(handleMutations);
      observer.observe(root, {
        childList: true,
        subtree: true
      });
    }

    if (typeof targetDoc.addEventListener === 'function') {
      targetDoc.addEventListener('keydown', handleKeydown, true);
    }
    if (targetWin && typeof targetWin.addEventListener === 'function') {
      targetWin.addEventListener('hashchange', handleHashChange, false);
    }
    if (targetWin && !deArrowHookAttached) {
      previousDeArrowUpdateHook =
        typeof targetWin.__ytafOnDeArrowTitleUpdate === 'function'
          ? targetWin.__ytafOnDeArrowTitleUpdate
          : null;
      targetWin.__ytafOnDeArrowTitleUpdate = handleDeArrowUpdate;
      deArrowHookAttached = true;
    }
    const bridge = getResponseBridge();
    if (bridge && typeof bridge.setOnResponseUpdate === 'function') {
      bridge.setOnResponseUpdate(handleResponseUpdate);
    }
  }

  function detachRuntime() {
    clearScheduledScan();
    if (observer) {
      observer.disconnect();
      observer = null;
    }
    if (typeof targetDoc.removeEventListener === 'function') {
      targetDoc.removeEventListener('keydown', handleKeydown, true);
    }
    if (targetWin && typeof targetWin.removeEventListener === 'function') {
      targetWin.removeEventListener('hashchange', handleHashChange, false);
    }
    if (targetWin && deArrowHookAttached) {
      if (targetWin.__ytafOnDeArrowTitleUpdate === handleDeArrowUpdate) {
        targetWin.__ytafOnDeArrowTitleUpdate = previousDeArrowUpdateHook || null;
      }
      previousDeArrowUpdateHook = null;
      deArrowHookAttached = false;
    }
    const bridge = getResponseBridge();
    if (bridge && typeof bridge.setOnResponseUpdate === 'function') {
      bridge.setOnResponseUpdate(null);
    }
  }

  function setEnabled(nextEnabled) {
    const want = Boolean(nextEnabled);
    if (want === enabled) {
      return enabled;
    }
    enabled = want;
    activeGeneration += 1;

    if (!enabled) {
      detachRuntime();
      client.cancelPending();
      unpatchResponseBridge();
      restoreAllTitles();
      return false;
    }

    attachRuntime();
    scan();
    return true;
  }

  function sync() {
    return setEnabled(Boolean(readConfig(ORIGINAL_VIDEO_TITLES_CONFIG_KEY)));
  }

  function onConfigChanged(event) {
    const key = event && event.detail && event.detail.key;
    if (key === ORIGINAL_VIDEO_TITLES_CONFIG_KEY) {
      sync();
      return;
    }
    if (
      enabled &&
      (key === 'enableDeArrow' || key === 'enableDeArrowTitles')
    ) {
      scheduleScan();
    }
  }

  if (typeof targetDoc.addEventListener === 'function') {
    targetDoc.addEventListener('ytaf-config-changed', onConfigChanged, true);
  }

  sync();

  return {
    sync,
    scan,
    isEnabled: () => enabled,
    client,
    dispose() {
      if (typeof targetDoc.removeEventListener === 'function') {
        targetDoc.removeEventListener(
          'ytaf-config-changed',
          onConfigChanged,
          true
        );
      }
      setEnabled(false);
      const bridge = getResponseBridge();
      if (bridge && typeof bridge.clearResolvedTitles === 'function') {
        bridge.clearResolvedTitles();
      }
      client.clearCache();
    }
  };
}
