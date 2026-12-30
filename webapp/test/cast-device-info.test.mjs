import assert from 'node:assert/strict';
import test from 'node:test';
import { installCastDeviceInfo } from '../src/cast-device-info.mjs';

class XHR {
  open(...args) { return args; }
}
const system = { ytafDeviceInformation: JSON.stringify({ brand: 'LG', model: '55NANO80SPA' }) };
installCastDeviceInfo({ XMLHttpRequest: XHR, location: { href: 'https://www.youtube.com/tv' }, h5vcc: { system } });

function connect(path, brand = 'BrandName', model = 'ModelName') {
  const info = encodeURIComponent(JSON.stringify({ brand, model, chipset: 'A + B' }));
  return path + '?device=LOUNGE_SCREEN&name=Living+Room&id=a%2Fb&deviceInfo=' + info + '&zx=%7E#end';
}

test('both Lounge transports replace only placeholders and preserve pairing and XHR arguments', () => {
  const bind = 'https://www.youtube.com/api/lounge/bc/bind';
  const wc = '/api/lounge/wc';
  const xhr = new XHR();
  assert.deepEqual(xhr.open('POST', connect(bind), false), ['POST', connect(bind, 'LG', '55NANO80SPA'), false]);
  const url = connect(wc, 'Existing').replace(/%20/g, '+');
  assert.deepEqual(xhr.open('POST', url), ['POST', connect(wc, 'Existing', '55NANO80SPA')]);
});

test('unrelated requests and malformed screen data pass through', () => {
  for (const url of [
    connect('/youtubei/v1/player'), connect('/api/lounge/pairing/register_pairing_code'),
    connect('https://example.org/api/lounge/wc'),
    connect('/api/lounge/wc').replace('id=', 'device=REMOTE_CONTROL&id='),
    connect('/api/lounge/wc').replace('LOUNGE_SCREEN', 'REMOTE_CONTROL'),
    '/api/lounge/wc?device=LOUNGE_SCREEN&deviceInfo=%ZZ'
  ]) assert.equal(new XHR().open('GET', url)[1], url);
});
