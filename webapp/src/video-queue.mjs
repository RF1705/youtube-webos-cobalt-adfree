// SPDX-License-Identifier: GPL-3.0-only
// Native menu/shelf schema and command resolver discovery adapted from
// foxi69/youtube-webos (GPL-3.0), f757374cf03ca661f7553f8bf89e5dad9b0d6b9e,
// src/long-press-menu.js and src/app_api/index.ts (via MickLesk and TizenTube).
// Queue state and playback lifecycle are specific to the Cobalt webapp.

import { CLEAR_TILE_IMAGE, SHOW_TILE_IMAGE } from './queue-tile-images.mjs';

const VIDEO_ID = /^[\w-]{11}$/;
const ACTION = 'ytafQueueAction';
const SHELF = 'ytafVideoQueueShelf';
const MAX_QUEUE = 100;
const OPENING_TIMEOUT = 10000;
const KNOWN_VIDEOS = 20;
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

function queueCommand(action, videoId, title, details) {
  // The TV menu accepts native endpoint types, not arbitrary local commands.
  // No API metadata, playlist ID or edit actions: this is intercepted locally.
  return { clickTrackingParams: null, playlistEditEndpoint: { [ACTION]: { action, videoId, title, ...details } } };
}

function localAction(command) {
  return command?.playlistEditEndpoint?.[ACTION];
}

function isLocalCommand(command) {
  const endpoint = command?.playlistEditEndpoint;
  return endpoint && Object.prototype.hasOwnProperty.call(endpoint, ACTION);
}

function service(label, action, id, title, details) {
  return { menuServiceItemRenderer: {
    text: { runs: [{ text: label }] }, serviceEndpoint: queueCommand(action, id, title, details), trackingParams: null
  } };
}

function navigation(label, endpoint) {
  return { menuNavigationItemRenderer: { text: { runs: [{ text: label }] }, navigationEndpoint: endpoint, trackingParams: null } };
}

// Only fields the card really has, so that rows never show placeholders.
function cardDetails(channel, duration) {
  const details = {};
  if (textOf(channel)) details.channel = textOf(channel);
  if (/^\d+(:\d\d)+$/.test(textOf(duration))) details.duration = textOf(duration);
  return details;
}

function tileDetails(tile) {
  const line = tile.metadata?.tileMetadataRenderer?.lines?.[0]?.lineRenderer?.items?.[0]?.lineItemRenderer;
  const overlays = tile.header?.tileHeaderRenderer?.thumbnailOverlays;
  const time = Array.isArray(overlays) &&
    overlays.find(overlay => overlay?.thumbnailOverlayTimeStatusRenderer)?.thumbnailOverlayTimeStatusRenderer;
  return cardDetails(line?.text, time?.text);
}

function lockupDetails(lockup) {
  const row = lockup.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel?.metadataRows?.[0];
  let duration = null;
  for (const overlay of lockup.contentImage?.thumbnailViewModel?.overlays || []) {
    const model = overlay?.thumbnailBottomOverlayViewModel?.badges || overlay?.thumbnailOverlayBadgeViewModel?.thumbnailBadges;
    if (Array.isArray(model)) duration = duration || model[0]?.thumbnailBadgeViewModel?.text;
  }
  return cardDetails(row?.metadataParts?.[0]?.text, duration);
}

function cardInfo(item) {
  const tile = item.tileRenderer;
  if (tile && (!tile.contentType || tile.contentType === 'TILE_CONTENT_TYPE_VIDEO')) {
    const endpoint = tile.onSelectCommand;
    const id = endpoint?.watchEndpoint?.videoId;
    if (!validId(id)) return null;
    return { id, title: textOf(tile.metadata?.tileMetadataRenderer?.title) || id,
      thumbnail: tile.header?.tileHeaderRenderer?.thumbnail, endpoint, details: () => tileDetails(tile),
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
      endpoint, details: () => lockupDetails(lockup), holder: context, key: 'onLongPress', wrapped: true };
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
      items.push(service(t('add'), 'add', info.id, info.title, info.details()));
    }
    return;
  }
  // Keep the original feedback panel accessible rather than replacing its
  // actions with guesses or making any requests on the user's behalf.
  if (command && !command.showEngagementPanelEndpoint) return;
  const choices = [navigation(t('play'), info.endpoint), service(t('add'), 'add', info.id, info.title, info.details())];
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

function actionTile(title, action, image) {
  const item = tile(title, queueCommand(action));
  item.tileRenderer.header = { tileHeaderRenderer: { thumbnail: { thumbnails: [
    { url: image, width: 480, height: 270 }
  ] } } };
  return item;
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
  const items = [actionTile(t('clear'), 'clear', CLEAR_TILE_IMAGE), actionTile(t('show'), 'show', SHOW_TILE_IMAGE)];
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
    content: { horizontalListRenderer: { items, selectedIndex: 2, visibleItemCount: 3 } } } };
}

export function updateQueueRows(rows, entries, exceptId, t) {
  const next = queueShelf(entries, exceptId, t);
  const index = rows.findIndex(row => row?.shelfRenderer?.[SHELF]);
  if (index >= 0) rows.splice(index, 1);
  if (next) rows.unshift(next);
}

// The cards YouTube shows shortly before the end of a video ("up next").
export function upNextCards(response) {
  const cards = [];
  const actions = response?.playerOverlays?.playerOverlayRenderer?.timelyActionRenderers;
  for (const action of Array.isArray(actions) ? actions : []) {
    const renderer = action?.timelyActionRenderer;
    if (renderer?.type !== 'TIMELY_ACTION_TYPE_UP_NEXT') continue;
    for (const button of Array.isArray(renderer.actionButtons) ? renderer.actionButtons : []) {
      for (const item of button?.itemSectionRenderer?.contents || []) {
        const card = item?.lockupViewModel;
        if (card) {
          const { contentId, contentImage, metadata, rendererContext } = card;
          cards.push({ card, original: { contentId, contentImage, metadata, rendererContext } });
        }
      }
    }
  }
  return cards;
}

// Endpoints behind the player's "next video" button. Only their watchEndpoint
// may be replaced: the button does nothing when the endpoint itself is new.
export function nextButtonEndpoints(response) {
  const sets = response?.contents?.singleColumnWatchNextResults?.autoplay?.autoplay?.sets;
  return (Array.isArray(sets) ? sets : [])
    .map(set => set?.nextVideoRenderer?.maybeHistoryEndpointRenderer?.endpoint)
    .filter(endpoint => endpoint?.watchEndpoint)
    .map(endpoint => ({ endpoint, original: endpoint.watchEndpoint }));
}

// Announce the next queued video, or YouTube's own choice for an empty queue.
export function updateUpNextCard({ card, original }, entry) {
  if (!entry) { Object.assign(card, original); return; }
  const badge = { thumbnailBadgeViewModel: { text: entry.duration, badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_DEFAULT' } };
  Object.assign(card, {
    contentId: entry.id,
    contentImage: { ...original.contentImage, thumbnailViewModel: { ...original.contentImage?.thumbnailViewModel,
      image: { sources: [{ url: `https://i.ytimg.com/vi/${entry.id}/hqdefault.jpg`, width: 480, height: 360 }] },
      overlays: entry.duration ? [{ thumbnailBottomOverlayViewModel: { badges: [badge] } }] : [] } },
    metadata: { lockupMetadataViewModel: { ...original.metadata?.lockupMetadataViewModel,
      title: { content: entry.title }, metadata: { contentMetadataViewModel: {
        ...original.metadata?.lockupMetadataViewModel?.metadata?.contentMetadataViewModel,
        metadataRows: entry.channel ? [{ metadataParts: [{ text: { content: entry.channel } }] }] : [] } } } },
    rendererContext: { commandContext: { onTap: { innertubeCommand: { watchEndpoint: { videoId: entry.id } } } } }
  });
}

// The native list keeps drawing its old tiles after a change of its data. Its
// redraw method has a minified name, so find it by what it does.
export function redrawQueueRows(doc, rows, inserted) {
  const view = doc.querySelector('ytlr-pivot ytlr-section-list-renderer')?.__instance;
  const data = view?.props?.data;
  // A hidden list draws the current data itself when it is shown.
  if (!data || data.contents !== rows) return false;
  for (let proto = Object.getPrototypeOf(view); proto && proto !== Object.prototype; proto = Object.getPrototypeOf(proto)) {
    for (const key of Object.getOwnPropertyNames(proto)) {
      const method = Object.getOwnPropertyDescriptor(proto, key).value;
      if (key === 'constructor' || typeof method !== 'function' || method.length ||
        !/nextState:\s*this\.state\b/.test(Function.prototype.toString.call(method))) continue;
      data.version = (data.version || 0) + 1;
      // Keep the focus on the row the viewer is in when ours is put above it.
      if (inserted) data.selectedIndex = (data.selectedIndex || 0) + 1;
      method.call(view);
      return true;
    }
  }
  return false;
}

// "Queue" entry in YouTube's left navigation, directly below Subscriptions.
export function extendGuide(response, t) {
  const sections = Array.isArray(response?.items) ? response.items : [];
  for (const section of sections) {
    const items = section?.guideSectionRenderer?.items;
    if (!Array.isArray(items)) continue;
    if (items.some(item => isLocalCommand(item?.guideEntryRenderer?.navigationEndpoint))) return false;
    const index = items.findIndex(item =>
      item?.guideEntryRenderer?.navigationEndpoint?.browseEndpoint?.browseId === 'FEsubscriptions');
    if (index < 0) continue;
    items.splice(index + 1, 0, { guideEntryRenderer: {
      formattedTitle: { simpleText: t('queue') }, icon: { iconType: 'PLAYLISTS' },
      navigationEndpoint: queueCommand('page'), trackingParams: null
    } });
    return true;
  }
  return false;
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

export function createVideoQueue({ t, notify, watchId, dispatch, changed, now = Date.now }) {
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
  // A command that YouTube silently drops must not block the queue for good.
  const isOpening = () => Boolean(opening) && now() - opening.at < OPENING_TIMEOUT;
  function playNext() {
    if (isOpening() || !entries.length) return false;
    return open(entries[0]);
  }
  function open(entry) {
    opening = { id: entry.id, from: watchId(), at: now() };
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
    const { action: name, videoId: id, title, channel, duration } = value || {};
    if (name === 'clear') {
      entries.length = 0;
      opening = null;
      changed(snapshot());
      notify(t('cleared'));
    } else if (name === 'remove' && validId(id)) {
      if (remove(id)) notify(t('removed'));
    } else if (name === 'up' && validId(id)) {
      const index = entries.findIndex(entry => entry.id === id);
      if (index > 0) {
        entries.splice(index - 1, 0, entries.splice(index, 1)[0]);
        changed(snapshot());
      }
    } else if (name === 'play' && validId(id)) {
      const entry = entries.find(candidate => candidate.id === id);
      if (entry) open(entry);
    } else if (name === 'add' && validId(id)) {
      if (entries.some(entry => entry.id === id) || id === watchId()) { notify(t('duplicate')); return; }
      if (entries.length >= MAX_QUEUE) { notify(t('full')); return; }
      entries.push({ id, title: (typeof title === 'string' && title.trim() ? title : id).slice(0, 300),
        ...cardDetails(channel, duration) });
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
    if (state !== 0 || playingId !== id || endedId === id || isOpening()) return false;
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
  let lastOpened = null;
  let panel = null;
  let searchLabel = '';
  const upNext = [];
  // Titles from player responses: the TV player's getVideoData() has none.
  const knownVideos = new Map();
  const watchRows = [];
  const queue = createVideoQueue({ t, notify: message => api.notify?.(message),
    watchId: () => watchRouteId(win), dispatch: command => {
      if (!ensureResolver()) return false;
      send(command);
      return true;
    }, changed: entries => {
      adoptVisibleRows();
      watchRows.forEach(record => updateRows(record, entries));
      upNext.forEach(updateUpNext);
      panel?.changed();
    } });

  function updateRows(record, entries) {
    try {
      const before = record.rows.length;
      updateQueueRows(record.rows, entries, record.id, t);
      redrawQueueRows(doc, record.rows, record.rows.length > before);
    } catch (_) { /* stale/frozen cached view */ }
  }
  function rememberRows(rows, id) {
    if (watchRows.some(record => record.rows === rows)) return null;
    const record = { rows, id };
    watchRows.push(record);
    if (watchRows.length > 3) watchRows.shift();
    return record;
  }
  // The displayed response can be one that was not seen or already forgotten.
  function adoptVisibleRows() {
    const id = watchRouteId(win);
    const rows = id && doc.querySelector('ytlr-pivot')?.__instance?.props?.data?.contents;
    return Array.isArray(rows) ? rememberRows(rows, id) : null;
  }

  function updateUpNext({ id, cards, next }) {
    const entry = queue.snapshot().find(candidate => candidate.id !== id);
    cards.forEach(card => updateUpNextCard(card, entry));
    next.forEach(({ endpoint, original }) => {
      endpoint.watchEndpoint = entry ? { videoId: entry.id } : original;
    });
  }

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
    // The title of the new video is known only once its player is running.
    if (state === 1) panel?.changed();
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
    const route = watchRouteId(win);
    const queued = queue.snapshot().find(entry => entry.id === route);
    if (queued) lastOpened = queued;
    queue.routeChanged();
    lastPlayerState = null;
    panel?.changed();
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
    if (event.type === 'playing') {
      const adopted = adoptVisibleRows();
      if (adopted) updateRows(adopted, queue.snapshot());
      onState(1);
    }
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
  function remember(id, title, author, duration) {
    if (!validId(id) || !title) return;
    knownVideos.delete(id);
    knownVideos.set(id, { title, author, duration });
    if (knownVideos.size > KNOWN_VIDEOS) knownVideos.delete(knownVideos.keys().next().value);
    if (id === watchRouteId(win)) panel?.changed();
  }
  function currentVideo() {
    const id = watchRouteId(win);
    if (!id) return null;
    let data = null;
    try { data = getPlayer()?.getVideoData?.(); } catch (_) { /* transitioning */ }
    // During a change the player can still report the previous video.
    const known = knownVideos.get(id) || (data?.video_id === id ? data : null);
    const queued = queue.snapshot().find(entry => entry.id === id) || lastOpened;
    const entry = queued?.id === id ? queued : null;
    return { ...entry, id, title: known?.title || entry?.title || '',
      ...cardDetails(known?.author || entry?.channel, known?.duration || entry?.duration) };
  }
  const api = { notify: null,
    entries: queue.snapshot,
    current: currentVideo,
    play: videoId => queue.action({ action: 'play', videoId }),
    moveUp: videoId => queue.action({ action: 'up', videoId }),
    remove: videoId => queue.action({ action: 'remove', videoId }),
    clear: () => queue.action({ action: 'clear' }),
    // YouTube runs a navigation entry's command as soon as it has the focus.
    entryFocused() {
      const entry = doc.querySelector('ytlr-guide-entry-renderer.zylon-focus');
      return Boolean(isLocalCommand(entry?.__instance?.props?.data?.navigationEndpoint));
    },
    // YouTube's own, already translated name of its search.
    searchLabel: () => searchLabel,
    search: () => ensureResolver() && (send({ searchEndpoint: { query: '' } }), true),
    bindPanel(value) { panel = value; },
    togglePanel() {
      if (!panel) return false;
      panel.toggle();
      return true;
    }, filterResponse(response) {
    if (!response || typeof response !== 'object') return;
    extendGuide(response, t);
    for (const section of Array.isArray(response.items) ? response.items : []) {
      const items = section?.guideSectionRenderer?.items;
      const search = Array.isArray(items) && items.find(item => item?.guideEntryRenderer?.icon?.iconType === 'SEARCH');
      if (search) searchLabel = textOf(search.guideEntryRenderer.formattedTitle) || searchLabel;
    }
    const relevant = response.contents || response.continuationContents || response.onResponseReceivedActions || response.onResponseReceivedEndpoints || response.onResponseReceivedCommands;
    const ready = relevant && ensureResolver();
    if (ready) {
      extendQueueMenus(response, t);
    }
    const rows = response.contents?.singleColumnWatchNextResults?.pivot?.sectionListRenderer?.contents;
    const id = response.currentVideoEndpoint?.watchEndpoint?.videoId || null;
    const cards = upNextCards(response);
    const next = nextButtonEndpoints(response);
    if (cards.length || next.length) {
      const record = { id, cards, next };
      updateUpNext(record);
      upNext.push(record);
      if (upNext.length > 3) upNext.shift();
    }
    // Also before the resolver is found: it is long before anyone can press OK.
    if (Array.isArray(rows)) {
      updateQueueRows(rows, queue.snapshot(), id, t);
      rememberRows(rows, id);
    }
    // Only skip a refused queued video when the response positively identifies
    // that exact video. Age checks or content warnings are left to the viewer.
    const payload = response.playerResponse || response;
    const failedId = payload.videoDetails?.videoId;
    remember(failedId, payload.videoDetails?.title, payload.videoDetails?.author);
    const replay = response.contents?.singleColumnWatchNextResults?.autoplay?.autoplay
      ?.replayVideoRenderer?.pivotVideoRenderer;
    if (replay) {
      remember(replay.videoId, textOf(replay.title), textOf(replay.shortBylineText), textOf(replay.lengthText));
    }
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
    if (action?.action === 'show') { panel?.open(false); return; }
    if (action?.action === 'page') { if (api.entryFocused()) panel?.preview(); return; }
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
