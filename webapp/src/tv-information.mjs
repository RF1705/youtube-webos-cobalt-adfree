// Prefer the native read-only device diagnostics API. Older runtimes may
// expose real Starboard system properties only in their generated UA.
// Only parse the structured device section, never arbitrary identifiers.
// https://cobalt.googlesource.com/cobalt/+/refs/heads/23.lts.stable/cobalt/browser/user_agent_string.cc

function known(value) {
  const clean = typeof value === 'string' ? value.trim() : '';
  return clean && !/^(?:unknown|undefined|null|webos_tv|0|n\/a)$/i.test(clean)
    ? clean : '';
}

export function readTvInformation(userAgent = '', screenInfo = {}, h5vcc = undefined) {
  let native = null;
  try {
    const raw = h5vcc && h5vcc.system && h5vcc.system.ytafDeviceInformation;
    if (typeof raw === 'string' && raw.length <= 65536) {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        native = parsed;
      }
    }
  } catch (_) {
    // Older runtimes or inaccessible APIs: retain the legacy UA fallback.
  }
  const ua = String(userAgent || '');
  const cobalt = ua.match(/\bCobalt\/([^\s,()]+)/i);
  const starboard = ua.match(/\bStarboard\/([^\s,()]+)/i);
  const platform = ua.match(/\bwebOS(?:\.TV| TV)?(?:[\s/-]+([\d]+(?:\.[\d]+)*))?/i);
  // ODM_DeviceType_Chipset_ModelYear/Firmware (Brand, Model)
  // Chipset identifiers can contain underscores, e.g. LM21A_ATSC.
  const device = cobalt && ua.match(/,\s*[^_,\s]+_TV_([^/]+)_\d+\/([^\s(),]+)\s*\(\s*([^,()]+),\s*([^()]+)\)/i);
  const osVersion = known(platform && platform[1]);
  const firmware = known(device && device[2]);
  const width = Number(screenInfo && screenInfo.width);
  const height = Number(screenInfo && screenInfo.height);
  return {
    // A native response is authoritative, even if some fields are unavailable.
    // Never use the generic client identity to fill missing native fields.
    brand: native ? known(native.brand) : known(device && device[3]),
    model: native ? known(native.model) : known(device && device[4]),
    webos: native ? known(native.webos) : osVersion,
    firmware: native ? known(native.firmware) : (firmware !== osVersion ? firmware : ''),
    chipset: native ? known(native.chipset) : known(device && device[1]),
    cobalt: known(cobalt && cobalt[1]),
    starboard: known(starboard && starboard[1]),
    screen: Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
      ? Math.round(width) + ' × ' + Math.round(height) : ''
  };
}
