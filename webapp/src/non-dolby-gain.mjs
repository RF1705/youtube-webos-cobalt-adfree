export const NON_DOLBY_GAIN_KEY = 'nonDolbyGainPercent';
export const NON_DOLBY_GAIN_DEFAULT = 70;
export const NON_DOLBY_GAIN_OPTIONS = [100, 90, 80, 70, 60, 50, 40];

export function normalizeNonDolbyGain(value) {
  return NON_DOLBY_GAIN_OPTIONS.includes(value) ? value : NON_DOLBY_GAIN_DEFAULT;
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
