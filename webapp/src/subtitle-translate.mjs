import { resolveSupportedLanguage } from './languages/resolve-language.mjs';

export const SUBTITLE_TRANSLATE_CONFIG_KEY = 'subtitleTranslateLang';

// Mirrors the locale keys registered in webapp/src/languages/index.js without
// pulling every UI translation bundle into the early preload script.
export const APP_UI_LANGUAGES = Object.freeze([
  'bg',
  'ca',
  'cs',
  'da',
  'de',
  'el',
  'en',
  'es',
  'fi',
  'fr',
  'hr',
  'hu',
  'id',
  'it',
  'ja',
  'ko',
  'nb',
  'nl',
  'pl',
  'pt',
  'pt-br',
  'ro',
  'ru',
  'sk',
  'sr',
  'sv',
  'tr',
  'uk',
  'vi'
]);

export const AUTO_TRANSLATED_SUFFIX_BY_LOCALE = Object.freeze({
  bg: 'Автоматично преведени',
  ca: 'Traducció automàtica',
  cs: 'Automaticky přeloženo',
  da: 'Automatisk oversat',
  de: 'Automatisch übersetzt',
  el: 'Αυτόματη μετάφραση',
  en: 'auto-translated',
  es: 'Traducida automáticamente',
  fi: 'Automaattisesti käännetty',
  fr: 'Traduit automatiquement',
  hr: 'Automatski prevedeno',
  hu: 'Automatikusan lefordítva',
  id: 'Diterjemahkan secara otomatis',
  it: 'Tradotti automaticamente',
  ja: '自動翻訳',
  ko: '자동 번역',
  nb: 'Automatisk oversatt',
  nl: 'Automatisch vertaald',
  pl: 'Przetłumaczono automatycznie',
  pt: 'Traduzida automaticamente',
  'pt-br': 'Traduzida automaticamente',
  ro: 'Tradus automat',
  ru: 'Автоматический перевод',
  sk: 'Automaticky preložené',
  sr: 'Аутоматски преведено',
  sv: 'Automatiskt översatt',
  tr: 'Otomatik çeviri',
  uk: 'Автоматичний переклад',
  vi: 'Dịch tự động'
});

// Pre-sorted alphabetically by displayed label (Latin A–Z with diacritics
// folded, followed by non-Latin scripts in ICU collation order) so TV D-pad
// scanning stays predictable without runtime collation overhead on Cobalt.
export const SUBTITLE_TRANSLATE_LANGUAGES = Object.freeze([
  Object.freeze({ code: 'id', nativeName: 'Bahasa Indonesia', label: 'Bahasa Indonesia' }),
  Object.freeze({ code: 'ca', nativeName: 'Català', label: 'Català (Catalan)' }),
  Object.freeze({ code: 'cs', nativeName: 'Čeština', label: 'Čeština (Czech)' }),
  Object.freeze({ code: 'da', nativeName: 'Dansk', label: 'Dansk (Danish)' }),
  Object.freeze({ code: 'de', nativeName: 'Deutsch', label: 'Deutsch (German)' }),
  Object.freeze({ code: 'en', nativeName: 'English', label: 'English' }),
  Object.freeze({ code: 'es', nativeName: 'Español', label: 'Español (Spanish)' }),
  Object.freeze({ code: 'fr', nativeName: 'Français', label: 'Français (French)' }),
  Object.freeze({ code: 'hr', nativeName: 'Hrvatski', label: 'Hrvatski (Croatian)' }),
  Object.freeze({ code: 'it', nativeName: 'Italiano', label: 'Italiano (Italian)' }),
  Object.freeze({ code: 'hu', nativeName: 'Magyar', label: 'Magyar (Hungarian)' }),
  Object.freeze({ code: 'nl', nativeName: 'Nederlands', label: 'Nederlands (Dutch)' }),
  Object.freeze({ code: 'nb', nativeName: 'Norsk', label: 'Norsk (Norwegian)' }),
  Object.freeze({ code: 'pl', nativeName: 'Polski', label: 'Polski (Polish)' }),
  Object.freeze({ code: 'pt', nativeName: 'Português', label: 'Português (Portuguese)' }),
  Object.freeze({ code: 'ro', nativeName: 'Română', label: 'Română (Romanian)' }),
  Object.freeze({ code: 'sk', nativeName: 'Slovenčina', label: 'Slovenčina (Slovak)' }),
  Object.freeze({ code: 'fi', nativeName: 'Suomi', label: 'Suomi (Finnish)' }),
  Object.freeze({ code: 'sv', nativeName: 'Svenska', label: 'Svenska (Swedish)' }),
  Object.freeze({ code: 'vi', nativeName: 'Tiếng Việt', label: 'Tiếng Việt (Vietnamese)' }),
  Object.freeze({ code: 'tr', nativeName: 'Türkçe', label: 'Türkçe (Turkish)' }),
  Object.freeze({ code: 'el', nativeName: 'Ελληνικά', label: 'Ελληνικά (Greek)' }),
  Object.freeze({ code: 'bg', nativeName: 'Български', label: 'Български (Bulgarian)' }),
  Object.freeze({ code: 'ru', nativeName: 'Русский', label: 'Русский (Russian)' }),
  Object.freeze({ code: 'sr', nativeName: 'Српски', label: 'Српски (Serbian)' }),
  Object.freeze({ code: 'uk', nativeName: 'Українська', label: 'Українська (Ukrainian)' }),
  Object.freeze({ code: 'he', nativeName: 'עברית', label: 'עברית (Hebrew)' }),
  Object.freeze({ code: 'ar', nativeName: 'العربية', label: 'العربية (Arabic)' }),
  Object.freeze({ code: 'hi', nativeName: 'हिन्दी', label: 'हिन्दी (Hindi)' }),
  Object.freeze({ code: 'th', nativeName: 'ไทย', label: 'ไทย (Thai)' }),
  Object.freeze({ code: 'ko', nativeName: '한국어', label: '한국어 (Korean)' }),
  Object.freeze({ code: 'zh-Hans', nativeName: '中文 (简体)', label: '中文 简体 (Chinese, Simplified)' }),
  Object.freeze({ code: 'zh-Hant', nativeName: '中文 (繁體)', label: '中文 繁體 (Chinese, Traditional)' }),
  Object.freeze({ code: 'ja', nativeName: '日本語', label: '日本語 (Japanese)' })
]);

export function getAutoTranslatedSuffix(uiLocale) {
  if (typeof uiLocale !== 'string') return AUTO_TRANSLATED_SUFFIX_BY_LOCALE.en;
  const normalized = uiLocale.trim().replace(/_/g, '-').toLowerCase();
  if (!normalized) return AUTO_TRANSLATED_SUFFIX_BY_LOCALE.en;
  if (Object.prototype.hasOwnProperty.call(AUTO_TRANSLATED_SUFFIX_BY_LOCALE, normalized)) {
    return AUTO_TRANSLATED_SUFFIX_BY_LOCALE[normalized];
  }
  const base = normalized.split('-')[0];
  if (base === 'no' || base === 'nn') return AUTO_TRANSLATED_SUFFIX_BY_LOCALE.nb;
  if (Object.prototype.hasOwnProperty.call(AUTO_TRANSLATED_SUFFIX_BY_LOCALE, base)) {
    return AUTO_TRANSLATED_SUFFIX_BY_LOCALE[base];
  }
  return AUTO_TRANSLATED_SUFFIX_BY_LOCALE.en;
}

const LANGUAGE_BY_LOWER = Object.create(null);
for (let i = 0; i < SUBTITLE_TRANSLATE_LANGUAGES.length; i += 1) {
  const entry = SUBTITLE_TRANSLATE_LANGUAGES[i];
  LANGUAGE_BY_LOWER[entry.code.toLowerCase()] = entry;
}

const RTL_LANGUAGE_CODES = new Set(['ar', 'he', 'iw', 'fa', 'ur']);

export const SUBTITLE_TRANSLATE_CONFIG_VALUES = Object.freeze([
  'off',
  'ui',
  ...SUBTITLE_TRANSLATE_LANGUAGES.map((entry) => entry.code)
]);

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeSubtitleTranslateLang(value) {
  if (typeof value !== 'string') return 'off';
  const trimmed = value.trim();
  if (!trimmed) return 'off';
  const lower = trimmed.toLowerCase();
  if (lower === 'off' || lower === 'ui') return lower;
  const entry = LANGUAGE_BY_LOWER[lower];
  return entry ? entry.code : 'off';
}

export function getSubtitleTranslateEntry(code) {
  if (typeof code !== 'string') return null;
  return LANGUAGE_BY_LOWER[code.trim().toLowerCase()] || null;
}

export function getSubtitleTranslateNativeName(code) {
  const entry = getSubtitleTranslateEntry(code);
  return entry ? entry.nativeName : String(code || '');
}

export function getSubtitleTranslateLabel(code) {
  const entry = getSubtitleTranslateEntry(code);
  return entry ? entry.label : String(code || '');
}

export function mapLocaleToTranslateLang(locale) {
  if (typeof locale !== 'string') return 'en';
  const normalized = locale.trim().replace(/_/g, '-').toLowerCase();
  if (!normalized) return 'en';

  const exact = LANGUAGE_BY_LOWER[normalized];
  if (exact) return exact.code;

  if (
    normalized === 'zh' ||
    normalized === 'zh-cn' ||
    normalized === 'zh-sg' ||
    normalized.indexOf('zh-hans') === 0
  ) {
    return 'zh-Hans';
  }
  if (
    normalized === 'zh-tw' ||
    normalized === 'zh-hk' ||
    normalized === 'zh-mo' ||
    normalized.indexOf('zh-hant') === 0
  ) {
    return 'zh-Hant';
  }

  const base = normalized.split('-')[0];
  if (base === 'no' || base === 'nb' || base === 'nn') return 'nb';
  if (base === 'iw' || base === 'he') return 'he';
  if (base === 'pt') return 'pt';

  const baseEntry = LANGUAGE_BY_LOWER[base];
  return baseEntry ? baseEntry.code : 'en';
}

export function resolveBrowserAppLanguage(nav) {
  try {
    const source = nav || (typeof navigator !== 'undefined' ? navigator : null);
    const list =
      source && source.languages && source.languages.length
        ? source.languages
        : source && source.language
          ? [source.language]
          : [];
    return resolveSupportedLanguage(list, APP_UI_LANGUAGES);
  } catch (_) {
    return 'en';
  }
}

export function resolveSubtitleTranslateTarget(setting, getUiLanguage) {
  const normalized = normalizeSubtitleTranslateLang(setting);
  if (normalized === 'off') return null;
  if (normalized === 'ui') {
    let uiLocale;
    try {
      uiLocale =
        typeof getUiLanguage === 'function'
          ? getUiLanguage()
          : resolveBrowserAppLanguage();
    } catch (_) {
      uiLocale = 'en';
    }
    return mapLocaleToTranslateLang(uiLocale);
  }
  return normalized;
}

function canonicalLanguageFamily(code) {
  if (typeof code !== 'string') return '';
  const normalized = code.trim().replace(/_/g, '-').toLowerCase();
  if (!normalized) return '';

  if (
    normalized === 'zh-hans' ||
    normalized.indexOf('zh-hans-') === 0 ||
    normalized === 'zh-cn' ||
    normalized === 'zh-sg'
  ) {
    return 'zh-hans';
  }
  if (
    normalized === 'zh-hant' ||
    normalized.indexOf('zh-hant-') === 0 ||
    normalized === 'zh-tw' ||
    normalized === 'zh-hk' ||
    normalized === 'zh-mo'
  ) {
    return 'zh-hant';
  }

  const base = normalized.split('-')[0];
  if (base === 'no' || base === 'nb' || base === 'nn') return 'nb';
  if (base === 'iw' || base === 'he') return 'he';
  return normalized;
}

export function sameSubtitleLanguage(trackCode, targetCode) {
  if (typeof trackCode !== 'string' || typeof targetCode !== 'string') {
    return false;
  }
  const trackFamily = canonicalLanguageFamily(trackCode);
  const targetFamily = canonicalLanguageFamily(targetCode);
  if (!trackFamily || !targetFamily) return false;
  if (trackFamily === targetFamily) return true;
  if (
    trackFamily === 'zh-hans' ||
    trackFamily === 'zh-hant' ||
    targetFamily === 'zh-hans' ||
    targetFamily === 'zh-hant'
  ) {
    return false;
  }
  return trackFamily.split('-')[0] === targetFamily.split('-')[0];
}

function makeNameObject(template, text) {
  if (isPlainObject(template) && Array.isArray(template.runs)) {
    return { runs: [{ text }] };
  }
  return { simpleText: text };
}

function isAllowedTimedtextUrl(baseUrl) {
  if (typeof baseUrl !== 'string' || !baseUrl) return false;
  if (baseUrl.indexOf('/api/timedtext') === 0) {
    const nextChar = baseUrl.charAt('/api/timedtext'.length);
    return nextChar === '' || nextChar === '?' || nextChar === '#';
  }

  try {
    const parsed = new URL(baseUrl);
    if (parsed.protocol !== 'https:') return false;
    if (parsed.username || parsed.password || parsed.port) return false;
    if (parsed.pathname !== '/api/timedtext') return false;
    const host = parsed.hostname.toLowerCase();
    return host === 'youtube.com' || host.endsWith('.youtube.com');
  } catch (_) {
    return /^https:\/\/(?:[a-z0-9-]+\.)*youtube\.com\/api\/timedtext(?:[?#]|$)/i.test(
      baseUrl
    );
  }
}

function decodeQueryKey(rawKey) {
  try {
    return decodeURIComponent(rawKey.replace(/\+/g, ' '));
  } catch (_) {
    return rawKey;
  }
}

export function extractRawQueryParam(url, paramName) {
  if (typeof url !== 'string' || !url) return null;
  const hashIdx = url.indexOf('#');
  const head = hashIdx === -1 ? url : url.slice(0, hashIdx);
  const qIdx = head.indexOf('?');
  if (qIdx === -1) return null;
  const parts = head.slice(qIdx + 1).split('&');
  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx);
    if (decodeQueryKey(rawKey) === paramName) {
      const rawValue = eqIdx === -1 ? '' : part.slice(eqIdx + 1);
      try {
        return decodeURIComponent(rawValue.replace(/\+/g, ' '));
      } catch (_) {
        return rawValue;
      }
    }
  }
  return null;
}

// Validate URL structure, then splice only the `tlang` parameter on the raw
// query string so percent-encoding inside signed `sparams`/`signature` stays
// byte-for-byte identical on Cobalt 23 and 25.
export function withTlangRaw(baseUrl, targetLang) {
  if (!isAllowedTimedtextUrl(baseUrl) || typeof targetLang !== 'string' || !targetLang) {
    return null;
  }

  const encodedTarget = encodeURIComponent(targetLang);
  const hashIdx = baseUrl.indexOf('#');
  const head = hashIdx === -1 ? baseUrl : baseUrl.slice(0, hashIdx);
  const tail = hashIdx === -1 ? '' : baseUrl.slice(hashIdx);
  const qIdx = head.indexOf('?');

  if (qIdx === -1) {
    return `${head}?tlang=${encodedTarget}${tail}`;
  }

  const prefix = head.slice(0, qIdx);
  const rawQuery = head.slice(qIdx + 1);
  const parts = rawQuery ? rawQuery.split('&') : [];
  const nextParts = [];
  let replaced = false;

  for (let i = 0; i < parts.length; i += 1) {
    const part = parts[i];
    if (!part) continue;
    const eqIdx = part.indexOf('=');
    const rawKey = eqIdx === -1 ? part : part.slice(0, eqIdx);
    if (decodeQueryKey(rawKey) === 'tlang') {
      if (!replaced) {
        nextParts.push(`tlang=${encodedTarget}`);
        replaced = true;
      }
    } else {
      nextParts.push(part);
    }
  }

  if (!replaced) {
    nextParts.push(`tlang=${encodedTarget}`);
  }

  return `${prefix}?${nextParts.join('&')}${tail}`;
}

function defaultAudioMetadata(renderer) {
  const audioTracks = renderer.audioTracks;
  if (!Array.isArray(audioTracks) || audioTracks.length === 0) {
    return { language: null, captionIndices: null };
  }
  const index =
    typeof renderer.defaultAudioTrackIndex === 'number' &&
    renderer.defaultAudioTrackIndex >= 0 &&
    renderer.defaultAudioTrackIndex < audioTracks.length
      ? renderer.defaultAudioTrackIndex
      : 0;
  const activeAudio = audioTracks[index];
  if (!isPlainObject(activeAudio)) {
    return { language: null, captionIndices: null };
  }

  let language = null;
  if (typeof activeAudio.audioTrackId === 'string') {
    const dot = activeAudio.audioTrackId.lastIndexOf('.');
    const rawLang =
      dot > 0 ? activeAudio.audioTrackId.slice(0, dot) : activeAudio.audioTrackId;
    if (rawLang) language = rawLang;
  }

  const captionIndices = Array.isArray(activeAudio.captionTrackIndices)
    ? new Set(activeAudio.captionTrackIndices)
    : null;

  return { language, captionIndices };
}

function isForcedSubtitle(track) {
  return (
    track.kind === 'forced' ||
    (typeof track.vssId === 'string' && track.vssId.startsWith('f.')) ||
    extractRawQueryParam(track.baseUrl, 'kind') === 'forced'
  );
}

function isSourceTrackEligible(track, targetLang) {
  if (!isPlainObject(track) || isForcedSubtitle(track)) return false;
  if (track.isTranslatable === false) return false;
  if (typeof track.baseUrl !== 'string' || !isAllowedTimedtextUrl(track.baseUrl)) {
    return false;
  }
  // Never set tlang === source lang: YouTube returns damaged captions.
  if (sameSubtitleLanguage(track.languageCode, targetLang)) return false;
  const urlLang = extractRawQueryParam(track.baseUrl, 'lang');
  if (urlLang && sameSubtitleLanguage(urlLang, targetLang)) return false;
  return true;
}

function scoreSourceTrack(track, index, defaultAudio) {
  const isManual = track.kind !== 'asr';
  let score = isManual ? 100 : 0;

  if (defaultAudio.language && sameSubtitleLanguage(track.languageCode, defaultAudio.language)) {
    score += 40;
  } else if (defaultAudio.captionIndices && defaultAudio.captionIndices.has(index)) {
    score += 20;
  } else if (sameSubtitleLanguage(track.languageCode, 'en')) {
    score += 10;
  }

  return score;
}

function pickSourceTrack(renderer, targetLang) {
  const tracks = renderer.captionTracks;
  if (!Array.isArray(tracks) || tracks.length === 0) return null;

  const defaultAudio = defaultAudioMetadata(renderer);
  let bestTrack = null;
  let bestScore = -1;

  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i];
    if (!isSourceTrackEligible(track, targetLang)) continue;
    const score = scoreSourceTrack(track, i, defaultAudio);
    if (score > bestScore) {
      bestScore = score;
      bestTrack = track;
    }
  }

  return bestTrack;
}

function uniqueVssId(tracks, targetLang) {
  const taken = new Set();
  for (let i = 0; i < tracks.length; i += 1) {
    const vssId = tracks[i] && tracks[i].vssId;
    if (typeof vssId === 'string') taken.add(vssId);
  }
  const primary = `.${targetLang}`;
  if (!taken.has(primary)) return primary;
  const fallback = `.${targetLang}.t`;
  if (!taken.has(fallback)) return fallback;
  let suffix = 2;
  while (taken.has(`.${targetLang}.t${suffix}`)) {
    suffix += 1;
  }
  return `.${targetLang}.t${suffix}`;
}

function patchCaptionRenderer(renderer, targetLang, uiLocale) {
  const tracks = renderer.captionTracks;
  if (!Array.isArray(tracks) || tracks.length === 0) {
    return false;
  }

  let changed = false;

  // Layer C step 1: ASR tracks are translatable server-side; TVHTML5 often
  // omits `isTranslatable: true`, which hides Leanback's Auto-translate menu.
  let hasTranslatableTrack = false;
  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i];
    if (!isPlainObject(track)) continue;
    if (track.kind === 'asr' && !track.isTranslatable) {
      track.isTranslatable = true;
      changed = true;
    }
    if (
      track.isTranslatable === true &&
      typeof track.baseUrl === 'string' &&
      isAllowedTimedtextUrl(track.baseUrl)
    ) {
      hasTranslatableTrack = true;
    }
  }

  // Layer C step 2: Pin targetLang to index 0 of `translationLanguages`.
  const nativeName = getSubtitleTranslateNativeName(targetLang);
  if (hasTranslatableTrack) {
    if (!Array.isArray(renderer.translationLanguages)) {
      renderer.translationLanguages = [];
    }
    const list = renderer.translationLanguages;
    const nameTemplate =
      (isPlainObject(list[0]) && list[0].languageName) ||
      (isPlainObject(tracks[0]) && tracks[0].name) ||
      null;

    let existingIndex = -1;
    for (let i = 0; i < list.length; i += 1) {
      if (
        isPlainObject(list[i]) &&
        typeof list[i].languageCode === 'string' &&
        list[i].languageCode.toLowerCase() === targetLang.toLowerCase()
      ) {
        existingIndex = i;
        break;
      }
    }

    if (existingIndex === -1) {
      list.unshift({
        languageCode: targetLang,
        languageName: makeNameObject(nameTemplate, nativeName)
      });
      changed = true;
    } else if (existingIndex > 0) {
      const existing = list.splice(existingIndex, 1)[0];
      list.unshift(existing);
      changed = true;
    }
  }

  // Layer A: Inject a top-level translated track unless the video already has
  // a native track in targetLang.
  let hasNativeTarget = false;
  for (let i = 0; i < tracks.length; i += 1) {
    const track = tracks[i];
    if (
      isPlainObject(track) &&
      sameSubtitleLanguage(track.languageCode, targetLang) &&
      !isForcedSubtitle(track)
    ) {
      hasNativeTarget = true;
      break;
    }
  }

  if (!hasNativeTarget) {
    const source = pickSourceTrack(renderer, targetLang);
    if (source) {
      const translatedUrl = withTlangRaw(source.baseUrl, targetLang);
      if (translatedUrl) {
        const suffix = getAutoTranslatedSuffix(uiLocale);
        const displayLabel = `${nativeName} (${suffix})`;
        const syntheticTrack = {
          baseUrl: translatedUrl,
          name: makeNameObject(source.name, displayLabel),
          vssId: uniqueVssId(tracks, targetLang),
          languageCode: targetLang,
          isTranslatable: false,
          trackName: displayLabel
        };
        if (RTL_LANGUAGE_CODES.has(targetLang.toLowerCase())) {
          syntheticTrack.rtl = true;
        }

        const newIndex = tracks.push(syntheticTrack) - 1;
        changed = true;

        if (Array.isArray(renderer.audioTracks)) {
          for (let i = 0; i < renderer.audioTracks.length; i += 1) {
            const audioTrack = renderer.audioTracks[i];
            if (
              isPlainObject(audioTrack) &&
              Array.isArray(audioTrack.captionTrackIndices) &&
              audioTrack.captionTrackIndices.indexOf(newIndex) === -1
            ) {
              audioTrack.captionTrackIndices.push(newIndex);
            }
          }
        }
      }
    }
  }

  return changed;
}

export function patchSubtitleTranslateResponse(value, targetLang, uiLocale) {
  if (!targetLang || !isPlainObject(value)) {
    return false;
  }

  const topRenderer =
    isPlainObject(value.captions) &&
    isPlainObject(value.captions.playerCaptionsTracklistRenderer)
      ? value.captions.playerCaptionsTracklistRenderer
      : null;

  const nestedRenderer =
    isPlainObject(value.playerResponse) &&
    isPlainObject(value.playerResponse.captions) &&
    isPlainObject(value.playerResponse.captions.playerCaptionsTracklistRenderer)
      ? value.playerResponse.captions.playerCaptionsTracklistRenderer
      : null;

  if (!topRenderer && !nestedRenderer) {
    return false;
  }

  let changed = false;
  if (topRenderer && patchCaptionRenderer(topRenderer, targetLang, uiLocale)) {
    changed = true;
  }
  if (
    nestedRenderer &&
    nestedRenderer !== topRenderer &&
    patchCaptionRenderer(nestedRenderer, targetLang, uiLocale)
  ) {
    changed = true;
  }
  return changed;
}

export function installSubtitleTranslatePreload(win, readConfig, getUiLanguage) {
  if (!win || typeof readConfig !== 'function') return false;
  if (win.__ytafSubtitleTranslatePreloadInstalled) return true;
  win.__ytafSubtitleTranslatePreloadInstalled = true;

  win.__ytafSubtitleTranslateResponse = function ytafSubtitleTranslateResponse(value) {
    const setting = readConfig(SUBTITLE_TRANSLATE_CONFIG_KEY);
    if (!setting || setting === 'off') {
      return false;
    }
    let uiLocale;
    try {
      uiLocale =
        typeof getUiLanguage === 'function'
          ? getUiLanguage()
          : resolveBrowserAppLanguage(win.navigator);
    } catch (_) {
      uiLocale = 'en';
    }
    const targetLang = resolveSubtitleTranslateTarget(setting, () => uiLocale);
    if (!targetLang) {
      return false;
    }
    return patchSubtitleTranslateResponse(value, targetLang, uiLocale);
  };

  return true;
}
