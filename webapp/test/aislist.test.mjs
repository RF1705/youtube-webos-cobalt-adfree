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

test('existing TV tiles react to download, exceptions, reuse and disabling without reloading', () => {
  let changed, request, pending, hidden = false;
  const config = {};
  const tile = {
    data: listed.tileRenderer,
    hasAttribute: () => hidden,
    setAttribute() { hidden = true; },
    removeAttribute() { hidden = false; }
  };
  const win = {
    document: { querySelectorAll: () => [tile], dispatchEvent() {} },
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
  assert.equal(hidden, false);
  request.status = 200;
  request.responseText = '@Example';
  request.onload();
  request.onloadend();
  pending();
  assert.equal(hidden, true);
  assert.equal(win.__ytafAiStatus.hidden, 1);
  assert.equal(items.length, 1);
  config.aiSListExcludedChannels = [{id}];
  changed('aiSListExcludedChannels');
  pending();
  assert.equal(hidden, false);
  config.aiSListExcludedChannels = [];
  changed('aiSListExcludedChannels');
  pending();
  assert.equal(hidden, true);
  tile.data = {};
  pending();
  assert.equal(hidden, false);
  tile.data = listed.tileRenderer;
  pending();
  assert.equal(hidden, true);
  config.enableAiSList = false;
  changed('enableAiSList');
  pending();
  assert.equal(hidden, false);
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
  let refresh, changed, hidden = false;
  const config = {enableAiSList: true};
  const tile = {
    data: {contentId: 'abcdefghijk', contentType: 'TILE_CONTENT_TYPE_VIDEO'},
    hasAttribute: () => hidden,
    setAttribute() { hidden = true; },
    removeAttribute() { hidden = false; }
  };
  const win = {
    document: {querySelectorAll: () => [tile], dispatchEvent() {}},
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
  assert.equal(hidden, true);
  assert.equal(win.__ytafAiStatus.identified, 1);
  config.aiSListExcludedChannels = [{id}];
  changed('aiSListExcludedChannels');
  refresh();
  assert.equal(hidden, false);
  assert.equal(requests.filter(url => url.includes('/oembed?')).length, 1);
});
