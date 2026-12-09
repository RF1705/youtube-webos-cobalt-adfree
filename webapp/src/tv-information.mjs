// Cobalt 23 exposes Starboard system properties in its generated UA.
// Only parse the structured device section, never arbitrary identifiers.
// https://cobalt.googlesource.com/cobalt/+/refs/heads/23.lts.stable/cobalt/browser/user_agent_string.cc

function known(value) {
  const clean = typeof value === 'string' ? value.trim() : '';
  return clean && !/^(?:unknown|undefined|null|webos_tv|0|n\/a)$/i.test(clean)
    ? clean : '';
}

export function readTvInformation(userAgent = '', screenInfo = {}) {
  const ua = String(userAgent || '');
  const cobalt = ua.match(/\bCobalt\/([^\s,()]+)/i);
  const starboard = ua.match(/\bStarboard\/([^\s,()]+)/i);
  const platform = ua.match(/\bwebOS(?:\.TV| TV)?(?:[\s\/-]+([\d]+(?:\.[\d]+)*))?/i);
  // ODM_DeviceType_Chipset_ModelYear/Firmware (Brand, Model)
  // Chipset identifiers can contain underscores, e.g. LM21A_ATSC.
  const device = cobalt && ua.match(/,\s*[^_,\s]+_TV_([^/]+)_\d+\/([^\s(),]+)\s*\(\s*([^,()]+),\s*([^()]+)\)/i);
  const osVersion = known(platform && platform[1]);
  const firmware = known(device && device[2]);
  const width = Number(screenInfo && screenInfo.width);
  const height = Number(screenInfo && screenInfo.height);
  return {
    brand: known(device && device[3]),
    model: known(device && device[4]),
    webos: osVersion,
    // The native implementation falls back to webos_release when firmware
    // is missing. Do not present that fallback as a confirmed firmware.
    firmware: firmware !== osVersion ? firmware : '',
    chipset: known(device && device[1]),
    cobalt: known(cobalt && cobalt[1]),
    starboard: known(starboard && starboard[1]),
    screen: Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
      ? Math.round(width) + ' × ' + Math.round(height) : ''
  };
}
