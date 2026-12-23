import test from 'node:test';
import assert from 'node:assert/strict';
import { installMediaDiagnostics } from '../src/media-diagnostics.mjs';

test('logs offered formats and capability results without leaking response data', async () => {
  const lines = [];
  const buffer = {};
  const error = new Error('secret signed URL');
  const promise = Promise.resolve({ supported: true, smooth: true, powerEfficient: false });
  class MediaSource {
    static isTypeSupported(mime) { return mime.includes('vp09'); }
    addSourceBuffer(mime) {
      if (mime.includes('av01')) throw error;
      return buffer;
    }
  }
  class HTMLMediaElement { canPlayType() { return 'maybe'; } }
  const win = {
    MediaSource, HTMLMediaElement,
    navigator: { mediaCapabilities: { decodingInfo() { return promise; } } },
    ytInitialPlayerResponse: {
      playabilityStatus: { status: 'OK', reason: 'PRIVATE_REASON' },
      streamingData: {
        serverAbrStreamingUrl: 'https://secret.example',
        adaptiveFormats: [
          { itag: 248, mimeType: 'video/webm; codecs="vp09.00.51.08"', width: 1920, height: 1080, fps: 60, url: 'https://secret.example/token' },
          { itag: 251, mimeType: 'audio/webm; codecs="opus"', audioSampleRate: '48000', signatureCipher: 'PRIVATE_SIGNATURE' }
        ]
      },
      videoDetails: { title: 'PRIVATE_TITLE', videoId: 'PRIVATE_ID' }
    }
  };
  const diagnostics = installMediaDiagnostics(win, (line) => lines.push(line));
  diagnostics.captureResponse(win.ytInitialPlayerResponse);
  assert.equal(win.MediaSource.isTypeSupported('video/webm; codecs="vp09.00.51.08"; width=1920; height=1080'), true);
  assert.equal(win.MediaSource.isTypeSupported('video/mp4; codecs="av01.0.08M.08"'), false);
  assert.equal(new HTMLMediaElement().canPlayType('audio/mp4; codecs="mp4a.40.2"'), 'maybe');
  assert.equal(new MediaSource().addSourceBuffer('video/webm; codecs="vp09"'), buffer);
  assert.throws(() => new MediaSource().addSourceBuffer('video/mp4; codecs="av01"'), (e) => e === error);
  const returned = win.navigator.mediaCapabilities.decodingInfo({ video: { contentType: 'video/webm; codecs="vp09"', width: 1280, height: 720 } });
  assert.equal(returned, promise);
  await returned;
  const output = lines.join('\n');
  assert.match(output, /player-response.*"status":"OK"/);
  assert.match(output, /adaptive-format.*"itag":248/);
  assert.match(output, /adaptive-format.*"audioSampleRate":48000/);
  assert.match(output, /isTypeSupported.*"width":1920.*"supported":true/);
  assert.match(output, /isTypeSupported.*"supported":false/);
  assert.match(output, /addSourceBuffer.*"accepted":false/);
  assert.match(output, /decodingInfo.*"supported":true/);
  assert.equal(lines.filter((line) => line.includes('adaptive-format')).length, 2);
  assert.doesNotMatch(output, /PRIVATE_|secret\.example|signatureCipher|signed URL/);
});

test('missing streaming data and nested player response are captured; logging failure is harmless', () => {
  const lines = [];
  const controller = installMediaDiagnostics({}, (line) => lines.push(line));
  controller.captureResponse({ response: { playerResponse: { playabilityStatus: { status: 'UNPLAYABLE' } } } });
  assert.match(lines.join('\n'), /"status":"UNPLAYABLE".*"hasStreamingData":false/);
  assert.doesNotThrow(() => installMediaDiagnostics({}, () => { throw Error('logger failure'); }).captureResponse({ playabilityStatus: { status: 'ERROR' } }));
});

test('diagnostic logging starts automatically through the native Gold bridge', () => {
  const lines = [];
  const win = { ytafMediaDiagnosticLog(line) { lines.push(line); } };
  const controller = installMediaDiagnostics(win);
  assert.match(lines[0], /^\[YTAF media\] Diagnostics initialized /);
  controller.captureResponse({ playabilityStatus: { status: 'UNPLAYABLE' } });
  assert.match(lines[1], /^\[YTAF media\] player-response /);
});

test('reports DRM family counts without exposing private DRM metadata', () => {
  const lines = [];
  const diagnostics = installMediaDiagnostics({}, (line) => lines.push(line));
  diagnostics.captureResponse({
    playabilityStatus: { status: 'OK' },
    streamingData: {
      formats: [{ itag: 18, mimeType: 'video/mp4' }],
      adaptiveFormats: [
        { itag: 149, mimeType: 'audio/mp4; codecs="mp4a.40.2"', drmFamilies: ['DRM_FAMILY_WIDEVINE'], licenseUrl: 'PRIVATE_URL', pssh: 'PRIVATE_PSSH' },
        { itag: 146, mimeType: 'video/mp4; codecs="avc1.640028"', drmFamilies: ['PRIVATE_FAMILY'], keyId: 'PRIVATE_KEY' },
        { itag: 140, mimeType: 'audio/mp4', drmFamilies: [] }
      ]
    }
  });
  const output = lines.join('\n');
  assert.match(output, /"drmFormats":0,"drmAdaptiveFormats":2/);
  assert.match(output, /"itag":149.*"drmFamilyCount":1.*"drmFamilies":\["DRM_FAMILY_WIDEVINE"\]/);
  assert.match(output, /"itag":146.*"drmFamilies":\["unknown"\]/);
  assert.match(output, /"itag":18.*"hasDrmFamilies":false/);
  assert.match(output, /"itag":140.*"hasDrmFamilies":true.*"drmFamilyCount":0/);
  assert.doesNotMatch(output, /PRIVATE_|licenseUrl|keyId|pssh/);
});

test('EME observer preserves promise identity, arguments, this, and rejection', async () => {
  const lines = [];
  const access = {};
  const err = Object.assign(new Error('PRIVATE_LICENSE'), { name: 'NotSupportedError' });
  const ok = Promise.resolve(access);
  const bad = Promise.reject(err);
  const called = [];
  const nav = {
    requestMediaKeySystemAccess(system, configs) {
      assert.equal(this, nav);
      called.push([system, configs]);
      return system === 'com.widevine.alpha' ? ok : bad;
    }
  };
  const win = { navigator: nav };
  installMediaDiagnostics(win, (line) => lines.push(line));
  const configs = [{ videoCapabilities: [{ robustness: 'HW_SECURE_ALL', contentType: 'PRIVATE_MIME' }],
    audioCapabilities: [{ robustness: 'PRIVATE_ROBUSTNESS' }] }];
  assert.equal(called.length, 0, 'diagnostics do not request access themselves');
  assert.equal(nav.requestMediaKeySystemAccess('com.widevine.alpha', configs), ok);
  assert.equal(await ok, access);
  assert.equal(nav.requestMediaKeySystemAccess('PRIVATE_SYSTEM', []), bad);
  await assert.rejects(bad, (error) => error === err);
  assert.equal(called[0][1], configs);
  const output = lines.join('\n');
  assert.match(output, /eme-request.*"keySystem":"com.widevine.alpha".*"robustness":\["unknown","HW_SECURE_ALL"\]/);
  assert.match(output, /eme-result.*"keySystem":"com.widevine.alpha","accepted":true/);
  assert.match(output, /eme-result.*"keySystem":"unknown","accepted":false,"error":"NotSupportedError"/);
  assert.doesNotMatch(output, /PRIVATE_/);
});

test('EME observer preserves synchronous exceptions', () => {
  const lines = [];
  const error = new TypeError('PRIVATE_ERROR');
  const nav = { requestMediaKeySystemAccess() { throw error; } };
  installMediaDiagnostics({ navigator: nav }, (line) => lines.push(line));
  assert.throws(() => nav.requestMediaKeySystemAccess('com.widevine.alpha', []),
    (caught) => caught === error);
  assert.match(lines.join('\n'), /eme-result.*"accepted":false,"error":"TypeError"/);
  assert.doesNotMatch(lines.join('\n'), /PRIVATE_ERROR/);
});
