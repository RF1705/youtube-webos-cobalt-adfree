import test from 'node:test';
import assert from 'node:assert/strict';
import { collectVideoTiles, rememberTile, patchTile, identifyThumbnail } from '../src/dearrow-tiles.mjs';
test('TV tile contentId and real nested metadata, patch and restore', () => {
  const title={runs:[{text:'Original'}]}, thumbnail={thumbnails:[{url:'https://i.ytimg.com/vi/QjjpDhHh_QI/hqdefault.jpg'}]};
  const response={contents:{items:[{tileRenderer:{contentType:'TILE_CONTENT_TYPE_VIDEO',contentId:'QjjpDhHh_QI',metadata:{tileMetadataRenderer:{title}},header:{tileHeaderRenderer:{thumbnail}}}},{tileRenderer:{contentType:'TILE_CONTENT_TYPE_CHANNEL',contentId:'QjjpDhHh_QI'}}]}};
  const found=collectVideoTiles(response);
  assert.equal(found.length,1); assert.equal(found[0].id,'QjjpDhHh_QI');
  const rec=rememberTile(found[0]); patchTile(rec,'Better','data:image/jpeg;base64,abc');
  assert.equal(title.simpleText,'Better'); assert.equal(title.runs,undefined);
  assert.equal(thumbnail.thumbnails[0].url,'data:image/jpeg;base64,abc');
  patchTile(rec,null,null); assert.deepEqual(title,{runs:[{text:'Original'}]});
  assert.equal(thumbnail.thumbnails[0].url,rec.thumbnails[0].url);
});
test('identify a TV background and a replacement',()=>{
  const owners=new Map([['data:image/jpeg;base64,abc','QjjpDhHh_QI']]);
  assert.equal(identifyThumbnail('url("https://i.ytimg.com/vi/QjjpDhHh_QI/hqdefault.jpg")',owners),'QjjpDhHh_QI');
  assert.equal(identifyThumbnail('url("data:image/jpeg;base64,abc")',owners),'QjjpDhHh_QI');
});
