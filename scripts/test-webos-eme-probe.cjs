const { test } = require('node:test');
const assert = require('node:assert/strict');
const { runEmeTests, runPlayReadyService } = require('../webos-eme-probe/probe.js');

test('EME tests negotiate and attach/detach MediaKeys without sessions', async () => {
  const events = [];
  const requests = [];
  const keys = { createSession() { assert.fail('must not create a license session'); } };
  const nav = {
    requestMediaKeySystemAccess(system, configs) {
      requests.push([system, configs[0].videoCapabilities[0].robustness]);
      assert.equal(configs[0].sessionTypes[0], 'temporary');
      if (configs[0].videoCapabilities[0].robustness === 'HW_SECURE_DECODE') {
        return Promise.reject(Object.assign(new Error('private value'), { name: 'NotSupportedError' }));
      }
      return Promise.resolve({ createMediaKeys: () => Promise.resolve(keys) });
    }
  };
  const attachments = [];
  await runEmeTests(nav, { setMediaKeys(value) { attachments.push(value); return Promise.resolve(); } },
    line => events.push(line), 100);
  assert.deepEqual(requests, [
    ['com.widevine.alpha', undefined],
    ['com.widevine.alpha', 'HW_SECURE_ALL'],
    ['com.widevine.alpha', 'HW_SECURE_DECODE'],
    ['com.microsoft.playready', undefined]
  ]);
  assert.deepEqual(attachments, [keys, null, keys, null, keys, null]);
  assert.ok(events.includes('Widevine HW_SECURE_DECODE: requestMediaKeySystemAccess failed (NotSupportedError)'));
  assert.ok(events.includes('PlayReady EME: attached to video'));
  assert.ok(!events.join('\n').includes('private value'));
});

test('EME timeout stops further cases', async () => {
  let calls = 0;
  const events = [];
  await runEmeTests({ requestMediaKeySystemAccess() { calls++; return new Promise(() => {}); } },
    {}, line => events.push(line), 10);
  assert.equal(calls, 1);
  assert.ok(events.some(line => line.includes('TimeoutError')));
});

test('PlayReady service accepts own app ID and unloads immediately', async () => {
  const calls = [];
  const events = [];
  const windowObject = { webOS: { service: { request(uri, opts) {
    calls.push([uri, opts.method, opts.parameters]);
    const replies = {
      isLoaded: { returnValue: true, loadStatus: false },
      load: { returnValue: true, clientId: 'private-client-id' },
      unload: { returnValue: true }
    };
    opts.onSuccess(replies[opts.method]);
  } } } };
  await runPlayReadyService(windowObject, line => events.push(line), 100);
  assert.deepEqual(calls, [
    ['luna://com.webos.service.drm/', 'isLoaded', { appId: 'com.rf1705.drmprobe' }],
    ['luna://com.webos.service.drm/', 'load', { drmType: 'playready', appId: 'com.rf1705.drmprobe' }],
    ['luna://com.webos.service.drm/', 'unload', { clientId: 'private-client-id' }]
  ]);
  assert.deepEqual(events, ['PlayReady service: load accepted', 'PlayReady service: unloaded']);
});

test('PlayReady permission rejection is not treated as success', async () => {
  const events = [];
  const windowObject = { PalmServiceBridge: function () {
    this.call = (uri, params) => {
      assert.match(uri, /isLoaded$/);
      assert.equal(JSON.parse(params).appId, 'com.rf1705.drmprobe');
      this.onservicecallback(JSON.stringify({ returnValue: false, errorCode: 1, errorText: 'private' }));
    };
    this.cancel = () => {};
  } };
  await runPlayReadyService(windowObject, line => events.push(line), 100);
  assert.deepEqual(events, ['PlayReady service: isLoaded rejected (errorCode=1)']);
});
