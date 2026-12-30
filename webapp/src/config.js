const CONFIG_KEY = 'ytaf-configuration-cobalt-adfree-v2';
const defaultConfig = {
  enableAdBlock: true,
  startupPage: 'home',
  muteStartupSound: false,
  enableSponsoredQrCodeBlock: true,
  enableSponsorBlock: true,
  sponsorBlockActions: {},
  sponsorBlockExcludedChannels: [],
  enableAiSList: false,
  aiSListWarn: false,
  aiSListExcludedChannels: [],
  enableSponsorBlockSponsor: true,
  enableSponsorBlockIntro: true,
  enableSponsorBlockOutro: true,
  enableSponsorBlockInteraction: true,
  enableSponsorBlockSelfPromo: true,
  enableSponsorBlockMusicOfftopic: true,
  enableSponsorBlockPreview: false,
  enableSponsorBlockFiller: false,
  enableSponsorBlockHook: false,
  enableAutoLogin: true,
  enableReturnYouTubeDislike: true,
  enableShorts: true,
  enableAutoSubtitles: false,
  subtitleMode: 'native',
  subtitleTranslateLang: 'off',
  qualityPreference: 'auto',
  nonDolbyGainPercent: 70,
  blueVisualizerGesture: 1,
  blueScreenOffGesture: 2,
  visualizerAutoStartMinutes: 0,
  disableAv1: false,
  oledBlackTheme: false,
  hideEndscreenCards: false,
  enableDeArrow: false,
  enableDeArrowTitles: true,
  enableDeArrowThumbnails: true,
  enableOriginalVideoTitles: false,
  hideYouTubeLogo: false,
  onScreenClockMode: 'off',
  onScreenClockLastActiveMode: 'always',
  onScreenClockPosition: 'top-right',
  onScreenClockFormat: '24h',
  onScreenClockStyle: 'framed',
  buttonMappings: {
    red: { short: 'unassigned', double: 'unassigned', long: 'unassigned' },
    yellow: { short: 'unassigned', double: 'unassigned', long: 'unassigned' },
    blue: { short: 'visualizer', double: 'screen_off', long: 'unassigned' },
    '0': 'toggle_subtitles',
    '1': 'speed_down',
    '2': 'unassigned',
    '3': 'speed_up',
    '4': 'unassigned',
    '5': 'unassigned',
    '6': 'unassigned',
    '7': 'unassigned',
    '8': 'unassigned',
    '9': 'unassigned'
  }
};

const VISUALIZER_AUTO_START_VALID_MINUTES = [0, 15, 30, 45, 60];
const SUBTITLE_MODES = ['native', 'on', 'off'];
const SUBTITLE_TRANSLATE_LANGS = [
  'off',
  'ui',
  'hu',
  'en',
  'de',
  'es',
  'fr',
  'it',
  'pt',
  'pl',
  'cs',
  'sk',
  'ro',
  'hr',
  'sr',
  'bg',
  'el',
  'tr',
  'uk',
  'ru',
  'nl',
  'sv',
  'da',
  'fi',
  'nb',
  'ar',
  'he',
  'hi',
  'id',
  'vi',
  'th',
  'ja',
  'ko',
  'zh-Hans',
  'zh-Hant'
];
const ON_SCREEN_CLOCK_ACTIVE_MODES = ['always', 'menus', 'watch'];
const ON_SCREEN_CLOCK_STYLES = ['framed', 'plain'];
const BUTTON_COLOR_KEYS = ['red', 'yellow', 'blue'];
const BUTTON_COLOR_GESTURES = ['short', 'double', 'long'];
const BUTTON_DIGIT_KEYS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
const BUTTON_WEBAPP_ACTIONS = [
  'play_pause',
  'refresh_page',
  'seek_backward_10',
  'seek_forward_10',
  'speed_down',
  'speed_up',
  'toggle_subtitles',
  'toggle_oled_theme',
  'sponsorblock_skip',
  'toggle_clock',
  'toggle_queue'
];
const BUTTON_COLOR_ACTIONS = [
  'unassigned',
  'visualizer',
  'screen_off',
  ...BUTTON_WEBAPP_ACTIONS
];
const BUTTON_DIGIT_ACTIONS = ['unassigned', ...BUTTON_WEBAPP_ACTIONS];
const LEGACY_BLUE_GESTURE_NAMES = { 1: 'short', 2: 'double', 3: 'long' };

function cloneDefaultButtonMappings() {
  return {
    red: { ...defaultConfig.buttonMappings.red },
    yellow: { ...defaultConfig.buttonMappings.yellow },
    blue: { ...defaultConfig.buttonMappings.blue },
    '0': defaultConfig.buttonMappings['0'],
    '1': defaultConfig.buttonMappings['1'],
    '2': defaultConfig.buttonMappings['2'],
    '3': defaultConfig.buttonMappings['3'],
    '4': defaultConfig.buttonMappings['4'],
    '5': defaultConfig.buttonMappings['5'],
    '6': defaultConfig.buttonMappings['6'],
    '7': defaultConfig.buttonMappings['7'],
    '8': defaultConfig.buttonMappings['8'],
    '9': defaultConfig.buttonMappings['9']
  };
}

function normalizeButtonMappingsConfig(value) {
  const result = cloneDefaultButtonMappings();
  if (!value || typeof value !== 'object') {
    return result;
  }
  for (const color of BUTTON_COLOR_KEYS) {
    const rawColor = value[color];
    if (rawColor && typeof rawColor === 'object') {
      for (const gesture of BUTTON_COLOR_GESTURES) {
        const candidate = rawColor[gesture];
        result[color][gesture] = BUTTON_COLOR_ACTIONS.includes(candidate)
          ? candidate
          : defaultConfig.buttonMappings[color][gesture];
      }
    }
  }
  for (const digit of BUTTON_DIGIT_KEYS) {
    const candidate = value[digit];
    result[digit] = BUTTON_DIGIT_ACTIONS.includes(candidate)
      ? candidate
      : defaultConfig.buttonMappings[digit];
  }
  return result;
}

function migrateLegacyBlueConfig(cfg) {
  const migrated = cloneDefaultButtonMappings();
  const hasLegacy =
    cfg &&
    (cfg.blueVisualizerGesture !== undefined ||
      cfg.blueScreenOffGesture !== undefined);
  if (!hasLegacy) {
    return migrated;
  }
  const valid = [0, 1, 2, 3];
  const visualizer = valid.includes(cfg.blueVisualizerGesture)
    ? cfg.blueVisualizerGesture
    : 1;
  let screenOff = valid.includes(cfg.blueScreenOffGesture)
    ? cfg.blueScreenOffGesture
    : 2;
  if (visualizer !== 0 && visualizer === screenOff) {
    screenOff = 0;
  }
  migrated.blue = {
    short: 'unassigned',
    double: 'unassigned',
    long: 'unassigned'
  };
  if (LEGACY_BLUE_GESTURE_NAMES[visualizer]) {
    migrated.blue[LEGACY_BLUE_GESTURE_NAMES[visualizer]] = 'visualizer';
  }
  if (LEGACY_BLUE_GESTURE_NAMES[screenOff]) {
    migrated.blue[LEGACY_BLUE_GESTURE_NAMES[screenOff]] = 'screen_off';
  }
  return migrated;
}

function normalizeSubtitleModeConfig(value) {
  if (SUBTITLE_MODES.includes(value)) {
    return value;
  }
  if (typeof value === 'boolean') {
    return value ? 'on' : 'native';
  }
  return 'native';
}

function migrateLegacySubtitleMode(cfg) {
  if (cfg && cfg.subtitleMode !== undefined) {
    return normalizeSubtitleModeConfig(cfg.subtitleMode);
  }
  if (cfg && typeof cfg.enableAutoSubtitles === 'boolean') {
    return cfg.enableAutoSubtitles ? 'on' : 'native';
  }
  return defaultConfig.subtitleMode;
}

function normalizeSubtitleTranslateLangConfig(value) {
  if (typeof value !== 'string') {
    return 'off';
  }
  const lower = value.trim().toLowerCase();
  if (!lower) {
    return 'off';
  }
  for (let i = 0; i < SUBTITLE_TRANSLATE_LANGS.length; i += 1) {
    if (SUBTITLE_TRANSLATE_LANGS[i].toLowerCase() === lower) {
      return SUBTITLE_TRANSLATE_LANGS[i];
    }
  }
  return 'off';
}

function normalizeConfigValue(key, value) {
  if (key === 'visualizerAutoStartMinutes') {
    return VISUALIZER_AUTO_START_VALID_MINUTES.includes(value) ? value : 0;
  }
  if (key === 'subtitleMode') {
    return normalizeSubtitleModeConfig(value);
  }
  if (key === 'subtitleTranslateLang') {
    return normalizeSubtitleTranslateLangConfig(value);
  }
  if (key === 'enableAutoSubtitles' || key === 'enableOriginalVideoTitles') {
    return Boolean(value);
  }
  if (key === 'onScreenClockLastActiveMode') {
    return ON_SCREEN_CLOCK_ACTIVE_MODES.includes(value) ? value : 'always';
  }
  if (key === 'onScreenClockStyle') {
    return ON_SCREEN_CLOCK_STYLES.includes(value) ? value : 'framed';
  }
  if (key === 'buttonMappings') {
    return normalizeButtonMappingsConfig(value);
  }
  return value;
}

let localConfig = window.__ytafConfigState;

if (!localConfig || typeof localConfig !== 'object') {
  try {
    localConfig = JSON.parse(
      window.localStorage[CONFIG_KEY] || JSON.stringify(defaultConfig)
    );
  } catch (err) {
    console.warn('Config read failed:', err);
    localConfig = null;
  }

  // Valid JSON is not necessarily a usable config, e.g. a stored "null".
  if (!localConfig || typeof localConfig !== 'object' || Array.isArray(localConfig)) {
    localConfig = { ...defaultConfig, buttonMappings: cloneDefaultButtonMappings() };
  }

  if (localConfig && typeof localConfig === 'object') {
    if (localConfig.visualizerAutoStartMinutes !== undefined) {
      localConfig.visualizerAutoStartMinutes = normalizeConfigValue(
        'visualizerAutoStartMinutes',
        localConfig.visualizerAutoStartMinutes
      );
    }
    localConfig.subtitleMode = migrateLegacySubtitleMode(localConfig);
    localConfig.enableAutoSubtitles = localConfig.subtitleMode === 'on';
    if (localConfig.subtitleTranslateLang !== undefined) {
      localConfig.subtitleTranslateLang = normalizeConfigValue(
        'subtitleTranslateLang',
        localConfig.subtitleTranslateLang
      );
    }
    if (localConfig.onScreenClockLastActiveMode !== undefined) {
      localConfig.onScreenClockLastActiveMode = normalizeConfigValue(
        'onScreenClockLastActiveMode',
        localConfig.onScreenClockLastActiveMode
      );
    }
    if (localConfig.onScreenClockStyle !== undefined) {
      localConfig.onScreenClockStyle = normalizeConfigValue(
        'onScreenClockStyle',
        localConfig.onScreenClockStyle
      );
    }
    if (localConfig.buttonMappings === undefined) {
      localConfig.buttonMappings = migrateLegacyBlueConfig(localConfig);
    } else {
      localConfig.buttonMappings = normalizeButtonMappingsConfig(
        localConfig.buttonMappings
      );
    }
  }

  window.__ytafConfigState = localConfig;
}

export function configRead(key) {
  if (localConfig[key] === undefined) {
    const fallback =
      key === 'subtitleMode'
        ? migrateLegacySubtitleMode(localConfig)
        : defaultConfig[key];
    console.warn(
      'Populating key',
      key,
      'with default value',
      fallback
    );
    localConfig[key] = fallback;
  } else {
    const normalized = normalizeConfigValue(key, localConfig[key]);
    if (normalized !== localConfig[key]) {
      localConfig[key] = normalized;
    }
  }

  return localConfig[key];
}

function dispatchConfigChanged(target, key, value) {
  try {
    target.dispatchEvent(
      new CustomEvent('ytaf-config-changed', {
        detail: { key, value }
      })
    );
  } catch (err) {
    const event = document.createEvent('Event');
    event.initEvent('ytaf-config-changed', true, true);
    event.detail = { key, value };
    target.dispatchEvent(event);
  }
}

export function configWrite(key, value) {
  const normalizedValue = normalizeConfigValue(key, value);
  console.info('Setting key', key, 'to', ['sponsorBlockExcludedChannels', 'aiSListExcludedChannels'].includes(key) ? '[channel exceptions]' : normalizedValue);
  localConfig[key] = normalizedValue;
  if (key === 'subtitleMode') {
    localConfig.enableAutoSubtitles = normalizedValue === 'on';
  } else if (key === 'enableAutoSubtitles') {
    if (normalizedValue) {
      localConfig.subtitleMode = 'on';
    } else if (
      localConfig.subtitleMode === undefined ||
      localConfig.subtitleMode === 'on'
    ) {
      localConfig.subtitleMode = 'native';
    }
  }
  window.__ytafConfigState = localConfig;
  try {
    window.localStorage[CONFIG_KEY] = JSON.stringify(localConfig);
  } catch (err) {
    // Keep the setting for this session even if it cannot be stored.
    console.warn('Config write failed:', err);
  }

  let applyResult = null;

  if (key === 'enableShorts') {
    if (typeof window.__ytafApplyShortsState === 'function') {
      try {
        applyResult = window.__ytafApplyShortsState();
      } catch (err) {
        console.error('[ytaf shorts] live apply threw', err);
      }
    }
  }

  dispatchConfigChanged(document, key, normalizedValue);
  dispatchConfigChanged(window, key, normalizedValue);

  return applyResult;
}
