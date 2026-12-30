import { readTvInformation } from './tv-information.mjs';

// BrowserChannel and WebChannel send the screen label separately from the
// pairing name. Keep the generic Starboard profile and shared deviceInfo
// intact: YouTube also uses them to select playback and UI capabilities.
const LOUNGE_PATH = /^\/api\/lounge\/(?:bc\/bind|wc)\/?$/;

function screenUrl(win, url) {
  if (typeof url !== 'string' || !url.includes('deviceInfo=')) return url;
  const parsed = new URL(url, win.location.href);
  if (
    parsed.protocol !== 'https:' ||
    !/^(?:www\.)?youtube\.com$/.test(parsed.host) ||
    !LOUNGE_PATH.test(parsed.pathname)
  ) return url;

  // Cobalt 25 lacks URL.searchParams. Work on raw fields to preserve the
  // encoding and order of everything outside deviceInfo, including tokens.
  const fragment = url.indexOf('#');
  const end = fragment < 0 ? url.length : fragment;
  const start = url.indexOf('?') + 1;
  if (!start || start >= end) return url;
  const fields = url.slice(start, end).split('&');
  const devices = fields.filter(field => field.startsWith('device='));
  if (devices.length !== 1 || devices[0] !== 'device=LOUNGE_SCREEN') return url;
  const infos = fields.filter(field => field.startsWith('deviceInfo='));
  if (infos.length !== 1) return url;

  const raw = infos[0].slice('deviceInfo='.length);
  const info = JSON.parse(decodeURIComponent(raw.replace(/\+/g, ' ')));
  if (!info || (info.brand !== 'BrandName' && info.model !== 'ModelName')) return url;

  // Only the commercial brand and model belong in the Lounge label.
  const { brand, model } = readTvInformation('', {}, win.h5vcc);
  if (!brand || !model || brand === 'BrandName' || model === 'ModelName') return url;
  if (info.brand === 'BrandName') info.brand = brand;
  if (info.model === 'ModelName') info.model = model;

  fields[fields.indexOf(infos[0])] = 'deviceInfo=' + encodeURIComponent(JSON.stringify(info));
  return url.slice(0, start) + fields.join('&') + url.slice(end);
}

export function installCastDeviceInfo(win) {
  const proto = win && win.XMLHttpRequest && win.XMLHttpRequest.prototype;
  if (!proto || typeof proto.open !== 'function' || proto.open.__ytafCastDeviceInfo) return;
  const originalOpen = proto.open;
  function open(method, url) {
    try {
      if (arguments.length >= 2) arguments[1] = screenUrl(win, url);
    } catch (_) {
      // Malformed requests and unavailable diagnostics must pass through.
    }
    return originalOpen.apply(this, arguments);
  }
  open.__ytafCastDeviceInfo = true;
  try {
    proto.open = open;
  } catch (_) {
    // Leave non-writable XHR implementations alone.
  }
}
