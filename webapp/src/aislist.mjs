// AiSList by Override92, CC BY-NC 4.0. No list data is bundled.
const ROOT = 'https://raw.githubusercontent.com/Override92/AiSList/main/AiSList/';
const CHANNEL = /^UC[\w-]{22}$/;
const DAY = 86400000;

export function parseList(raw) {
  const entries = new Set();
  for (const line of raw.split('\n')) {
    const key = line.trim();
    if (CHANNEL.test(key)) entries.add(key);
    else if (/^@[^\s/]+$/.test(key)) entries.add(key.toLowerCase());
  }
  return entries;
}

// Only use owner metadata. A channel mentioned in the title or menu
// does not identify the uploader.
function renderer(item) {
  const card = item?.richItemRenderer?.content || item;
  return (card?.lockupViewModel?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && card.lockupViewModel) ||
    card?.videoRenderer || card?.compactVideoRenderer || card?.gridVideoRenderer ||
    (card?.tileRenderer?.onSelectCommand?.watchEndpoint && card.tileRenderer);
}

function blocked(video, lists, allowed) {
  if (!video) return false;
  const ids = new Set();
  const handles = new Set();
  function owner(node, depth) {
    if (!node || typeof node !== 'object' || depth > 12) return;
    const endpoint = node.browseEndpoint || node.navigationEndpoint?.browseEndpoint;
    if (CHANNEL.test(endpoint?.browseId)) ids.add(endpoint.browseId);
    const url = endpoint?.canonicalBaseUrl;
    if (typeof url === 'string' && url.startsWith('/@')) handles.add(url.slice(1).split('/')[0].toLowerCase());
    if (endpoint && /^@[^\s/]+$/.test(node.text)) handles.add(node.text.toLowerCase());
    for (const key of Object.keys(node)) owner(node[key], depth + 1);
  }
  if (CHANNEL.test(video.channelId)) ids.add(video.channelId);
  for (const key of ['ownerText', 'shortBylineText', 'longBylineText', 'metadata']) owner(video[key], 0);
  if (ids.size !== 1 || handles.size > 1) return false;
  const [id] = ids;
  if (allowed.has(id)) return false;
  const [handle] = handles;
  return lists.some(list => list.has(id) || (handle && list.has(handle)));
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
    (home === 'FEwhat_to_watch' && contents);
  function visit(node, depth) {
    if (!node || typeof node !== 'object' || node.ytafVideoQueueShelf || depth > 32) return;
    if (Array.isArray(node)) {
      let kept = 0;
      for (const item of node) {
        const video = renderer(item);
        // Keep TV cards in YouTube's model so toggling an exception can restore them.
        if (video && register && (item?.tileRenderer || item?.lockupViewModel ||
            item?.richItemRenderer?.content?.lockupViewModel)) register(video);
        else if (blocked(video, lists, allowed)) continue;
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
  const known = new WeakSet();
  const tracked = new Map();
  const lists = () => Array.from(cache.values(), state => state.entries).filter(Boolean);
  let timer = null;
  let previousStatus = '';
  function register(video) {
    known.add(video);
    // Cloned renderers retain their per-impression tracking token. Never match
    // by video ID alone, since a subscription or queue may show the same video.
    const token = video.trackingParams;
    if (typeof token !== 'string' || !token) return;
    tracked.set(token, {metadata: video.metadata, channelId: video.channelId,
      ownerText: video.ownerText, shortBylineText: video.shortBylineText, longBylineText: video.longBylineText});
    if (tracked.size > 400) tracked.delete(tracked.keys().next().value);
  }
  function refresh() {
    timer = null;
    const active = lists();
    const allowed = new Set((read('aiSListExcludedChannels') || []).map(item => item.id));
    let hidden = 0;
    for (const tile of doc.querySelectorAll('ytlr-tile-renderer, yt-lockup-view-model')) {
      let hide = false;
      try {
        const data = tile.__instance?.props?.data || tile.data || tile.__data?.data || tile.__data;
        const video = data?.tileRenderer || data?.lockupViewModel || data;
        const match = known.has(video) ? video : tracked.get(video?.trackingParams);
        hide = active.length > 0 && !!match && blocked(match, active, allowed);
      } catch { /* Recycled or unreadable cards should remain visible. */ }
      if (hide) hidden++;
      if (tile.hasAttribute('data-ytaf-ai-hidden') !== hide) {
        if (hide) tile.setAttribute('data-ytaf-ai-hidden', '');
        else tile.removeAttribute('data-ytaf-ai-hidden');
      }
    }
    const status = {
      count: active.reduce((sum, list) => sum + list.size, 0), hidden,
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
    for (const type of ['blocklist', 'warnlist']) {
      const current = cache.get(type);
      if (!read('enableAiSList') || (type === 'warnlist' && !read('aiSListWarn'))) {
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
