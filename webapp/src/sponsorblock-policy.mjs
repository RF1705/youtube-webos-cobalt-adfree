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

// A channel ID is an identity, not a usable display name.
function channelName(value) {
  const name = typeof value === 'string' ? value.trim() :
    typeof value?.simpleText === 'string' ? value.simpleText.trim() :
    Array.isArray(value?.runs) ? value.runs.map(run => run.text || '').join('').trim() : '';
  return name && !CHANNEL_ID.test(name) ? name.slice(0, 100) : '';
}

function details(value, ownerName) {
  if (!value || !VIDEO_ID.test(value.videoId) || !CHANNEL_ID.test(value.channelId)) return null;
  const name = channelName(value.author) || channelName(value.channelName) ||
    channelName(ownerName) || value.channelId;
  return {videoId: value.videoId, id: value.channelId, name};
}

function watchResponseChannel(response) {
  // A watch-next response explicitly identifies its current video. Only use
  // its primary metadata, never owner names from recommended video tiles.
  const videoId = response?.currentVideoEndpoint?.watchEndpoint?.videoId;
  if (!VIDEO_ID.test(videoId)) return null;
  const results = response?.contents?.singleColumnWatchNextResults ||
    response?.contents?.twoColumnWatchNextResults;
  const items = results?.results?.results?.contents;
  if (!Array.isArray(items)) return null;
  for (const item of items) {
    const owner = item?.videoSecondaryInfoRenderer?.owner?.videoOwnerRenderer ||
      item?.videoMetadataRenderer?.owner?.videoOwnerRenderer ||
      item?.videoOwnerRenderer;
    if (owner) {
      const endpoint = owner.navigationEndpoint || owner.title?.runs?.[0]?.navigationEndpoint;
      const channel = details({videoId, channelId: endpoint?.browseEndpoint?.browseId, author: owner.title});
      if (channel) return channel;
    }
  }
  return null;
}

function responseChannel(response) {
  const player = response?.videoDetails ? response : response?.playerResponse;
  return details(player?.videoDetails, player?.microformat?.playerMicroformatRenderer?.ownerChannelName) ||
    watchResponseChannel(response);
}

// Keep only a few public metadata records in memory, never complete responses.
// A later partial response must not erase a name we already received.
export function rememberChannel(win, response) {
  const channel = responseChannel(response);
  if (!channel) return;
  const previous = win.__ytafSponsorChannels || [];
  const known = previous.find(item => item.id === channel.id && channelName(item.name));
  if (!channelName(channel.name) && known) channel.name = known.name;
  win.__ytafSponsorChannels = [channel, ...previous.filter(item => item.videoId !== channel.videoId)].slice(0, 12);
}

export function knownChannelName(win, id) {
  const cached = (win.__ytafSponsorChannels || []).find(item => item.id === id && channelName(item.name));
  return channelName(cached?.name) || channelName(win.__ytafResolvedChannelNames?.[id]);
}

export function currentChannel(win, doc, videoId = playbackVideoId(win, doc)) {
  if (!videoId || playbackVideoId(win, doc) !== videoId) return null;
  const live = playerData(doc);
  const candidates = [
    details({videoId: live?.video_id, channelId: live?.channel_id,
      author: live?.author, channelName: live?.channel_name || live?.channelName}),
    responseChannel(win.ytInitialPlayerResponse),
    responseChannel(win.ytInitialData),
    ...(win.__ytafSponsorChannels || [])
  ].filter(item => item?.videoId === videoId);
  let match = candidates[0];
  const named = candidates.find(item => item.id === match?.id && channelName(item.name));
  if (named) return named;
  if (match) {
    const cached = knownChannelName(win, match.id);
    if (cached) return {...match, name: cached};
  }
  try {
    const raw = win.ytplayer?.config?.args?.player_response;
    const fallback = responseChannel(typeof raw === 'string' ? JSON.parse(raw) : raw);
    if (fallback?.videoId === videoId && (!match || fallback.id === match.id)) {
      if (!match || channelName(fallback.name)) match = fallback;
    }
  } catch { /* Player metadata may be temporarily unavailable. */ }
  return match || null;
}

// Upgrade old ID-only entries when the app has learned a verified name.
export function enrichExceptions(entries, win, channel) {
  return normalizeExceptions(entries).map(entry => {
    const name = (entry.id === channel?.id && channelName(channel.name)) ||
      knownChannelName(win, entry.id);
    return name && name !== entry.name ? {...entry, name} : entry;
  });
}

export function displayChannelName(channel, unknown) {
  return channelName(channel?.name) || unknown;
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
