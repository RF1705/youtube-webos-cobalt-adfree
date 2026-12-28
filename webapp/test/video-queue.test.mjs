import test from 'node:test';
import assert from 'node:assert/strict';
import { createVideoQueue, extendGuide, redrawQueueRows, upNextCards, updateUpNextCard, extendQueueMenus, queueShelf, updateQueueRows,
  wrapQueueCommands, findCommandResolver, installVideoQueue, watchRouteId } from '../src/video-queue.mjs';

const A = 'aaaaaaaaaaa', B = 'bbbbbbbbbbb', C = 'ccccccccccc', D = 'ddddddddddd';
const t = key => key;
const action = (name, videoId, title) => ({ action: name, videoId, title });
const endpoint = id => ({ watchEndpoint: { videoId: id } });
const nativeItem = { menuNavigationItemRenderer: { navigationEndpoint: endpoint(A) } };
const makeTile = (id, command = null) => ({ tileRenderer: {
  contentType: 'TILE_CONTENT_TYPE_VIDEO', contentId: id,
  metadata: { tileMetadataRenderer: { title: { runs: [{ text: 'Title ' }, { text: id }] } } },
  onSelectCommand: endpoint(id), ...(command ? { onLongPressCommand: command } : {})
} });
const menu = x => x.showMenuCommand.menu.menuRenderer.items;
const custom = item => item.menuServiceItemRenderer.serviceEndpoint.playlistEditEndpoint.ytafQueueAction;

test('adds a local action to existing native menu without altering native options or duplicating', () => {
  const command = { showMenuCommand: { menu: { menuRenderer: { items: [nativeItem] } } } };
  const tile = makeTile(A, command);
  const response = { contents: [tile] };
  extendQueueMenus(response, t);
  extendQueueMenus(response, t);
  assert.equal(menu(command).length, 2);
  assert.equal(menu(command)[0], nativeItem);
  assert.deepEqual(custom(menu(command)[1]), action('add', A, `Title ${A}`));
});

test('feedback panel stays accessible, lockups get menus, non-video and unknown commands stay untouched', () => {
  const feedback = { showEngagementPanelEndpoint: { identifier: { tag: 'feedback' } } };
  const a = makeTile(A, feedback), b = makeTile(B);
  const unknown = { otherEndpoint: {} };
  const c = makeTile(C, unknown);
  const ad = makeTile(D);
  ad.tileRenderer.contentType = 'TILE_CONTENT_TYPE_VIDEO_AD';
  const lockup = { lockupViewModel: { contentId: D, contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    rendererContext: { commandContext: { onTap: { innertubeCommand: endpoint(D) } } } } };
  extendQueueMenus({ contents: [a, b, c, ad, lockup] }, t);
  assert.equal(menu(a.tileRenderer.onLongPressCommand)[2].menuNavigationItemRenderer.navigationEndpoint, feedback);
  assert.equal(custom(menu(b.tileRenderer.onLongPressCommand)[1]).videoId, B);
  assert.equal(c.tileRenderer.onLongPressCommand, unknown);
  assert.equal(ad.tileRenderer.onLongPressCommand, undefined);
  assert.equal(custom(menu(lockup.lockupViewModel.rendererContext.commandContext.onLongPress.innertubeCommand)[1]).videoId, D);
});

test('queue shelf preserves recommendations, excludes current video, and includes a remove action', () => {
  const entries = [{ id: A, title: 'A' }, { id: B, title: 'B' }];
  const recommendations = { shelfRenderer: {} };
  const rows = [recommendations];
  updateQueueRows(rows, entries, A, t);
  updateQueueRows(rows, entries, A, t);
  assert.equal(rows.length, 2);
  const shelf = rows[0].shelfRenderer;
  assert.equal(shelf.headerRenderer.shelfHeaderRenderer.title.simpleText, 'queue (1)');
  const tiles = shelf.content.horizontalListRenderer.items;
  assert.equal(tiles[0].tileRenderer.onSelectCommand.playlistEditEndpoint.ytafQueueAction.action, 'clear');
  assert.equal(tiles[1].tileRenderer.onSelectCommand.playlistEditEndpoint.ytafQueueAction.action, 'show');
  for (const item of tiles.slice(0, 2)) {
    assert.match(item.tileRenderer.header.tileHeaderRenderer.thumbnail.thumbnails[0].url, /^data:image\/png;base64,/);
  }
  assert.equal(tiles[2].tileRenderer.contentId, B);
  assert.equal(custom(menu(tiles[2].tileRenderer.onLongPressCommand)[1]).action, 'remove');
  assert.equal(shelf.content.horizontalListRenderer.selectedIndex, 2);
  updateQueueRows(rows, [], A, t);
  assert.deepEqual(rows, [recommendations]);
  assert.equal(queueShelf([entries[0]], A, t), null);
});

test('resolver only handles local endpoints including nested command executors and preserves receiver/arguments', () => {
  const native = [], local = [];
  const registry = { resolveCommand(command, ...args) { assert.equal(this, registry); native.push([command, ...args]); return 21; } };
  assert.equal(findCommandResolver({ _yttv: { a: function () {}, b: Object.assign(function () {}, { instance: registry }) } }), registry);
  const send = wrapQueueCommands(registry, a => local.push(a));
  const close = { signalServiceEndpoint: { signal: 'CLOSE_POPUP' } };
  const cmd = { playlistEditEndpoint: { ytafQueueAction: action('add', A, 'A') } };
  const ordinary = { playlistEditEndpoint: { playlistId: 'WL' } };
  assert.equal(registry.resolveCommand(ordinary, 'extra', 1), 21);
  assert.equal(registry.resolveCommand({ commandExecutorCommand: { commands: [close, { commandExecutorCommand: { commands: [cmd] } }] } }, 'extra'), true);
  assert.deepEqual(local, [action('add', A, 'A')]);
  assert.deepEqual(native, [[ordinary, 'extra', 1], [close, 'extra']]);
  assert.equal(send(endpoint(B)), 21);
});

function setup() {
  let route = A;
  const calls = [], notifications = [], changes = [];
  const queue = createVideoQueue({ t, watchId: () => route, notify: msg => notifications.push(msg),
    dispatch: cmd => { calls.push(cmd); return true; }, changed: value => changes.push(value) });
  const navigate = id => { route = id; queue.routeChanged(); };
  return { queue, calls, notifications, changes, navigate };
}

test('FIFO, duplicate prevention, native playback confirmation, duplicate end events', () => {
  const { queue, calls, notifications, navigate } = setup();
  queue.action(action('add', B, 'B'));
  queue.action(action('add', B, 'B duplicate'));
  queue.action(action('add', C, 'C'));
  queue.action(action('add', A, 'Playing'));
  queue.action(action('add', 'invalid', 'Invalid'));
  assert.deepEqual(queue.snapshot(), [{ id: B, title: 'B' }, { id: C, title: 'C' }]);
  assert.equal(notifications.filter(x => x === 'duplicate').length, 2);
  queue.state(1, A);
  assert.equal(queue.state(0, A), true);
  assert.equal(queue.state(0, A), false);
  assert.deepEqual(calls, [endpoint(B)]);
  assert.equal(queue.snapshot().length, 2);
  navigate(B); queue.state(1, B);
  assert.deepEqual(queue.snapshot(), [{ id: C, title: 'C' }]);
  queue.state(0, B); navigate(C); queue.state(1, C); queue.state(0, C);
  assert.deepEqual(calls, [endpoint(B), endpoint(C)]);
  assert.deepEqual(queue.snapshot(), []);
});

test('home previews, stale end events, and manual choices do not consume other queued videos', () => {
  const { queue, calls, navigate } = setup();
  queue.action(action('add', B, 'B'));
  queue.action(action('add', C, 'C'));
  navigate(null); queue.state(1, B); queue.state(0, B);
  assert.equal(queue.snapshot().length, 2);
  navigate(A); queue.state(1, A); queue.state(0, A);
  navigate(D); queue.state(0, A); queue.state(1, D);
  assert.equal(queue.snapshot().length, 2);
  queue.state(0, D);
  assert.deepEqual(calls, [endpoint(B), endpoint(B)]);
  navigate(C); queue.state(1, C);
  assert.deepEqual(queue.snapshot(), [{ id: B, title: 'B' }]);
  queue.action(action('remove', B));
  assert.equal(queue.hasEntries(), false);
});

test('only a positively identified refused pending video is skipped; clear cancels remaining attempts', () => {
  const { queue, calls, navigate } = setup();
  queue.action(action('add', B, 'B')); queue.action(action('add', C, 'C'));
  queue.state(1, A); queue.state(0, A); navigate(B);
  assert.equal(queue.failed(C), false);
  assert.equal(queue.failed(B), true);
  assert.deepEqual(calls, [endpoint(B), endpoint(C)]);
  queue.action(action('clear'));
  navigate(C);
  assert.equal(queue.failed(C), false);
  assert.equal(queue.hasEntries(), false);
});

test('route ID is restricted to TV watch pages', () => {
  assert.equal(watchRouteId({ location: { hash: `#/watch?list=abc&v=${A}` } }), A);
  assert.equal(watchRouteId({ location: { hash: `#/?v=${A}` } }), null);
  assert.equal(watchRouteId({ location: { hash: '#/watch?v=invalid' } }), null);
});

test('installed preload integration handles native menus and updates an existing watch response', () => {
  const events = {}, docEvents = {}, native = [], notices = [], timers = new Map();
  let seq = 0;
  let playerState = 1, playerId = A;
  const listeners = {};
  const video = { tagName: 'VIDEO', ended: true };
  const player = { getVideoData: () => ({ video_id: playerId }), getPlayerState: () => playerState,
    contains: el => el === video, addEventListener: (name, fn) => { listeners[name] = fn; },
    removeEventListener: (name) => { delete listeners[name]; } };
  const registry = { resolveCommand: cmd => { native.push(cmd); } };
  const win = { location: { hash: `#/watch?v=${A}` }, _yttv: { registry: Object.assign(function () {}, { instance: registry }) },
    setTimeout: fn => { timers.set(++seq, fn); return seq; }, clearTimeout: id => timers.delete(id),
    addEventListener: (name, fn) => { events[name] = fn; }, document: {
      addEventListener: (name, fn) => { docEvents[name] = fn; }, getElementById: () => player, querySelector: name => name === 'ytlr-pivot' ? pivot : null
    } };
  let pivot = null;
  const api = installVideoQueue(win, t);
  api.start(msg => notices.push(msg));
  const tile = makeTile(B);
  const rows = [{ shelfRenderer: { content: { horizontalListRenderer: { items: [tile] } } } }];
  api.filterResponse({ currentVideoEndpoint: endpoint(A), contents: {singleColumnWatchNextResults: { pivot: { sectionListRenderer: { contents: rows } } } } });
  registry.resolveCommand(menu(tile.tileRenderer.onLongPressCommand)[1].menuServiceItemRenderer.serviceEndpoint);
  assert.deepEqual(notices, ['added (1)']);
  assert.equal(rows[0].shelfRenderer.headerRenderer.shelfHeaderRenderer.title.simpleText, 'queue (1)');
  assert.equal(api.current().title, '');
  api.filterResponse({ videoDetails: { videoId: A, title: 'Real title', author: 'Channel' } });
  assert.deepEqual(api.current(), { id: A, title: 'Real title', channel: 'Channel' });
  playerState = 0; listeners.onStateChange(0); docEvents.ended({ target: video, type: 'ended' });
  assert.deepEqual(native, [endpoint(B)]);
  win.location.hash = `#/watch?v=${B}`; events.hashchange();
  playerId = B; playerState = 1; listeners.onStateChange(1);
  assert.equal(rows.length, 1);
  // A displayed response that was never seen gets the row and the next button.
  const nextEndpoint = { clickTrackingParams: 'x', watchEndpoint: { videoId: D } };
  const response = { currentVideoEndpoint: endpoint(B), contents: { singleColumnWatchNextResults: { autoplay: { autoplay: {
    sets: [{ nextVideoRenderer: { maybeHistoryEndpointRenderer: { endpoint: nextEndpoint } } }] } } } } };
  api.filterResponse(response);
  assert.equal(nextEndpoint.watchEndpoint.videoId, D);
  const unseen = [{}];
  pivot = { __instance: { props: { data: { contents: unseen } } } };
  registry.resolveCommand({ playlistEditEndpoint: { ytafQueueAction: action('add', C, 'C') } });
  assert.equal(unseen.length, 2);
  assert.equal(nextEndpoint.watchEndpoint.videoId, C);
  assert.equal(nextEndpoint.clickTrackingParams, 'x');
  api.clear();
  assert.equal(unseen.length, 1);
  assert.equal(nextEndpoint.watchEndpoint.videoId, D);
});

test('all supported locales include queue labels, with matching region selection', async () => {
  const { queueText, queueLanguages } = await import('../src/languages/queue.mjs');
  const { readdirSync } = await import('node:fs');
  const files = readdirSync(new URL('../src/languages/', import.meta.url)).filter(file => file.endsWith('.js') && file !== 'index.js');
  assert.deepEqual(queueLanguages.slice().sort(), files.map(file => file.slice(0, -3)).sort());
  assert.equal(queueText('add', ['de-DE']), 'Zur Warteschlange hinzufügen');
  assert.equal(queueText('add', ['pt-BR']), 'Adicionar à fila');
  assert.equal(queueText('queue', ['xx']), 'Queue');
  for (const locale of queueLanguages) for (const key of ['queue','add','remove','clear','play','more','added','duplicate','full','failed','removed','cleared','show','next','empty']) {
    assert.ok(queueText(key, [locale]).trim());
  }
});

test('channel and duration are kept when the card has them', () => {
  const tile = makeTile(B);
  tile.tileRenderer.metadata.tileMetadataRenderer.lines = [
    { lineRenderer: { items: [{ lineItemRenderer: { text: { simpleText: 'Channel' } } }] } }];
  tile.tileRenderer.header = { tileHeaderRenderer: { thumbnailOverlays: [
    { thumbnailOverlayTimeStatusRenderer: { text: { simpleText: '1:08:38' } } }] } };
  const lockup = { lockupViewModel: { contentType: 'LOCKUP_CONTENT_TYPE_VIDEO',
    metadata: { lockupMetadataViewModel: { title: { content: 'C' }, metadata: { contentMetadataViewModel: {
      metadataRows: [{ metadataParts: [{ text: { content: 'Other' } }] }] } } } },
    contentImage: { thumbnailViewModel: { overlays: [{ thumbnailOverlayBadgeViewModel: { thumbnailBadges: [
      { thumbnailBadgeViewModel: { text: '35:34' } }] } }] } },
    rendererContext: { commandContext: { onTap: { innertubeCommand: endpoint(C) } } } } };
  extendQueueMenus({ contents: [tile, lockup] }, t);
  const { queue } = setup();
  queue.action(custom(menu(tile.tileRenderer.onLongPressCommand)[1]));
  queue.action(custom(menu(lockup.lockupViewModel.rendererContext.commandContext.onLongPress.innertubeCommand)[1]));
  assert.deepEqual(queue.snapshot(), [
    { id: B, title: `Title ${B}`, channel: 'Channel', duration: '1:08:38' },
    { id: C, title: 'C', channel: 'Other', duration: '35:34' }]);
});

test('a chosen queue entry plays out of order, and a dropped command does not block the queue', () => {
  let time = 0;
  const calls = [];
  const queue = createVideoQueue({ t, watchId: () => A, notify() {}, changed() {}, now: () => time,
    dispatch: command => { calls.push(command); return true; } });
  queue.action(action('add', B, 'B'));
  queue.action(action('add', C, 'C'));
  queue.state(1, A);
  queue.action(action('play', D));
  queue.action(action('play', C));
  assert.deepEqual(calls, [endpoint(C)]);
  assert.equal(queue.state(0, A), false);
  time = 11000;
  assert.equal(queue.state(0, A), true);
  assert.deepEqual(calls, [endpoint(C), endpoint(B)]);
});

test('guide gets one queue entry below subscriptions and other responses stay untouched', () => {
  const entry = id => ({ guideEntryRenderer: { navigationEndpoint: { browseEndpoint: { browseId: id } } } });
  const items = [entry('default'), entry('FEsubscriptions'), entry('FElibrary')];
  const guide = { items: [{ guideSectionRenderer: { items: [] } }, { guideSectionRenderer: { items } }] };
  assert.equal(extendGuide(guide, t), true);
  assert.equal(extendGuide(guide, t), false);
  assert.equal(items.length, 4);
  assert.equal(items[2].guideEntryRenderer.formattedTitle.simpleText, 'queue');
  assert.equal(items[2].guideEntryRenderer.navigationEndpoint.playlistEditEndpoint.ytafQueueAction.action, 'page');
  assert.equal(extendGuide({ items: 'x' }, t), false);
});

test('an entry can be moved up, but not beyond the top', () => {
  const { queue } = setup();
  queue.action(action('add', B, 'B'));
  queue.action(action('add', C, 'C'));
  queue.action(action('up', C));
  queue.action(action('up', C));
  assert.deepEqual(queue.snapshot().map(item => item.id), [C, B]);
});

test('visible native rows are redrawn through the discovered method only for our data', () => {
  const rows = [{}];
  let draws = 0;
  class View {
    other() { return 1; }
    Ha() { draws++; return { nextState: this.state }; }
  }
  const view = Object.assign(new View(), { props: { data: { contents: rows } } });
  const doc = { querySelector: () => ({ __instance: view }) };
  assert.equal(redrawQueueRows(doc, rows, true), true);
  assert.equal(redrawQueueRows(doc, rows, false), true);
  assert.deepEqual([draws, view.props.data.version, view.props.data.selectedIndex], [2, 2, 1]);
  assert.equal(redrawQueueRows(doc, [], false), false);
  assert.equal(redrawQueueRows({ querySelector: () => null }, rows, false), false);
});

test('up-next card announces the queued video and gets YouTube\'s own choice back', () => {
  const card = { contentId: A, contentImage: { thumbnailViewModel: { image: {}, keep: 1 } },
    metadata: { lockupMetadataViewModel: { title: { content: 'Own' } } }, rendererContext: { own: true } };
  const before = JSON.stringify(card);
  const overlay = type => ({ timelyActionRenderer: { type, actionButtons: [
    { itemSectionRenderer: { contents: [{ lockupViewModel: card }] } }] } });
  const response = types => ({ playerOverlays: { playerOverlayRenderer: { timelyActionRenderers: types.map(overlay) } } });
  assert.equal(upNextCards(response(['OTHER'])).length, 0);
  const [record] = upNextCards(response(['TIMELY_ACTION_TYPE_UP_NEXT']));
  updateUpNextCard(record, { id: B, title: 'Queued', channel: 'Channel', duration: '3:00' });
  assert.equal(card.contentId, B);
  assert.equal(card.metadata.lockupMetadataViewModel.title.content, 'Queued');
  assert.deepEqual(card.rendererContext.commandContext.onTap.innertubeCommand, endpoint(B));
  assert.equal(card.contentImage.thumbnailViewModel.keep, 1);
  updateUpNextCard(record, null);
  assert.equal(JSON.stringify(card), before);
});
