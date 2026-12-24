import test from 'node:test';
import assert from 'node:assert/strict';
import {nameFromOembed,nameFromChannelPage,resolveChannelName} from '../src/sponsorblock-channel-name.mjs';
const id = 'UC'+'a'.repeat(22);
const other = 'UC'+'b'.repeat(22);
const videoId = 'abcdefghijk';

test('oEmbed names are accepted for the requested video, but reject conflicting channel IDs', () => {
  assert.equal(nameFromOembed({author_name:'Example',author_url:'https://www.youtube.com/@example'},id),'Example');
  assert.equal(nameFromOembed({author_name:'Other',author_url:'https://www.youtube.com/channel/'+other},id),'');
  assert.equal(nameFromOembed({author_name:id},id),'');
});

test('public channel pages only resolve matching channel metadata with nested objects', () => {
  const html = '<script>var ytInitialData = '+JSON.stringify({metadata:{channelMetadataRenderer:{
    title:'Example "Channel" {title}',avatar:{thumbnails:[{url:'example'}]},externalId:id
  }}})+'</script>';
  assert.equal(nameFromChannelPage(html,id),'Example "Channel" {title}');
  assert.equal(nameFromChannelPage(html,other),'');
  assert.equal(nameFromChannelPage('<title>YouTube</title>',id),'');
});

test('missing current name requests same-origin oEmbed then channel page if necessary', async () => {
  const requests=[];
  class Xhr {
    open(method,path){requests.push(path);this.path=path;}
    send(){this.status=200;this.responseText=this.path.startsWith('/oembed')?'':JSON.stringify({
      channelMetadataRenderer:{externalId:id,title:'Channel Name'}
    });this.onload();}
  }
  assert.equal(await resolveChannelName({XMLHttpRequest:Xhr},id,videoId),'Channel Name');
  assert.deepEqual(requests,['/oembed?format=json&url='+encodeURIComponent('https://www.youtube.com/watch?v='+videoId),'/channel/'+id]);
  assert.equal(await resolveChannelName({XMLHttpRequest:Xhr},'invalid',videoId),'');
});
