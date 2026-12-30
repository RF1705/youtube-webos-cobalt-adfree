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
function blocked(item, lists, allowed) {
  const card = item?.richItemRenderer?.content || item;
  const video = (card?.lockupViewModel?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO' && card.lockupViewModel) ||
    card?.videoRenderer || card?.compactVideoRenderer || card?.gridVideoRenderer ||
    (card?.tileRenderer?.onSelectCommand?.watchEndpoint && card.tileRenderer);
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

export function filterAiVideos(response, lists, exceptions) {
  if (!lists.length || response?.videoDetails || response?.streamingData) return;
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
        if (blocked(item, lists, allowed)) continue;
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
  function sync() {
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
        state.request = xhr;
        xhr.open('GET', ROOT + 'aislist_' + type + '.txt', true);
        xhr.timeout = 30000;
        xhr.onload = () => {
          if (xhr.status !== 200 || !xhr.responseText || xhr.responseText.length > 8000000) return;
          const entries = parseList(xhr.responseText);
          if (!entries.size) return;
          state.entries = entries;
          state.next = Date.now() + DAY;
        };
        xhr.onloadend = () => { state.request = null; };
        xhr.send();
      } catch {
        state.request = null;
      }
    }
  }
  win.__ytafAiFilter = response => {
    const lists = Array.from(cache.values(), state => state.entries).filter(Boolean);
    filterAiVideos(response, lists, read('aiSListExcludedChannels'));
  };
  win.addEventListener('ytaf-config-changed', event => {
    if (['enableAiSList', 'aiSListWarn'].includes(event.detail?.key)) sync();
  });
  win.setInterval(sync, 3600000);
  sync();
}
