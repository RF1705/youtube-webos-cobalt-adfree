const CONFIG_KEY = 'ytaf-configuration-cobalt-adfree-v2';
const defaultConfig = {
  enableAdBlock: true,
  startupPage: 'home',
  muteStartupSound: false,
  enableSponsoredQrCodeBlock: true,
  enableSponsorBlock: true,
  sponsorBlockActions: {},
  sponsorBlockExcludedChannels: [],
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
  hideYouTubeLogo: false,
  onScreenClockMode: 'off',
  onScreenClockPosition: 'top-right',
  onScreenClockFormat: '24h'
};

const VISUALIZER_AUTO_START_VALID_MINUTES = [0, 15, 30, 45, 60];

function normalizeConfigValue(key, value) {
  if (key === 'visualizerAutoStartMinutes') {
    return VISUALIZER_AUTO_START_VALID_MINUTES.includes(value) ? value : 0;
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
    localConfig = { ...defaultConfig };
  }

  if (
    localConfig &&
    typeof localConfig === 'object' &&
    localConfig.visualizerAutoStartMinutes !== undefined
  ) {
    localConfig.visualizerAutoStartMinutes = normalizeConfigValue(
      'visualizerAutoStartMinutes',
      localConfig.visualizerAutoStartMinutes
    );
  }

  window.__ytafConfigState = localConfig;
}

export function configRead(key) {
  if (localConfig[key] === undefined) {
    console.warn(
      'Populating key',
      key,
      'with default value',
      defaultConfig[key]
    );
    localConfig[key] = defaultConfig[key];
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
  console.info('Setting key', key, 'to', key === 'sponsorBlockExcludedChannels' ? '[channel exceptions]' : normalizedValue);
  localConfig[key] = normalizedValue;
  window.__ytafConfigState = localConfig;
  window.localStorage[CONFIG_KEY] = JSON.stringify(localConfig);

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
