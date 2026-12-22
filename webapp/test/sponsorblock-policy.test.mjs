import test from 'node:test';
import assert from 'node:assert/strict';
import {
  categoryAction, normalizeExceptions, channelAllowsSkip, currentChannel,
  playbackVideoId, rememberChannel, eligibleSegments, segmentKey, enrichExceptions, displayChannelName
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

test('prefer a verified name when live player metadata contains only a channel ID', () => {
  const win = {location:{hash:'#/watch?v='+videoId},
    ytInitialPlayerResponse:{videoDetails:{videoId,channelId:id,author:'Example Channel'}}};
  const doc = {body:{classList:{contains:()=>true}},
    getElementById:()=>({getVideoData:()=>({video_id:videoId,channel_id:id,author:id})}),querySelector:()=>null};
  assert.equal(currentChannel(win,doc).name,'Example Channel');
  win.ytInitialPlayerResponse.videoDetails.channelId=other;
  assert.equal(currentChannel(win,doc).name,id, 'different channel must not lend its name');
});

test('microformat and watch-next owner data resolve names without losing them on partial responses', () => {
  const win = {location:{hash:'#/watch?v='+videoId}};
  const doc = {body:{classList:{contains:()=>true}},getElementById:()=>null,querySelector:()=>null};
  rememberChannel(win,{videoDetails:{videoId,channelId:id},microformat:{playerMicroformatRenderer:{ownerChannelName:'Microformat Name'}}});
  rememberChannel(win,{videoDetails:{videoId,channelId:id}});
  assert.equal(currentChannel(win,doc).name,'Microformat Name');
  rememberChannel(win,{currentVideoEndpoint:{watchEndpoint:{videoId}},
    contents:{singleColumnWatchNextResults:{results:{results:{contents:[
      {videoSecondaryInfoRenderer:{owner:{videoOwnerRenderer:{
        title:{runs:[{text:'Owner Name'}]},navigationEndpoint:{browseEndpoint:{browseId:id}}
      }}}}
    ]}}}}});
  assert.equal(currentChannel(win,doc).name,'Owner Name');
});

test('saved ID-only exceptions gain names when metadata arrives and IDs remain internal', () => {
  const win = {};
  const old = [{id,name:id},{id:other,name:'Known channel'}];
  rememberChannel(win,{videoDetails:{videoId,channelId:id,author:'Resolved channel'}});
  const updated = enrichExceptions(old,win,null);
  assert.deepEqual(updated, [{id,name:'Resolved channel'},{id:other,name:'Known channel'}]);
  assert.equal(displayChannelName(old[0],'Unknown'),'Unknown');
  assert.equal(displayChannelName(updated[0],'Unknown'),'Resolved channel');
});
