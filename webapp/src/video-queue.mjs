// SPDX-License-Identifier: GPL-3.0-only
// Native menu/shelf schema and command resolver discovery adapted from
// foxi69/youtube-webos (GPL-3.0), f757374cf03ca661f7553f8bf89e5dad9b0d6b9e,
// src/long-press-menu.js and src/app_api/index.ts (via MickLesk and TizenTube).
// Queue state and playback lifecycle are specific to the Cobalt webapp.

const VIDEO_ID = /^[\w-]{11}$/;
const ACTION = 'ytafQueueAction';
const SHELF = 'ytafVideoQueueShelf';
const MAX_QUEUE = 100;
const SKIP_KEYS = new Set(['responseContext', 'frameworkUpdates', 'trackingParams',
  'onSelectCommand', 'onLongPressCommand', 'navigationEndpoint', 'rendererContext']);
const validId = id => typeof id === 'string' && VIDEO_ID.test(id);
const textOf = value => typeof value === 'string' ? value :
  value?.simpleText || value?.content || (Array.isArray(value?.runs) ?
    value.runs.map(run => run?.text || '').join('') : '');

export function watchRouteId(win) {
  const hash = win.location?.hash || '';
  if (!/^#\/watch\?/.test(hash)) return null;
  const match = /[?&]v=([\w-]{11})(?:[&#]|$)/.exec(hash);
  return match ? match[1] : null;
}

function queueCommand(action, videoId, title) {
  // The TV menu accepts native endpoint types, not arbitrary local commands.
  // No API metadata, playlist ID or edit actions: this is intercepted locally.
  return { clickTrackingParams: null, playlistEditEndpoint: { [ACTION]: { action, videoId, title } } };
}

function localAction(command) {
  return command?.playlistEditEndpoint?.[ACTION];
}

function isLocalCommand(command) {
  const endpoint = command?.playlistEditEndpoint;
  return endpoint && Object.prototype.hasOwnProperty.call(endpoint, ACTION);
}

function service(label, action, id, title) {
  return { menuServiceItemRenderer: {
    text: { runs: [{ text: label }] }, serviceEndpoint: queueCommand(action, id, title), trackingParams: null
  } };
}

function navigation(label, endpoint) {
  return { menuNavigationItemRenderer: { text: { runs: [{ text: label }] }, navigationEndpoint: endpoint, trackingParams: null } };
}

function cardInfo(item) {
  const tile = item.tileRenderer;
  if (tile && (!tile.contentType || tile.contentType === 'TILE_CONTENT_TYPE_VIDEO')) {
    const endpoint = tile.onSelectCommand;
    const id = endpoint?.watchEndpoint?.videoId;
    if (!validId(id)) return null;
    return { id, title: textOf(tile.metadata?.tileMetadataRenderer?.title) || id,
      thumbnail: tile.header?.tileHeaderRenderer?.thumbnail, endpoint,
      holder: tile, key: 'onLongPressCommand', wrapped: false };
  }
  const lockup = item.lockupViewModel;
  if (lockup?.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO') {
    const context = lockup.rendererContext?.commandContext;
    const endpoint = context?.onTap?.innertubeCommand;
    const id = endpoint?.watchEndpoint?.videoId;
    if (!validId(id)) return null;
    return { id, title: textOf(lockup.metadata?.lockupMetadataViewModel?.title) || id,
      thumbnail: { thumbnails: lockup.contentImage?.thumbnailViewModel?.image?.sources || [] },
      endpoint, holder: context, key: 'onLongPress', wrapped: true };
  }
  return null;
}

function menuCommand(info, items) {
  return { clickTrackingParams: null, showMenuCommand: { contentId: info.id, title: { simpleText: info.title },
    thumbnail: info.thumbnail || { thumbnails: [] }, menu: { menuRenderer: { items, trackingParams: null,
      accessibility: { accessibilityData: { label: info.title } } } } } };
}

function extendCard(info, t) {
  const raw = info.holder[info.key];
  const command = raw?.innertubeCommand || raw;
  const items = command?.showMenuCommand?.menu?.menuRenderer?.items;
  if (Array.isArray(items)) {
    if (!items.some(item => localAction(item?.menuServiceItemRenderer?.serviceEndpoint))) {
      items.push(service(t('add'), 'add', info.id, info.title));
    }
    return;
  }
  // Keep the original feedback panel accessible rather than replacing its
  // actions with guesses or making any requests on the user's behalf.
  if (command && !command.showEngagementPanelEndpoint) return;
  const choices = [navigation(t('play'), info.endpoint), service(t('add'), 'add', info.id, info.title)];
  if (command) choices.push(navigation(t('more'), command));
  const menu = menuCommand(info, choices);
  info.holder[info.key] = info.wrapped ? { ...(raw || {}), innertubeCommand: menu } : menu;
}

export function extendQueueMenus(response, t) {
  if (!response || typeof response !== 'object') return;
  const nodes = [[response, 0]];
  for (let cursor = 0; cursor < nodes.length; cursor++) {
    const [node, depth] = nodes[cursor];
    if (depth > 24) continue;
    const info = cardInfo(node);
    if (info) { extendCard(info, t); continue; }
    for (const key of Object.keys(node)) {
      const value = node[key];
      if (!SKIP_KEYS.has(key) && value && typeof value === 'object' && nodes.length < 20000) {
        nodes.push([value, depth + 1]);
      }
    }
  }
}

function tile(title, endpoint, videoId) {
  const renderer = { style: 'TILE_STYLE_YTLR_DEFAULT', contentType: 'TILE_CONTENT_TYPE_VIDEO',
    metadata: { tileMetadataRenderer: { title: { simpleText: title } } }, onSelectCommand: endpoint };
  if (videoId) {
    renderer.contentId = videoId;
    renderer.header = { tileHeaderRenderer: { thumbnail: { thumbnails: [
      { url: `https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`, width: 480, height: 360 }
    ] } } };
  }
  return { tileRenderer: renderer };
}

export function queueShelf(entries, exceptId, t) {
  const videos = entries.filter(entry => entry.id !== exceptId);
  if (!videos.length) return null;
  const items = [tile(t('clear'), queueCommand('clear'))];
  for (const entry of videos) {
    const item = tile(entry.title, { watchEndpoint: { videoId: entry.id } }, entry.id);
    const info = cardInfo(item);
    info.holder[info.key] = menuCommand(info, [navigation(t('play'), info.endpoint),
      service(t('remove'), 'remove', entry.id, entry.title)]);
    items.push(item);
  }
  const header = { title: { simpleText: `${t('queue')} (${videos.length})` } };
  return { shelfRenderer: { [SHELF]: true,
    headerRenderer: { shelfHeaderRenderer: header }, shelfHeaderRenderer: header,
    tvhtml5ShelfRendererType: 'TVHTML5_SHELF_RENDERER_TYPE_GRID',
    content: { horizontalListRenderer: { items, selectedIndex: 1, visibleItemCount: 3 } } } };
}

export function updateQueueRows(rows, entries, exceptId, t) {
  const next = queueShelf(entries, exceptId, t);
  const index = rows.findIndex(row => row?.shelfRenderer?.[SHELF]);
  if (index >= 0) rows.splice(index, 1);
  if (next) rows.unshift(next);
}

// Native TV renderer commands are resolved in a singleton whose minified name
// changes between clients. Do not rely on that name or on hash navigation.
export function findCommandResolver(win) {
  const root = win._yttv;
  if (!root || typeof root !== 'object') return null;
  for (const key of Object.keys(root)) {
    try {
      const candidate = root[key];
      if (typeof candidate === 'function' && typeof candidate.instance?.resolveCommand === 'function') {
        return candidate.instance;
      }
    } catch (_) { /* A lazy getter is not the registry. */ }
  }
  return null;
}

function containsLocalAction(command, depth = 0) {
  if (isLocalCommand(command)) return true;
  return depth < 8 && Array.isArray(command?.commandExecutorCommand?.commands) &&
    command.commandExecutorCommand.commands.some(child => containsLocalAction(child, depth + 1));
}

export function wrapQueueCommands(resolver, run) {
  const original = resolver.resolveCommand;
  function dispatch(command, ...args) {
    const action = localAction(command);
    if (isLocalCommand(command)) {
      // Even malformed custom actions must never reach an Innertube endpoint.
      try { run(action); } catch (error) { console.warn('[ytaf queue] local action failed', error); }
      return true;
    }
    // Recent TV clients close the popup and execute the service endpoint in a
    // single command; intercept our endpoint even inside that command list.
    if (containsLocalAction(command)) {
      for (const child of command.commandExecutorCommand.commands) dispatch.call(this, child, ...args);
      return true;
    }
    return original.call(this, command, ...args);
  }
  resolver.resolveCommand = dispatch;
  if (resolver.resolveCommand !== dispatch) return null;
  return command => original.call(resolver, command);
}

export function createVideoQueue({ t, notify, watchId, dispatch, changed }) {
  const entries = [];
  let opening = null;
  let endedId = null;
  let playingId = null;
  const snapshot = () => entries.map(entry => ({ ...entry }));
  function remove(id) {
    const index = entries.findIndex(entry => entry.id === id);
    if (index < 0) return false;
    entries.splice(index, 1);
    changed(snapshot());
    return true;
  }
  function playNext() {
    if (opening || !entries.length) return false;
    const entry = entries[0];
    opening = { id: entry.id, from: watchId() };
    try {
      if (!dispatch({ watchEndpoint: { videoId: entry.id } })) throw new Error('No TV command resolver');
      return true;
    } catch (error) {
      opening = null;
      notify(t('failed'));
      console.warn('[ytaf queue] Could not open next video', error);
      return false;
    }
  }
  function action(value) {
    const { action: name, videoId: id, title } = value || {};
    if (name === 'clear') {
      entries.length = 0;
      opening = null;
      changed(snapshot());
      notify(t('cleared'));
    } else if (name === 'remove' && validId(id)) {
      if (remove(id)) notify(t('removed'));
    } else if (name === 'add' && validId(id)) {
      if (entries.some(entry => entry.id === id) || id === watchId()) { notify(t('duplicate')); return; }
      if (entries.length >= MAX_QUEUE) { notify(t('full')); return; }
      entries.push({ id, title: (typeof title === 'string' && title.trim() ? title : id).slice(0, 300) });
      changed(snapshot());
      notify(`${t('added')} (${entries.length})`);
    }
  }
  function routeChanged() {
    const route = watchId();
    if (opening && route !== opening.id && route !== opening.from) opening = null;
    if (route !== playingId) { playingId = null; endedId = null; }
  }
  function state(state, id) {
    const route = watchId();
    // Never consume a home-page preview, an ad, or a stale player event.
    if (!validId(id) || id !== route) return false;
    if (state === 1) {
      if (playingId !== id || (endedId === id && !opening)) { playingId = id; endedId = null; }
      if (opening && opening.id !== id && opening.from !== id) opening = null;
      if (opening?.id === id) opening = null;
      remove(id);
      return false;
    }
    if (state !== 0 || playingId !== id || endedId === id || opening) return false;
    endedId = id;
    return playNext();
  }
  function failed(id) {
    if (!opening || opening.id !== id || watchId() !== id) return false;
    opening = null;
    remove(id);
    notify(t('failed'));
    return playNext();
  }
  return { snapshot, action, state, routeChanged, failed,
    hasEntries: () => entries.length > 0, openingId: () => opening?.id || null };
}

// Capture native state changes independently of quality/SponsorBlock options.
// HTML ended is a fallback for Cobalt clients that do not emit onStateChange.
export function installVideoQueue(win, t) {
  if (win.__ytafVideoQueue) return win.__ytafVideoQueue;
  const doc = win.document;
  let resolver = null;
  let send = null;
  let player = null;
  let lastPlayerState = null;
  let lastPlayerId = null;
  let timer = null;
  let attempts = 0;
  let refusalTimer = null;
  const watchRows = [];
  const queue = createVideoQueue({ t, notify: message => api.notify?.(message),
    watchId: () => watchRouteId(win), dispatch: command => {
      if (!ensureResolver()) return false;
      send(command);
      return true;
    }, changed: entries => {
      for (const record of watchRows) {
        try { updateQueueRows(record.rows, entries, record.id, t); } catch (_) { /* stale/frozen cached view */ }
      }
    } });

  function ensureResolver() {
    if (resolver && send) return true;
    try {
      const target = findCommandResolver(win);
      if (!target) return false;
      const dispatch = wrapQueueCommands(target, queue.action);
      if (!dispatch) return false;
      resolver = target;
      send = dispatch;
      return true;
    } catch (_) { return false; }
  }
  function readPlayerId() {
    try { return player?.getVideoData?.()?.video_id || null; } catch (_) { return null; }
  }
  function onState(value) {
    if (player !== getPlayer()) return;
    const state = typeof value === 'number' ? value : value?.data;
    const id = readPlayerId();
    if (id === lastPlayerId && state === lastPlayerState) return;
    lastPlayerId = id;
    lastPlayerState = state;
    queue.state(state, id);
    if (!queue.hasEntries() && player) detachPlayer();
  }
  function getPlayer() {
    return doc.getElementById('ytlr-player__player-container-player') || doc.querySelector('.html5-video-player');
  }
  function detachPlayer() {
    try { player?.removeEventListener('onStateChange', onState); } catch (_) { /* detached */ }
    player = null;
    lastPlayerId = null;
    lastPlayerState = null;
  }
  function poll() {
    timer = null;
    // No repeated scanning of _yttv after successful discovery; retry on input
    // if the runtime initializes unusually late.
    if (!send && attempts++ < 120) ensureResolver();
    if (watchRouteId(win) && queue.hasEntries()) {
      const next = getPlayer();
      if (next !== player) {
        detachPlayer();
        player = next;
        try { player?.addEventListener('onStateChange', onState); } catch (_) { /* polling fallback */ }
      }
      try { onState(player?.getPlayerState?.()); } catch (_) { /* transitioning */ }
    } else if (player) detachPlayer();
    if ((!send && attempts < 120) || (watchRouteId(win) && queue.hasEntries())) schedule();
  }
  function schedule() {
    if (timer === null) timer = win.setTimeout(poll, 250);
  }
  function routeChanged() {
    queue.routeChanged();
    lastPlayerState = null;
    if (watchRouteId(win) && queue.hasEntries()) schedule();
    else if (player) detachPlayer();
  }
  function onMedia(event) {
    if (!watchRouteId(win) || event.target?.tagName !== 'VIDEO' || !queue.hasEntries()) return;
    // Verify that the event is from the actual watch player (not a preview).
    const current = getPlayer();
    if (!current || !current.contains(event.target)) return;
    if (current !== player) {
      try { player?.removeEventListener('onStateChange', onState); } catch (_) { /* detached */ }
      player = current;
    }
    if (event.type === 'playing') onState(1);
    else if (event.type === 'ended' && event.target.ended) onState(0);
  }
  function prepareFocusedCard(event) {
    if (!ensureResolver()) return;
    const selectors = 'ytlr-tile-renderer, yt-lockup-view-model, ytlr-playlist-panel-video-wrapper-renderer';
    const card = event.target?.closest?.(selectors) || doc.activeElement?.closest?.(selectors) ||
      doc.querySelector('ytlr-tile-renderer.zylon-focus, yt-lockup-view-model.zylon-focus, ytlr-playlist-panel-video-wrapper-renderer.zylon-focus');
    const data = card?.__instance?.props?.data;
    if (!data) return;
    if (card.tagName === 'YTLR-PLAYLIST-PANEL-VIDEO-WRAPPER-RENDERER') extendQueueMenus(data.primaryRenderer, t);
    else extendQueueMenus(card.tagName === 'YTLR-TILE-RENDERER' ? { tileRenderer: data } : { lockupViewModel: data }, t);
  }
  const api = { notify: null, filterResponse(response) {
    if (!response || typeof response !== 'object') return;
    const relevant = response.contents || response.continuationContents || response.onResponseReceivedActions || response.onResponseReceivedEndpoints || response.onResponseReceivedCommands;
    const ready = relevant && ensureResolver();
    if (ready) {
      extendQueueMenus(response, t);
    }
    const rows = response.contents?.singleColumnWatchNextResults?.pivot?.sectionListRenderer?.contents;
    if (ready && Array.isArray(rows)) {
      const id = response.currentVideoEndpoint?.watchEndpoint?.videoId || null;
      updateQueueRows(rows, queue.snapshot(), id, t);
      if (!watchRows.some(record => record.rows === rows)) {
        watchRows.push({ rows, id });
        if (watchRows.length > 3) watchRows.shift();
      }
    }
    // Only skip a refused queued video when the response positively identifies
    // that exact video. Age checks or content warnings are left to the viewer.
    const payload = response.playerResponse || response;
    const failedId = payload.videoDetails?.videoId;
    const status = payload.playabilityStatus?.status;
    if (validId(failedId) && queue.openingId() === failedId && (status === 'UNPLAYABLE' || status === 'ERROR')) {
      win.clearTimeout(refusalTimer);
      refusalTimer = win.setTimeout(() => queue.failed(failedId), 2000);
    }
  }, start(notify) { api.notify = notify; ensureResolver(); schedule(); } };
  win.__ytafVideoQueue = api;
  win.addEventListener('hashchange', routeChanged);
  win.addEventListener('keydown', event => {
    if (event.key === 'Enter' || event.keyCode === 13) prepareFocusedCard(event);
  }, true);
  win.addEventListener('mousedown', prepareFocusedCard, true);
  doc.addEventListener('playing', onMedia, true);
  doc.addEventListener('ended', onMedia, true);
  // Start polling when an item is added while a video is already playing.
  const originalAction = queue.action;
  queue.action = action => {
    originalAction(action);
    if (watchRouteId(win) && queue.hasEntries()) {
      if (timer !== null) win.clearTimeout(timer);
      poll();
    } else if (player) detachPlayer();
  };
  ensureResolver();
  schedule();
  return api;
}
