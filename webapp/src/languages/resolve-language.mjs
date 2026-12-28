export function resolveSupportedLanguage(browserLanguages, availableLanguages) {
  for (const language of browserLanguages) {
    const normalized = String(language).toLowerCase().replace(/_/g, '-');
    const base = normalized.split('-')[0];
    if (availableLanguages.includes(normalized)) return normalized;
    if (base === 'no' && availableLanguages.includes('nb')) return 'nb';
    if (availableLanguages.includes(base)) return base;
  }
  return 'en';
}
