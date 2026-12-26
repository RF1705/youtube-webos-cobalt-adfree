import bg from './bg.js';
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

const languages = { bg, cs, da, de, el, en, es, fi, fr, hr, hu, id, it, ja, ko, nb, nl, pl, pt, 'pt-br': ptBR, ro, ru, sk, sr, sv, tr, uk, vi };
const fallbackLanguage = 'en';

export function getLanguage() {
  return resolveLanguage(navigator.languages?.length ? navigator.languages : [navigator.language]);
}

export function resolveLanguage(browserLanguages) {
  const availableLanguages = Object.keys(languages);

  for (const language of browserLanguages) {
    const normalized = String(language).toLowerCase().replace(/_/g, '-');
    const base = normalized.split('-')[0];
    if (availableLanguages.includes(normalized)) return normalized;
    if (base === 'no') return 'nb';
    if (availableLanguages.includes(base)) return base;
  }

  return fallbackLanguage;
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
