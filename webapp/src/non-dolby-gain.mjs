export const NON_DOLBY_GAIN_KEY = 'nonDolbyGainPercent';
export const NON_DOLBY_GAIN_DEFAULT = 70;
export function normalizeNonDolbyGain(value) {
  return Number.isInteger(value) && value >= 0 && value <= 100
    ? value : NON_DOLBY_GAIN_DEFAULT;
}

export function stepNonDolbyGain(value, direction) {
  return Math.max(0, Math.min(100, normalizeNonDolbyGain(value) + Math.sign(direction)));
}

// The native API may be missing in older Cobalt or on a stock webOS runtime.
// In that case the menu is hidden rather than displaying a non-working control.
export function applyNonDolbyGain(win, value) {
  try {
    const settings = win.h5vcc && win.h5vcc.settings;
    return Boolean(settings && typeof settings.set === 'function' &&
      settings.set('Ytaf.NonDolbyGainPercent', normalizeNonDolbyGain(value)));
  } catch {
    return false;
  }
}
