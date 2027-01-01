import * as sponsorPolicy from '../src/sponsorblock-policy.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';
import { createSettingsHeader } from '../src/ui-header.mjs';
import { readTvInformation } from '../src/tv-information.mjs';
import { applyNonDolbyGain, normalizeNonDolbyGain, NON_DOLBY_GAIN_KEY, stepNonDolbyGain } from '../src/non-dolby-gain.mjs';
import * as buttonMapping from '../src/button-mapping.mjs';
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

import { LOCALES, loadLocale, loadLanguageHelpers } from './language-helpers.mjs';
const QUALITY_KEYS = ['qualityPreference', 'qualityAuto', 'qualityMax'];


function renderUiForLocale(navigatorLanguages, initialQualityPreference = 'auto', nativeGain = false, nativeInfo = undefined, sponsorFixture = {}) {
  const gainCalls = [];
  const blueCalls = [];
  const elementsById = new Map();
  const appendedToBody = [];
  const listeners = {};
  const frames = new Map();
  let frameId = 0;
  const previousFocus = { isConnected: true, focus() { documentMock.activeElement = this; } };

  function createElement(tagName) {
    const attributes = new Map();
    const classes = new Set();
    const el = {
      tagName: String(tagName).toUpperCase(),
      children: [],
      dataset: {},
      listeners: {},
      style: {},
      clientWidth: 0,
      clientHeight: 0,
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
        },
        toggle(token, force) {
          const enabled = force === undefined ? !classes.has(token) : Boolean(force);
          if (enabled) classes.add(token);
          else classes.delete(token);
          return enabled;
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
        attributes.set(key, String(value));
        if (key === 'id') {
          this.id = value;
          elementsById.set(`#${value}`, this);
        }
        if (key === 'tabindex') {
          this.tabIndex = Number(value);
        }
      },
      hasAttribute(key) {
        return attributes.has(key);
      },
      removeAttribute(key) {
        attributes.delete(key);
      },
      getAttribute(key) { return attributes.get(key); },
      focus() {
        documentMock.activeElement = this;
      },
      blur() {
        if (documentMock.activeElement === this) documentMock.activeElement = documentMock.body;
      },
      getBoundingClientRect() { return { top: 0, bottom: 40 }; },
      querySelectorAll(selector) {
        const descendants = this.children.flatMap((child) =>
          [child, ...child.querySelectorAll(selector)]
        );
        return descendants.filter((child) => typeof child.tabIndex === 'number');
      },
      contains(item) {
        return item === this || this.children.some((child) => child.contains(item));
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
    muteStartupSound: false,
    qualityPreference: initialQualityPreference,
    disableAv1: false,
    enableAutoLogin: false,
    enableDeArrow: false,
    enableDeArrowTitles: true,
    enableDeArrowThumbnails: true,
    hideYouTubeLogo: false,
    enableAutoSubtitles: false,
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
    sponsorBlockExcludedChannels: sponsorFixture.saved || [],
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
        child.clientWidth = 1000;
        child.clientHeight = 600;
        return child;
      }
    },
    createElement,
    activeElement: previousFocus,
    querySelector(selector) {
      if (selector === ':focus') return this.activeElement;
      if (elementsById.has(selector)) return elementsById.get(selector);
      return null;
    },
    addEventListener(type, listener) { listeners[type] = listener; }
  };

  const context = vm.createContext({
    window: {
      __ytafUiInitialized: false,
      h5vcc: nativeGain ? { system: nativeInfo === undefined ? undefined : { ytafDeviceInformation: nativeInfo }, settings: { set(key, value) {
        if (key === 'Ytaf.NonDolbyGainPercent') gainCalls.push([key, value]);
        else if (key === 'Ytaf.ColorBindings' || key === 'Ytaf.BlueBindings') blueCalls.push([key, value]);
        else return false;
        return true;
      } } } : undefined,
      navigator: { userAgent: nativeInfo === undefined
        ? 'Mozilla/5.0 (webOS.TV 6.5.0) Cobalt/23.lts.6.123-gold (unlike Gecko) Starboard/13, LG_TV_LM21A_ATSC_0/03.51.17 (LG, 55NANO80SPA)'
        : 'Mozilla/5.0 (X11; Linux x86_64) Cobalt/25.lts.60-gold (unlike Gecko) Starboard/14, SystemIntegratorName_PC_ChipsetModelNumber_2022/FirmwareVersion (BrandName, ModelName)' },
      screen: { width: 1920, height: 1080 },
      cancelAnimationFrame(id) { frames.delete(id); },
      requestAnimationFrame(callback) {
        frames.set(++frameId, callback);
        return frameId;
      }
    },
    document: documentMock,
    readTvInformation,
    applyNonDolbyGain, normalizeNonDolbyGain, NON_DOLBY_GAIN_KEY, stepNonDolbyGain,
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
    setTimeout(callback, delay) {
      if (delay === 0) callback();
      return 1;
    },
    Date,
    getLanguage: langContext.getLanguage,
    languageText: langContext.text,
    configRead: (key) => configValues[key],
    configWrite: (key, value) => {
      configValues[key] = value;
    },
    ...sponsorPolicy,
    ...(sponsorFixture.channel ? {currentChannel: () => sponsorFixture.channel} : {}),
    sponsorBlockCategories: ['sponsor','intro','outro','interaction','selfpromo','music_offtopic','preview','filler','hook'],
    sponsorBlockCategoryConfig: {sponsor:'enableSponsorBlockSponsor',intro:'enableSponsorBlockIntro',outro:'enableSponsorBlockOutro',interaction:'enableSponsorBlockInteraction',selfpromo:'enableSponsorBlockSelfPromo',music_offtopic:'enableSponsorBlockMusicOfftopic',preview:'enableSponsorBlockPreview',filler:'enableSponsorBlockFiller',hook:'enableSponsorBlockHook'},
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
    getWrittenQuality: () => configValues.qualityPreference,
    gainCalls,
    blueCalls,
    cycleBlue: (id) => vm.runInContext("choiceTools.cycle(" + JSON.stringify(id) + ");", context),
    getConfig: (key) => configValues[key],
    getElement: (id) => elementsById.get('#' + id),
    active: () => documentMock.activeElement,
    previousFocus,
    container: appendedToBody[0],
    key(key, keyCode) {
      for (const type of ['keydown', 'keyup']) {
        listeners[type]({ type, key, keyCode, repeat: false, preventDefault() {}, stopPropagation() {} });
        const callbacks = Array.from(frames.values());
        frames.clear();
        callbacks.forEach((callback) => callback());
      }
    },
    click(id) {
      elementsById.get('#' + id).parentElement.listeners.click({ preventDefault() {}, stopPropagation() {} });
    }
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

    for (const key of Object.keys(enLocale.sponsorBlock)) {
      assert.equal(
        typeof locale.sponsorBlock?.[key],
        'string',
        `${code}.sponsorBlock.${key} is missing`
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

test('settings menu groups controls and hides inactive pages', () => {
  const ui = renderUiForLocale(['de']);
  const pages = ['general', 'playback', 'appearance', 'sponsorblock', 'aislist', 'remote', 'information'];
  for (const page of pages) {
    const panel = ui.getElement('__ytaf_page_' + page);
    assert.ok(panel, page);
    assert.equal(panel.style.display, page === 'general' ? 'block' : 'none');
  }
  assert.ok(ui.getElement('__ytaf_page_playback').contains(ui.qualityControl));
  assert.ok(ui.getElement('__ytaf_page_appearance').contains(ui.getElement('__oled_black_theme')));
  assert.ok(ui.getElement('__ytaf_page_sponsorblock').contains(ui.getElement('__sponsorblock_hook')));
});

test('remote navigation switches pages, enters controls, remembers focus and restores YouTube focus', () => {
  const ui = renderUiForLocale(['en']);
  ui.key('Green', 404);
  assert.equal(ui.active().id, '__ytaf_category_general');
  ui.key('ArrowDown', 40);
  assert.equal(ui.active().id, '__ytaf_category_playback');
  assert.equal(ui.getElement('__ytaf_page_general').style.display, 'none');
  assert.equal(ui.getElement('__ytaf_page_playback').style.display, 'block');
  ui.key('ArrowRight', 39);
  assert.equal(ui.active().id, '__quality_preference');
  ui.key('Enter', 13);
  assert.equal(ui.getWrittenQuality(), 'max');
  ui.key('ArrowDown', 40);
  assert.equal(ui.active().id, '__disable_av1');
  ui.key('ArrowDown', 40);
  assert.equal(ui.active().id, '__auto_subtitles');
  assert.equal(ui.getConfig('enableAutoSubtitles'), false);
  ui.key('Enter', 13);
  assert.equal(ui.getConfig('enableAutoSubtitles'), true);
  ui.key('ArrowDown', 40);
  assert.equal(ui.active().id, '__subtitle_translate_toggle');
  ui.key('ArrowDown', 40);
  const last = ui.active();
  assert.equal(last.id, '__visualizer_auto_start');
  ui.key('ArrowLeft', 37);
  assert.equal(ui.active().id, '__ytaf_category_playback');
  ui.key('ArrowRight', 39);
  assert.equal(ui.active(), last);
  ui.key('Escape', 27);
  assert.equal(ui.active().id, '__ytaf_category_playback');
  ui.key('Escape', 27);
  assert.equal(ui.container.style.display, 'none');
  assert.equal(ui.active(), ui.previousFocus);
});

test('pointer selects categories and toggles existing settings', () => {
  const ui = renderUiForLocale(['en']);
  ui.key('Green', 404);
  ui.click('__ytaf_category_appearance');
  assert.equal(ui.active().id, '__ytaf_category_appearance');
  assert.equal(ui.getElement('__ytaf_page_appearance').style.display, 'block');
  ui.click('__oled_black_theme');
  assert.equal(ui.getConfig('oledBlackTheme'), true);
});

test('settings columns use fixed horizontal geometry independent of focused content', () => {
  const css = readFileSync(new URL('../src/ui.css', import.meta.url), 'utf8');
  const sidebar = css.match(/\.ytaf-ui-container \.ytaf-settings-sidebar\s*\{([^}]+)\}/)[1];
  const viewport = css.match(/\.ytaf-ui-container \.ytaf-ui-viewport\s*\{([^}]+)\}/)[1];
  assert.match(sidebar, /position:\s*absolute/);
  assert.match(sidebar, /(?:^|;)\s*width:\s*34%/);
  assert.match(sidebar, /max-width:\s*34%/);
  assert.match(viewport, /position:\s*absolute/);
  assert.match(viewport, /left:\s*36%/);
  assert.match(viewport, /width:\s*64%/);
  assert.match(viewport, /height:\s*100%/);
});

test('native horizontal focus scrolling is cleared in both menu zones', () => {
  const ui = renderUiForLocale(['de']);
  ui.key('Green', 404);
  const layout = ui.container.children.find((el) => el.classList.contains('ytaf-settings-layout'));
  const sidebar = layout.children[0];
  const viewport = layout.children[1];
  const containers = [ui.container, layout, sidebar, viewport];
  for (const [key, code] of [['ArrowRight', 39], ['ArrowDown', 40], ['ArrowLeft', 37]]) {
    containers.forEach((element) => { element.scrollLeft = 50; });
    ui.key(key, code);
    containers.forEach((element) => assert.equal(element.scrollLeft, 0));
  }
});

test('visible settings shell has nonzero explicit rectangles and aligned header/footer', () => {
  const ui = renderUiForLocale(['de']);
  ui.key('Green', 404);
  assert.equal(ui.container.style.display, 'block');
  const [header, layout, footer] = ui.container.children;
  const [sidebar, viewport] = layout.children;
  const px = (value) => Number.parseInt(value, 10);
  const height = px(layout.style.height);
  assert.ok(height > 0);
  assert.equal(px(sidebar.style.height), height);
  assert.equal(px(viewport.style.height), height);
  assert.ok(px(layout.style.top) >= px(header.style.top) + px(header.style.height));
  assert.ok(px(footer.style.top) >= px(layout.style.top) + height);
  assert.ok(px(footer.style.top) + px(footer.style.height) <= ui.container.clientHeight);
  assert.ok(px(sidebar.style.width) < px(viewport.style.left));
  assert.equal(px(viewport.style.left) + px(viewport.style.width), px(layout.style.width));
  assert.deepEqual(footer.children.map((child, i) => child.classList.contains(
    ['ytaf-footer-left', 'ytaf-footer-center', 'ytaf-footer-right'][i]
  )), [true, true, true]);
  const before = [layout, sidebar, viewport].map((element) => JSON.stringify(element.style));
  ui.key('ArrowRight', 39);
  ui.key('ArrowDown', 40);
  ui.key('ArrowLeft', 37);
  assert.deepEqual([layout, sidebar, viewport].map((element) => JSON.stringify(element.style)), before);
  const css = readFileSync(new URL('../src/ui.css', import.meta.url), 'utf8');
  assert.match(css, /\.ytaf-ui-container \.ytaf-ui-version\s*\{[^}]*right:\s*0;/);
  assert.match(css, /\.ytaf-footer-center\s*\{[^}]*text-align:\s*center;/);
  assert.match(css, /\.ytaf-footer-right\s*\{[^}]*text-align:\s*right;/);
});

test('information page shows local TV properties and no GitHub entry', () => {
  const ui = renderUiForLocale(['de']);
  const panel = ui.getElement('__ytaf_page_information');
  const rows = panel.children.filter((child) => child.classList.contains('ytaf-info-row'));
  const values = rows.map((row) => row.children[1].textContent);
  for (const value of ['55NANO80SPA', '6.5.0', '03.51.17', 'LM21A_ATSC', '23.lts.6.123-gold', '13', '1920 × 1080']) {
    assert.ok(values.includes(value), value);
  }
  assert.ok(!rows.some((row) => row.children[0].textContent === 'GitHub'));
  ui.key('Green', 404);
  ui.click('__ytaf_category_information');
  ui.key('ArrowRight', 39);
  for (let i = 1; i < rows.length; i++) ui.key('ArrowDown', 40);
  assert.equal(ui.active(), rows[rows.length - 1]);
});

test('all settings pages leave a right gutter inside the clipping viewport', () => {
  const ui = renderUiForLocale(['de']);
  ui.key('Green', 404);
  const layout = ui.container.children.find((el) => el.classList.contains('ytaf-settings-layout'));
  const viewport = layout.children[1];
  const px = (value) => Number.parseInt(value, 10);
  const width = px(viewport.style.width);
  for (const page of viewport.children) {
    const left = px(page.style.marginLeft);
    const pageWidth = px(page.style.width);
    assert.ok(left >= 4, 'page has a left inset');
    assert.ok(pageWidth > 0, 'page has a positive width');
    assert.ok(width - left - pageWidth >= 8, 'right edge and focus border fit inside viewport');
  }
  const sizes = viewport.children.map((page) => [page.style.marginLeft, page.style.width]);
  ui.key('ArrowDown', 40);
  ui.key('ArrowRight', 39);
  ui.key('ArrowDown', 40);
  ui.key('ArrowLeft', 37);
  assert.deepEqual(viewport.children.map((page) => [page.style.marginLeft, page.style.width]), sizes);
  const css = readFileSync(new URL('../src/ui.css', import.meta.url), 'utf8');
  assert.match(css, /\.ytaf-ui-container \.ytaf-ui-viewport\s*\{[^}]*padding:\s*\.4vh 0;/);
  assert.match(css, /\.ytaf-ui-container \.ytaf-ui-content\s*\{[^}]*width:\s*96%/);
});

test('sidebar category items keep symmetric horizontal gutters inside the clipping sidebar', () => {
  const ui = renderUiForLocale(['de']);
  ui.key('Green', 404);
  const layout = ui.container.children.find((el) => el.classList.contains('ytaf-settings-layout'));
  const sidebar = layout.children[0];
  const px = (value) => Number.parseInt(value, 10);
  const sidebarWidth = px(sidebar.style.width);
  assert.ok(sidebar.children.length >= 6);
  for (const wrapper of sidebar.children) {
    const left = px(wrapper.style.marginLeft);
    const right = px(wrapper.style.marginRight);
    const itemWidth = px(wrapper.style.width);
    assert.ok(left >= 8, 'category wrapper has left inset');
    assert.equal(right, left, 'category wrapper has symmetric horizontal margins');
    assert.ok(itemWidth > 0, 'category wrapper has positive width');
    assert.equal(
      sidebarWidth - 1 - left - itemWidth,
      left,
      'right edge and focus border leave symmetric room before the 1px divider'
    );
  }
  const sizes = sidebar.children.map((w) => [w.style.marginLeft, w.style.marginRight, w.style.width]);
  ui.key('ArrowDown', 40);
  ui.key('ArrowRight', 39);
  ui.key('ArrowLeft', 37);
  assert.deepEqual(
    sidebar.children.map((w) => [w.style.marginLeft, w.style.marginRight, w.style.width]),
    sizes
  );
  const css = readFileSync(new URL('../src/ui.css', import.meta.url), 'utf8');
  assert.match(css, /\.ytaf-ui-container \.ytaf-settings-sidebar\s*\{[^}]*padding:\s*\.4vh 0;/);
  assert.match(css, /\.ytaf-category-wrapper\s*\{[^}]*width:\s*94%/);
  assert.match(css, /\.ytaf-ui-container \.ytaf-category\s*\{[^}]*width:\s*auto;/);
});

test('Appearance skips collapsed DeArrow options and preserves individual choices', () => {
  const ui = renderUiForLocale(['de']);
  const down = () => ui.key('ArrowDown', 40);
  const up = () => ui.key('ArrowUp', 38);
  const enter = () => ui.key('Enter', 13);
  ui.key('Green', 404);
  ui.click('__ytaf_category_appearance');
  ui.key('ArrowRight', 39);
  assert.equal(ui.active().id, '__oled_black_theme');
  down();
  assert.equal(ui.active().id, '__hide_youtube_logo');
  enter();
  assert.equal(ui.getConfig('hideYouTubeLogo'), true);
  for (let i = 0; i < 4; i++) down();
  assert.equal(ui.active().id, '__dearrow');
  down();
  assert.equal(ui.active().id, '__original_video_titles');
  down();
  assert.equal(ui.active().id, '__on_screen_clock_mode');
  up();
  up();
  enter();
  down();
  assert.equal(ui.active().id, '__enableDeArrowTitles');
  enter();
  down();
  assert.equal(ui.active().id, '__enableDeArrowThumbnails');
  up();
  up();
  enter();
  down();
  assert.equal(ui.active().id, '__original_video_titles');
  up();
  enter();
  down();
  assert.equal(ui.active().id, '__enableDeArrowTitles');
  assert.equal(ui.getConfig('enableDeArrowTitles'), false);
  assert.equal(ui.getConfig('enableDeArrowThumbnails'), true);
  assert.equal(ui.getConfig('hideYouTubeLogo'), true);
});

 test('Dolby gain range supports OK edit mode, pointer changes and persistence', () => {
  const legacy = renderUiForLocale(['de'], 'auto');
  assert.equal(legacy.getElement('__non_dolby_gain'), undefined);
  const ui = renderUiForLocale(['de'], 'auto', true);
  const control = ui.getElement('__non_dolby_gain');
  const row = control.parentElement;
  const output = row.children[2];
  assert.equal(control.type, 'range');
  assert.equal(control.min, '0');
  assert.equal(control.max, '100');
  assert.equal(control.step, '1');
  assert.equal(control.value, '70');
  assert.equal(output.textContent, '70%');
  assert.equal(row.children[0].textContent, 'Lautstärke AAC / Opus (Dolby-Ausgleich)');
  ui.key('Green', 404);
  ui.key('ArrowDown', 40);
  ui.key('ArrowRight', 39);
  ui.key('ArrowDown', 40);
  assert.equal(ui.active().id, '__disable_av1');
  ui.key('ArrowDown', 40);
  assert.equal(ui.active(), control);
  ui.key('ArrowRight', 39);
  assert.equal(control.value, '70');
  ui.key('Enter', 13);
  assert.ok(row.classList.contains('ytaf-range-editing'));
  ui.key('ArrowLeft', 37);
  assert.equal(control.value, '69');
  assert.equal(output.textContent, '69%');
  ui.key('ArrowRight', 39);
  assert.equal(control.value, '70');
  ui.key('ArrowDown', 40);
  assert.equal(ui.active(), control);
  ui.key('Escape', 27);
  assert.equal(ui.active(), control);
  assert.ok(!row.classList.contains('ytaf-range-editing'));
  ui.key('Enter', 13);
  assert.ok(row.classList.contains('ytaf-range-editing'));
  ui.key('Enter', 13);
  assert.ok(!row.classList.contains('ytaf-range-editing'));
  ui.key('ArrowDown', 40);
  assert.equal(ui.active().id, '__auto_subtitles');
  control.value = '0';
  control.listeners.input();
  assert.equal(ui.getConfig('nonDolbyGainPercent'), 0);
  assert.equal(output.textContent, '0%');
  control.value = '100';
  control.listeners.input();
  assert.equal(ui.getConfig('nonDolbyGainPercent'), 100);
  assert.equal(output.textContent, '100%');
  assert.deepEqual(ui.gainCalls.map(call => call[1]), [70, 69, 70, 0, 100]);
});

test('Button mapping tab uses Tastenbelegung rows, expandable color panels, live native sync, and restore defaults', () => {
  const ui = renderUiForLocale(['en'], 'auto', true);
  assert.deepEqual(ui.blueCalls, [['Ytaf.ColorBindings', (1 << 12) | (2 << 14)]]);
  const remote = ui.getElement('__ytaf_page_remote');
  const playback = ui.getElement('__ytaf_page_playback');
  assert.equal(ui.getElement('__ytaf_category_remote').children[1].textContent, 'Button mapping');
  const green = ui.getElement('__button_map_green');
  const redToggle = ui.getElement('__button_map_red_toggle');
  const blueToggle = ui.getElement('__button_map_blue_toggle');
  const blueShort = ui.getElement('__button_map_blue_short');
  const redShort = ui.getElement('__button_map_red_short');
  const digit0 = ui.getElement('__button_map_digit_0');
  const digit3 = ui.getElement('__button_map_digit_3');
  const reset = ui.getElement('__button_map_reset');
  assert.ok(remote.contains(green) && remote.contains(redToggle) && remote.contains(blueToggle));
  assert.ok(remote.contains(digit0) && remote.contains(digit3) && remote.contains(reset));
  assert.ok(!playback.contains(blueToggle));
  assert.equal(green.getAttribute('aria-readonly'), 'true');
  assert.equal(ui.getElement('__button_map_blue_panel').style.display, 'none');
  assert.equal(blueShort.tabIndex, -1);

  ui.key('Green', 404);
  ui.click('__ytaf_category_remote');
  ui.key('ArrowRight', 39);
  assert.equal(ui.active(), green);
  // RED toggle -> expand -> change short press -> resyncs Ytaf.ColorBindings immediately.
  ui.key('ArrowDown', 40);
  assert.equal(ui.active(), redToggle);
  ui.key('Enter', 13);
  assert.equal(ui.getElement('__button_map_red_panel').style.display, 'block');
  assert.ok(redShort.tabIndex > 0);
  ui.key('ArrowDown', 40);
  assert.equal(ui.active(), redShort);
  ui.key('Enter', 13);
  assert.equal(ui.getConfig('buttonMappings').red.short, 'visualizer');
  assert.equal(ui.blueCalls.at(-1)[0], 'Ytaf.ColorBindings');
  assert.equal(ui.blueCalls.at(-1)[1] & 0x3, 1);

  // Escape collapses the expanded color panel back to its toggle.
  ui.key('Escape', 27);
  assert.equal(ui.getElement('__button_map_red_panel').style.display, 'none');
  assert.equal(ui.active(), redToggle);

  // Expand BLUE via pointer, verify defaults, then restore defaults.
  ui.click('__button_map_blue_toggle');
  assert.equal(ui.getElement('__button_map_blue_panel').style.display, 'block');
  assert.equal(blueShort.textContent, 'Visualizer');
  assert.equal(ui.getElement('__button_map_blue_double').textContent, 'Screen Off');
  ui.click('__button_map_reset');
  assert.equal(ui.getConfig('buttonMappings').red.short, 'unassigned');
  assert.equal(ui.getConfig('buttonMappings').blue.short, 'visualizer');
  assert.equal(ui.getConfig('buttonMappings').blue.double, 'screen_off');
  assert.equal(ui.blueCalls.at(-1)[1], (1 << 12) | (2 << 14));
});


test('Russian is selected for ru-RU and renders localized settings', () => {
  const lang = loadLanguageHelpers(['ru-RU', 'en-US']);
  assert.equal(lang.getLanguage(), 'ru');
  assert.equal(lang.text('sponsorBlock', 'skipping'), 'Пропуск');
  const ui = renderUiForLocale(['ru-RU', 'en-US']);
  assert.equal(ui.qualityLabel, 'Предпочитаемое качество');
});

test('information page shows native TV diagnostics with the Cobalt 25 generic client identity', () => {
  const ui = renderUiForLocale(['de'], 'auto', true, JSON.stringify({
    brand: 'LG', model: 'OLED55C24LA', webos: '8.3.0', firmware: '13.30.85', chipset: 'O22_DVB'
  }));
  const rows = ui.getElement('__ytaf_page_information').children.filter(row => row.classList.contains('ytaf-info-row'));
  const values = rows.map(row => row.children[1].textContent);
  for (const value of ['OLED55C24LA', '8.3.0', '13.30.85', 'O22_DVB', '25.lts.60-gold', '14']) {
    assert.ok(values.includes(value), value);
  }
  for (const placeholder of ['ModelName', 'FirmwareVersion', 'ChipsetModelNumber']) assert.ok(!values.includes(placeholder));
});

test('Appearance skips collapsed on-screen clock sub-options when off and persists choices', () => {
  const ui = renderUiForLocale(['en']);
  const down = () => ui.key('ArrowDown', 40);
  const enter = () => ui.key('Enter', 13);
  const appearance = ui.getElement('__ytaf_page_appearance');
  const modeControl = ui.getElement('__on_screen_clock_mode');
  const positionControl = ui.getElement('__on_screen_clock_position');
  const formatControl = ui.getElement('__on_screen_clock_format');
  const styleControl = ui.getElement('__on_screen_clock_style');

  assert.ok(appearance.contains(modeControl));
  assert.ok(appearance.contains(positionControl));
  assert.ok(appearance.contains(formatControl));
  assert.ok(appearance.contains(styleControl));
  assert.equal(positionControl.parentElement.parentElement.style.display, 'none');
  assert.equal(positionControl.parentElement.parentElement.getAttribute('aria-hidden'), 'true');
  assert.equal(positionControl.tabIndex, -1);
  assert.equal(formatControl.tabIndex, -1);
  assert.equal(styleControl.tabIndex, -1);

  ui.key('Green', 404);
  ui.click('__ytaf_category_appearance');
  ui.key('ArrowRight', 39);
  for (let i = 0; i < 7; i += 1) down();
  assert.equal(ui.active(), modeControl);
  assert.equal(modeControl.textContent, 'Off');

  // Cannot move past mode when sub-options are collapsed.
  down();
  assert.equal(ui.active(), modeControl);

  // Cycle off -> always: sub-options expand and become focusable.
  enter();
  assert.equal(ui.getConfig('onScreenClockMode'), 'always');
  assert.equal(modeControl.textContent, 'Always');
  assert.equal(positionControl.parentElement.parentElement.style.display, 'block');
  assert.equal(positionControl.parentElement.parentElement.getAttribute('aria-hidden'), 'false');
  assert.ok(positionControl.tabIndex > 0);
  assert.ok(formatControl.tabIndex > 0);
  assert.ok(styleControl.tabIndex > 0);

  down();
  assert.equal(ui.active(), positionControl);
  enter();
  assert.equal(ui.getConfig('onScreenClockPosition'), 'top-left');
  assert.equal(positionControl.textContent, 'Top left');

  down();
  assert.equal(ui.active(), formatControl);
  enter();
  assert.equal(ui.getConfig('onScreenClockFormat'), '12h');
  assert.equal(formatControl.textContent, '12-hour');

  down();
  assert.equal(ui.active(), styleControl);
  assert.equal(styleControl.textContent, 'Framed');
  enter();
  assert.equal(ui.getConfig('onScreenClockStyle'), 'plain');
  assert.equal(styleControl.textContent, 'Plain (frameless)');

  // Cycle mode always -> menus -> watch -> off and verify collapse + preserved sub-options.
  ui.key('ArrowUp', 38);
  ui.key('ArrowUp', 38);
  ui.key('ArrowUp', 38);
  assert.equal(ui.active(), modeControl);
  enter();
  assert.equal(ui.getConfig('onScreenClockMode'), 'menus');
  enter();
  assert.equal(ui.getConfig('onScreenClockMode'), 'watch');
  enter();
  assert.equal(ui.getConfig('onScreenClockMode'), 'off');
  assert.equal(positionControl.parentElement.parentElement.style.display, 'none');
  assert.equal(positionControl.tabIndex, -1);
  assert.equal(formatControl.tabIndex, -1);
  assert.equal(styleControl.tabIndex, -1);
  assert.equal(ui.getConfig('onScreenClockPosition'), 'top-left');
  assert.equal(ui.getConfig('onScreenClockFormat'), '12h');
  assert.equal(ui.getConfig('onScreenClockStyle'), 'plain');

  const en = loadLocale('en');
  for (const code of LOCALES) {
    const locale = loadLocale(code);
    for (const key of ['onScreenClockStyle', 'onScreenClockStyleFramed', 'onScreenClockStylePlain']) {
      assert.equal(typeof locale.ui[key], 'string', `${code}.ui.${key}`);
      assert.ok(locale.ui[key].trim().length > 0, `${code}.ui.${key}`);
      if (code !== 'en') {
        assert.notEqual(locale.ui[key], en.ui[key], `${code}.ui.${key} untranslated`);
      }
    }
  }
});

test('Playback mounts localized visualizer auto-start selector and cycles across Off/15/30/45/60', () => {
  const ui = renderUiForLocale(['en'], 'auto', true);
  const playback = ui.getElement('__ytaf_page_playback');
  const control = ui.getElement('__visualizer_auto_start');
  assert.ok(control, 'expected #__visualizer_auto_start control');
  assert.ok(playback.contains(control));
  assert.equal(control.parentElement.children[0].textContent, 'Auto-enable audio visualizer');
  assert.equal(control.textContent, 'Off');

  // Navigate via D-pad to the selector on the Playback page.
  ui.key('Green', 404);
  ui.key('ArrowDown', 40);
  ui.key('ArrowRight', 39);
  for (let i = 0; i < 5; i += 1) {
    ui.key('ArrowDown', 40);
  }
  assert.equal(ui.active(), control);

  const expected = [
    [15, '15 min'],
    [30, '30 min'],
    [45, '45 min'],
    [60, '60 min'],
    [0, 'Off']
  ];
  for (const [minutes, label] of expected) {
    ui.key('Enter', 13);
    assert.equal(ui.getConfig('visualizerAutoStartMinutes'), minutes);
    assert.equal(control.textContent, label);
  }

  // Pointer click also cycles the selector (after OK synthetic-click guard expires).
  control.parentElement.dataset.ytafIgnoreClickUntil = '0';
  ui.click('__visualizer_auto_start');
  assert.equal(ui.getConfig('visualizerAutoStartMinutes'), 15);
  assert.equal(control.textContent, '15 min');

  // German localization renders properly.
  const de = renderUiForLocale(['de'], 'auto', false);
  const deControl = de.getElement('__visualizer_auto_start');
  assert.equal(deControl.parentElement.children[0].textContent, 'Audio-Visualisierung automatisch starten');
  assert.equal(deControl.textContent, 'Aus');
  de.click('__visualizer_auto_start');
  assert.equal(de.getConfig('visualizerAutoStartMinutes'), 15);
  assert.equal(deControl.textContent, '15 Min.');
});

test('channel exceptions show a real list above category modes and support direct removal', () => {
  const first = {id:'UC'+'a'.repeat(22),name:'Example One'};
  const second = {id:'UC'+'b'.repeat(22),name:'Example Two'};
  const current = {id:'UC'+'c'.repeat(22),name:'Current',videoId:'abcdefghijk'};
  const ui = renderUiForLocale(['de'], 'auto', false, undefined, {saved:[first,second],channel:current});
  const page = ui.getElement('__ytaf_page_sponsorblock');
  const menu = ui.getElement('__sb_channel_menu');
  const panel = ui.getElement('__sb_channel_panel');
  const toggle = ui.getElement('__sb_channel_toggle');
  const categories = ui.getElement('__sponsorblock_sponsor').parentElement.parentElement;
  const firstControl = ui.getElement('__sb_exception_'+first.id);
  const secondControl = ui.getElement('__sb_exception_'+second.id);
  assert.ok(page.children.indexOf(menu.parentElement) < page.children.indexOf(categories));
  assert.equal(panel.style.display,'none');
  assert.equal(toggle.textContent,'Aktuellen Kanal als Ausnahme hinzufügen');
  assert.equal(firstControl.tabIndex,-1);
  ui.key('Green',404);
  ui.click('__ytaf_category_sponsorblock');
  ui.click('__sb_channel_menu');
  assert.equal(menu.getAttribute('aria-expanded'),'true');
  assert.equal(panel.style.display,'block');
  assert.equal(firstControl.parentElement.children[0].textContent,'Example One');
  assert.equal(secondControl.parentElement.children[0].textContent,'Example Two');
  assert.equal(firstControl.tabIndex,1402);
  ui.key('ArrowDown',40);
  assert.equal(ui.active(),firstControl);
  ui.key('Enter',13);
  assert.deepEqual(Array.from(ui.getConfig('sponsorBlockExcludedChannels'), channel=>channel.id),[second.id]);
  assert.equal(ui.active(),secondControl);
  ui.key('Escape',27);
  assert.equal(panel.style.display,'none');
  assert.equal(secondControl.tabIndex,-1);
  assert.equal(ui.active(),menu);
  ui.click('__sb_channel_toggle');
  assert.equal(toggle.textContent,'Ausnahme für aktuellen Kanal aufheben');
  assert.equal(ui.getConfig('sponsorBlockExcludedChannels').length,2);
  ui.click('__sb_channel_menu');
  assert.ok(panel.contains(ui.getElement('__sb_exception_'+current.id)));
  ui.click('__sb_exception_'+second.id);
  assert.equal(ui.getConfig('sponsorBlockExcludedChannels').length,1);
  ui.click('__sb_channel_toggle');
  assert.equal(toggle.textContent,'Aktuellen Kanal als Ausnahme hinzufügen');
  assert.equal(ui.getConfig('sponsorBlockExcludedChannels').length,0);
  assert.equal(menu.textContent,'Kanalausnahmen (0) ▾');
});

test('green menu groups all settings in the intended DOM and D-pad order', () => {
  for (const native of [true, false]) {
    const ui = renderUiForLocale(['de'], 'auto', native);
    const focusIds = page => ui.getElement('__ytaf_page_' + page)
      .querySelectorAll('[tabindex]').filter(row => row.tabIndex > 0).map(row => row.id);
    assert.deepEqual(focusIds('general'), [
      '__adblock', '__startup_page', '__auto_login', '__mute_startup_sound'
    ]);
    assert.deepEqual(focusIds('playback'), [
      '__quality_preference', '__disable_av1', ...(native ? ['__non_dolby_gain'] : []),
      '__auto_subtitles', '__subtitle_translate_toggle', '__visualizer_auto_start'
    ]);
    assert.deepEqual(focusIds('appearance'), [
      '__oled_black_theme', '__hide_youtube_logo', '__shorts', '__hide_endscreen_cards',
      '__return_youtube_dislike', '__dearrow', '__original_video_titles', '__on_screen_clock_mode'
    ]);
    const remote = ui.getElement('__ytaf_page_remote');
    assert.equal(ui.getElement('__ytaf_category_remote').children[1].textContent, 'Tastenbelegung');
    assert.deepEqual(focusIds('remote'), [
      '__button_map_green',
      '__button_map_red_toggle',
      '__button_map_yellow_toggle',
      '__button_map_blue_toggle',
      '__button_map_digit_0',
      '__button_map_digit_1',
      '__button_map_digit_2',
      '__button_map_digit_3',
      '__button_map_digit_4',
      '__button_map_digit_5',
      '__button_map_digit_6',
      '__button_map_digit_7',
      '__button_map_digit_8',
      '__button_map_digit_9',
      '__button_map_reset'
    ]);
    assert.equal(ui.getElement('__button_map_green').getAttribute('aria-readonly'), 'true');
    assert.equal(ui.getElement('__button_map_blue_short').textContent, 'Visualisierung');
    assert.equal(ui.getElement('__button_map_blue_double').textContent, 'Bildschirm aus');
    assert.ok(remote.contains(ui.getElement('__button_map_reset')));
    assert.equal(focusIds('information').length, 9);
  }
});

test('AiSList exceptions use independent storage and controls', () => {
  const current = {id:'UC'+'c'.repeat(22),name:'Current',videoId:'abcdefghijk'};
  const ui = renderUiForLocale(['de'], 'auto', false, undefined, {saved:[],channel:current});
  ui.key('Green',404);
  ui.click('__ytaf_category_aislist');
  assert.equal(ui.getElement('__ai_channel_toggle').textContent, 'Aktuellen Kanal als Ausnahme hinzufügen');
  ui.click('__ai_channel_toggle');
  assert.equal(ui.getConfig('aiSListExcludedChannels')[0].id,current.id);
  assert.equal(ui.getConfig('sponsorBlockExcludedChannels').length,0);
  ui.click('__ai_channel_menu');
  ui.click('__ai_exception_'+current.id);
  assert.equal(ui.getConfig('aiSListExcludedChannels').length,0);
});
