import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createSettingsHeader } from '../src/ui-header.mjs';

const LOCALES = ['de', 'en', 'es', 'fr', 'it', 'nl', 'pl', 'pt'];
const QUALITY_KEYS = ['qualityPreference', 'qualityAuto', 'qualityMax'];

function loadLocale(code) {
  const source = readFileSync(
    new URL(`../src/languages/${code}.js`, import.meta.url),
    'utf8'
  );
  const transformed = source.replace(/^\s*export\s+default\s+/m, 'var __locale = ');
  const context = vm.createContext({});
  return vm.runInContext(`${transformed}\n__locale;`, context);
}

function loadLanguageHelpers(navigatorLanguages) {
  const localeMap = Object.fromEntries(LOCALES.map((code) => [code, loadLocale(code)]));
  const indexSource = readFileSync(
    new URL('../src/languages/index.js', import.meta.url),
    'utf8'
  );
  const stripped = indexSource
    .replace(/^import\s+\w+\s+from\s+['"]\.\/\w+\.js['"];\s*$/gm, '')
    .replace(
      'const languages = { de, en, es, fr, it, nl, pl, pt };',
      ''
    )
    .replace(/export\s+function\s+/g, 'function ');

  const context = vm.createContext({
    navigator: {
      languages: navigatorLanguages,
      language: navigatorLanguages[0] || ''
    },
    languages: localeMap
  });
  vm.runInContext(stripped, context);
  return context;
}

function renderUiForLocale(navigatorLanguages, initialQualityPreference = 'auto') {
  const elementsById = new Map();
  const appendedToBody = [];

  function createElement(tagName) {
    const attributes = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tagName).toUpperCase(),
      children: [],
      dataset: {},
      listeners: {},
      style: {},
      textContent: '',
      classList: {
        add(...tokens) {
          tokens.forEach((t) => classes.add(t));
        },
        remove(...tokens) {
          tokens.forEach((t) => classes.delete(t));
        },
        contains(token) {
          return classes.has(token);
        }
      },
      appendChild(child) {
        if (child.parentNode && typeof child.parentNode.removeChild === 'function') {
          child.parentNode.removeChild(child);
        }
        child.parentElement = this;
        child.parentNode = this;
        this.children.push(child);
        return child;
      },
      removeChild(child) {
        this.children = this.children.filter((c) => c !== child);
        return child;
      },
      addEventListener(type, listener) {
        this.listeners[type] = listener;
      },
      setAttribute(key, value) {
        attributes.set(key, value);
        if (key === 'id') {
          this.id = value;
          elementsById.set(`#${value}`, this);
        }
        if (key === 'tabindex') {
          this.tabIndex = value;
        }
      },
      hasAttribute(key) {
        return attributes.has(key);
      },
      removeAttribute(key) {
        attributes.delete(key);
      },
      querySelectorAll() {
        return [];
      },
      contains() {
        return false;
      }
    };
    Object.defineProperty(el, 'id', {
      get() {
        return attributes.get('id') || '';
      },
      set(val) {
        attributes.set('id', val);
        elementsById.set(`#${val}`, el);
      }
    });
    return el;
  }

  const langContext = loadLanguageHelpers(navigatorLanguages);
  const configValues = {
    enableAdBlock: true,
    startupPage: 'home',
    qualityPreference: initialQualityPreference,
    enableAutoLogin: false,
    enableReturnYouTubeDislike: true,
    enableShorts: true,
    oledBlackTheme: false,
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

  const checkboxSource = readFileSync(
    new URL('../src/checkboxTools.js', import.meta.url),
    'utf8'
  )
    .replace("import './checkboxTools.css';", '')
    .replace('export const checkboxTools', 'const checkboxTools');

  const choiceSource = readFileSync(
    new URL('../src/choiceTools.js', import.meta.url),
    'utf8'
  )
    .replace("import './choiceTools.css';", '')
    .replace('export const choiceTools', 'const choiceTools');

  const uiSource = readFileSync(new URL('../src/ui.js', import.meta.url), 'utf8')
    .replace(/^import\s+[\s\S]*?;\s*$/gm, '')
    .replace(/export\s+function\s+/g, 'function ');

  const documentMock = {
    body: {
      appendChild(child) {
        appendedToBody.push(child);
        return child;
      }
    },
    createElement,
    querySelector(selector) {
      if (elementsById.has(selector)) return elementsById.get(selector);
      return null;
    },
    addEventListener() {}
  };

  const context = vm.createContext({
    window: {
      __ytafUiInitialized: false,
      cancelAnimationFrame() {},
      requestAnimationFrame() {
        return 1;
      }
    },
    document: documentMock,
    createSettingsHeader,
    console: { info() {}, warn() {}, error() {} },
    setTimeout() {
      return 1;
    },
    Date,
    languageText: langContext.text,
    configRead: (key) => configValues[key],
    configWrite: (key, value) => {
      configValues[key] = value;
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
    isSubtitleShortcut: () => false,
    toggleSubtitles: () => false,
    createSettingsHeader: ({ doc, titleText }) => {
      const header = doc.createElement('div');
      header.textContent = titleText;
      return header;
    }
  });

  vm.runInContext(checkboxSource, context);
  vm.runInContext(choiceSource, context);
  vm.runInContext(uiSource, context);
  vm.runInContext('userScriptStartUI();', context);

  const qualityControl = elementsById.get('#__quality_preference');
  assert.ok(qualityControl, 'expected #__quality_preference control to be rendered');

  return {
    qualityControl,
    qualityWrapper: qualityControl.parentElement,
    qualityLabel: qualityControl.parentElement.children[0].textContent,
    cycleQuality: () => vm.runInContext("choiceTools.cycle('__quality_preference');", context),
    getWrittenQuality: () => configValues.qualityPreference
  };
}

test('all supported locales define quality preference keys and all en ui keys', () => {
  const enLocale = loadLocale('en');
  const enUiKeys = Object.keys(enLocale.ui);

  for (const code of LOCALES) {
    const locale = loadLocale(code);
    assert.ok(locale && locale.ui, `${code} must export a ui dictionary`);

    for (const key of QUALITY_KEYS) {
      assert.equal(
        typeof locale.ui[key],
        'string',
        `${code}.ui.${key} must be a string`
      );
      assert.ok(
        locale.ui[key].trim().length > 0,
        `${code}.ui.${key} must be non-empty`
      );
      if (code !== 'en') {
        assert.notEqual(
          locale.ui[key],
          enLocale.ui[key],
          `${code}.ui.${key} should be translated rather than left in English`
        );
      }
    }

    for (const key of enUiKeys) {
      assert.equal(
        typeof locale.ui[key],
        'string',
        `${code}.ui.${key} is missing`
      );
    }
  }
});

test('ui.js renders localized quality preference label and option values for Portuguese', () => {
  const ui = renderUiForLocale(['pt-BR', 'pt'], 'auto');

  assert.equal(ui.qualityLabel, 'Preferência de qualidade');
  assert.equal(ui.qualityControl.textContent, 'Automática');

  ui.cycleQuality();
  assert.equal(ui.getWrittenQuality(), 'max');
  assert.equal(ui.qualityControl.textContent, 'Máxima disponível');

  ui.cycleQuality();
  assert.equal(ui.getWrittenQuality(), '2160');
  assert.equal(ui.qualityControl.textContent, '2160p');

  ui.cycleQuality();
  assert.equal(ui.getWrittenQuality(), '1440');
  assert.equal(ui.qualityControl.textContent, '1440p');

  ui.cycleQuality();
  assert.equal(ui.getWrittenQuality(), '1080');
  assert.equal(ui.qualityControl.textContent, '1080p');
});

test('ui.js renders localized quality preference label and option values for German', () => {
  const ui = renderUiForLocale(['de-DE', 'de'], 'max');

  assert.equal(ui.qualityLabel, 'Bevorzugte Qualität');
  assert.equal(ui.qualityControl.textContent, 'Höchste verfügbare');

  ui.cycleQuality();
  ui.cycleQuality();
  ui.cycleQuality();
  ui.cycleQuality();
  assert.equal(ui.getWrittenQuality(), 'auto');
  assert.equal(ui.qualityControl.textContent, 'Automatisch');
});
