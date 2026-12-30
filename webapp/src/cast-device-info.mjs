import { readTvInformation } from './tv-information.mjs';

function screenUrl(win, url) {
  const { origin, pathname, search } = new URL(url, win.location.href);
  if (origin !== 'https://www.youtube.com' && origin !== 'https://youtube.com') return url;
  if (!/^\/api\/lounge\/(?:bc\/bind|wc)\/?$/.test(pathname)) return url;

  // Cobalt 25 lacks URL.searchParams. Keep the pairing fields byte-for-byte.
  const fields = search.slice(1).split('&');
  const devices = fields.filter(field => field.startsWith('device='));
  if (devices.length !== 1 || devices[0] !== 'device=LOUNGE_SCREEN') return url;
  const params = fields.filter(field => field.startsWith('deviceInfo='));
  if (params.length !== 1) return url;
  const raw = params[0].slice('deviceInfo='.length);
  const info = JSON.parse(decodeURIComponent(raw.replace(/\+/g, ' ')));
  if (info.brand !== 'BrandName' && info.model !== 'ModelName') return url;

  const { brand, model } = readTvInformation('', {}, win.h5vcc);
  if (!brand || !model) return url;
  if (info.brand === 'BrandName') info.brand = brand;
  if (info.model === 'ModelName') info.model = model;
  fields[fields.indexOf(params[0])] = 'deviceInfo=' + encodeURIComponent(JSON.stringify(info));
  return url.replace(search, () => '?' + fields.join('&'));
}

export function installCastDeviceInfo(win) {
  const proto = win.XMLHttpRequest.prototype;
  const open = proto.open;
  Reflect.set(proto, 'open', function (method, url) {
    if (typeof url === 'string' && url.includes('deviceInfo=')) {
      try {
        arguments[1] = screenUrl(win, url);
      } catch (_) {
        // Forward the original request if parsing or diagnostics fail.
      }
    }
    return open.apply(this, arguments);
  });
}
