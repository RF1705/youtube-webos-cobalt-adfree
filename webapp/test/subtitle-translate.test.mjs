import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

import {
  APP_UI_LANGUAGES,
  AUTO_TRANSLATED_SUFFIX_BY_LOCALE,
  SUBTITLE_TRANSLATE_CONFIG_KEY,
  SUBTITLE_TRANSLATE_LANGUAGES,
  getAutoTranslatedSuffix,
  normalizeSubtitleTranslateLang,
  mapLocaleToTranslateLang,
  resolveSubtitleTranslateTarget,
  sameSubtitleLanguage,
  extractRawQueryParam,
  withTlangRaw,
  patchSubtitleTranslateResponse,
  installSubtitleTranslatePreload
} from '../src/subtitle-translate.mjs';
import { LOCALES, loadLanguageHelpers } from './language-helpers.mjs';
import * as filters from '../src/shorts-response-filter.mjs';
import * as adFilters from '../src/ad-response-filter.mjs';
import { rememberChannel } from '../src/sponsorblock-policy.mjs';
import { installMediaDiagnostics } from '../src/media-diagnostics.mjs';
import { stripSponsoredQrCodePopups } from '../src/sponsored-qr-code-block.mjs';
import {
  HIDE_ENDSCREEN_CARDS_CONFIG_KEY,
  stripEndscreenCards
} from '../src/endscreen-cards-block.mjs';
import {
  ENABLE_YOU_THERE_BLOCK_CONFIG_KEY,
  stripYouTherePrompts
} from '../src/you-there-block.mjs';
import * as buttonMapping from '../src/button-mapping.mjs';
import { createSettingsHeader } from '../src/ui-header.mjs';
import { readTvInformation } from '../src/tv-information.mjs';
import {
  applyNonDolbyGain,
  normalizeNonDolbyGain,
  NON_DOLBY_GAIN_KEY,
  stepNonDolbyGain
} from '../src/non-dolby-gain.mjs';
import * as sponsorPolicy from '../src/sponsorblock-policy.mjs';
import {
  ON_SCREEN_CLOCK_LAST_ACTIVE_MODE_KEY,
  normalizeOnScreenClockMode,
  normalizeOnScreenClockActiveMode,
  normalizeOnScreenClockPosition,
  normalizeOnScreenClockFormat,
  normalizeOnScreenClockStyle
} from '../src/on-screen-clock-controller.mjs';
import {
  VISUALIZER_AUTO_START_KEY,
  normalizeVisualizerAutoStartMinutes
} from '../src/visualizer-auto-start-controller.mjs';
import * as subtitleTranslate from '../src/subtitle-translate.mjs';

const SIGNED_EN_URL =
  'https://www.youtube.com/api/timedtext?v=0e3GPea1Tyg&ei=abc%2Bdef&caps=asr&opi=112496729&xoaf=5&hl=en&ip=0.0.0.0&ipbits=0&expire=1767000000&sparams=ip%2Cipbits%2Cexpire%2Cv%2Cei%2Ccaps%2Copi%2Cxoaf&signature=A5224B%2F6829%3D%3D.3121CD5A&key=yt8&lang=en';

const SIGNED_ASR_URL = `${SIGNED_EN_URL}&kind=asr`;

function makePlayerResponse(rendererOverrides = {}, { nested = false } = {}) {
  const payload = {
    videoDetails: { videoId: '0e3GPea1Tyg', title: 'Test Video' },
    captions: {
      playerCaptionsTracklistRenderer: {
        captionTracks: [
          {
            baseUrl: SIGNED_EN_URL,
            name: { runs: [{ text: 'English' }] },
            vssId: '.en',
            languageCode: 'en',
            isTranslatable: true
          }
        ],
        audioTracks: [
          {
            captionTrackIndices: [0],
            audioTrackId: 'en-US.4'
          }
        ],
        defaultAudioTrackIndex: 0,
        translationLanguages: [
          { languageCode: 'en', languageName: { runs: [{ text: 'English' }] } },
          { languageCode: 'de', languageName: { runs: [{ text: 'German' }] } }
        ],
        ...rendererOverrides
      }
    }
  };
  return nested ? { playerResponse: payload } : payload;
}

function loadConfigModule(initialStorage = {}) {
  const localStorage = { ...initialStorage };
  const win = {
    localStorage,
    dispatchEvent() {}
  };
  const doc = {
    dispatchEvent() {}
  };
  const source = readFileSync(
    new URL('../src/config.js', import.meta.url),
    'utf8'
  ).replace(/export function /g, 'function ');

  const context = vm.createContext({
    window: win,
    document: doc,
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) {
        this.type = type;
        this.detail = init.detail;
      }
    },
    console: { info() {}, warn() {}, error() {} }
  });

  vm.runInContext(
    `${source}\nthis.__exports = { configRead, configWrite, CONFIG_KEY };`,
    context
  );
  return { ...context.__exports, localStorage };
}

function createPreloadHarness(configOverrides = {}, navigatorLanguages = ['hu-HU']) {
  const preloadSource = readFileSync(
    new URL('../src/adblock-preload.js', import.meta.url),
    'utf8'
  );
  const config = {
    enableShorts: true,
    enableAdBlock: false,
    enableSponsoredQrCodeBlock: false,
    hideEndscreenCards: false,
    enableDeArrow: false,
    enableOriginalVideoTitles: false,
    subtitleTranslateLang: 'off',
    ...configOverrides
  };
  const win = {
    navigator: {
      languages: navigatorLanguages,
      language: navigatorLanguages[0] || ''
    }
  };
  installSubtitleTranslatePreload(win, (key) => config[key]);

  const context = vm.createContext({
    ...filters,
    ...adFilters,
    rememberChannel,
    installMediaDiagnostics,
    stripSponsoredQrCodePopups,
    HIDE_ENDSCREEN_CARDS_CONFIG_KEY,
    stripEndscreenCards,
    ENABLE_YOU_THERE_BLOCK_CONFIG_KEY,
    stripYouTherePrompts,
    configRead: (key) => config[key],
    document: { querySelector: () => null },
    window: win,
    console: { info() {}, log() {}, warn() {}, error() {} }
  });
  vm.runInContext(
    preloadSource.slice(
      preloadSource.indexOf('if (!window.__ytafPreloadExecuted)')
    ),
    context
  );

  return {
    config,
    parse(value) {
      context.input = JSON.stringify(value);
      return JSON.parse(
        vm.runInContext('JSON.stringify(JSON.parse(input))', context)
      );
    }
  };
}

test('config.js defaults subtitleTranslateLang to off and normalizes valid/invalid values', () => {
  const fresh = loadConfigModule();
  assert.equal(fresh.configRead(SUBTITLE_TRANSLATE_CONFIG_KEY), 'off');

  fresh.configWrite(SUBTITLE_TRANSLATE_CONFIG_KEY, 'hu');
  assert.equal(fresh.configRead(SUBTITLE_TRANSLATE_CONFIG_KEY), 'hu');

  fresh.configWrite(SUBTITLE_TRANSLATE_CONFIG_KEY, 'zh-hans');
  assert.equal(fresh.configRead(SUBTITLE_TRANSLATE_CONFIG_KEY), 'zh-Hans');

  fresh.configWrite(SUBTITLE_TRANSLATE_CONFIG_KEY, 'UI');
  assert.equal(fresh.configRead(SUBTITLE_TRANSLATE_CONFIG_KEY), 'ui');

  fresh.configWrite(SUBTITLE_TRANSLATE_CONFIG_KEY, 'invalid-lang');
  assert.equal(fresh.configRead(SUBTITLE_TRANSLATE_CONFIG_KEY), 'off');

  const persisted = loadConfigModule({
    'ytaf-configuration-cobalt-adfree-v2': JSON.stringify({
      subtitleTranslateLang: 'zh-hant'
    })
  });
  assert.equal(persisted.configRead(SUBTITLE_TRANSLATE_CONFIG_KEY), 'zh-Hant');

  const corrupted = loadConfigModule({
    'ytaf-configuration-cobalt-adfree-v2': JSON.stringify({
      subtitleTranslateLang: 12345
    })
  });
  assert.equal(corrupted.configRead(SUBTITLE_TRANSLATE_CONFIG_KEY), 'off');
});

test('dynamic ui locale mapping resolves app locales accurately and covers all UI locales', () => {
  assert.equal(mapLocaleToTranslateLang('ca-ES'), 'ca');
  assert.equal(mapLocaleToTranslateLang('hu'), 'hu');
  assert.equal(mapLocaleToTranslateLang('hu-HU'), 'hu');
  assert.equal(mapLocaleToTranslateLang('pt-br'), 'pt');
  assert.equal(mapLocaleToTranslateLang('pt-BR'), 'pt');
  assert.equal(mapLocaleToTranslateLang('pt-PT'), 'pt');
  assert.equal(mapLocaleToTranslateLang('zh-cn'), 'zh-Hans');
  assert.equal(mapLocaleToTranslateLang('zh-SG'), 'zh-Hans');
  assert.equal(mapLocaleToTranslateLang('zh-Hans-CN'), 'zh-Hans');
  assert.equal(mapLocaleToTranslateLang('zh-tw'), 'zh-Hant');
  assert.equal(mapLocaleToTranslateLang('zh-HK'), 'zh-Hant');
  assert.equal(mapLocaleToTranslateLang('zh-Hant-TW'), 'zh-Hant');
  assert.equal(mapLocaleToTranslateLang('no-NO'), 'nb');
  assert.equal(mapLocaleToTranslateLang('nb-NO'), 'nb');
  assert.equal(mapLocaleToTranslateLang('iw'), 'he');
  assert.equal(mapLocaleToTranslateLang('he-IL'), 'he');
  assert.equal(mapLocaleToTranslateLang('xx-ZZ'), 'en');
  assert.equal(mapLocaleToTranslateLang(''), 'en');
  assert.equal(mapLocaleToTranslateLang(null), 'en');

  assert.equal(resolveSubtitleTranslateTarget('off', () => 'hu'), null);
  assert.equal(resolveSubtitleTranslateTarget('ui', () => 'hu'), 'hu');
  assert.equal(resolveSubtitleTranslateTarget('ui', () => 'pt-br'), 'pt');
  assert.equal(resolveSubtitleTranslateTarget('ui', () => 'zh-cn'), 'zh-Hans');
  assert.equal(resolveSubtitleTranslateTarget('ui', () => 'zh-tw'), 'zh-Hant');
  assert.equal(resolveSubtitleTranslateTarget('hu', () => 'de'), 'hu');

  // Ensure APP_UI_LANGUAGES stays in sync with webapp/src/languages/*.js.
  assert.deepEqual([...APP_UI_LANGUAGES].sort(), [...LOCALES].sort());
  const validCodes = new Set(SUBTITLE_TRANSLATE_LANGUAGES.map((l) => l.code));
  for (const locale of LOCALES) {
    assert.ok(validCodes.has(mapLocaleToTranslateLang(locale)), locale);
  }
});

test('disabled setting performs zero mutation and zero work in preload', () => {
  const payload = makePlayerResponse();
  const snapshot = JSON.stringify(payload);

  assert.equal(patchSubtitleTranslateResponse(payload, null), false);
  assert.equal(patchSubtitleTranslateResponse(payload, ''), false);
  assert.equal(JSON.stringify(payload), snapshot);

  const preload = createPreloadHarness({ subtitleTranslateLang: 'off' });
  const parsed = preload.parse(payload);
  assert.deepEqual(parsed, JSON.parse(snapshot));
});

test('Layer C enables isTranslatable on ASR tracks and pins targetLang at index 0 without duplicates', () => {
  // Missing / falsy isTranslatable on ASR track; runs shape.
  const runsPayload = makePlayerResponse({
    captionTracks: [
      {
        baseUrl: SIGNED_ASR_URL,
        name: { runs: [{ text: 'English (auto-generated)' }] },
        vssId: 'a.en',
        languageCode: 'en',
        kind: 'asr'
      }
    ],
    translationLanguages: [
      { languageCode: 'en', languageName: { runs: [{ text: 'English' }] } },
      { languageCode: 'de', languageName: { runs: [{ text: 'German' }] } }
    ]
  });

  assert.equal(patchSubtitleTranslateResponse(runsPayload, 'hu'), true);
  const r1 = runsPayload.captions.playerCaptionsTracklistRenderer;
  assert.equal(r1.captionTracks[0].isTranslatable, true);
  assert.deepEqual(
    r1.translationLanguages.map((l) => l.languageCode),
    ['hu', 'en', 'de']
  );
  assert.deepEqual(r1.translationLanguages[0].languageName, {
    runs: [{ text: 'Magyar' }]
  });

  // Already present further down -> moved to index 0, preserving simpleText shape and avoiding duplicates.
  const simplePayload = makePlayerResponse({
    captionTracks: [
      {
        baseUrl: SIGNED_EN_URL,
        name: { simpleText: 'English' },
        vssId: '.en',
        languageCode: 'en',
        isTranslatable: true
      }
    ],
    translationLanguages: [
      { languageCode: 'en', languageName: { simpleText: 'English' } },
      { languageCode: 'hu', languageName: { simpleText: 'Hungarian' } },
      { languageCode: 'fr', languageName: { simpleText: 'French' } }
    ]
  });

  assert.equal(patchSubtitleTranslateResponse(simplePayload, 'hu'), true);
  const r2 = simplePayload.captions.playerCaptionsTracklistRenderer;
  assert.deepEqual(
    r2.translationLanguages.map((l) => l.languageCode),
    ['hu', 'en', 'fr']
  );
  assert.deepEqual(r2.translationLanguages[0].languageName, {
    simpleText: 'Hungarian'
  });

  // Missing translationLanguages array created when a translatable track exists.
  const noListPayload = makePlayerResponse({
    translationLanguages: undefined
  });
  delete noListPayload.captions.playerCaptionsTracklistRenderer.translationLanguages;
  assert.equal(patchSubtitleTranslateResponse(noListPayload, 'hu'), true);
  assert.deepEqual(
    noListPayload.captions.playerCaptionsTracklistRenderer.translationLanguages,
    [{ languageCode: 'hu', languageName: { runs: [{ text: 'Magyar' }] } }]
  );

  // Non-ASR track explicitly marked isTranslatable: false -> no dead entries created.
  const nonTranslatable = makePlayerResponse({
    captionTracks: [
      {
        baseUrl: SIGNED_EN_URL,
        name: { simpleText: 'English' },
        vssId: '.en',
        languageCode: 'en',
        isTranslatable: false
      }
    ],
    translationLanguages: []
  });
  assert.equal(patchSubtitleTranslateResponse(nonTranslatable, 'hu'), false);
  assert.equal(
    nonTranslatable.captions.playerCaptionsTracklistRenderer.captionTracks.length,
    1
  );
  assert.equal(
    nonTranslatable.captions.playerCaptionsTracklistRenderer.translationLanguages.length,
    0
  );
});

test('Layer A injects clean synthetic track, preserves raw signed baseUrl bytes, and updates audioTracks', () => {
  const arabicUrl =
    'https://www.youtube.com/api/timedtext?v=0e3GPea1Tyg&sparams=ip%2Cipbits%2Cexpire%2Cv%2Ccaps&signature=SIG%2F%2B%3D123&lang=ar';
  const payload = makePlayerResponse({
    captionTracks: [
      {
        baseUrl: arabicUrl,
        name: { simpleText: 'العربية' },
        vssId: '.ar',
        languageCode: 'ar',
        rtl: true,
        isTranslatable: true
      }
    ],
    audioTracks: [
      { captionTrackIndices: [0], audioTrackId: 'ar.4' },
      { captionTrackIndices: [0], audioTrackId: 'en.3' },
      {}
    ]
  });

  assert.equal(patchSubtitleTranslateResponse(payload, 'hu'), true);
  const r = payload.captions.playerCaptionsTracklistRenderer;
  assert.equal(r.captionTracks.length, 2);

  const synthetic = r.captionTracks[1];
  assert.equal(synthetic.languageCode, 'hu');
  assert.equal(synthetic.vssId, '.hu');
  assert.equal(synthetic.isTranslatable, false);
  assert.equal('kind' in synthetic, false);
  // Must NOT inherit rtl: true from Arabic source for LTR Hungarian target.
  assert.equal('rtl' in synthetic, false);
  assert.deepEqual(synthetic.name, { simpleText: 'Magyar (auto-translated)' });
  assert.equal(synthetic.trackName, 'Magyar (auto-translated)');

  // Exact byte-for-byte preservation of signed query params.
  assert.equal(synthetic.baseUrl, `${arabicUrl}&tlang=hu`);
  assert.ok(synthetic.baseUrl.includes('sparams=ip%2Cipbits%2Cexpire%2Cv%2Ccaps'));
  assert.ok(synthetic.baseUrl.includes('signature=SIG%2F%2B%3D123'));

  // Every audio track with captionTrackIndices gets index 1; malformed track skipped.
  assert.deepEqual(r.audioTracks[0].captionTrackIndices, [0, 1]);
  assert.deepEqual(r.audioTracks[1].captionTrackIndices, [0, 1]);
  assert.equal('captionTrackIndices' in r.audioTracks[2], false);

  // RTL target languages (ar, he) DO receive rtl: true.
  const toHebrew = makePlayerResponse();
  patchSubtitleTranslateResponse(toHebrew, 'he');
  assert.equal(
    toHebrew.captions.playerCaptionsTracklistRenderer.captionTracks[1].rtl,
    true
  );
  const toArabic = makePlayerResponse();
  patchSubtitleTranslateResponse(toArabic, 'ar');
  assert.equal(
    toArabic.captions.playerCaptionsTracklistRenderer.captionTracks[1].rtl,
    true
  );
});

test('withTlangRaw preserves exact query bytes, replaces existing tlang, and rejects unsafe URLs', () => {
  const raw =
    'https://www.youtube.com/api/timedtext?v=abc&sparams=ip%2Cexpire%2Cv&sig=a%2Bb%2Fc%3D&lang=en&tlang=de&tlang=fr#frag';
  assert.equal(
    withTlangRaw(raw, 'hu'),
    'https://www.youtube.com/api/timedtext?v=abc&sparams=ip%2Cexpire%2Cv&sig=a%2Bb%2Fc%3D&lang=en&tlang=hu#frag'
  );
  assert.equal(
    withTlangRaw('/api/timedtext?v=abc&sparams=ip%2Cexpire&lang=en', 'zh-Hans'),
    '/api/timedtext?v=abc&sparams=ip%2Cexpire&lang=en&tlang=zh-Hans'
  );
  assert.equal(withTlangRaw('https://evil.example/api/timedtext?v=abc', 'hu'), null);
  assert.equal(withTlangRaw('http://www.youtube.com/api/timedtext?v=abc', 'hu'), null);
  assert.equal(withTlangRaw('https://www.youtube.com/watch?v=abc', 'hu'), null);
  assert.equal(withTlangRaw('javascript:alert(1)', 'hu'), null);
  assert.equal(extractRawQueryParam(raw, 'lang'), 'en');
});

test('source track selection prefers manual over ASR and prefers default audio language', () => {
  const frManual = SIGNED_EN_URL.replace('lang=en', 'lang=fr');
  const deManual = SIGNED_EN_URL.replace('lang=en', 'lang=de');
  const payload = makePlayerResponse({
    captionTracks: [
      {
        baseUrl: SIGNED_ASR_URL,
        name: { runs: [{ text: 'English (auto-generated)' }] },
        vssId: 'a.en',
        languageCode: 'en',
        kind: 'asr'
      },
      {
        baseUrl: frManual,
        name: { runs: [{ text: 'Français' }] },
        vssId: '.fr',
        languageCode: 'fr',
        isTranslatable: true
      },
      {
        baseUrl: deManual,
        name: { runs: [{ text: 'Deutsch' }] },
        vssId: '.de',
        languageCode: 'de',
        isTranslatable: true
      }
    ],
    audioTracks: [
      { captionTrackIndices: [0, 1, 2], audioTrackId: 'de-DE.4' }
    ],
    defaultAudioTrackIndex: 0
  });

  patchSubtitleTranslateResponse(payload, 'hu');
  const synthetic = payload.captions.playerCaptionsTracklistRenderer.captionTracks[3];
  assert.equal(extractRawQueryParam(synthetic.baseUrl, 'lang'), 'de');
  assert.equal(extractRawQueryParam(synthetic.baseUrl, 'tlang'), 'hu');
  assert.equal(extractRawQueryParam(synthetic.baseUrl, 'kind'), null);

  // When only ASR exists, falls back to ASR cleanly.
  const asrOnly = makePlayerResponse({
    captionTracks: [
      {
        baseUrl: SIGNED_ASR_URL,
        name: { runs: [{ text: 'English (auto-generated)' }] },
        vssId: 'a.en',
        languageCode: 'en',
        kind: 'asr'
      }
    ]
  });
  patchSubtitleTranslateResponse(asrOnly, 'hu');
  const asrSynthetic = asrOnly.captions.playerCaptionsTracklistRenderer.captionTracks[1];
  assert.equal(extractRawQueryParam(asrSynthetic.baseUrl, 'kind'), 'asr');
  assert.equal(extractRawQueryParam(asrSynthetic.baseUrl, 'tlang'), 'hu');
  assert.equal('kind' in asrSynthetic, false);
});

test('base-language dedupe skips native tracks, keeps zh-Hans vs zh-Hant distinct, and prevents tlang === lang corruption', () => {
  // Native hu-HU already present -> no duplicate synthetic track.
  const hasHu = makePlayerResponse({
    captionTracks: [
      {
        baseUrl: SIGNED_EN_URL,
        name: { simpleText: 'English' },
        vssId: '.en',
        languageCode: 'en',
        isTranslatable: true
      },
      {
        baseUrl: SIGNED_EN_URL.replace('lang=en', 'lang=hu-HU'),
        name: { simpleText: 'Magyar' },
        vssId: '.hu-HU',
        languageCode: 'hu-HU',
        isTranslatable: true
      }
    ]
  });
  patchSubtitleTranslateResponse(hasHu, 'hu');
  assert.equal(hasHu.captions.playerCaptionsTracklistRenderer.captionTracks.length, 2);

  // Native pt-BR matches target pt -> no duplicate synthetic track.
  assert.equal(sameSubtitleLanguage('pt-BR', 'pt'), true);
  assert.equal(sameSubtitleLanguage('pt-PT', 'pt'), true);
  assert.equal(sameSubtitleLanguage('hu-HU', 'hu'), true);

  // zh-Hans and zh-Hant stay distinct!
  assert.equal(sameSubtitleLanguage('zh-Hans', 'zh-Hant'), false);
  assert.equal(sameSubtitleLanguage('zh-CN', 'zh-Hant'), false);
  assert.equal(sameSubtitleLanguage('zh-TW', 'zh-Hans'), false);
  assert.equal(sameSubtitleLanguage('zh-CN', 'zh-Hans'), true);
  assert.equal(sameSubtitleLanguage('zh-TW', 'zh-Hant'), true);

  const zhSimplifiedOnly = makePlayerResponse({
    captionTracks: [
      {
        baseUrl: SIGNED_EN_URL.replace('lang=en', 'lang=zh-Hans'),
        name: { simpleText: '中文（简体）' },
        vssId: '.zh-Hans',
        languageCode: 'zh-Hans',
        isTranslatable: true
      }
    ]
  });
  patchSubtitleTranslateResponse(zhSimplifiedOnly, 'zh-Hant');
  assert.equal(
    zhSimplifiedOnly.captions.playerCaptionsTracklistRenderer.captionTracks.length,
    2
  );
  assert.equal(
    zhSimplifiedOnly.captions.playerCaptionsTracklistRenderer.captionTracks[1].languageCode,
    'zh-Hant'
  );

  // tlang === lang corruption guard even if track.languageCode disagrees with baseUrl lang=.
  const mismatchedLangUrl = makePlayerResponse({
    captionTracks: [
      {
        baseUrl: SIGNED_EN_URL.replace('lang=en', 'lang=hu'),
        name: { simpleText: 'Unknown' },
        vssId: '.und',
        languageCode: 'und',
        isTranslatable: true
      }
    ]
  });
  patchSubtitleTranslateResponse(mismatchedLangUrl, 'hu');
  assert.equal(
    mismatchedLangUrl.captions.playerCaptionsTracklistRenderer.captionTracks.length,
    1
  );
});

test('SUBTITLE_TRANSLATE_LANGUAGES is sorted alphabetically by displayed label', () => {
  assert.equal(SUBTITLE_TRANSLATE_LANGUAGES.length, 34);
  const actualLabels = SUBTITLE_TRANSLATE_LANGUAGES.map((entry) => entry.label);
  const expectedLabels = [...actualLabels].sort((a, b) =>
    a.localeCompare(b, 'en', { sensitivity: 'base' })
  );
  assert.deepEqual(actualLabels, expectedLabels);
  assert.equal(SUBTITLE_TRANSLATE_LANGUAGES[0].code, 'id');
  assert.equal(SUBTITLE_TRANSLATE_LANGUAGES[SUBTITLE_TRANSLATE_LANGUAGES.length - 1].code, 'ja');
});

test('Layer A synthetic track uses localized auto-translated suffix across all app locales with English fallback', () => {
  assert.deepEqual(
    Object.keys(AUTO_TRANSLATED_SUFFIX_BY_LOCALE).sort(),
    [...LOCALES].sort()
  );
  for (const locale of LOCALES) {
    const suffix = AUTO_TRANSLATED_SUFFIX_BY_LOCALE[locale];
    assert.ok(typeof suffix === 'string' && suffix.trim().length > 0, locale);
  }

  assert.equal(getAutoTranslatedSuffix('pt-BR'), 'Traduzida automaticamente');
  assert.equal(getAutoTranslatedSuffix('pt-PT'), 'Traduzida automaticamente');
  assert.equal(getAutoTranslatedSuffix('hu'), 'Automatikusan lefordítva');
  assert.equal(getAutoTranslatedSuffix('hu-HU'), 'Automatikusan lefordítva');
  assert.equal(getAutoTranslatedSuffix('es-419'), 'Traducida automáticamente');
  assert.equal(getAutoTranslatedSuffix('de-DE'), 'Automatisch übersetzt');
  assert.equal(getAutoTranslatedSuffix('fr-CA'), 'Traduit automatiquement');
  assert.equal(getAutoTranslatedSuffix('no-NO'), 'Automatisk oversatt');
  assert.equal(getAutoTranslatedSuffix('xx-ZZ'), 'auto-translated');
  assert.equal(getAutoTranslatedSuffix(undefined), 'auto-translated');

  const ptPayload = makePlayerResponse();
  patchSubtitleTranslateResponse(ptPayload, 'pt', 'pt-br');
  const ptTrack = ptPayload.captions.playerCaptionsTracklistRenderer.captionTracks[1];
  assert.deepEqual(ptTrack.name, { runs: [{ text: 'Português (Traduzida automaticamente)' }] });
  assert.equal(ptTrack.trackName, 'Português (Traduzida automaticamente)');

  const huPayload = makePlayerResponse();
  patchSubtitleTranslateResponse(huPayload, 'hu', 'hu');
  const huTrack = huPayload.captions.playerCaptionsTracklistRenderer.captionTracks[1];
  assert.deepEqual(huTrack.name, { runs: [{ text: 'Magyar (Automatikusan lefordítva)' }] });
  assert.equal(huTrack.trackName, 'Magyar (Automatikusan lefordítva)');

  const fallbackPayload = makePlayerResponse();
  patchSubtitleTranslateResponse(fallbackPayload, 'hu', 'xx-ZZ');
  const fallbackTrack = fallbackPayload.captions.playerCaptionsTracklistRenderer.captionTracks[1];
  assert.deepEqual(fallbackTrack.name, { runs: [{ text: 'Magyar (auto-translated)' }] });
});

test('nested playerResponse wrapper and preload JSON.parse hook work end-to-end with zero XHR/fetch hooks', () => {
  const preload = createPreloadHarness({ subtitleTranslateLang: 'ui' }, ['hu-HU', 'en-US']);
  const nestedParsed = preload.parse(makePlayerResponse({}, { nested: true }));
  const r = nestedParsed.playerResponse.captions.playerCaptionsTracklistRenderer;
  assert.equal(r.translationLanguages[0].languageCode, 'hu');
  assert.equal(r.captionTracks.length, 2);
  assert.equal(r.captionTracks[1].languageCode, 'hu');
  assert.equal(r.captionTracks[1].vssId, '.hu');
  assert.equal(r.captionTracks[1].trackName, 'Magyar (Automatikusan lefordítva)');
  assert.equal(extractRawQueryParam(r.captionTracks[1].baseUrl, 'tlang'), 'hu');

  const ptPreload = createPreloadHarness({ subtitleTranslateLang: 'ui' }, ['pt-BR', 'en-US']);
  const ptParsed = ptPreload.parse(makePlayerResponse());
  const ptR = ptParsed.captions.playerCaptionsTracklistRenderer;
  assert.equal(ptR.captionTracks[1].languageCode, 'pt');
  assert.equal(ptR.captionTracks[1].trackName, 'Português (Traduzida automaticamente)');

  // Verify subtitle-translate.mjs installs zero XHR/fetch hooks and does not import UI locale bundles.
  const moduleSource = readFileSync(
    new URL('../src/subtitle-translate.mjs', import.meta.url),
    'utf8'
  );
  assert.equal(/\bXMLHttpRequest\b|\bwindow\.fetch\b|\bglobalThis\.fetch\b/.test(moduleSource), false);
  assert.equal(/^\s*import\b.*languages\/index\.js/m.test(moduleSource), false);
});

test('Playback UI expandable language picker works smoothly with TV D-pad and preserves Left-to-sidebar', () => {
  const elementsById = new Map();
  const listeners = {};
  const frames = new Map();
  let frameId = 0;

  function createElement(tagName) {
    const attributes = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tagName).toUpperCase(),
      children: [],
      dataset: {},
      listeners: {},
      style: {},
      clientWidth: 1000,
      clientHeight: 600,
      textContent: '',
      classList: {
        add(...tokens) { tokens.forEach((t) => classes.add(t)); },
        remove(...tokens) { tokens.forEach((t) => classes.delete(t)); },
        contains(token) { return classes.has(token); },
        toggle(token, force) {
          const on = force === undefined ? !classes.has(token) : Boolean(force);
          if (on) classes.add(token);
          else classes.delete(token);
          return on;
        }
      },
      appendChild(child) {
        child.parentElement = this;
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        this.children = this.children.filter((c) => c !== child);
        return child;
      },
      addEventListener(type, listener) { this.listeners[type] = listener; },
      setAttribute(key, value) {
        attributes.set(key, String(value));
        if (key === 'id') { this.id = value; elementsById.set(`#${value}`, this); }
        if (key === 'tabindex') this.tabIndex = Number(value);
      },
      hasAttribute(key) { return attributes.has(key); },
      removeAttribute(key) { attributes.delete(key); },
      getAttribute(key) { return attributes.get(key); },
      focus() { documentMock.activeElement = this; },
      blur() { if (documentMock.activeElement === this) documentMock.activeElement = documentMock.body; },
      getBoundingClientRect() { return { top: 0, bottom: 40 }; },
      querySelectorAll() {
        const descendants = this.children.flatMap((c) => [c, ...c.querySelectorAll()]);
        return descendants.filter((c) => typeof c.tabIndex === 'number');
      },
      contains(item) {
        return item === this || this.children.some((c) => c.contains(item));
      }
    };
    Object.defineProperty(el, 'id', {
      get() { return attributes.get('id') || ''; },
      set(val) { attributes.set('id', val); elementsById.set(`#${val}`, el); }
    });
    return el;
  }

  const configValues = {
    enableAdBlock: true,
    startupPage: 'home',
    muteStartupSound: false,
    qualityPreference: 'auto',
    disableAv1: false,
    enableAutoLogin: false,
    enableDeArrow: false,
    enableDeArrowTitles: true,
    enableDeArrowThumbnails: true,
    enableOriginalVideoTitles: false,
    hideYouTubeLogo: false,
    enableAutoSubtitles: false,
    subtitleMode: 'native',
    subtitleTranslateLang: 'off',
    enableReturnYouTubeDislike: true,
    enableShorts: true,
    oledBlackTheme: false,
    onScreenClockMode: 'off',
    onScreenClockLastActiveMode: 'always',
    onScreenClockPosition: 'top-right',
    onScreenClockFormat: '24h',
    onScreenClockStyle: 'framed',
    visualizerAutoStartMinutes: 0,
    buttonMappings: buttonMapping.createDefaultButtonMappings(),
    sponsorBlockExcludedChannels: [],
    enableSponsorBlock: true,
    enableSponsorBlockSponsor: true,
    enableSponsorBlockIntro: true,
    enableSponsorBlockOutro: true,
    enableSponsorBlockInteraction: true,
    enableSponsorBlockSelfPromo: true,
    enableSponsorBlockMusicOfftopic: true,
    enableSponsorBlockPreview: true,
    enableSponsorBlockFiller: true,
    enableSponsorBlockHook: true
  };

  const langContext = loadLanguageHelpers(['hu-HU']);
  const documentMock = {
    body: { appendChild(c) { return c; } },
    createElement,
    activeElement: null,
    querySelector(selector) {
      if (selector === ':focus') return this.activeElement;
      return elementsById.get(selector) || null;
    },
    addEventListener(type, listener) { listeners[type] = listener; }
  };

  const checkboxSource = readFileSync(new URL('../src/checkboxTools.js', import.meta.url), 'utf8')
    .replace("import './checkboxTools.css';", '')
    .replace('export const checkboxTools', 'const checkboxTools');
  const choiceSource = readFileSync(new URL('../src/choiceTools.js', import.meta.url), 'utf8')
    .replace("import './choiceTools.css';", '')
    .replace('export const choiceTools', 'const choiceTools');
  const uiSource = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8')
    .replace(/^import\s+[\s\S]*?;\s*$/gm, '')
    .replace(/export\s+function\s+/g, 'function ');

  const context = vm.createContext({
    window: {
      __ytafUiInitialized: false,
      navigator: { userAgent: 'Cobalt/25.lts.60-gold Starboard/14' },
      screen: { width: 1920, height: 1080 },
      cancelAnimationFrame(id) { frames.delete(id); },
      requestAnimationFrame(cb) { frames.set(++frameId, cb); return frameId; }
    },
    document: documentMock,
    readTvInformation,
    applyNonDolbyGain,
    normalizeNonDolbyGain,
    NON_DOLBY_GAIN_KEY,
    stepNonDolbyGain,
    ...buttonMapping,
    ON_SCREEN_CLOCK_LAST_ACTIVE_MODE_KEY,
    normalizeOnScreenClockMode,
    normalizeOnScreenClockActiveMode,
    normalizeOnScreenClockPosition,
    normalizeOnScreenClockFormat,
    normalizeOnScreenClockStyle,
    VISUALIZER_AUTO_START_KEY,
    normalizeVisualizerAutoStartMinutes,
    ...subtitleTranslate,
    createSettingsHeader,
    console: { info() {}, warn() {}, error() {} },
    setTimeout(cb, delay) { if (delay === 0) cb(); return 1; },
    Date,
    getLanguage: langContext.getLanguage,
    languageText: langContext.text,
    configRead: (key) => configValues[key],
    configWrite: (key, value) => { configValues[key] = value; },
    ...sponsorPolicy,
    sponsorBlockCategories: ['sponsor', 'intro', 'outro', 'interaction', 'selfpromo', 'music_offtopic', 'preview', 'filler', 'hook'],
    sponsorBlockCategoryConfig: {
      sponsor: 'enableSponsorBlockSponsor',
      intro: 'enableSponsorBlockIntro',
      outro: 'enableSponsorBlockOutro',
      interaction: 'enableSponsorBlockInteraction',
      selfpromo: 'enableSponsorBlockSelfPromo',
      music_offtopic: 'enableSponsorBlockMusicOfftopic',
      preview: 'enableSponsorBlockPreview',
      filler: 'enableSponsorBlockFiller',
      hook: 'enableSponsorBlockHook'
    },
    sponsorBlockCategoryColors: {
      sponsor: '#00d400',
      intro: '#00ffff',
      outro: '#0202ed',
      interaction: '#cc00ff',
      selfpromo: '#ffff00',
      music_offtopic: '#ff9900',
      preview: '#008fd6',
      filler: '#7300ff',
      hook: '#395699'
    },
    toggleSubtitles: () => true,
    resolveChannelName: () => Promise.resolve(''),
    __YTAF_APP_VERSION__: '3.2.2'
  });

  vm.runInContext(checkboxSource, context);
  vm.runInContext(choiceSource, context);
  vm.runInContext(`${uiSource}\nuserScriptStartUI();`, context);

  let now = 5000;
  Date.now = () => now;
  const dispatch = (key, keyCode) => {
    now += 500;
    const base = { key, keyCode, repeat: false, preventDefault() {}, stopPropagation() {} };
    listeners.keydown({ ...base, type: 'keydown' });
    for (const [id, cb] of Array.from(frames)) { frames.delete(id); cb(); }
    listeners.keyup({ ...base, type: 'keyup' });
  };

  // Open settings, go to Playback tab, enter page.
  dispatch('Green', 404);
  dispatch('ArrowDown', 40); // Playback
  dispatch('ArrowRight', 39); // __quality_preference
  dispatch('ArrowDown', 40); // __disable_av1
  dispatch('ArrowDown', 40); // __auto_subtitles
  dispatch('ArrowDown', 40); // __subtitle_translate_toggle

  const toggle = elementsById.get('#__subtitle_translate_toggle');
  const panel = elementsById.get('#__subtitle_translate_panel');
  assert.equal(documentMock.activeElement, toggle);
  assert.equal(panel.style.display, 'none');
  assert.equal(toggle.textContent, 'Ki ›');

  // Picker keeps 'off' and 'ui' pinned at top, followed by the alphabetically ordered languages.
  const panelOptionIds = panel.children.map((row) => row.children[1].id);
  assert.deepEqual(panelOptionIds.slice(0, 2), [
    '__subtitle_translate_opt_off',
    '__subtitle_translate_opt_ui'
  ]);
  assert.deepEqual(
    panelOptionIds.slice(2),
    SUBTITLE_TRANSLATE_LANGUAGES.map((entry) => `__subtitle_translate_opt_${entry.code}`)
  );

  // Left on collapsed toggle returns directly to sidebar Playback category.
  dispatch('ArrowLeft', 37);
  assert.equal(documentMock.activeElement, elementsById.get('#__ytaf_category_playback'));

  // Re-enter Playback (remembers focus on __subtitle_translate_toggle), expand picker with OK.
  dispatch('ArrowRight', 39);
  assert.equal(documentMock.activeElement, toggle);
  dispatch('Enter', 13);
  assert.equal(panel.style.display, 'block');
  assert.equal(documentMock.activeElement, elementsById.get('#__subtitle_translate_opt_off'));

  // Down to 'ui' ("Alkalmazás nyelve (Magyar)"), then step alphabetically down to 'hu', select with OK.
  dispatch('ArrowDown', 40);
  assert.equal(documentMock.activeElement, elementsById.get('#__subtitle_translate_opt_ui'));
  const huSteps =
    SUBTITLE_TRANSLATE_LANGUAGES.findIndex((entry) => entry.code === 'hu') + 1;
  for (let i = 0; i < huSteps; i += 1) {
    dispatch('ArrowDown', 40);
  }
  assert.equal(documentMock.activeElement, elementsById.get('#__subtitle_translate_opt_hu'));
  dispatch('Enter', 13);

  assert.equal(configValues.subtitleTranslateLang, 'hu');
  assert.equal(panel.style.display, 'none');
  assert.equal(documentMock.activeElement, toggle);
  assert.equal(toggle.textContent, 'Magyar (Hungarian) ›');

  // Re-open focuses currently selected Hungarian option; Left backs out to toggle, not sidebar.
  dispatch('Enter', 13);
  assert.equal(documentMock.activeElement, elementsById.get('#__subtitle_translate_opt_hu'));
  dispatch('ArrowLeft', 37);
  assert.equal(panel.style.display, 'none');
  assert.equal(documentMock.activeElement, toggle);

  // Re-open again and press Back -> also closes panel back to toggle.
  dispatch('Enter', 13);
  assert.equal(panel.style.display, 'block');
  dispatch('Escape', 27);
  assert.equal(panel.style.display, 'none');
  assert.equal(documentMock.activeElement, toggle);
  assert.equal(normalizeSubtitleTranslateLang(configValues.subtitleTranslateLang), 'hu');
});
