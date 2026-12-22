const CHANNEL_ID = /^UC[\w-]{22}$/;
const VIDEO_ID = /^[\w-]{11}$/;

function cleanName(value) {
  const name = typeof value === 'string' ? value.trim() : '';
  return name && !CHANNEL_ID.test(name) ? name.slice(0, 100) : '';
}

export function nameFromOembed(data, channelId) {
  // The endpoint is requested for the exact current video; if it supplies
  // a canonical channel ID, it must agree with the verified player identity.
  const ownerId = String(data?.author_url || '').match(/\/channel\/(UC[\w-]{22})(?:[/?#]|$)/)?.[1];
  if (ownerId && ownerId !== channelId) return '';
  return cleanName(data?.author_name);
}

export function nameFromChannelPage(html, id) {
  // Parse only the channel's own metadata object, not recommended channels,
  // the account name, consent pages or arbitrary HTML titles.
  const source = String(html || '');
  const match = /"channelMetadataRenderer"\s*:\s*\{/.exec(source);
  if (!match) return '';
  const start = match.index + match[0].length - 1;
  let depth = 0, quoted = false, escaped = false;
  for (let i = start; i < Math.min(source.length, start + 100000); i++) {
    const char = source[i];
    if (quoted) {
      if (escaped) escaped = false;
      else if (char === '\\') escaped = true;
      else if (char === '"') quoted = false;
      continue;
    }
    if (char === '"') quoted = true;
    else if (char === '{') depth++;
    else if (char === '}' && --depth === 0) {
      try {
        const data = JSON.parse(source.slice(start, i + 1));
        return data.externalId === id ? cleanName(data.title) : '';
      } catch { return ''; }
    }
  }
  return '';
}

function requestText(win, path) {
  return new Promise(resolve => {
    try {
      const xhr = new win.XMLHttpRequest();
      xhr.open('GET', path, true);
      xhr.timeout = 5000;
      xhr.onload = () => resolve(xhr.status >= 200 && xhr.status < 300 ? xhr.responseText : '');
      xhr.onerror = xhr.onabort = xhr.ontimeout = () => resolve('');
      xhr.send();
    } catch { resolve(''); }
  });
}

// Resolve names on demand from YouTube itself. No API key, account details,
// external lookup service or additional request during ordinary playback.
export async function resolveChannelName(win, channelId, videoId) {
  if (!CHANNEL_ID.test(channelId) || typeof win.XMLHttpRequest !== 'function') return '';
  if (VIDEO_ID.test(videoId)) {
    const url = encodeURIComponent('https://www.youtube.com/watch?v=' + videoId);
    const raw = await requestText(win, '/oembed?format=json&url=' + url);
    try {
      const name = nameFromOembed(JSON.parse(raw), channelId);
      if (name) return name;
    } catch { /* Private or unavailable videos may not have oEmbed data. */ }
  }
  const page = await requestText(win, '/channel/' + channelId);
  return nameFromChannelPage(page, channelId);
}
