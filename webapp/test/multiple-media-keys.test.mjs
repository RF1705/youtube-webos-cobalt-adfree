import assert from 'node:assert/strict';
import { installMediaDiagnostics } from '../src/media-diagnostics.mjs';

const lines = [];
const pending = [];
class Element {
  setMediaKeys() { return Promise.resolve(); }
}
class Access {
  createMediaKeys() {
    return new Promise((resolve, reject) => pending.push({ resolve, reject }));
  }
}
const access = new Access();
const navigator = { requestMediaKeySystemAccess: async () => access };
installMediaDiagnostics({ navigator, HTMLMediaElement: Element }, line => lines.push(line));
await navigator.requestMediaKeySystemAccess('com.widevine.alpha', []);
const first = access.createMediaKeys();
const second = access.createMediaKeys();
pending[1].resolve({});
const keys = await second;
const video = new Element();
await video.setMediaKeys(keys);
await video.setMediaKeys(null);
pending[0].reject(new Error('not-for-diagnostics'));
await assert.rejects(first);
const events = name => lines.filter(line => line.includes(' ' + name + ' '))
  .map(line => JSON.parse(line.slice(line.indexOf('{'))));
const [a, b, ok, failed] = events('eme-create-keys');
assert.notEqual(a.callId, b.callId);
assert.equal(a.objectId, b.objectId);
assert.equal(ok.callId, b.callId);
assert.equal(ok.accepted, true);
assert.equal(failed.callId, a.callId);
assert.equal(failed.accepted, false);
const [attach, , detach] = events('eme-set-keys');
assert.ok(ok.keysObject);
assert.equal(attach.keysObject, ok.keysObject);
assert.equal(detach.keysObject, null);
assert.ok(!lines.join('').includes('not-for-diagnostics'));
