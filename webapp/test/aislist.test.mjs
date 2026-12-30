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
        this.responseText = requests.length === 1 ? '@other' : id;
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
  assert.equal(requests.length, 1);
  assert.equal(remaining(), 1);
  config.aiSListWarn = true;
  changed('aiSListWarn');
  assert.equal(requests.length, 2);
  assert.equal(remaining(), 0);
  config.aiSListExcludedChannels = [{id}];
  assert.equal(remaining(), 1);
  config.aiSListExcludedChannels = [];
  config.enableAiSList = false;
  changed('enableAiSList');
  assert.equal(remaining(), 1);
});
