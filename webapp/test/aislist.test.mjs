import { test } from 'node:test';
import assert from 'node:assert/strict';
import { filterAiVideos, installAiSList, parseList } from '../src/aislist.mjs';

const id = 'UC' + 'x'.repeat(22);
const listed = { tileRenderer: {
  onSelectCommand: { watchEndpoint: { videoId: 'abcdefghijk' } },
  metadata: { tileMetadataRenderer: { lines: [{ browseEndpoint: { browseId: id, canonicalBaseUrl: '/@Example' } }] } }
} };
const unknown = { videoRenderer: { ownerText: { simpleText: '@Example' } } };
const search = items => ({ contents: { tvSearchResultsRenderer: { items } } });

test('TV recommendations respect channel exceptions, queue and autoplay', () => {
  const items = [listed, unknown];
  const queue = { ytafVideoQueueShelf: true, items: [listed] };
  const autoplay = [listed];
  const response = { contents: { singleColumnWatchNextResults: { pivot: { items, queue }, autoplay } } };
  const lists = [parseList('! comment\r\n@EXAMPLE\ninvalid')];
  filterAiVideos(response, lists, [{id}]);
  assert.equal(items.length, 2);
  filterAiVideos(response, lists, []);
  assert.deepEqual(items, [unknown]);
  assert.deepEqual(queue.items, [listed]);
  assert.deepEqual(autoplay, [listed]);
});

test('filter channel IDs on home and search but preserve subscriptions and ambiguous cards', () => {
  for (const [browseId, count] of [['FEsubscriptions', 2], ['FEwhat_to_watch', 1]]) {
    const items = [listed, unknown];
    filterAiVideos({ endpoint: { browseEndpoint: { browseId } }, contents: {items} }, [parseList(id)], []);
    assert.equal(items.length, count);
  }
  const items = [listed, unknown];
  filterAiVideos(search(items), [parseList(id)], []);
  assert.deepEqual(items, [unknown]);
});

test('no network until opt-in, warnlist optional, cached matches respect live exceptions', () => {
  const config = {};
  const requests = [];
  let changed;
  const win = {
    addEventListener(key, callback) { changed = key => callback({ detail: { key } }); },
    setInterval() {},
    XMLHttpRequest: class {
      open(method, url) { requests.push(url); }
      send() {
        this.status = 200;
        this.responseText = requests.length === 4 ? id : '@other';
        this.onload();
        this.onloadend();
      }
    }
  };
  installAiSList(win, key => config[key]);
  assert.equal(requests.length, 0);
  const remaining = () => {
    const items = [listed];
    win.__ytafAiFilter(search(items));
    return items.length;
  };
  config.enableAiSList = true;
  changed('enableAiSList');
  assert.equal(requests.length, 2);
  assert.equal(remaining(), 1);
  config.aiSListWarn = true;
  changed('aiSListWarn');
  assert.equal(requests.length, 4);
  assert.equal(remaining(), 0);
  config.aiSListExcludedChannels = [{id}];
  assert.equal(remaining(), 1);
  config.aiSListExcludedChannels = [];
  config.enableAiSList = false;
  changed('enableAiSList');
  assert.equal(remaining(), 1);
});

function mountedList(tile) {
  class View {
    constructor() {
      this.props = {data: {items: [{tileRenderer: tile.data}, unknown], selectedIndex: 1}};
      this.state = {};
      this.renders = 0;
    }
    redraw() {
      this.renders++;
      return {nextState: this.state};
    }
  }
  const view = new View();
  const document = {
    querySelectorAll: selector => selector.startsWith('ytlr-tile') ? [tile] : [{__instance: view}],
    dispatchEvent() {}
  };
  return {view, document};
}

test('existing TV tiles react to download, exceptions, reuse and disabling without reloading', () => {
  let changed, request, pending;
  const config = {};
  const tile = {
    data: listed.tileRenderer,
  };
  const {view, document} = mountedList(tile);
  const win = {
    document,
    CustomEvent: class {},
    setInterval() {},
    setTimeout(fn) { pending = fn; return 1; },
    addEventListener(name, fn) { changed = key => fn({detail: {key}}); },
    XMLHttpRequest: class {
      open() {}
      abort() {}
      send() { request = this; }
    }
  };
  installAiSList(win, key => config[key]);
  const items = [listed];
  win.__ytafAiFilter(search(items));
  config.enableAiSList = true;
  changed('enableAiSList');
  pending();
  assert.equal(view.props.data.items.length, 2);
  request.status = 200;
  request.responseText = '@Example';
  request.onload();
  request.onloadend();
  pending();
  assert.deepEqual(view.props.data.items, [unknown]);
  assert.equal(win.__ytafAiStatus.hidden, 1);
  assert.equal(view.props.data.selectedIndex, 0);
  pending();
  assert.equal(view.renders, 1);
  config.aiSListExcludedChannels = [{id}];
  changed('aiSListExcludedChannels');
  pending();
  assert.equal(view.props.data.items.length, 2);
  config.aiSListExcludedChannels = [];
  changed('aiSListExcludedChannels');
  pending();
  assert.deepEqual(view.props.data.items, [unknown]);
  tile.data = {};
  view.props.data.items = [{tileRenderer: tile.data}, unknown];
  pending();
  assert.equal(view.props.data.items.length, 2);
  tile.data = listed.tileRenderer;
  view.props.data.items = [listed, unknown];
  pending();
  assert.deepEqual(view.props.data.items, [unknown]);
  config.enableAiSList = false;
  changed('enableAiSList');
  pending();
  assert.equal(view.props.data.items.length, 2);
});

test('TV menu channel IDs and standalone escaped handles work without a byline', () => {
  const ownerId = 'UC8mPr46hdun6Q4LKHm4fG0w';
  const video = {tileRenderer: {contentType: 'TILE_CONTENT_TYPE_VIDEO',
    onLongPressCommand: {items: [{browseEndpoint: {browseId: ownerId}}]}}};
  const items = [video, {tileRenderer: {metadata: {browseEndpoint: {canonicalBaseUrl: '/@Pr%C3%A4gnantErkl%C3%A4rt'}}}}];
  const response = {contents: {tvSurfaceContentRenderer: {items}}};
  filterAiVideos(response, [parseList(ownerId)], [{id: ownerId}]);
  assert.equal(items.length, 2);
  filterAiVideos(response, [parseList(ownerId + '\n@PrägnantErklärt')], []);
  assert.equal(items.length, 0);
});

test('visible TV card without owner resolves via oEmbed once, then respects exceptions', async () => {
  const requests = [];
  let refresh, changed;
  const config = {enableAiSList: true};
  const tile = {
    data: {contentId: 'abcdefghijk', contentType: 'TILE_CONTENT_TYPE_VIDEO'},
  };
  const {view, document} = mountedList(tile);
  const win = {
    document,
    CustomEvent: class {},
    setInterval() {},
    setTimeout(fn) { refresh = fn; return 1; },
    addEventListener(name, fn) { changed = key => fn({detail: {key}}); },
    XMLHttpRequest: class {
      open(method, url) { this.url = url; requests.push(url); }
      send() {
        this.status = 200;
        this.responseText = this.url.includes('/oembed?')
          ? JSON.stringify({title: 'Video', author_url: 'https://www.youtube.com/channel/' + id})
          : this.url.endsWith('_channelids.txt') ? id : '@Other';
        this.onload();
        this.onloadend?.();
      }
    }
  };
  installAiSList(win, key => config[key]);
  win.__ytafAiFilter(search([{tileRenderer: {...tile.data}}]));
  refresh();
  await new Promise(resolve => setImmediate(resolve));
  refresh();
  assert.deepEqual(view.props.data.items, [unknown]);
  assert.equal(win.__ytafAiStatus.identified, 1);
  const reopened = [{tileRenderer: {...tile.data}}, unknown];
  win.__ytafAiFilter(search(reopened));
  assert.deepEqual(reopened, [unknown]);
  config.aiSListExcludedChannels = [{id}];
  changed('aiSListExcludedChannels');
  refresh();
  assert.equal(view.props.data.items.length, 2);
  assert.equal(requests.filter(url => url.includes('/oembed?')).length, 1);
});

test('search removes channel and every identified upload before rendering, without gaps', () => {
  const channel = {tileRenderer: {contentType: 'TILE_CONTENT_TYPE_CHANNEL', contentId: id}};
  const row = {items: [
    channel, listed, unknown, {channelRenderer: {channelId: id}},
    {lockupViewModel: {contentType: 'LOCKUP_CONTENT_TYPE_CHANNEL',
      rendererContext: {commandContext: {onTap: {browseEndpoint: {browseId: id}}}}}},
    {tileRenderer: {contentType: 'TILE_CONTENT_TYPE_VIDEO', channelId: id, contentId: '01234567890'}},
    {richItemRenderer: {content: {videoRenderer: {channelId: id}}}}
  ], selectedIndex: 2, initialSelectedIndex: 6};
  const response = {contents: {sectionListRenderer: {targetId: 'search-feed', contents: [
    {shelfRenderer: {content: {horizontalListRenderer: row}}},
    {shelfRenderer: {content: {horizontalListRenderer: {items: [channel]}}}}
  ]}}};
  assert.equal(filterAiVideos(response, [parseList(id)], [{id}]), 0);
  assert.equal(filterAiVideos(response, [parseList(id)], []), 7);
  assert.equal(response.contents.sectionListRenderer.contents.length, 1);
  assert.deepEqual(row.items, [unknown]);
  assert.equal(row.selectedIndex, 0);
  assert.equal(row.initialSelectedIndex, 0);
});

test('watch grid moves following videos up while retaining queue and selected video', () => {
  const row = items => ({shelfRenderer: {tvhtml5ShelfRendererType: 'TVHTML5_SHELF_RENDERER_TYPE_GRID',
    content: {horizontalListRenderer: {items, visibleItemCount: 2, selectedIndex: 0}}}});
  const queue = row([listed]);
  queue.shelfRenderer.ytafVideoQueueShelf = true;
  const next = {videoRenderer: {videoId: '12345678901'}};
  const section = {contents: [row([unknown, listed]), row([next]), queue], selectedIndex: 1};
  const response = {contents: {singleColumnWatchNextResults: {pivot: {sectionListRenderer: section}}}};
  filterAiVideos(response, [parseList(id)], []);
  assert.equal(section.contents.length, 2);
  assert.equal(section.selectedIndex, 0);
  const list = section.contents[0].shelfRenderer.content.horizontalListRenderer;
  assert.equal(list.selectedIndex, 1);
  assert.deepEqual(list.items, [unknown, next]);
  assert.equal(section.contents[1], queue);
  assert.deepEqual(queue.shelfRenderer.content.horizontalListRenderer.items, [listed]);
});

test('pagination removes matches and retains the continuation token', () => {
  const token = {continuationItemRenderer: {}};
  const items = [listed, unknown, listed, token];
  filterAiVideos({onResponseReceivedActions: [{appendContinuationItemsAction: {
    continuationItems: items
  }}]}, [parseList(id)], []);
  assert.deepEqual(items, [unknown, token]);
});

test('installed TV filter compacts the actual response even with live DOM support enabled', () => {
  const config = {enableAiSList: true};
  const win = {
    document: {querySelectorAll: () => [], dispatchEvent() {}},
    setInterval() {}, setTimeout() { return 1; }, addEventListener() {},
    XMLHttpRequest: class {
      open(method, url) { this.url = url; }
      send() {
        this.status = 200;
        this.responseText = this.url.endsWith('_channelids.txt') ? id : '@Example';
        this.onload();
        this.onloadend();
      }
    }
  };
  installAiSList(win, key => config[key]);
  const cards = () => [
    {tileRenderer: {contentType: 'TILE_CONTENT_TYPE_CHANNEL', contentId: id}},
    listed, unknown, {tileRenderer: {channelId: id, contentId: '01234567890'}}
  ];
  const items = cards();
  win.__ytafAiFilter(search(items));
  assert.deepEqual(items, [unknown]);
  config.aiSListExcludedChannels = [{id}];
  const allowed = cards();
  win.__ytafAiFilter(search(allowed));
  assert.deepEqual(allowed, cards());
});
