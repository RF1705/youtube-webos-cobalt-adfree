import { resolveSupportedLanguage } from './resolve-language.mjs';
import bg from './bg.js';
import ca from './ca.js';
import cs from './cs.js';
import da from './da.js';
import de from './de.js';
import el from './el.js';
import en from './en.js';
import es from './es.js';
import fi from './fi.js';
import fr from './fr.js';
import hr from './hr.js';
import hu from './hu.js';
import id from './id.js';
import it from './it.js';
import ja from './ja.js';
import ko from './ko.js';
import nb from './nb.js';
import nl from './nl.js';
import pl from './pl.js';
import pt from './pt.js';
import ptBR from './pt-br.js';
import ro from './ro.js';
import ru from './ru.js';
import sk from './sk.js';
import sr from './sr.js';
import sv from './sv.js';
import tr from './tr.js';
import uk from './uk.js';
import vi from './vi.js';

const languages = { bg, ca, cs, da, de, el, en, es, fi, fr, hr, hu, id, it, ja, ko, nb, nl, pl, pt, 'pt-br': ptBR, ro, ru, sk, sr, sv, tr, uk, vi };
const fallbackLanguage = 'en';

function readDocumentLanguage() {
  try {
    const lang = typeof document !== 'undefined' ? document?.documentElement?.lang : '';
    return typeof lang === 'string' ? lang.trim() : '';
  } catch (err) {
    return '';
  }
}

function readYouTubeConfigLanguage() {
  try {
    const ytcfg = typeof window !== 'undefined' ? window?.ytcfg : undefined;
    if (!ytcfg) return '';
    const lang = typeof ytcfg.get === 'function' ? ytcfg.get('HL') : ytcfg.data_?.HL;
    return typeof lang === 'string' ? lang.trim() : '';
  } catch (err) {
    return '';
  }
}

function readNavigatorLanguages() {
  try {
    if (typeof navigator === 'undefined' || !navigator) return [];
    if (navigator.languages?.length) return Array.from(navigator.languages);
    return navigator.language ? [navigator.language] : [];
  } catch (err) {
    return [];
  }
}

export function getLanguage() {
  const candidates = [];
  const docLang = readDocumentLanguage();
  if (docLang) candidates.push(docLang);
  const ytcfgLang = readYouTubeConfigLanguage();
  if (ytcfgLang) candidates.push(ytcfgLang);
  candidates.push(...readNavigatorLanguages());
  return resolveLanguage(candidates);
}

export function resolveLanguage(browserLanguages) {
  return resolveSupportedLanguage(browserLanguages, Object.keys(languages));
}

export function text(section, key) {
  const language = getLanguage();
  const selected = languages[language] || languages[fallbackLanguage];
  const fallback = languages[fallbackLanguage];

  return (
    selected[section]?.[key] ||
    fallback[section]?.[key] ||
    key
  );
}
