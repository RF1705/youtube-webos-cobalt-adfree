import { createOembedClient, extractVideoIdFromElement, isElementVisibleInViewport } from './original-titles.mjs';

// AiSList by Override92, CC BY-NC 4.0. No list data is bundled.
const ROOT = 'https://raw.githubusercontent.com/Override92/AiSList/main/AiSList/';
const CHANNEL = /^UC[\w-]{22}$/;
const DAY = 86400000;

export function parseList(raw) {
  const entries = new Set();
  for (const line of raw.split('\n')) {
    const key = line.trim();
    if (CHANNEL.test(key)) entries.add(key);
    else if (key.startsWith('@')) {
      const handle = handleKey(key);
      if (handle) entries.add(handle);
    }
  }
  return entries;
}

function renderer(item) {
  const card = item?.richItemRenderer?.content || item;
  const video = card?.lockupViewModel || card?.tileRenderer || card?.videoRenderer ||
    card?.compactVideoRenderer || card?.gridVideoRenderer;
  if (video?.contentType && !/^(TILE|LOCKUP)_CONTENT_TYPE_VIDEO$/.test(video.contentType)) return null;
  return video;
}

function handleKey(value) {
  try {
    const key = decodeURIComponent(value);
    return /^@[^/?#\s]+$/.test(key) ? key.toLowerCase() : null;
  } catch { return null; }
}

function authorKey(url) {
  if (typeof url !== 'string') return null;
  const path = url.replace(/^https:\/\/(?:www\.)?youtube\.com\//, '/').split(/[?#]/)[0].replace(/\/$/, '');
  const id = path.startsWith('/channel/') && path.slice(9);
  return CHANNEL.test(id) ? id : path.startsWith('/@') ? handleKey(path.slice(1)) : null;
}

function identity(video) {
  const ids = new Set();
  const handles = new Set();
  function add(value) {
    if (CHANNEL.test(value)) ids.add(value);
    else if (value?.startsWith?.('@')) handles.add(value);
  }
  function owner(node, depth) {
    if (!node || typeof node !== 'object' || depth > 12) return;
    add(node.channelId);
    add(node.browseEndpoint?.browseId);
    add(authorKey(node.browseEndpoint?.canonicalBaseUrl));
    add(authorKey(node.commandMetadata?.webCommandMetadata?.url));
    if (node.navigationEndpoint?.browseEndpoint) add(handleKey(node.text));
    for (const key of Object.keys(node)) {
      if (!/^(title|description|thumbnail|watchEndpoint|playlist|videoRenderer|tileRenderer)$/.test(key))
        owner(node[key], depth + 1);
    }
  }
  add(video.channelId);
  for (const key of ['ownerText', 'shortBylineText', 'longBylineText', 'metadata',
    'channelThumbnailSupportedRenderers', 'onLongPressCommand', 'menu']) owner(video[key], 0);
  owner(video.rendererContext?.commandContext, 0);
  if (ids.size > 1 || handles.size > 1) return {};
  return { id: [...ids][0], handle: [...handles][0] };
}

function blocked({id, handle}, lists, allowed) {
  if (id && allowed.has(id)) return false;
  // A handle alone cannot rule out an ID-based exception.
  if (!id && allowed.size) return false;
  return lists.some(list => (id && list.has(id)) || (handle && list.has(handle)));
}

export function filterAiVideos(response, lists, exceptions, register) {
  if ((!register && !lists.length) || response?.videoDetails || response?.streamingData) return;
  const allowed = new Set((Array.isArray(exceptions) ? exceptions : []).map(item => item?.id));
  // Skip unclassified continuations, subscriptions, libraries and playlists.
  const contents = response?.contents;
  const home = response?.currentVideoEndpoint?.browseEndpoint?.browseId ||
    response?.endpoint?.browseEndpoint?.browseId || response?.responseContext?.webResponseContextExtensionData?.ytConfigData?.browseId;
  const root = contents?.twoColumnSearchResultsRenderer?.primaryContents ||
    contents?.sectionListRenderer?.contents?.find(item => item?.searchResultsRenderer)?.searchResultsRenderer ||
    contents?.tvSearchResultsRenderer || contents?.singleColumnSearchResultsRenderer ||
    contents?.twoColumnWatchNextResults?.secondaryResults ||
    contents?.singleColumnWatchNextResults?.pivot ||
    (home === 'FEwhat_to_watch' && contents) ||
    (!home && (contents?.tvSurfaceContentRenderer || contents?.sectionListRenderer ||
      contents?.tvBrowseRenderer || response?.continuationContents || response?.onResponseReceivedActions));
  function visit(node, depth) {
    if (!node || typeof node !== 'object' || node.ytafVideoQueueShelf || depth > 32) return;
    if (Array.isArray(node)) {
      let kept = 0;
      for (const item of node) {
        const video = renderer(item);
        // Keep TV cards in YouTube's model so toggling an exception can restore them.
        if (video && register && (item?.tileRenderer || item?.lockupViewModel ||
            item?.richItemRenderer?.content?.lockupViewModel)) register(video);
        else if (video && blocked(identity(video), lists, allowed)) continue;
        node[kept++] = item;
        visit(item, depth + 1);
      }
      node.length = kept;
    } else {
      for (const key of Object.keys(node)) {
        if (!/playlist|autoplay|queue|menuRenderer|Endpoint|trackingParams/i.test(key)) visit(node[key], depth + 1);
      }
    }
  }
  visit(root, 0);
}

export function installAiSList(win, read) {
  if (win.__ytafAiFilter) return;
  const cache = new Map();
  const doc = win.document;
  const live = Boolean(doc?.querySelectorAll && win.setTimeout);
  const known = new WeakMap();
  const tracked = new Map();
  const videos = new Map();
  const pending = new Set();
  const client = createOembedClient({win, authorUrlOnly: true, maxConcurrent: 2,
    isEnabled: () => !!read('enableAiSList')});
  const lists = () => Array.from(cache.values(), state => state.entries).filter(Boolean);
  let timer = null;
  let previousStatus = '';
  function remember(map, key, value) {
    if (!key) return;
    map.set(key, value);
    if (map.size > 600) map.delete(map.keys().next().value);
  }
  function register(video) {
    const owner = identity(video);
    known.set(video, owner);
    remember(tracked, video.trackingParams, owner);
    remember(videos, extractVideoIdFromElement({data: video}), owner);
  }
  function resolve(videoId) {
    if (pending.has(videoId) || pending.size >= 8 || client.getCached(videoId).hit) return;
    pending.add(videoId);
    const done = () => { pending.delete(videoId); schedule(); };
    client.lookup(videoId, {visible: true}).then(done, done);
  }
  function refresh() {
    timer = null;
    const active = lists();
    const allowed = new Set((read('aiSListExcludedChannels') || []).map(item => item.id));
    let hidden = 0, checked = 0, identified = 0;
    const route = win.location?.hash || '';
    const protectedPage = /subscriptions|library|history|playlist|watch_later|channel\//i.test(route);
    const onFeed = /search|home|watch|FEwhat_to_watch/i.test(route);
    for (const tile of doc.querySelectorAll('ytlr-tile-renderer, yt-lockup-view-model')) {
      let hide = false;
      try {
        const data = tile.__instance?.props?.data || tile.data || tile.__data?.data || tile.__data;
        const video = data?.tileRenderer || data?.lockupViewModel || data;
        const videoId = extractVideoIdFromElement(tile);
        const match = known.get(video) || tracked.get(video?.trackingParams) || videos.get(videoId);
        const shelf = tile.closest?.('ytlr-shelf-renderer');
        const shelfData = shelf?.__instance?.props?.data || shelf?.data;
        const queued = shelfData?.ytafVideoQueueShelf || shelfData?.shelfRenderer?.ytafVideoQueueShelf;
        if (active.length && !queued && !protectedPage && (match || (videoId && onFeed)) &&
            !tile.closest?.('ytlr-playlist-panel-renderer, ytlr-guide-renderer')) {
          checked++;
          const owner = match || (video ? identity(video) : {});
          let id = owner.id;
          let handle = owner.handle;
          if (!id && videoId) {
            id = win.__ytafSponsorChannels?.find(item => item.videoId === videoId)?.id;
            const key = authorKey(client.getCached(videoId).title);
            if (CHANNEL.test(key)) id = key;
            else if (key) handle = key;
            if (!id && (!handle || allowed.size) && isElementVisibleInViewport(tile, win)) resolve(videoId);
          }
          if (id || handle) identified++;
          hide = blocked({id, handle}, active, allowed);
        }
      } catch { /* Recycled or unreadable cards should remain visible. */ }
      if (hide) hidden++;
      if (tile.hasAttribute('data-ytaf-ai-hidden') !== hide) {
        if (hide) tile.setAttribute('data-ytaf-ai-hidden', '');
        else tile.removeAttribute('data-ytaf-ai-hidden');
      }
    }
    const status = {
      count: active.reduce((sum, list) => sum + list.size, 0), hidden, checked, identified,
      loading: Array.from(cache.values()).some(state => state.request),
      error: Array.from(cache.values()).find(state => state.error)?.error
    };
    const key = JSON.stringify(status);
    if (previousStatus !== key) {
      previousStatus = key;
      win.__ytafAiStatus = status;
      doc.dispatchEvent(new win.CustomEvent('ytaf-aislist-status'));
    }
  }
  function schedule() {
    if (live && timer === null) timer = win.setTimeout(refresh, 120);
  }
  let observer;
  function sync() {
    if (!read('enableAiSList')) client.cancelPending();
    if (live && win.MutationObserver && doc.documentElement) {
      if (!read('enableAiSList')) {
        observer?.disconnect();
        observer = null;
      } else if (!observer) {
        observer = new win.MutationObserver(schedule);
        observer.observe(doc.documentElement, {childList: true, subtree: true, attributes: true,
          attributeFilter: ['src', 'aria-label']});
      }
    }
    schedule();
    for (const type of ['blocklist', 'blocklist_channelids', 'warnlist', 'warnlist_channelids']) {
      const current = cache.get(type);
      if (!read('enableAiSList') || (type.startsWith('warnlist') && !read('aiSListWarn'))) {
        cache.delete(type);
        current?.request?.abort();
        continue;
      }
      if (current?.request || current?.next > Date.now()) continue;
      const state = current || {};
      cache.set(type, state);
      state.next = Date.now() + 3600000;
      try {
        const xhr = new win.XMLHttpRequest();
        state.error = '';
        state.request = xhr;
        xhr.open('GET', ROOT + 'aislist_' + type + '.txt', true);
        xhr.timeout = 30000;
        xhr.onload = () => {
          state.error = xhr.status === 200 ? 'Invalid list' : 'HTTP ' + xhr.status;
          if (xhr.status !== 200 || !xhr.responseText || xhr.responseText.length > 8000000) return;
          const entries = parseList(xhr.responseText);
          if (!entries.size) return;
          state.error = '';
          state.entries = entries;
          schedule();
          state.next = Date.now() + DAY;
        };
        xhr.onerror = xhr.ontimeout = () => { state.error = 'Network error'; };
        xhr.onloadend = () => { state.request = null; schedule(); };
        xhr.send();
      } catch {
        state.error = 'Network error';
        state.request = null;
      }
    }
  }
  win.__ytafAiFilter = response => {
    filterAiVideos(response, lists(), read('aiSListExcludedChannels'), live ? register : null);
    if (cache.size) schedule();
  };
  win.addEventListener('ytaf-config-changed', event => {
    if (event.detail?.key === 'aiSListExcludedChannels') schedule();
    if (['enableAiSList', 'aiSListWarn'].includes(event.detail?.key)) sync();
  });
  win.setInterval(sync, 3600000);
  sync();
}
