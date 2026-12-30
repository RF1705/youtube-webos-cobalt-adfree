import assert from 'node:assert/strict';
import test from 'node:test';
import { installCastDeviceInfo } from '../src/cast-device-info.mjs';
import { installStartupSoundBlocker } from '../src/startup-sound-blocker.mjs';

const native = {
  brand: 'LG', model: '55NANO80SPA', firmware: '03.51.17', chipset: 'LM21A_ATSC'
};
const generic = {
  brand: 'BrandName', model: 'ModelName', year: 2022, os: 'Linux',
  chipset: 'ChipsetModelNumber', clientName: 'TVHTML5', mdxDialServerType: 'MDX_DIAL_SERVER_TYPE_SYSTEM'
};

function fixture(withStartupSound = false) {
  const calls = [];
  class XHR {
    send() {}
    open(...args) {
      calls.push({ xhr: this, args });
      return 'opened';
    }
  }
  const win = {
    XMLHttpRequest: XHR,
    location: { href: 'https://www.youtube.com/tv' },
    h5vcc: { system: { ytafDeviceInformation: JSON.stringify(native) } },
    tectonicConfig: { deviceInfo: Object.freeze({ ...generic }) }
  };
  if (withStartupSound) installStartupSoundBlocker(win, () => true);
  installCastDeviceInfo(win);
  return { win, calls, xhr: new XHR() };
}

function connect(info = generic, path = '/api/lounge/bc/bind') {
  return path + '?device=LOUNGE_SCREEN&name=Living+Room&id=a%2Fb&deviceInfo=' +
    encodeURIComponent(JSON.stringify(info)) + '&app=lb-v4&zx=%7E%21#fragment';
}

test('only changes the Lounge screen label on BrowserChannel and WebChannel', () => {
  const { win, calls, xhr } = fixture();
  const installed = win.XMLHttpRequest.prototype.open;
  installCastDeviceInfo(win);
  assert.equal(win.XMLHttpRequest.prototype.open, installed);
  for (const path of ['https://www.youtube.com/api/lounge/bc/bind', '/api/lounge/wc']) {
    assert.equal(xhr.open('POST', connect(generic, path), false, 'user', 'pass'), 'opened');
    const call = calls.pop();
    assert.equal(call.xhr, xhr);
    const expected = connect({ ...generic, brand: 'LG', model: native.model }, path);
    assert.deepEqual(call.args, ['POST', expected, false, 'user', 'pass']);
  }
  assert.deepEqual(win.tectonicConfig.deviceInfo, generic);
});

test('keeps non-placeholder fields and decodes form spaces and literal plus signs', () => {
  const { calls, xhr } = fixture();
  const info = { ...generic, brand: 'Existing Brand', extra: 'a + b' };
  xhr.open('GET', connect(info).replace(/%20/g, '+'));
  assert.deepEqual(calls[0].args, ['GET', connect({ ...info, model: native.model })]);
});

test('leaves sender, pairing, player, unrelated and malformed requests untouched', () => {
  const { win, calls, xhr } = fixture();
  let reads = 0;
  Object.defineProperty(win, 'h5vcc', { get() { reads++; return null; } });
  for (const url of [
    connect(native), connect(null), connect([]),
    connect().replace('LOUNGE_SCREEN', 'REMOTE_CONTROL'),
    connect().replace('device=LOUNGE_SCREEN&', ''),
    connect().replace('&id=', '&device=REMOTE_CONTROL&id='),
    connect().replace('&id=', '&deviceInfo=bad&id='),
    connect(generic, '/api/lounge/bc/test'),
    connect(generic, '/api/lounge/pairing/register_pairing_code'),
    connect(generic, '/youtubei/v1/player'),
    'https://www.youtube.com.example.org' + connect(),
    'http://www.youtube.com' + connect(),
    '/api/lounge/wc#' + connect(),
    '/api/lounge/bc/bind?device=LOUNGE_SCREEN&deviceInfo=%ZZ',
    '/api/lounge/bc/bind?device=LOUNGE_SCREEN&deviceInfo=%7B',
    '/api/lounge/bc/bind?SID=abc&RID=1',
    new URL('https://www.youtube.com/tv')
  ]) {
    xhr.open('GET', url);
    assert.equal(calls.pop().args[1], url);
  }
  assert.equal(reads, 0);
});

test('missing or inaccessible diagnostics pass through and can recover on reconnect', () => {
  const { win, calls, xhr } = fixture();
  const system = win.h5vcc.system;
  const url = connect();
  for (const info of [null, {}, generic, { brand: 'LG', model: 'webOS_TV' }]) {
    system.ytafDeviceInformation = JSON.stringify(info);
    xhr.open('GET', url);
    assert.equal(calls.pop().args[1], url);
  }
  system.ytafDeviceInformation = JSON.stringify(native);
  Object.defineProperty(win, 'h5vcc', { configurable: true, get() { throw Error('unavailable'); } });
  xhr.open('GET', url);
  assert.equal(calls.pop().args[1], url);
  Object.defineProperty(win, 'h5vcc', { value: { system } });
  xhr.open('GET', url);
  assert.equal(calls.pop().args[1], connect({ ...generic, brand: 'LG', model: native.model }));
});

test('composes with the startup sound hook in preload order', () => {
  const { calls, xhr } = fixture(true);
  xhr.open('POST', connect());
  assert.equal(calls[0].args[1], connect({ ...generic, brand: 'LG', model: native.model }));
});

test('preserves a request without a fragment and a model already set by YouTube', () => {
  const { xhr, calls } = fixture();
  const info = { ...generic, model: 'Existing Model' };
  xhr.open('POST', connect(info).split('#')[0]);
  assert.equal(calls[0].args[1], connect({ ...info, brand: 'LG' }).split('#')[0]);
});

test('missing or read-only XHR does not block preload', () => {
  installCastDeviceInfo({});
  const proto = Object.freeze({ open() {} });
  installCastDeviceInfo({ XMLHttpRequest: { prototype: proto } });
});
