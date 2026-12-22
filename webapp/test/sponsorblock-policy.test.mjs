import test from 'node:test';
import assert from 'node:assert/strict';
import {
  categoryAction, normalizeExceptions, channelAllowsSkip, currentChannel,
  playbackVideoId, rememberChannel, eligibleSegments, segmentKey
} from '../src/sponsorblock-policy.mjs';

const id = 'UC' + 'a'.repeat(22);
const other = 'UC' + 'b'.repeat(22);
const videoId = 'abcdefghijk';
const video2 = 'lmnopqrstuv';

test('legacy switches migrate without changing behavior; explicit modes win', () => {
  assert.equal(categoryAction({}, 'intro', true), 'auto');
  assert.equal(categoryAction({}, 'intro', false), 'off');
  for (const action of ['ask', 'markers', 'off', 'auto']) {
    assert.equal(categoryAction({intro: action}, 'intro', true), action);
  }
  assert.equal(categoryAction({intro: 'invalid'}, 'intro', false), 'off');
});

test('channel exceptions are deduplicated and never match by display name', () => {
  const saved = normalizeExceptions([{id, name: 'Same'},{id, name:'Changed'},{id:'invalid'}]);
  assert.deepEqual(saved, [{id,name:'Same'}]);
  assert.equal(channelAllowsSkip(saved, {id, name:'Changed'}), false);
  assert.equal(channelAllowsSkip(saved, {id:other, name:'Same'}), true);
  assert.equal(channelAllowsSkip(saved, null), false);
  assert.equal(channelAllowsSkip([], null), true);
});

test('metadata must match the current video and watch page', () => {
  let watch = true;
  const win = {location:{hash:'#/watch?v='+videoId}, ytInitialPlayerResponse:{videoDetails:{videoId:video2,channelId:other}}};
  const doc = {body:{classList:{contains: name => watch && name === 'WEB_PAGE_TYPE_WATCH'}},getElementById:()=>null,querySelector:()=>null};
  assert.equal(playbackVideoId(win,doc),videoId);
  assert.equal(currentChannel(win,doc),null);
  rememberChannel(win,{videoDetails:{videoId,channelId:id,author:'Channel'}});
  assert.equal(currentChannel(win,doc).id,id);
  win.location.hash = '#/watch?v='+video2;
  assert.equal(currentChannel(win,doc).id,other);
  watch=false;
  assert.equal(currentChannel(win,doc),null);
});

test('marker/off modes never trigger any skip; ask is offered only once', () => {
  const segments = ['intro','sponsor','outro','filler'].map(category=>({category,segment:[10,20]}));
  const actions = {intro:'ask',sponsor:'auto',outro:'markers',filler:'off'};
  const action = category=>actions[category];
  const result = eligibleSegments(segments,12,action,{},{});
  assert.equal(result.ask,segments[0]);
  assert.deepEqual(result.auto,[segments[1]]);
  assert.equal(eligibleSegments(segments,12,action,{}, {[segmentKey(segments[0])]:true}).ask,undefined);
  assert.deepEqual(eligibleSegments(segments,21,action,{},{}).auto,[]);
});
