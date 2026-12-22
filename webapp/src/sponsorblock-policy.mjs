export const ACTIONS_KEY = 'sponsorBlockActions';
export const EXCLUSIONS_KEY = 'sponsorBlockExcludedChannels';
export const ACTIONS = ['auto', 'ask', 'markers', 'off'];
const VIDEO_ID = /^[\w-]{11}$/;
const CHANNEL_ID = /^UC[\w-]{22}$/;

export function categoryAction(actions, category, legacyEnabled) {
  const action = actions && Object.prototype.hasOwnProperty.call(actions, category)
    ? actions[category] : null;
  return ACTIONS.includes(action) ? action : legacyEnabled ? 'auto' : 'off';
}

export function normalizeExceptions(entries) {
  const unique = new Map();
  if (Array.isArray(entries)) for (const entry of entries) {
    if (!entry || typeof entry.id !== 'string' || !CHANNEL_ID.test(entry.id) || unique.has(entry.id)) continue;
    unique.set(entry.id, {id: entry.id, name: String(entry.name || entry.id).slice(0, 100)});
    if (unique.size === 200) break;
  }
  return Array.from(unique.values());
}

export function isWatchPage(doc) {
  const classes = doc.body?.classList;
  return Boolean(classes && (classes.contains('WEB_PAGE_TYPE_WATCH') ||
    classes.contains('WEB_PAGE_TYPE_SHORTS')));
}

function playerData(doc) {
  try {
    return doc.getElementById('ytlr-player__player-container-player')?.getVideoData?.() ||
      doc.querySelector('.html5-video-player')?.getVideoData?.();
  } catch { return null; }
}

export function playbackVideoId(win, doc) {
  if (!isWatchPage(doc)) return null;
  for (const value of [win.location.hash, win.location.href, win.location.search]) {
    const match = String(value || '').match(/(?:[?&#]v=|\/shorts\/)([\w-]{11})(?:[?&#/]|$)/);
    if (match) return match[1];
  }
  const id = playerData(doc)?.video_id;
  return VIDEO_ID.test(id) ? id : null;
}

function details(value) {
  if (!value || !VIDEO_ID.test(value.videoId) || !CHANNEL_ID.test(value.channelId)) return null;
  return {videoId: value.videoId, id: value.channelId, name: String(value.author || value.channelId).slice(0, 100)};
}

// Keep only a few public metadata records in memory, never complete responses.
export function rememberChannel(win, response) {
  const channel = details(response?.videoDetails || response?.playerResponse?.videoDetails);
  if (!channel) return;
  const previous = win.__ytafSponsorChannels || [];
  win.__ytafSponsorChannels = [channel, ...previous.filter(item => item.videoId !== channel.videoId)].slice(0, 12);
}

export function currentChannel(win, doc, videoId = playbackVideoId(win, doc)) {
  if (!videoId || playbackVideoId(win, doc) !== videoId) return null;
  const live = playerData(doc);
  const candidates = [
    details({videoId: live?.video_id, channelId: live?.channel_id, author: live?.author}),
    details(win.ytInitialPlayerResponse?.videoDetails),
    ...(win.__ytafSponsorChannels || [])
  ];
  const match = candidates.find(item => item?.videoId === videoId);
  if (match) return match;
  try {
    const raw = win.ytplayer?.config?.args?.player_response;
    const fallback = details((typeof raw === 'string' ? JSON.parse(raw) : raw)?.videoDetails);
    return fallback?.videoId === videoId ? fallback : null;
  } catch { return null; }
}

export function channelAllowsSkip(exceptions, channel) {
  const saved = normalizeExceptions(exceptions);
  return !saved.length || Boolean(channel && !saved.some(item => item.id === channel.id));
}

export function segmentKey(segment) {
  return [segment.category, ...segment.segment].join(':');
}

export function eligibleSegments(segments, time, actionFor, skipped, prompted) {
  const active = segments.filter(segment => segment.segment[0] <= time &&
    segment.segment[1] > time + 0.15 && !skipped[segmentKey(segment)]);
  return {
    ask: active.find(segment => actionFor(segment.category) === 'ask' && !prompted[segmentKey(segment)]),
    auto: active.filter(segment => actionFor(segment.category) === 'auto')
  };
}
