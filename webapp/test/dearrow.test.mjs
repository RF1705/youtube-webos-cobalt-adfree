import test from 'node:test';
import assert from 'node:assert/strict';
import { selectBranding, thumbnailUrl, videoIdFromUrl, createBrandingClient } from '../src/dearrow-api.mjs';
test('valid branding and original preference', () => {
  assert.deepEqual(selectBranding({titles:[{title:'clean',votes:2}],thumbnails:[{timestamp:0,votes:1}]}),{title:'clean',timestamp:0});
  assert.equal(selectBranding({titles:[{title:'clean',votes:2},{original:true,votes:3}]}).title,null);
  assert.deepEqual(selectBranding(null),{title:null,timestamp:null});
  assert.equal(selectBranding({thumbnails:[{timestamp:-1,votes:2}]}).timestamp,null);
});
test('video ID and URL', () => {
  assert.equal(videoIdFromUrl('https://i.ytimg.com/vi/abcdefghijk/hqdefault.jpg'),'abcdefghijk');
  assert.equal(videoIdFromUrl('/watch?v=abcdefghijk'),'abcdefghijk');
  assert.equal(videoIdFromUrl('/watch?v=short'),null);
  assert.match(thumbnailUrl('abcdefghijk',0),/time=0$/);
});
test('deduplicates requests and caches negative responses', async () => {
  let calls=0;
  const get=createBrandingClient(async()=>{calls++;return null;});
  await Promise.all([get('abcdefghijk'),get('abcdefghijk')]);
  await get('abcdefghijk');
  assert.equal(calls,1);
});
test('limits concurrent requests', async () => {
  let active=0, peak=0;
  const get=createBrandingClient(async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,5));active--;return null;});
  await Promise.all(Array.from({length:12},(_,i)=>get(String(i).padStart(11,'0'))));
  assert.equal(peak,4);
});
