import { stripFeedCards, compactWatchRows } from './ad-response-filter.mjs';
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
    card?.compactVideoRenderer || card?.gridVideoRenderer || card?.channelRenderer || card?.gridChannelRenderer;
  if (video?.contentType && !/^(TILE|LOCKUP)_CONTENT_TYPE_(VIDEO|CHANNEL)$/.test(video.contentType)) return null;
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
  add(video.contentId);
  owner(video.navigationEndpoint, 0);
  owner(video.onSelectCommand, 0);
  owner(video.onTap, 0);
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

function protectedFeed(route) {
  return /subscriptions|library|history|playlist|watch_later|channel\//i.test(route);
}

export function filterAiVideos(response, lists, exceptions, register, route = '') {
  if ((!register && !lists.length) || response?.videoDetails || response?.streamingData ||
      response?.playerResponse || !response) return 0;
  const allowed = new Set((Array.isArray(exceptions) ? exceptions : []).map(item => item.id));
  const contents = response.contents;
  const browse = response.currentBrowseEndpoint?.browseEndpoint?.browseId ||
    response.currentBrowseEndpoint?.browseId || response.browseEndpoint?.browseId ||
    response.endpoint?.browseEndpoint?.browseId || contents?.tvBrowseRenderer?.browseId || response.browseId;
  const pivot = contents?.singleColumnWatchNextResults?.pivot;
  const search = contents?.twoColumnSearchResultsRenderer?.primaryContents ||
    contents?.tvSearchResultsRenderer || contents?.singleColumnSearchResultsRenderer ||
    (contents?.sectionListRenderer?.targetId === 'search-feed' && contents);
  const target = pivot || search || contents?.twoColumnWatchNextResults?.secondaryResults;
  if (!target && (protectedFeed(browse || route) || CHANNEL.test(browse))) return 0;
  const root = target || (contents ? contents : response);
  let removed = 0;
  stripFeedCards(root, entry => {
    const card = renderer(entry);
    if (!card) return false;
    const owner = register ? register(card) : identity(card);
    if (!blocked(owner, lists, allowed)) return false;
    removed++;
    return true;
  });
  if (removed && pivot) compactWatchRows(pivot.sectionListRenderer);
  return removed;
}

// Cobalt virtualizes its rows. Only edit a mounted list if its native redraw
// method is available (same signature used by redrawQueueRows).
function redrawMethod(view) {
  for (let proto = Object.getPrototypeOf(view); proto && proto !== Object.prototype;
    proto = Object.getPrototypeOf(proto)) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      const method = Object.getOwnPropertyDescriptor(proto, key).value;
      if (key !== 'constructor' && typeof method === 'function' && !method.length &&
          /nextState:\s*this\.state\b/.test(Function.prototype.toString.call(method))) return method;
    }
  }
  return null;
}

function videoKey(card) {
  return extractVideoIdFromElement({data: card});
}

export function installAiSList(win, read) {
  if (win.__ytafAiFilter) return;
  const cache = new Map();
  const doc = win.document;
  const live = Boolean(doc?.querySelectorAll && win.setTimeout);
  const known = new WeakMap();
  const viewMethods = new WeakMap();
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
  let removed = 0;
  const snapshots = new WeakMap();
  function resolved(owner, videoId) {
    if (!videoId || owner.id) return owner;
    const id = win.__ytafSponsorChannels?.find(item => item.videoId === videoId)?.id;
    const key = authorKey(client.getCached(videoId).title);
    return {id: id || (CHANNEL.test(key) ? key : undefined),
      handle: owner.handle || (key?.startsWith('@') ? key : undefined)};
  }
  function register(video) {
    const videoId = videoKey(video);
    const fresh = identity(video);
    const owner = fresh.id || fresh.handle ? fresh : videos.get(videoId) || fresh;
    known.set(video, owner);
    remember(tracked, video.trackingParams, owner);
    remember(videos, videoId, owner);
    return resolved(owner, videoId);
  }

  // Rebuild only list containers. Keep card instances and queue data intact.
  function copyRows(node) {
    if (Array.isArray(node)) return node.map(copyRows);
    if (!node || typeof node !== 'object' || renderer(node) || node.ytafVideoQueueShelf) return node;
    const copy = {...node};
    for (const key of Object.keys(node)) {
      if (/^(items|contents|continuationItems|content|shelfRenderer|itemSectionRenderer|sectionListRenderer|horizontalListRenderer|verticalListRenderer|gridRenderer)$/.test(key))
        copy[key] = copyRows(node[key]);
    }
    return copy;
  }

  function updateList(view, active, allowed, focused) {
    const data = view?.props?.data;
    if (!data) return 0;
    const key = Array.isArray(data.contents) ? 'contents' : Array.isArray(data.items) ? 'items' : null;
    if (!key) return 0;
    const previous = snapshots.get(data);
    if (!active.length && !previous) return 0;
    const proto = Object.getPrototypeOf(view);
    if (!proto) return 0;
    if (!viewMethods.has(proto)) viewMethods.set(proto, redrawMethod(view));
    const redraw = viewMethods.get(proto);
    if (!redraw) return 0;
    const current = data[key];
    const valid = previous && previous.shown === current && previous.length === current.length;
    const original = valid ? previous.original : current;
    const result = {...data, [key]: copyRows(original)};
    // A previous pass may have shifted the selected card. Map it back to
    // the original position before adjusting indices for this pass.
    if (valid) {
      for (const name of ['selectedIndex', 'initialSelectedIndex']) {
        const selected = current[data[name]];
        if (selected === undefined) continue;
        const index = original.indexOf(selected);
        if (index >= 0) result[name] = index;
      }
    }
    const matches = [];
    stripFeedCards(result, entry => {
      const card = renderer(entry);
      if (!card || focused.has(card)) return false;
      const videoId = videoKey(card);
      if (focused.has(videoId)) return false;
      const owner = resolved(known.get(card) || videos.get(videoId) || identity(card), videoId);
      if (!blocked(owner, active, allowed)) return false;
      matches.push(card);
      return true;
    });
    if (!matches.length && !valid) return 0;
    if (valid && previous.matches.length === matches.length &&
        matches.every((card, i) => previous.matches[i] === card)) return matches.length;
    if (matches.length) compactWatchRows(result);
    const shown = matches.length ? result[key] : original;
    const prior = {version: data.version, selectedIndex: data.selectedIndex, initialSelectedIndex: data.initialSelectedIndex};
    try {
      data[key] = shown;
      for (const name of ['selectedIndex', 'initialSelectedIndex']) {
        if (typeof result[name] === 'number') data[name] = Math.max(0, Math.min(result[name], shown.length - 1));
      }
      data.version = (data.version || 0) + 1;
      redraw.call(view);
    } catch (error) {
      if (data[key] === shown) Object.assign(data, prior, {[key]: current});
      throw error;
    }
    if (matches.length) snapshots.set(data, {shown, length: shown.length, original, matches});
    else snapshots.delete(data);
    return matches.length;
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
    let hidden = removed, checked = 0, identified = 0;
    const route = win.location?.hash || '';
    const focused = new Set();
    const eligible = protectedFeed(route) ? [] : active;
    if (eligible.length) {
      for (const tile of doc.querySelectorAll('ytlr-tile-renderer, yt-lockup-view-model')) {
        try {
          const data = tile.__instance?.props?.data || tile.data || tile.__data?.data || tile.__data;
          const card = data?.tileRenderer || data?.lockupViewModel || data;
          const videoId = extractVideoIdFromElement(tile, win.__ytafDeArrowThumbOwner);
          const shelf = tile.closest?.('ytlr-shelf-renderer')?.__instance?.props?.data;
          if (shelf?.ytafVideoQueueShelf || tile.closest?.('ytlr-playlist-panel-renderer, ytlr-guide-renderer')) continue;
          if (tile === doc.activeElement || tile.classList?.contains('zylon-focus')) {
            if (card) focused.add(card);
            if (videoId) focused.add(videoId);
          }
          const match = known.get(card) || tracked.get(card?.trackingParams) || videos.get(videoId);
          if (!match && !videoId && !card) continue;
          checked++;
          const owner = resolved(match || (card ? identity(card) : {}), videoId);
          if (owner.id || owner.handle) identified++;
          if (videoId && !owner.id && (!owner.handle || allowed.size) &&
              isElementVisibleInViewport(tile, win)) resolve(videoId);
        } catch { /* Recycled TV card. */ }
      }
    }
    const selector = 'ytlr-section-list-renderer, ytlr-grid-renderer, ytlr-horizontal-list-renderer, ytlr-vertical-list-renderer';
    const handled = new Set();
    for (const list of doc.querySelectorAll(selector)) {
      if (list.closest?.('ytlr-playlist-panel-renderer, ytlr-guide-renderer') ||
          list.closest?.('ytlr-shelf-renderer')?.__instance?.props?.data?.ytafVideoQueueShelf) continue;
      if (handled.has(list.parentElement?.closest?.(selector))) continue;
      try {
        const count = updateList(list.__instance, eligible, allowed, focused);
        if (count) handled.add(list);
        hidden += count;
      } catch { /* Read-only lists are filtered on the next feed request. */ }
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
    if (!read('enableAiSList')) {
      removed = 0;
      client.cancelPending();
    }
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
    if (!cache.size) return;
    const count = filterAiVideos(response, lists(), read('aiSListExcludedChannels'), register, win.location?.hash);
    if (response.contents) removed = count;
    else removed += count;
    schedule();
  };
  win.addEventListener('ytaf-config-changed', event => {
    if (event.detail?.key === 'aiSListExcludedChannels') schedule();
    if (['enableAiSList', 'aiSListWarn'].includes(event.detail?.key)) sync();
  });
  const rescan = () => { if (cache.size) schedule(); };
  doc?.addEventListener?.('focus', rescan, true);
  doc?.addEventListener?.('keydown', rescan, true);
  win.setInterval(sync, 3600000);
  sync();
}
