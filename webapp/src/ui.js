/*global navigate, __YTAF_APP_VERSION__*/

// import './spatial-navigation-polyfill.js';
import './navigation-checkbox.js';

import './ui.css';

import { configRead, configWrite } from './config.js';
import { checkboxTools } from './checkboxTools.js';
import { choiceTools } from './choiceTools.js';
import {
  BUTTON_MAPPINGS_KEY,
  COLOR_KEYS,
  COLOR_GESTURES,
  DIGIT_KEYS,
  DIGIT_ACTION_IDS,
  createDefaultButtonMappings,
  migrateButtonMappings,
  applyColorBindings,
  parseNativeColorGestureEvent,
  parseRawColorKeyEvent,
  parseDigitKeyEvent,
  isDigitShortcutSuppressed,
  getSelectableColorActions,
  triggerSoftRefreshPage
} from './button-mapping.mjs';
import { getLanguage, text as languageText } from './languages/index.js';
import { ACTIONS, ACTIONS_KEY, EXCLUSIONS_KEY, categoryAction, currentChannel, normalizeExceptions, enrichExceptions, displayChannelName } from './sponsorblock-policy.mjs';
import { resolveChannelName } from './sponsorblock-channel-name.mjs';
import { sponsorBlockCategories, sponsorBlockCategoryConfig, sponsorBlockCategoryColors } from './sponsorblock-categories.js';
import { toggleSubtitles } from './subtitle-shortcut.js';
import { createSettingsHeader } from './ui-header.mjs';
import { readTvInformation } from './tv-information.mjs';
import { applyNonDolbyGain, normalizeNonDolbyGain, NON_DOLBY_GAIN_KEY, stepNonDolbyGain } from './non-dolby-gain.mjs';
import {
  ON_SCREEN_CLOCK_LAST_ACTIVE_MODE_KEY,
  normalizeOnScreenClockMode,
  normalizeOnScreenClockActiveMode,
  normalizeOnScreenClockPosition,
  normalizeOnScreenClockFormat,
  normalizeOnScreenClockStyle
} from './on-screen-clock-controller.mjs';
import {
  VISUALIZER_AUTO_START_KEY,
  normalizeVisualizerAutoStartMinutes
} from './visualizer-auto-start-controller.mjs';
import {
  SUBTITLE_TRANSLATE_CONFIG_KEY,
  SUBTITLE_TRANSLATE_LANGUAGES,
  normalizeSubtitleTranslateLang,
  resolveSubtitleTranslateTarget,
  getSubtitleTranslateLabel,
  getSubtitleTranslateNativeName
} from './subtitle-translate.mjs';

let lastTabIndex = 0;

function text(key) {
  if (key.startsWith('aislist.')) return languageText('aislist', key.slice(8));
  return languageText('ui', key);
}

export function userScriptStartUI() {
  if (window.__ytafUiInitialized && document.querySelector('.ytaf-ui-container')) {
    return;
  }
  window.__ytafUiInitialized = true;
  console.info('[ytaf] userScriptStartUI() called');

  const PLAYBACK_RATES = [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
  let lastGreenKeyAt = 0;
  let activePage = 'general';
  const pages = {};
  const categoryControls = {};
  const lastPageFocus = {};
  let menuScrollFrame = null;
  let menuOffset = 0;
  let menuContent = null;
  let menuViewport = null;
  let heldDirection = null;
  let heldDirectionAt = 0;
  let directionMoveFrame = null;
  let heldActivationControl = null;
  let heldBack = false;
  let sponsorActivationHeld = false;
  let sponsorActivationAt = 0;
  let handledDigitKey = null;
  let handledRawColorKey = null;

  function consumeShortcutEvent(evt) {
    evt.preventDefault();
    evt.stopPropagation();
    if (typeof evt.stopImmediatePropagation === 'function') {
      evt.stopImmediatePropagation();
    }
  }

  function getDirectionFromEvent(evt) {
    const key = (evt.key || '').toLowerCase();
    const code = (evt.code || '').toLowerCase();
    const keyCode = evt.keyCode ?? evt.which ?? evt.charCode;

    if (code === 'arrowup' || key === 'arrowup' || key === 'up' || keyCode === 38) {
      return 'up';
    }
    if (code === 'arrowdown' || key === 'arrowdown' || key === 'down' || keyCode === 40) {
      return 'down';
    }
    if (code === 'arrowleft' || key === 'arrowleft' || key === 'left' || keyCode === 37) {
      return 'left';
    }
    if (code === 'arrowright' || key === 'arrowright' || key === 'right' || keyCode === 39) {
      return 'right';
    }

    return null;
  }

  function getRemoteKeyCode(evt) {
    return evt.keyCode || evt.which || evt.charCode || 0;
  }

  function isGreenKey(evt) {
    const keyCode = getRemoteKeyCode(evt);
    return keyCode === 404 || keyCode === 172;
  }

  // Do not steal numeric input from Cobalt dialogs (e.g. parental PIN).
  function isNumericInputContext(evt) {
    const isEditable = (element) => Boolean(element && element.closest &&
      element.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"]), [role="textbox"], [role="spinbutton"]'));
    if (isEditable(evt.target) || isEditable(document.activeElement)) return true;

    // Cobalt can keep the video alive behind a modal. Only consider visible
    // dialogs; hidden templates must not disable playback shortcuts.
    return Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]'))
      .some((dialog) => {
        const style = window.getComputedStyle(dialog);
        return style.display !== 'none' && style.visibility !== 'hidden' &&
          dialog.getClientRects().length > 0 && dialog.getAttribute('aria-hidden') !== 'true';
      });
  }

  function adjustPlaybackRate(direction) {
    const video = document.querySelector('video');
    if (!video) return false;

    const currentRate = Number(video.playbackRate) || 1;
    const currentIndex = PLAYBACK_RATES.findIndex(
      (rate) => Math.abs(rate - currentRate) < 0.01
    );
    const nearestIndex = PLAYBACK_RATES.reduce(
      (nearest, rate, index) =>
        Math.abs(rate - currentRate) < Math.abs(PLAYBACK_RATES[nearest] - currentRate)
          ? index
          : nearest,
      0
    );
    const nextIndex = Math.max(
      0,
      Math.min(
        PLAYBACK_RATES.length - 1,
        (currentIndex === -1 ? nearestIndex : currentIndex) + direction
      )
    );
    const nextRate = PLAYBACK_RATES[nextIndex];

    if (nextRate === currentRate) return true;

    video.playbackRate = nextRate;
    showNotification(
      text('playbackSpeed').replace('{rate}', String(nextRate)),
      1800,
      'green'
    );
    return true;
  }

  // Native focus can scroll even an overflow:hidden ancestor on Cobalt.
  // Keep the entire overlay horizontally anchored in both focus zones.
  function resetHorizontalScroll() {
    uiContainer.scrollLeft = 0;
    layout.scrollLeft = 0;
    sidebar.scrollLeft = 0;
    menuViewport.scrollLeft = 0;
  }

  function scrollMenuItemIntoView(item) {
    resetHorizontalScroll();
    if (!item || !menuContent || !menuViewport || !menuContent.contains(item)) return;

    // Cobalt resets an overflow container's scrollTop after programmatic focus.
    // Keep the viewport fixed and move its inner panel instead.
    uiContainer.scrollTop = 0;
    menuViewport.scrollTop = 0;

    const visibleMargin = 8;
    const row = item.dataset.ytafControl !== 'info' && item.parentElement && menuContent.contains(item.parentElement)
      ? item.parentElement
      : item;
    const viewportRect = menuViewport.getBoundingClientRect();
    const itemRect = row.getBoundingClientRect();
    const visibleTop = viewportRect.top + visibleMargin;
    const visibleBottom = viewportRect.bottom - visibleMargin;

    if (itemRect.top < visibleTop) {
      menuOffset += itemRect.top - visibleTop;
    } else if (itemRect.bottom > visibleBottom) {
      menuOffset += itemRect.bottom - visibleBottom;
    }

    const viewportHeight = Math.max(0, visibleBottom - visibleTop);
    const maximumOffset = Math.max(0, menuContent.scrollHeight - viewportHeight);
    menuOffset = Math.max(0, Math.min(maximumOffset, menuOffset));
    menuContent.style.top = `${-menuOffset}px`;
  }

  function queueMenuItemScroll(item) {
    if (menuScrollFrame !== null) {
      window.cancelAnimationFrame(menuScrollFrame);
    }
    menuScrollFrame = window.requestAnimationFrame(() => {
      menuScrollFrame = null;
      scrollMenuItemIntoView(item);
    });
  }

  function pageItems() {
    return Array.from(menuContent.querySelectorAll('[tabindex]')).filter((item) => item.tabIndex > 0);
  }

  function focusItem(item) {
    if (!item) return false;
    try {
      item.focus({ preventScroll: true });
    } catch (err) {
      item.focus();
    }
    resetHorizontalScroll();
    lastTabIndex = item.tabIndex;
    if (menuContent.contains(item)) {
      lastPageFocus[activePage] = item.id;
    }
    // Also reset any deferred native scrolling when focus returns left.
    queueMenuItemScroll(item);
    return true;
  }

  function selectPage(name) {
    if (!pages[name]) return;
    if (menuScrollFrame !== null) {
      window.cancelAnimationFrame(menuScrollFrame);
      menuScrollFrame = null;
    }
    if (name !== 'playback' && subtitleTranslateOpen) {
      setSubtitleTranslateOpen(false, false);
    }
    activePage = name;
    Object.keys(pages).forEach((key) => {
      const selected = key === name;
      pages[key].style.display = selected ? 'block' : 'none';
      pages[key].setAttribute('aria-hidden', selected ? 'false' : 'true');
      categoryControls[key].setAttribute('aria-selected', selected ? 'true' : 'false');
    });
    menuContent = pages[name];
    menuOffset = 0;
    menuContent.style.top = '0';
    if (isContainerOpen()) channelPanels[name]?.refresh();
  }

  function focusCategory(name = activePage) {
    return focusItem(categoryControls[name]);
  }

  function enterPage() {
    const items = pageItems();
    return focusItem(items.find((item) => item.id === lastPageFocus[activePage]) || items[0]);
  }

  function moveFocus(dir, origin = document.activeElement) {
    const keys = Object.keys(pages);
    const category = origin && origin.dataset && origin.dataset.ytafPage;
    if (category && categoryControls[category] === origin) {
      if (dir === 'right') {
        if (category !== activePage) selectPage(category);
        enterPage();
      } else if (dir === 'up' || dir === 'down') {
        const index = keys.indexOf(category);
        const next = keys[Math.max(0, Math.min(keys.length - 1, index + (dir === 'down' ? 1 : -1)))];
        if (next !== activePage) selectPage(next);
        focusCategory(next);
      } else {
        focusCategory(category);
      }
      return;
    }
    if (dir === 'left') {
      if (
        activePage === 'playback' &&
        subtitleTranslateOpen &&
        (subtitleTranslatePanel.contains(origin) || origin === subtitleTranslateToggle)
      ) {
        setSubtitleTranslateOpen(false);
        return;
      }
      if (channelPanels[activePage]?.closeFrom(origin)) {
        return;
      }
      if (activePage === 'remote') {
        const openColor = findOpenColorPanelContaining(origin);
        if (openColor) {
          setColorPanelOpen(openColor, false);
          return;
        }
      }
      focusCategory();
      return;
    }
    const items = pageItems();
    const index = items.indexOf(origin);
    if (dir === 'right') {
      focusItem(items[index] || items[0]);
      return;
    }
    focusItem(items[Math.max(0, Math.min(items.length - 1, index + (dir === 'down' ? 1 : -1)))]);
  }

  function queueDirectionMove(direction) {
    if (directionMoveFrame !== null) return;
    const origin = document.activeElement;
    directionMoveFrame = window.requestAnimationFrame(() => {
      directionMoveFrame = null;
      if (isContainerOpen()) moveFocus(direction, origin);
    });
  }

  const uiContainer = document.createElement('div');
  uiContainer.classList.add('ytaf-ui-container');
  uiContainer.style.display = 'none';
  uiContainer.style.visibility = 'hidden';
  uiContainer.setAttribute('tabindex', 0);
  uiContainer.setAttribute('role', 'dialog');
  uiContainer.setAttribute('aria-modal', 'true');
  uiContainer.setAttribute('aria-label', text('title'));
  uiContainer.addEventListener(
    'focus',
    (event) => {
      console.info('uiContainer focused!');
      const focusedElement = event.target;
      if (
        focusedElement &&
        focusedElement !== uiContainer &&
        focusedElement.tabIndex !== null &&
        focusedElement.tabIndex > 0
      ) {
        lastTabIndex = focusedElement.tabIndex;
        if (menuContent && menuContent.contains(focusedElement)) {
          lastPageFocus[activePage] = focusedElement.id;
        }
        queueMenuItemScroll(focusedElement);
      }
    },
    true
  );
  uiContainer.addEventListener(
    'blur',
    () => console.info('uiContainer blured!'),
    true
  );

  // Key handling is done globally in the document handler to ensure a single
  // interception point and avoid duplicate handling across capture/bubble phases.

  const callbackConfig = (configName) => {
    return (newState) => {
      configWrite(configName, newState);
    };
  };

  const appVersion =
    typeof __YTAF_APP_VERSION__ !== 'undefined' && __YTAF_APP_VERSION__
      ? String(__YTAF_APP_VERSION__)
      : '';
  const divTitle = createSettingsHeader({
    doc: document,
    titleText: text('title'),
    version: appVersion
  });
  uiContainer.appendChild(divTitle);

  const layout = document.createElement('div');
  layout.classList.add('ytaf-settings-layout');
  const sidebar = document.createElement('div');
  sidebar.classList.add('ytaf-settings-sidebar');
  sidebar.setAttribute('role', 'tablist');
  sidebar.setAttribute('aria-orientation', 'vertical');
  menuViewport = document.createElement('div');
  menuViewport.classList.add('ytaf-ui-viewport');
  menuViewport.addEventListener('wheel', (evt) => {
    if (!isContainerOpen()) return;
    evt.preventDefault();
    evt.stopPropagation();
    const delta = Number(evt.deltaY) || 0;
    const pixels = evt.deltaMode === 1 ? delta * 24 : evt.deltaMode === 2 ? delta * menuViewport.clientHeight : delta;
    const maximumOffset = Math.max(0, menuContent.scrollHeight - menuViewport.clientHeight + 16);
    menuOffset = Math.max(0, Math.min(maximumOffset, menuOffset + pixels));
    menuContent.style.top = `${-menuOffset}px`;
  }, { passive: false });
  const categories = [
    ['general', 'menuGeneral', 'menuGeneralDescription', '⚙'],
    ['playback', 'menuPlayback', 'menuPlaybackDescription', '▶'],
    ['appearance', 'menuAppearance', 'menuAppearanceDescription', '◐'],
    ['sponsorblock', 'menuSponsorBlock', 'menuSponsorBlockDescription', '◈'],
    ['aislist', 'aislist.title', 'aislist.description', '◇'],
    ['remote', 'menuRemote', 'menuRemoteDescription', '⌘'],
    ['information', 'menuInformation', 'menuInformationDescription', 'ⓘ']
  ];
  categories.forEach(([key, titleKey, descriptionKey, symbol], index) => {
    const wrapper = document.createElement('div');
    wrapper.classList.add('ytaf-category-wrapper');
    const control = document.createElement('div');
    control.classList.add('ytaf-category');
    control.setAttribute('id', '__ytaf_category_' + key);
    control.setAttribute('tabindex', 1000 + index);
    control.setAttribute('role', 'tab');
    control.setAttribute('aria-controls', '__ytaf_page_' + key);
    control.dataset.ytafPage = key;
    control.dataset.ytafControl = 'category';
    const icon = document.createElement('span');
    icon.classList.add('ytaf-category-icon');
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = symbol;
    const label = document.createElement('span');
    label.textContent = text(titleKey);
    control.appendChild(icon);
    control.appendChild(label);
    wrapper.appendChild(control);
    sidebar.appendChild(wrapper);
    categoryControls[key] = control;
    wrapper.addEventListener('click', (evt) => {
      if (Number(wrapper.dataset.ytafIgnoreClickUntil || 0) > Date.now()) {
        evt.preventDefault();
        evt.stopPropagation();
        return;
      }
      if (activePage !== key) selectPage(key);
      focusCategory(key);
    });
    const page = document.createElement('div');
    page.classList.add('ytaf-ui-content');
    page.setAttribute('id', '__ytaf_page_' + key);
    page.setAttribute('role', 'tabpanel');
    page.setAttribute('aria-labelledby', control.id);
    const heading = document.createElement('h2');
    heading.textContent = text(titleKey);
    const description = document.createElement('p');
    description.classList.add('ytaf-page-description');
    description.textContent = text(descriptionKey);
    page.appendChild(heading);
    page.appendChild(description);
    pages[key] = page;
    menuViewport.appendChild(page);
  });

  // The layout is the single source of truth for category and D-pad row order.
  // Optional native controls and their legacy alternatives share the same slot.
  const menuLayout = {
    general: ['adblock', 'startupPage', 'autoLogin', 'muteStartupSound'],
    playback: [
      'quality',
      'disableAv1',
      'nonDolbyGain',
      'autoSubtitles',
      'subtitleTranslate',
      'subtitleTranslatePanel',
      'visualizerAutoStart'
    ],
    appearance: ['oledTheme', 'hideLogo', 'shorts', 'hideEndscreenCards', 'dislikes',
      'dearrow', 'dearrowOptions', 'originalVideoTitles', 'clock', 'clockOptions'],
    aislist: ['aiEnabled', 'aiWarn', 'aiStatus', 'aiTitle', 'aiToggle', 'aiMenu', 'aiExceptions'],
    sponsorblock: ['sponsorBlock', 'channelTitle', 'channelToggle', 'channelMenu',
      'channelExceptions', 'sponsorBlockCategories'],
    remote: [
      'buttonMapGreen',
      'buttonMapRed',
      'buttonMapRedPanel',
      'buttonMapYellow',
      'buttonMapYellowPanel',
      'buttonMapBlue',
      'buttonMapBluePanel',
      'buttonMapDigit0',
      'buttonMapDigit1',
      'buttonMapDigit2',
      'buttonMapDigit3',
      'buttonMapDigit4',
      'buttonMapDigit5',
      'buttonMapDigit6',
      'buttonMapDigit7',
      'buttonMapDigit8',
      'buttonMapDigit9',
      'buttonMapReset'
    ],
    information: ['version', 'platform', 'tvModel', 'webos', 'firmware', 'chipset',
      'cobalt', 'starboard', 'screenSize']
  };
  const settings = {};
  function registerSetting(key, row) {
    settings[key] = row;
  }

  // Create controls once; preserve their IDs, configuration callbacks and focus indices.
  let infoIndex = 2000;
  function addInfo(key, label, value) {
    const row = document.createElement('div');
    row.classList.add('ytaf-info-row');
    const labelElement = document.createElement('span');
    labelElement.textContent = label;
    const valueElement = document.createElement('span');
    valueElement.classList.add('ytaf-info-value');
    valueElement.textContent = value;
    row.appendChild(labelElement);
    row.appendChild(valueElement);
    row.setAttribute('id', '__ytaf_info_' + infoIndex);
    row.setAttribute('tabindex', infoIndex++);
    row.dataset.ytafControl = 'info';
    registerSetting(key, row);
  }


  registerSetting('adblock',
    checkboxTools.add(
      '__adblock',
      text('adblock'),
      configRead('enableAdBlock'),
      callbackConfig('enableAdBlock')
    )
  );
  registerSetting('startupPage',
    choiceTools.add(
      '__startup_page',
      text('startupPage'),
      configRead('startupPage'),
      [
        { value: 'home', label: text('startupPageHome') },
        { value: 'subscriptions', label: text('startupPageSubscriptions') },
        { value: 'shorts', label: text('startupPageShorts') },
        { value: 'library', label: text('startupPageLibrary') }
      ],
      callbackConfig('startupPage')
    )
  );
  registerSetting('muteStartupSound',
    checkboxTools.add(
      '__mute_startup_sound',
      text('muteStartupSound'),
      configRead('muteStartupSound'),
      callbackConfig('muteStartupSound')
    )
  );
  registerSetting('quality',
    choiceTools.add(
      '__quality_preference',
      text('qualityPreference'),
      configRead('qualityPreference'),
      [
        { value: 'auto', label: text('qualityAuto') },
        { value: 'max', label: text('qualityMax') },
        { value: '2160', label: '2160p' },
        { value: '1440', label: '1440p' },
        { value: '1080', label: '1080p' }
      ],
      callbackConfig('qualityPreference')
    )
  );
  let nonDolbyGain = normalizeNonDolbyGain(configRead(NON_DOLBY_GAIN_KEY));
  let gainEditing = false;
  let setGainEditing = () => {};
  let adjustGain = () => {};
  if (applyNonDolbyGain(window, nonDolbyGain)) {
    const row = document.createElement('div');
    row.className = 'ytaf-range-wrapper';
    const label = document.createElement('label');
    label.className = 'desc';
    label.htmlFor = '__non_dolby_gain';
    label.textContent = text('nonDolbyGain');
    const range = document.createElement('input');
    range.type = 'range';
    range.id = '__non_dolby_gain';
    range.min = '0';
    range.max = '100';
    range.step = '1';
    range.tabIndex = 190;
    range.className = 'ytaf-volume-range';
    range.dataset.ytafControl = 'range';
    const output = document.createElement('output');
    output.className = 'ytaf-range-value';
    output.setAttribute('for', range.id);
    const renderGain = () => {
      range.value = String(nonDolbyGain);
      range.style.backgroundImage = 'linear-gradient(to right, #31c56c 0%, #75ed9d ' +
        nonDolbyGain + '%, #46514c ' + nonDolbyGain + '%, #46514c 100%)';
      output.textContent = nonDolbyGain + '%';
      range.setAttribute('aria-valuetext', output.textContent);
    };
    const updateGain = value => {
      const next = normalizeNonDolbyGain(value);
      if (next !== nonDolbyGain && applyNonDolbyGain(window, next)) {
        nonDolbyGain = next;
        configWrite(NON_DOLBY_GAIN_KEY, next);
      }
      // Restore the last accepted value if the native runtime rejects it.
      renderGain();
    };
    setGainEditing = active => {
      gainEditing = active;
      row.classList.toggle('ytaf-range-editing', active);
      heldDirection = null;
    };
    adjustGain = direction => updateGain(stepNonDolbyGain(nonDolbyGain, direction));
    range.addEventListener('input', () => updateGain(Number(range.value)));
    range.addEventListener('change', () => updateGain(Number(range.value)));
    range.addEventListener('focus', () => row.classList.add('ytaf-focused'));
    range.addEventListener('blur', () => {
      row.classList.remove('ytaf-focused');
      setGainEditing(false);
    });
    // The Magic Remote pointer can drag the native input directly.
    // Suppress a delayed synthetic click from a remote OK press.
    range.addEventListener('click', event => {
      if (Number(row.dataset.ytafIgnoreClickUntil || 0) > Date.now()) {
        event.preventDefault();
        event.stopPropagation();
      }
    });
    row.appendChild(label);
    row.appendChild(range);
    row.appendChild(output);
    renderGain();
    registerSetting('nonDolbyGain', row);
  }
  const rawSubtitleMode = configRead('subtitleMode');
  const initialSubtitleMode =
    rawSubtitleMode === 'native' ||
    rawSubtitleMode === 'on' ||
    rawSubtitleMode === 'off'
      ? rawSubtitleMode
      : configRead('enableAutoSubtitles') === true
        ? 'on'
        : 'native';
  registerSetting('autoSubtitles',
    choiceTools.add(
      '__auto_subtitles',
      text('subtitleMode'),
      initialSubtitleMode,
      [
        { value: 'native', label: text('subtitleModeNative') },
        { value: 'on', label: text('subtitleModeOn') },
        { value: 'off', label: text('subtitleModeOff') }
      ],
      (mode) => {
        configWrite('enableAutoSubtitles', mode === 'on');
        configWrite('subtitleMode', mode);
      }
    )
  );
  let subtitleTranslateValue = normalizeSubtitleTranslateLang(
    configRead(SUBTITLE_TRANSLATE_CONFIG_KEY)
  );
  let subtitleTranslateOpen = false;
  const subtitleTranslateOptionControls = new Map();
  const subtitleTranslateRow = document.createElement('div');
  subtitleTranslateRow.classList.add('choice-wrapper');
  subtitleTranslateRow.classList.add('ytaf-subtitle-translate-toggle');
  const subtitleTranslateDesc = document.createElement('div');
  subtitleTranslateDesc.classList.add('desc');
  subtitleTranslateDesc.textContent = text('subtitleTranslate');
  const subtitleTranslateToggle = document.createElement('div');
  subtitleTranslateToggle.id = '__subtitle_translate_toggle';
  subtitleTranslateToggle.classList.add('choice-value');
  subtitleTranslateToggle.tabIndex = 1500;
  subtitleTranslateToggle.dataset.ytafControl = 'action';
  subtitleTranslateToggle.setAttribute('role', 'button');
  subtitleTranslateToggle.setAttribute('aria-controls', '__subtitle_translate_panel');
  subtitleTranslateRow.appendChild(subtitleTranslateDesc);
  subtitleTranslateRow.appendChild(subtitleTranslateToggle);

  const subtitleTranslatePanel = document.createElement('div');
  subtitleTranslatePanel.id = '__subtitle_translate_panel';
  subtitleTranslatePanel.classList.add('ytaf-subtitle-translate-panel');
  subtitleTranslatePanel.setAttribute('role', 'radiogroup');
  subtitleTranslatePanel.setAttribute('aria-label', text('subtitleTranslate'));

  function formatSubtitleTranslateSummary(value) {
    if (value === 'off') return text('subtitleTranslateOff');
    if (value === 'ui') {
      const resolved = resolveSubtitleTranslateTarget('ui', getLanguage);
      const resolvedName = resolved ? getSubtitleTranslateNativeName(resolved) : '';
      return resolvedName
        ? `${text('subtitleTranslateFollowUi')} (${resolvedName})`
        : text('subtitleTranslateFollowUi');
    }
    return getSubtitleTranslateLabel(value);
  }

  function refreshSubtitleTranslateOptions() {
    subtitleTranslateToggle.textContent =
      formatSubtitleTranslateSummary(subtitleTranslateValue) +
      (subtitleTranslateOpen ? ' ▾' : ' ›');
    subtitleTranslateOptionControls.forEach((control, value) => {
      const selected = value === subtitleTranslateValue;
      control.setAttribute('aria-checked', selected ? 'true' : 'false');
      control.textContent = selected ? '✓' : '';
      if (control.parentElement && control.parentElement.classList) {
        control.parentElement.classList.toggle('ytaf-option-selected', selected);
      }
    });
  }

  function setSubtitleTranslateOpen(open, restoreFocus = true) {
    subtitleTranslateOpen = Boolean(open);
    subtitleTranslatePanel.style.display = subtitleTranslateOpen ? 'block' : 'none';
    subtitleTranslatePanel.setAttribute(
      'aria-hidden',
      subtitleTranslateOpen ? 'false' : 'true'
    );
    subtitleTranslateToggle.setAttribute(
      'aria-expanded',
      subtitleTranslateOpen ? 'true' : 'false'
    );
    let optionIndex = 1501;
    subtitleTranslateOptionControls.forEach((control) => {
      control.setAttribute(
        'tabindex',
        subtitleTranslateOpen ? String(optionIndex++) : '-1'
      );
    });
    refreshSubtitleTranslateOptions();
    if (subtitleTranslateOpen && isContainerOpen()) {
      const activeOption =
        subtitleTranslateOptionControls.get(subtitleTranslateValue) ||
        subtitleTranslateOptionControls.get('off');
      if (activeOption) focusItem(activeOption);
    } else if (
      !subtitleTranslateOpen &&
      restoreFocus &&
      isContainerOpen() &&
      (subtitleTranslatePanel.contains(document.activeElement) ||
        document.activeElement === subtitleTranslateToggle)
    ) {
      focusItem(subtitleTranslateToggle);
    }
  }

  subtitleTranslateToggle.__ytafActivate = () => {
    setSubtitleTranslateOpen(!subtitleTranslateOpen);
  };
  subtitleTranslateRow.addEventListener('click', (event) => {
    if (Number(subtitleTranslateRow.dataset.ytafIgnoreClickUntil || 0) > Date.now()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (typeof subtitleTranslateToggle.focus === 'function') {
      subtitleTranslateToggle.focus();
    }
    setSubtitleTranslateOpen(!subtitleTranslateOpen);
  });
  subtitleTranslateToggle.addEventListener('focus', () =>
    subtitleTranslateRow.classList.add('ytaf-focused')
  );
  subtitleTranslateToggle.addEventListener('blur', () =>
    subtitleTranslateRow.classList.remove('ytaf-focused')
  );

  const subtitleTranslateOptions = [
    { value: 'off', label: text('subtitleTranslateOff') },
    { value: 'ui', label: formatSubtitleTranslateSummary('ui') },
    ...SUBTITLE_TRANSLATE_LANGUAGES.map((entry) => ({
      value: entry.code,
      label: entry.label
    }))
  ];
  subtitleTranslateOptions.forEach((option) => {
    const optionRow = document.createElement('div');
    optionRow.classList.add('choice-wrapper');
    optionRow.classList.add('ytaf-subtitle-translate-option');
    const optionDesc = document.createElement('div');
    optionDesc.classList.add('desc');
    optionDesc.textContent = option.label;
    const optionControl = document.createElement('div');
    optionControl.id = `__subtitle_translate_opt_${option.value}`;
    optionControl.classList.add('choice-value');
    optionControl.tabIndex = -1;
    optionControl.dataset.ytafControl = 'action';
    optionControl.setAttribute('role', 'radio');
    optionControl.setAttribute('aria-label', option.label);
    const selectOption = () => {
      subtitleTranslateValue = normalizeSubtitleTranslateLang(option.value);
      configWrite(SUBTITLE_TRANSLATE_CONFIG_KEY, subtitleTranslateValue);
      setSubtitleTranslateOpen(false, true);
    };
    optionControl.__ytafActivate = selectOption;
    optionRow.appendChild(optionDesc);
    optionRow.appendChild(optionControl);
    optionRow.addEventListener('click', (event) => {
      if (Number(optionRow.dataset.ytafIgnoreClickUntil || 0) > Date.now()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (typeof optionControl.focus === 'function') optionControl.focus();
      selectOption();
    });
    optionControl.addEventListener('focus', () =>
      optionRow.classList.add('ytaf-focused')
    );
    optionControl.addEventListener('blur', () =>
      optionRow.classList.remove('ytaf-focused')
    );
    subtitleTranslateOptionControls.set(option.value, optionControl);
    subtitleTranslatePanel.appendChild(optionRow);
  });
  registerSetting('subtitleTranslate', subtitleTranslateRow);
  registerSetting('subtitleTranslatePanel', subtitleTranslatePanel);
  setSubtitleTranslateOpen(false, false);
  registerSetting('disableAv1',
    checkboxTools.add(
      '__disable_av1',
      text('disableAv1'),
      configRead('disableAv1'),
      callbackConfig('disableAv1'),
      { hint: text('disableAv1Hint') }
    )
  );
  registerSetting('autoLogin',
    checkboxTools.add(
      '__auto_login',
      text('autoLogin'),
      configRead('enableAutoLogin'),
      callbackConfig('enableAutoLogin')
    )
  );
  const deArrowOptions = document.createElement('div');
  deArrowOptions.style.paddingLeft = '2em';
  function showDeArrowOptions(enabled) {
    deArrowOptions.style.display = enabled ? 'block' : 'none';
    deArrowOptions.setAttribute('aria-hidden', enabled ? 'false' : 'true');
    // Keep the original callback indices when restoring remote navigation.
    Array.from(deArrowOptions.querySelectorAll('[tabindex]')).forEach((item) => {
      if (!item.dataset.originalIndex) item.dataset.originalIndex = String(item.tabIndex);
      item.setAttribute('tabindex', enabled ? item.dataset.originalIndex : '-1');
    });
  }
  registerSetting('dearrow',
    checkboxTools.add('__dearrow', text('dearrow'), configRead('enableDeArrow'), (enabled) => {
      configWrite('enableDeArrow', enabled);
      showDeArrowOptions(enabled);
    })
  );
  [
    ['enableDeArrowTitles', 'dearrowTitles'],
    ['enableDeArrowThumbnails', 'dearrowThumbnails']
  ].forEach(([key, label]) => {
    deArrowOptions.appendChild(
      checkboxTools.add('__' + key, text(label), configRead(key), callbackConfig(key))
    );
  });
  registerSetting('dearrowOptions', deArrowOptions);
  showDeArrowOptions(configRead('enableDeArrow'));
  registerSetting('originalVideoTitles',
    checkboxTools.add(
      '__original_video_titles',
      text('originalVideoTitles'),
      configRead('enableOriginalVideoTitles'),
      callbackConfig('enableOriginalVideoTitles')
    )
  );
  registerSetting('hideLogo',
    checkboxTools.add('__hide_youtube_logo', text('hideYouTubeLogo'),
      configRead('hideYouTubeLogo'), callbackConfig('hideYouTubeLogo'))
  );
  registerSetting('dislikes',
    checkboxTools.add(
      '__return_youtube_dislike',
      text('ryd'),
      configRead('enableReturnYouTubeDislike'),
      callbackConfig('enableReturnYouTubeDislike')
    )
  );
  registerSetting('shorts',
    checkboxTools.add(
      '__shorts',
      text('shorts'),
      configRead('enableShorts'),
      callbackConfig('enableShorts')
    )
  );
  registerSetting('oledTheme',
    checkboxTools.add(
      '__oled_black_theme',
      text('oledBlackTheme'),
      configRead('oledBlackTheme'),
      callbackConfig('oledBlackTheme')
    )
  );
  registerSetting('hideEndscreenCards',
    checkboxTools.add(
      '__hide_endscreen_cards',
      text('hideEndscreenCards'),
      configRead('hideEndscreenCards'),
      callbackConfig('hideEndscreenCards')
    )
  );
  const onScreenClockOptions = document.createElement('div');
  onScreenClockOptions.style.paddingLeft = '2em';
  function showOnScreenClockOptions(mode) {
    const enabled = normalizeOnScreenClockMode(mode) !== 'off';
    onScreenClockOptions.style.display = enabled ? 'block' : 'none';
    onScreenClockOptions.setAttribute('aria-hidden', enabled ? 'false' : 'true');
    Array.from(onScreenClockOptions.querySelectorAll('[tabindex]')).forEach(
      (item) => {
        if (!item.dataset.originalIndex)
          item.dataset.originalIndex = String(item.tabIndex);
        item.setAttribute(
          'tabindex',
          enabled ? item.dataset.originalIndex : '-1'
        );
      }
    );
  }
  registerSetting('clock',
    choiceTools.add(
      '__on_screen_clock_mode',
      text('onScreenClock'),
      normalizeOnScreenClockMode(configRead('onScreenClockMode')),
      [
        { value: 'off', label: text('onScreenClockOff') },
        { value: 'always', label: text('onScreenClockAlways') },
        { value: 'menus', label: text('onScreenClockMenus') },
        { value: 'watch', label: text('onScreenClockWatch') }
      ],
      (value) => {
        if (normalizeOnScreenClockMode(value) !== 'off') {
          configWrite(ON_SCREEN_CLOCK_LAST_ACTIVE_MODE_KEY, value);
        }
        configWrite('onScreenClockMode', value);
        showOnScreenClockOptions(value);
      }
    )
  );
  onScreenClockOptions.appendChild(
    choiceTools.add(
      '__on_screen_clock_position',
      text('onScreenClockPosition'),
      normalizeOnScreenClockPosition(configRead('onScreenClockPosition')),
      [
        { value: 'top-right', label: text('onScreenClockTopRight') },
        { value: 'top-left', label: text('onScreenClockTopLeft') },
        { value: 'bottom-left', label: text('onScreenClockBottomLeft') },
        { value: 'bottom-right', label: text('onScreenClockBottomRight') }
      ],
      callbackConfig('onScreenClockPosition')
    )
  );
  onScreenClockOptions.appendChild(
    choiceTools.add(
      '__on_screen_clock_format',
      text('onScreenClockFormat'),
      normalizeOnScreenClockFormat(configRead('onScreenClockFormat')),
      [
        { value: '24h', label: text('onScreenClockFormat24h') },
        { value: '12h', label: text('onScreenClockFormat12h') }
      ],
      callbackConfig('onScreenClockFormat')
    )
  );
  onScreenClockOptions.appendChild(
    choiceTools.add(
      '__on_screen_clock_style',
      text('onScreenClockStyle'),
      normalizeOnScreenClockStyle(configRead('onScreenClockStyle')),
      [
        { value: 'framed', label: text('onScreenClockStyleFramed') },
        { value: 'plain', label: text('onScreenClockStylePlain') }
      ],
      callbackConfig('onScreenClockStyle')
    )
  );
  registerSetting('clockOptions', onScreenClockOptions);
  showOnScreenClockOptions(configRead('onScreenClockMode'));
  registerSetting('sponsorBlock',
    checkboxTools.add(
      '__sponsorblock',
      text('sponsorblock'),
      configRead('enableSponsorBlock'),
      callbackConfig('enableSponsorBlock')
    )
  );

  // Action rows use the same keyboard and pointer routing as existing choices.
  registerSetting('aiEnabled', checkboxTools.add('__aislist', text('aislist.enable'),
    configRead('enableAiSList'), callbackConfig('enableAiSList')));
  registerSetting('aiWarn', checkboxTools.add('__aislist_warn', text('aislist.warn'),
    configRead('aiSListWarn'), callbackConfig('aiSListWarn')));

  addInfo('aiStatus', 'AiSList', '–');
  function updateAiStatus() {
    const status = window.__ytafAiStatus;
    if (!status) return;
    const count = status.loading ? '…' : (status.count || '–') + (status.error ? ' (' + status.error + ')' : '');
    const value = text('aislist.entries') + ' ' + count +
      ' · ' + text('aislist.detected') + ' ' + status.identified + '/' + status.checked +
      ' · ' + text('aislist.hidden') + ' ' + status.hidden;
    const label = settings.aiStatus.children[1];
    if (label.textContent !== value) label.textContent = value;
  }
  document.addEventListener('ytaf-aislist-status', updateAiStatus);
  updateAiStatus();

  const channelPanels = {
    sponsorblock: createChannelPanel('sponsorblock', EXCLUSIONS_KEY, '__sb_', 'channel'),
    aislist: createChannelPanel('aislist', 'aiSListExcludedChannels', '__ai_', 'ai')
  };

  function createChannelPanel(page, storageKey, prefix, setting) {
    let actionIndex = 1400;
    let displayedChannel = null;
    const exceptionRows = new Map();
    const nameLookups = new Map();
    let resolvingName = false;
    function channelAction(id, label, callback, parent = null, description = null) {
      const row = document.createElement('div');
      row.classList.add('choice-wrapper');
      row.classList.add('ytaf-channel-action');
      const control = document.createElement('div');
      control.id = id;
      control.classList.add('choice-value');
      control.tabIndex = actionIndex++;
      control.dataset.ytafControl = 'action';
      control.setAttribute('role', 'button');
      control.__ytafActivate = callback;
      control.textContent = label;
      if (description) {
        row.classList.add('ytaf-channel-list-row');
        row.appendChild(description);
      }
      row.appendChild(control);
      row.addEventListener('click', event => {
        if (Number(row.dataset.ytafIgnoreClickUntil || 0) > Date.now()) {
          event.preventDefault();
          event.stopPropagation();
          return;
        }
        if (control.getAttribute('aria-disabled') === 'true') return;
        control.focus();
        callback();
      });
      control.addEventListener('focus', () => row.classList.add('ytaf-focused'));
      control.addEventListener('blur', () => row.classList.remove('ytaf-focused'));
      if (parent) parent.appendChild(row);
      return control;
    }
    // Keep the current channel action separate from the saved list.
    const channelTitle = document.createElement('div');
    channelTitle.classList.add('ytaf-channel-title');
    registerSetting(setting + 'Title', channelTitle);
    const toggleException = channelAction(prefix + 'channel_toggle', '', () => {
      const channel = currentChannel(window, document);
      if (!channel || channel.id !== displayedChannel?.id) {
        refreshChannelExceptions();
        return;
      }
      const saved = normalizeExceptions(configRead(storageKey));
      if (saved.some(item => item.id === channel.id)) {
        configWrite(storageKey, saved.filter(item => item.id !== channel.id));
      } else if (saved.length < 200) {
        const known = displayChannelName(channel, '');
        configWrite(storageKey, [...saved, {id: channel.id, name: known || channel.id}]);
      } else showNotification(text('sbExceptionFull'), 2000, 'yellow');
      refreshChannelExceptions();
    });
    registerSetting(setting + 'Toggle', toggleException.parentElement);
    const exceptionsPanel = document.createElement('div');
    exceptionsPanel.id = prefix + 'channel_panel';
    exceptionsPanel.classList.add('ytaf-channel-panel');
    let exceptionsOpen = false;
    const exceptionsMenu = channelAction(prefix + 'channel_menu', text('sbChannelExceptions'), () => {
      setExceptionsOpen(!exceptionsOpen);
    });
    exceptionsMenu.setAttribute('aria-controls', exceptionsPanel.id);
    registerSetting(setting + 'Menu', exceptionsMenu.parentElement);
    registerSetting(setting + 'Exceptions', exceptionsPanel);
    const emptyList = document.createElement('div');
    emptyList.classList.add('ytaf-channel-title');
    emptyList.textContent = text('sbNoExceptions');
    exceptionsPanel.appendChild(emptyList);

    function renderExceptionRows(saved) {
      const ids = new Set(saved.map(item => item.id));
      let restoreFocus = false;
      for (const [id, entry] of exceptionRows) {
        if (!ids.has(id)) {
          if (document.activeElement === entry.control) restoreFocus = true;
          exceptionsPanel.removeChild(entry.control.parentElement);
          exceptionRows.delete(id);
        }
      }
      for (const [index, item] of saved.entries()) {
        let entry = exceptionRows.get(item.id);
        if (!entry) {
          const label = document.createElement('div');
          label.classList.add('desc');
          const control = channelAction(prefix + 'exception_' + item.id, text('sbRemoveException'), () => {
            const previous = normalizeExceptions(configRead(storageKey));
            const oldIndex = previous.findIndex(channel => channel.id === item.id);
            const remaining = previous.filter(channel => channel.id !== item.id);
            if (previous.length === remaining.length) return;
            configWrite(storageKey, remaining);
            refreshChannelExceptions();
            const next = remaining[Math.min(oldIndex, remaining.length - 1)];
            if (next && exceptionsOpen) focusItem(exceptionRows.get(next.id)?.control);
            else focusItem(exceptionsMenu);
          }, exceptionsPanel, label);
          entry = {label, control};
          exceptionRows.set(item.id, entry);
        }
        entry.label.textContent = displayChannelName(item, text('sbChannelNameUnknown') + ' ' + (index + 1));
        entry.control.setAttribute('aria-label', text('sbRemoveException') + ': ' + entry.label.textContent);
        entry.control.setAttribute('tabindex', exceptionsOpen ? String(1402 + index) : '-1');
      }
      emptyList.style.display = saved.length ? 'none' : 'block';
      if (restoreFocus && isContainerOpen() && activePage === page) focusItem(exceptionsMenu);
    }

    function lookupMissingChannelNames(saved) {
      if (resolvingName || !isContainerOpen() || activePage !== page ||
          typeof window.XMLHttpRequest !== 'function') return;
      const candidates = [
        ...(displayedChannel ? [displayedChannel] : []),
        ...(exceptionsOpen ? saved : [])
      ];
      const candidate = candidates.find(item => !displayChannelName(item, '') &&
        Date.now() - (nameLookups.get(item.id) || 0) > 60000);
      if (!candidate) return;
      resolvingName = true;
      nameLookups.set(candidate.id, Date.now());
      resolveChannelName(window, candidate.id, candidate.videoId).then(name => {
        if (name) {
          if (!window.__ytafResolvedChannelNames) window.__ytafResolvedChannelNames = Object.create(null);
          window.__ytafResolvedChannelNames[candidate.id] = name;
        }
      }).catch(() => undefined).then(() => {
        resolvingName = false;
        if (isContainerOpen() && activePage === page) refreshChannelExceptions();
      });
    }

    function refreshChannelExceptions() {
      displayedChannel = currentChannel(window, document);
      const original = normalizeExceptions(configRead(storageKey));
      const saved = enrichExceptions(original, window, displayedChannel);
      if (saved.some((item, index) => item.name !== original[index].name)) {
        configWrite(storageKey, saved);
      }
      exceptionsMenu.textContent = text('sbChannelExceptions') + ' (' + saved.length + ') ' + (exceptionsOpen ? '▾' : '›');
      const excluded = saved.some(item => item.id === displayedChannel?.id);
      channelTitle.textContent = displayedChannel ? displayChannelName(displayedChannel, text('sbChannelNameUnknown')) : text('sbChannelUnavailable');
      const action = text(excluded ? 'sbEnableChannel' : 'sbExcludeChannel');
      toggleException.textContent = ['de', 'en'].includes(getLanguage())
        ? action : text('sbChannelExceptions') + ' · ' + action;
      toggleException.setAttribute('aria-disabled', String(!displayedChannel));
      renderExceptionRows(saved);
      lookupMissingChannelNames(saved);
    }
    function setExceptionsOpen(open) {
      exceptionsOpen = open;
      exceptionsPanel.style.display = open ? 'block' : 'none';
      exceptionsPanel.setAttribute('aria-hidden', String(!open));
      exceptionsMenu.setAttribute('aria-expanded', String(open));
      refreshChannelExceptions();
      if (!open && isContainerOpen() && exceptionsPanel.contains(document.activeElement)) focusItem(exceptionsMenu);
    }
    document.addEventListener('ytaf-ui-visibility-changed', event => {
      if (event.detail?.open) refreshChannelExceptions();
      else setExceptionsOpen(false);
    });
    document.addEventListener('yt-navigate-finish', () => {
      if (isContainerOpen() && activePage === page) refreshChannelExceptions();
    });
    setExceptionsOpen(false);
    return {
      refresh: refreshChannelExceptions,
      closeFrom(origin, includeMenu = false) {
        if (!exceptionsOpen || !(exceptionsPanel.contains(origin) ||
            (includeMenu && origin === exceptionsMenu))) return false;
        setExceptionsOpen(false);
        return true;
      }
    };
  }

  const sponsorBlock = document.createElement('div');
  sponsorBlock.classList.add('blockquote');
  const actionOptions = ACTIONS.map(value => ({
    value, label: text('sbMode_' + value)
  }));
  sponsorBlockCategories.forEach(category => {
    const row = choiceTools.add(
      '__sponsorblock_' + category,
      languageText('sponsorBlock', category),
      categoryAction(configRead(ACTIONS_KEY), category, configRead(sponsorBlockCategoryConfig[category])),
      actionOptions,
      value => configWrite(ACTIONS_KEY, {...configRead(ACTIONS_KEY), [category]: value})
    );
    row.style.borderLeft = '4px solid ' + sponsorBlockCategoryColors[category];
    sponsorBlock.appendChild(row);
  });
  registerSetting('sponsorBlockCategories', sponsorBlock);

  let buttonMappings = migrateButtonMappings(configRead(BUTTON_MAPPINGS_KEY), {
    visualizer: configRead('blueVisualizerGesture'),
    screenOff: configRead('blueScreenOffGesture')
  });
  const nativeColorSupport = applyColorBindings(window, buttonMappings);

  const ACTION_LABEL_KEYS = {
    unassigned: 'actionUnassigned',
    visualizer: 'actionVisualizer',
    screen_off: 'actionScreenOff',
    play_pause: 'actionPlayPause',
    refresh_page: 'actionRefreshPage',
    seek_backward_10: 'actionSeekBackward10',
    seek_forward_10: 'actionSeekForward10',
    speed_down: 'actionSpeedDown',
    speed_up: 'actionSpeedUp',
    toggle_subtitles: 'actionToggleSubtitles',
    toggle_oled_theme: 'actionToggleOledTheme',
    sponsorblock_skip: 'actionSponsorBlockSkip',
    toggle_clock: 'actionToggleClock',
    toggle_queue: 'actionToggleQueue'
  };
  const COLOR_LABEL_KEYS = {
    red: 'buttonRed',
    yellow: 'buttonYellow',
    blue: 'buttonBlue'
  };
  const GESTURE_LABEL_KEYS = {
    short: 'gestureShort',
    double: 'gestureDouble',
    long: 'gestureLong'
  };
  const CLOCK_MODE_LABEL_KEYS = {
    off: 'onScreenClockOff',
    always: 'onScreenClockAlways',
    menus: 'onScreenClockMenus',
    watch: 'onScreenClockWatch'
  };

  const actionLabel = (action) => text(ACTION_LABEL_KEYS[action] || 'actionUnassigned');
  const buildActionOptions = (ids) => ids.map((value) => ({ value, label: actionLabel(value) }));

  function isPlaybackContext() {
    const body = document.body;
    if (!body || !body.classList || typeof body.classList.contains !== 'function') {
      return true;
    }
    return (
      body.classList.contains('WEB_PAGE_TYPE_WATCH') ||
      body.classList.contains('WEB_PAGE_TYPE_SHORTS')
    );
  }

  function showSubtitleToast(state, trackName) {
    const messageKey = {
      on: 'subtitleOn',
      off: 'subtitleOff',
      unavailable: 'subtitleUnavailable'
    }[state];
    let message = text(messageKey || 'subtitleUnavailable');
    if (state === 'on' && trackName) {
      message += ` (${trackName})`;
    }
    showNotification(message, 1800, 'green');
  }

  function executeButtonAction(action) {
    switch (action) {
      case 'unassigned':
        return false;
      case 'play_pause': {
        if (!isPlaybackContext()) return false;
        const video = document.querySelector('video');
        if (!video) return false;
        if (video.paused) {
          if (typeof video.play === 'function') {
            const result = video.play();
            if (result && typeof result.catch === 'function') result.catch(() => {});
          }
        } else if (typeof video.pause === 'function') {
          video.pause();
        }
        return true;
      }
      case 'refresh_page': {
        if (isPlaybackContext()) {
          showNotification(text('refreshPagePlaybackBlocked'), 1800, 'yellow');
          return true;
        }
        return triggerSoftRefreshPage(document, window, {
          shouldContinue: () => !isPlaybackContext()
        });
      }
      case 'seek_backward_10':
      case 'seek_forward_10': {
        if (!isPlaybackContext()) return false;
        const video = document.querySelector('video');
        if (!video || !Number.isFinite(Number(video.currentTime))) return false;
        const delta = action === 'seek_forward_10' ? 10 : -10;
        const rawTarget = Number(video.currentTime) + delta;
        const duration = Number(video.duration);
        const maxTime =
          Number.isFinite(duration) && duration > 0 ? Math.max(0, duration - 0.1) : Infinity;
        video.currentTime = Math.max(0, Math.min(maxTime, rawTarget));
        showNotification(
          text(delta > 0 ? 'seekForward10Toast' : 'seekBackward10Toast'),
          1400,
          'green'
        );
        return true;
      }
      case 'speed_down':
        if (!isPlaybackContext()) return false;
        return adjustPlaybackRate(-1);
      case 'speed_up':
        if (!isPlaybackContext()) return false;
        return adjustPlaybackRate(1);
      case 'toggle_subtitles':
        if (!isPlaybackContext()) return false;
        return toggleSubtitles(showSubtitleToast);
      case 'toggle_oled_theme': {
        const next = !configRead('oledBlackTheme');
        configWrite('oledBlackTheme', next);
        if (typeof checkboxTools.setChecked === 'function') {
          checkboxTools.setChecked('__oled_black_theme', next);
        }
        showNotification(
          text(next ? 'oledBlackThemeOn' : 'oledBlackThemeOff'),
          1800,
          'green'
        );
        return true;
      }
      case 'sponsorblock_skip':
        return Boolean(
          window.sponsorblock &&
            typeof window.sponsorblock.manualSkipOrHighlight === 'function' &&
            window.sponsorblock.manualSkipOrHighlight()
        );
      case 'toggle_clock': {
        const currentMode = normalizeOnScreenClockMode(configRead('onScreenClockMode'));
        let nextMode = 'off';
        if (currentMode !== 'off') {
          configWrite(ON_SCREEN_CLOCK_LAST_ACTIVE_MODE_KEY, currentMode);
        } else {
          nextMode = normalizeOnScreenClockActiveMode(
            configRead(ON_SCREEN_CLOCK_LAST_ACTIVE_MODE_KEY)
          );
        }
        configWrite('onScreenClockMode', nextMode);
        choiceTools.set('__on_screen_clock_mode', nextMode);
        showOnScreenClockOptions(nextMode);
        showNotification(
          text('onScreenClockToast').replace(
            '{mode}',
            text(CLOCK_MODE_LABEL_KEYS[nextMode] || 'onScreenClockOff')
          ),
          1800,
          'green'
        );
        return true;
      }
      case 'toggle_queue':
        return Boolean(window.__ytafVideoQueue?.togglePanel?.());
      case 'visualizer':
      case 'screen_off':
        // Handled natively in C++ on builds with Ytaf.ColorBindings / Ytaf.BlueBindings.
        return false;
      default:
        return false;
    }
  }

  function createColorDot(color) {
    const dot = document.createElement('span');
    dot.classList.add('ytaf-key-dot');
    dot.classList.add('ytaf-key-dot--' + color);
    dot.setAttribute('aria-hidden', 'true');
    return dot;
  }

  function getVisibleColorGestures(color) {
    if (!nativeColorSupport.nativeColor && (color === 'red' || color === 'yellow')) {
      return ['short'];
    }
    return COLOR_GESTURES;
  }

  function formatColorSummary(color) {
    const parts = [];
    getVisibleColorGestures(color).forEach((gesture) => {
      const action = buttonMappings[color][gesture];
      if (action && action !== 'unassigned') {
        parts.push(actionLabel(action));
      }
    });
    return parts.length ? parts.join(' · ') : text('actionUnassigned');
  }

  // GREEN is fixed to Open settings (read-only).
  const greenRow = document.createElement('div');
  greenRow.classList.add('ytaf-info-row');
  greenRow.classList.add('ytaf-button-map-row');
  greenRow.classList.add('ytaf-button-map-locked');
  greenRow.setAttribute('id', '__button_map_green');
  greenRow.setAttribute('tabindex', 1699);
  greenRow.setAttribute('aria-readonly', 'true');
  greenRow.dataset.ytafControl = 'info';
  const greenLabel = document.createElement('span');
  greenLabel.classList.add('ytaf-button-map-label');
  greenLabel.appendChild(createColorDot('green'));
  const greenText = document.createElement('span');
  greenText.textContent = text('menuGreen');
  greenLabel.appendChild(greenText);
  const greenValue = document.createElement('span');
  greenValue.classList.add('ytaf-info-value');
  const greenActionText = document.createElement('span');
  greenActionText.textContent = text('buttonOpenSettings');
  const greenLock = document.createElement('span');
  greenLock.classList.add('ytaf-readonly-badge');
  greenLock.textContent = text('buttonReadOnly');
  greenValue.appendChild(greenActionText);
  greenValue.appendChild(greenLock);
  greenRow.appendChild(greenLabel);
  greenRow.appendChild(greenValue);
  registerSetting('buttonMapGreen', greenRow);

  const colorPanels = {};
  const colorPanelOpen = {};
  const colorToggles = {};

  function setColorPanelOpen(color, open, focusToggleOnClose = true) {
    const panel = colorPanels[color];
    const toggle = colorToggles[color];
    if (!panel || !toggle) return;
    colorPanelOpen[color] = Boolean(open);
    panel.style.display = open ? 'block' : 'none';
    panel.setAttribute('aria-hidden', open ? 'false' : 'true');
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    Array.from(panel.querySelectorAll('[tabindex]')).forEach((item) => {
      if (!item.dataset.originalIndex) {
        item.dataset.originalIndex = String(item.tabIndex);
      }
      item.setAttribute('tabindex', open ? item.dataset.originalIndex : '-1');
    });
    toggle.textContent = formatColorSummary(color) + (open ? ' ▾' : ' ›');
    if (!open && focusToggleOnClose && isContainerOpen() && panel.contains(document.activeElement)) {
      focusItem(toggle);
    }
  }

  function findOpenColorPanelContaining(node) {
    if (!node) return null;
    for (let i = 0; i < COLOR_KEYS.length; i += 1) {
      const color = COLOR_KEYS[i];
      if (
        colorPanelOpen[color] &&
        (colorPanels[color].contains(node) || colorToggles[color] === node)
      ) {
        return color;
      }
    }
    return null;
  }

  function refreshColorSummaries() {
    COLOR_KEYS.forEach((color) => {
      const toggle = colorToggles[color];
      if (toggle) {
        toggle.textContent =
          formatColorSummary(color) + (colorPanelOpen[color] ? ' ▾' : ' ›');
      }
    });
  }

  function persistButtonMappings(nextMappings) {
    buttonMappings = nextMappings;
    configWrite(BUTTON_MAPPINGS_KEY, buttonMappings);
    applyColorBindings(window, buttonMappings);
    refreshColorSummaries();
  }

  COLOR_KEYS.forEach((color, colorIndex) => {
    const cap = color.charAt(0).toUpperCase() + color.slice(1);
    const toggleRow = document.createElement('div');
    toggleRow.classList.add('choice-wrapper');
    toggleRow.classList.add('ytaf-button-map-toggle');
    const toggleDesc = document.createElement('div');
    toggleDesc.classList.add('desc');
    toggleDesc.classList.add('ytaf-button-map-label');
    toggleDesc.appendChild(createColorDot(color));
    const colorName = document.createElement('span');
    colorName.textContent = text(COLOR_LABEL_KEYS[color]);
    toggleDesc.appendChild(colorName);

    const toggleControl = document.createElement('div');
    toggleControl.id = `__button_map_${color}_toggle`;
    toggleControl.classList.add('choice-value');
    toggleControl.tabIndex = 1700 + colorIndex;
    toggleControl.dataset.ytafControl = 'action';
    toggleControl.setAttribute('role', 'button');
    toggleControl.setAttribute('aria-controls', `__button_map_${color}_panel`);
    toggleControl.__ytafActivate = () => {
      setColorPanelOpen(color, !colorPanelOpen[color]);
    };
    toggleRow.appendChild(toggleDesc);
    toggleRow.appendChild(toggleControl);
    toggleRow.addEventListener('click', (event) => {
      if (Number(toggleRow.dataset.ytafIgnoreClickUntil || 0) > Date.now()) {
        event.preventDefault();
        event.stopPropagation();
        return;
      }
      if (typeof toggleControl.focus === 'function') toggleControl.focus();
      setColorPanelOpen(color, !colorPanelOpen[color]);
    });
    toggleControl.addEventListener('focus', () => toggleRow.classList.add('ytaf-focused'));
    toggleControl.addEventListener('blur', () => toggleRow.classList.remove('ytaf-focused'));

    const panel = document.createElement('div');
    panel.id = `__button_map_${color}_panel`;
    panel.classList.add('ytaf-button-map-panel');
    const selectableActions = buildActionOptions(
      getSelectableColorActions(color, nativeColorSupport)
    );
    getVisibleColorGestures(color).forEach((gesture) => {
      const controlId = `__button_map_${color}_${gesture}`;
      const row = choiceTools.add(
        controlId,
        text(GESTURE_LABEL_KEYS[gesture]),
        buttonMappings[color][gesture],
        selectableActions,
        (value) => {
          const updated = {
            ...buttonMappings,
            [color]: { ...buttonMappings[color], [gesture]: value }
          };
          persistButtonMappings(updated);
        }
      );
      panel.appendChild(row);
    });

    colorToggles[color] = toggleControl;
    colorPanels[color] = panel;
    registerSetting(`buttonMap${cap}`, toggleRow);
    registerSetting(`buttonMap${cap}Panel`, panel);
    setColorPanelOpen(color, false, false);
  });

  const digitOptions = buildActionOptions(DIGIT_ACTION_IDS);
  DIGIT_KEYS.forEach((digit) => {
    const row = choiceTools.add(
      `__button_map_digit_${digit}`,
      digit,
      buttonMappings[digit],
      digitOptions,
      (value) => {
        const updated = { ...buttonMappings, [digit]: value };
        buttonMappings = updated;
        configWrite(BUTTON_MAPPINGS_KEY, buttonMappings);
      }
    );
    row.classList.add('ytaf-button-map-digit');
    registerSetting(`buttonMapDigit${digit}`, row);
  });

  const resetRow = document.createElement('div');
  resetRow.classList.add('choice-wrapper');
  resetRow.classList.add('ytaf-button-map-reset');
  const resetControl = document.createElement('div');
  resetControl.id = '__button_map_reset';
  resetControl.classList.add('choice-value');
  resetControl.tabIndex = 1710;
  resetControl.dataset.ytafControl = 'action';
  resetControl.setAttribute('role', 'button');
  resetControl.textContent = text('buttonRestoreDefaults');
  const restoreDefaultMappings = () => {
    const defaults = createDefaultButtonMappings();
    persistButtonMappings(defaults);
    COLOR_KEYS.forEach((color) => {
      getVisibleColorGestures(color).forEach((gesture) => {
        choiceTools.set(`__button_map_${color}_${gesture}`, defaults[color][gesture]);
      });
    });
    DIGIT_KEYS.forEach((digit) => {
      choiceTools.set(`__button_map_digit_${digit}`, defaults[digit]);
    });
    showNotification(text('buttonDefaultsRestored'), 1800, 'green');
  };
  resetControl.__ytafActivate = restoreDefaultMappings;
  resetRow.appendChild(resetControl);
  resetRow.addEventListener('click', (event) => {
    if (Number(resetRow.dataset.ytafIgnoreClickUntil || 0) > Date.now()) {
      event.preventDefault();
      event.stopPropagation();
      return;
    }
    if (typeof resetControl.focus === 'function') resetControl.focus();
    restoreDefaultMappings();
  });
  resetControl.addEventListener('focus', () => resetRow.classList.add('ytaf-focused'));
  resetControl.addEventListener('blur', () => resetRow.classList.remove('ytaf-focused'));
  registerSetting('buttonMapReset', resetRow);

  const visualizerAutoStartOptions = [0, 15, 30, 45, 60].map((minutes) => ({
    value: minutes,
    label:
      minutes === 0
        ? text('visualizerAutoStartOff')
        : text('visualizerAutoStartMinutes').replace('{minutes}', String(minutes))
  }));
  registerSetting('visualizerAutoStart',
    choiceTools.add(
      '__visualizer_auto_start',
      text('visualizerAutoStart'),
      normalizeVisualizerAutoStartMinutes(configRead(VISUALIZER_AUTO_START_KEY)),
      visualizerAutoStartOptions,
      callbackConfig(VISUALIZER_AUTO_START_KEY)
    )
  );
  const tvInfo = readTvInformation(
    window.navigator && window.navigator.userAgent,
    window.screen,
    window.h5vcc
  );
  const unknown = text('menuUnknown');
  addInfo('version', text('menuVersion'), appVersion || unknown);
  addInfo('platform', text('menuPlatform'), 'LG webOS');
  addInfo('tvModel', text('menuTvModel'), tvInfo.model || unknown);
  addInfo('webos', text('menuWebosVersion'), tvInfo.webos || unknown);
  addInfo('firmware', text('menuFirmware'), tvInfo.firmware || unknown);
  addInfo('chipset', text('menuChipset'), tvInfo.chipset || unknown);
  addInfo('cobalt', 'Cobalt', tvInfo.cobalt || unknown);
  addInfo('starboard', 'Starboard', tvInfo.starboard || unknown);
  addInfo('screenSize', text('menuScreenSize'), tvInfo.screen || unknown);

  // The renderer and pageItems() both follow DOM order, including nested options.
  Object.keys(menuLayout).forEach(page => {
    menuLayout[page].forEach(key => {
      if (settings[key]) pages[page].appendChild(settings[key]);
    });
  });

  layout.appendChild(sidebar);
  layout.appendChild(menuViewport);
  uiContainer.appendChild(layout);
  const footer = document.createElement('div');
  footer.classList.add('ytaf-settings-footer');
  [['↑ ↓ ← →', text('menuNavigate'), 'left'], ['OK', text('menuSelect'), 'center'], ['●', text('menuGreenClose'), 'right']].forEach(([key, label, alignment]) => {
    const hint = document.createElement('span');
    hint.classList.add('ytaf-footer-' + alignment);
    const keyElement = document.createElement('b');
    keyElement.textContent = key;
    hint.appendChild(keyElement);
    const labelElement = document.createElement('span');
    labelElement.textContent = ' ' + label;
    hint.appendChild(labelElement);
    footer.appendChild(hint);
  });
  uiContainer.appendChild(footer);
  selectPage(activePage);

  (document.body || document.documentElement).appendChild(uiContainer);

  let latestFocus = null;
  let focusGuardFrame = null;
  let spatialNavigationState = null;

  function suspendSpatialNavigation() {
    const spatialNavigation =
      window.__spatialNavigation__ || (window.__spatialNavigation__ = {});
    spatialNavigationState = {
      target: spatialNavigation,
      hadKeyMode: Object.prototype.hasOwnProperty.call(spatialNavigation, 'keyMode'),
      keyMode: spatialNavigation.keyMode
    };
    spatialNavigation.keyMode = 'NONE';
  }

  function restoreSpatialNavigation() {
    if (!spatialNavigationState) return;

    const { target, hadKeyMode, keyMode } = spatialNavigationState;
    if (hadKeyMode) {
      target.keyMode = keyMode;
    } else {
      delete target.keyMode;
    }
    spatialNavigationState = null;
  }

  function isContainerOpen() {
    return uiContainer.style.display !== 'none' && uiContainer.style.visibility !== 'hidden';
  }

  // Cobalt 23 can collapse a flex item whose children are all absolutely
  // positioned. Do not use flex for the outer shell or rely on top+bottom
  // to infer height. Set explicit pixel rectangles from the visible panel.
  function sizeSettingsLayout() {
    const width = uiContainer.clientWidth;
    const height = uiContainer.clientHeight;
    if (!(width > 0 && height > 0)) return; // CSS has a viewport-unit fallback.
    const inset = Math.round(width * 0.024);
    const innerWidth = width - 2 * inset;
    const top = Math.round(height * 0.029);
    const headerHeight = Math.round(height * 0.072);
    const gap = Math.round(height * 0.024);
    const footerHeight = Math.round(height * 0.06);
    const footerTop = height - top - footerHeight;
    const bodyTop = top + headerHeight + gap;
    const bodyHeight = Math.max(1, footerTop - gap - bodyTop);
    const sidebarWidth = Math.round(innerWidth * 0.34);
    const viewportLeft = Math.round(innerWidth * 0.36);
    function rect(element, x, y, w, h) {
      Object.assign(element.style, {
        left: x + 'px',
        top: y + 'px',
        width: w + 'px',
        height: h + 'px',
        right: 'auto',
        bottom: 'auto'
      });
    }
    rect(divTitle, inset, top, innerWidth, headerHeight);
    rect(layout, inset, bodyTop, innerWidth, bodyHeight);
    rect(sidebar, 0, 0, sidebarWidth, bodyHeight);
    sidebar.style.maxWidth = sidebarWidth + 'px';
    // Mirror the right pane's explicit pixel gutters: Cobalt can size a
    // 100%-wide child against the outer sidebar width rather than its padded
    // content box, clipping the right focus border and rounded corners flush
    // against the 1px divider.
    const sidebarInset = Math.max(8, Math.round(innerWidth * 0.01));
    const sidebarItemWidth = Math.max(1, sidebarWidth - 1 - sidebarInset * 2);
    Object.keys(categoryControls).forEach((key) => {
      const wrapper = categoryControls[key].parentElement;
      if (!wrapper) return;
      wrapper.style.marginLeft = sidebarInset + 'px';
      wrapper.style.marginRight = sidebarInset + 'px';
      wrapper.style.width = sidebarItemWidth + 'px';
    });
    const viewportWidth = innerWidth - viewportLeft;
    rect(menuViewport, viewportLeft, 0, viewportWidth, bodyHeight);
    // Cobalt can size a 100%-wide child against the outer viewport rather
    // than its padded content box. Reserve real space on both sides, inside
    // the clipping viewport, so the right border and rounded corners remain
    // visible even when the row is focused. Keep both columns unchanged.
    const pageLeftInset = Math.max(4, Math.round(innerWidth * 0.006));
    const pageRightInset = Math.max(8, Math.round(innerWidth * 0.015));
    const pageWidth = Math.max(1, viewportWidth - pageLeftInset - pageRightInset);
    Object.keys(pages).forEach((key) => {
      pages[key].style.marginLeft = pageLeftInset + 'px';
      pages[key].style.width = pageWidth + 'px';
    });
    rect(footer, inset, footerTop, innerWidth, footerHeight);
  }

  function applyVisibleContainerStyles() {
    uiContainer.style.display = 'block';
    uiContainer.style.visibility = 'visible';
    uiContainer.style.pointerEvents = 'auto';
    sizeSettingsLayout();
  }

  if (typeof window.addEventListener === 'function') {
    window.addEventListener('resize', () => {
      if (!isContainerOpen()) return;
      sizeSettingsLayout();
      queueMenuItemScroll(document.activeElement);
    });
  }

  function focusMenuItem(preferredTabIndex = lastTabIndex) {
    const focusableItems = Object.keys(categoryControls)
      .map((key) => categoryControls[key]).concat(pageItems());
    return focusItem(focusableItems.find((item) => item.tabIndex === preferredTabIndex) || categoryControls[activePage]);
  }

  function dispatchUiVisibilityChanged(open) {
    if (typeof document.dispatchEvent !== 'function') return;
    try {
      document.dispatchEvent(
        new CustomEvent('ytaf-ui-visibility-changed', {
          detail: { open: Boolean(open) }
        })
      );
    } catch (err) {
      if (typeof document.createEvent !== 'function') return;
      const event = document.createEvent('Event');
      event.initEvent('ytaf-ui-visibility-changed', true, true);
      event.detail = { open: Boolean(open) };
      document.dispatchEvent(event);
    }
  }

  function openContainer() {
    console.info('Container: Showing & Focusing!');
    latestFocus =
      document.activeElement && document.activeElement !== document.body
        ? document.activeElement
        : null;
    suspendSpatialNavigation();
    applyVisibleContainerStyles();
    dispatchUiVisibilityChanged(true);
    menuOffset = 0;
    menuContent.style.top = '0';
    uiContainer.scrollTop = 0;

    setTimeout(() => {
      if (isContainerOpen()) focusCategory();
    }, 0);
  }

  function menuHasFocus() {
    const focused = document.activeElement;
    return Boolean(focused && (focused === uiContainer || sidebar.contains(focused) || menuContent.contains(focused)));
  }

  function captureMenuFocus() {
    if (!isContainerOpen() || menuHasFocus()) {
      return;
    }
    focusMenuItem();
  }

  function queueMenuFocusGuard() {
    if (!isContainerOpen() || focusGuardFrame !== null) return;

    focusGuardFrame = window.requestAnimationFrame(() => {
      focusGuardFrame = null;
      captureMenuFocus();
    });
  }

  function guardMenuFocus(evt) {
    if (
      isContainerOpen() &&
      evt.target &&
      evt.target !== uiContainer &&
      !sidebar.contains(evt.target) && !menuContent.contains(evt.target)
    ) {
      queueMenuFocusGuard();
    }
  }

  function closeContainer() {
    console.info('Container: Hiding!');
    if (menuScrollFrame !== null) {
      window.cancelAnimationFrame(menuScrollFrame);
      menuScrollFrame = null;
    }
    if (focusGuardFrame !== null) {
      window.cancelAnimationFrame(focusGuardFrame);
      focusGuardFrame = null;
    }
    if (directionMoveFrame !== null) {
      window.cancelAnimationFrame(directionMoveFrame);
      directionMoveFrame = null;
    }
    uiContainer.style.display = 'none';
    uiContainer.style.visibility = 'hidden';
    uiContainer.style.pointerEvents = 'none';
    dispatchUiVisibilityChanged(false);
    setSubtitleTranslateOpen(false, false);
    COLOR_KEYS.forEach((color) => setColorPanelOpen(color, false, false));
    setGainEditing(false);
    heldDirection = null;
    const menuFocus = document.activeElement;
    if (menuFocus && uiContainer.contains(menuFocus) && typeof menuFocus.blur === 'function') {
      menuFocus.blur();
    }
    restoreSpatialNavigation();

    const focusBeforeMenu = latestFocus;
    latestFocus = null;
    const restoreFocus = () => {
      if (
        focusBeforeMenu?.isConnected &&
        typeof focusBeforeMenu.focus === 'function' &&
        !uiContainer.contains(focusBeforeMenu)
      ) {
        focusBeforeMenu.focus();
      }
    };
    restoreFocus();
    // Some Cobalt versions update focus once more after the colour-key keydown.
    setTimeout(restoreFocus, 0);
  }

  const eventHandler = (evt) => {
    const menuOpen = isContainerOpen();
    const focusInsideMenu = menuOpen && menuHasFocus();
    const eventDirection = menuOpen ? getDirectionFromEvent(evt) : null;
    const isActivationKey =
      evt.key === 'Enter' ||
      evt.key === ' ' ||
      evt.code === 'Space' ||
      evt.keyCode === 13 ||
      evt.keyCode === 32 ||
      evt.which === 13 ||
      evt.which === 32;

    // Only claim OK while a valid, visible SponsorBlock hint accepts it.
    if (isActivationKey && sponsorActivationHeld) {
      if (evt.type === 'keyup') sponsorActivationHeld = false;
      if (evt.type !== 'keydown' || evt.repeat || Date.now() - sponsorActivationAt < 1200) {
        evt.preventDefault();
        evt.stopPropagation();
        return false;
      }
      sponsorActivationHeld = false;
    }
    if (!menuOpen && isActivationKey && evt.type === 'keydown' && !evt.repeat &&
        !isNumericInputContext(evt) && window.sponsorblock?.confirmPrompt()) {
      sponsorActivationHeld = true;
      sponsorActivationAt = Date.now();
      evt.preventDefault();
      evt.stopPropagation();
      return false;
    }

    const isBackKey = evt.key === 'Escape' || evt.keyCode === 27 || evt.keyCode === 461 || evt.keyCode === 8;
    if (isBackKey && (menuOpen || heldBack)) {
      evt.preventDefault();
      evt.stopPropagation();
      if (evt.type === 'keyup') heldBack = false;
      if (evt.type === 'keydown' && !heldBack && !evt.repeat && menuOpen) {
        heldBack = true;
        if (gainEditing) setGainEditing(false);
        else if (
          activePage === 'playback' &&
          subtitleTranslateOpen &&
          (subtitleTranslatePanel.contains(document.activeElement) ||
            document.activeElement === subtitleTranslateToggle)
        ) {
          setSubtitleTranslateOpen(false);
        } else if (channelPanels[activePage]?.closeFrom(document.activeElement, true)) return false;
        else if (activePage === 'remote' && findOpenColorPanelContaining(document.activeElement)) {
          setColorPanelOpen(findOpenColorPanelContaining(document.activeElement), false);
        } else if (menuContent.contains(document.activeElement)) focusCategory();
        else closeContainer();
      }
      return false;
    }

    // Cobalt may send repeated presses without setting KeyboardEvent.repeat.
    // Keep the control latched until release, including during guide rerenders.
    if (isActivationKey && heldActivationControl) {
      const wrapper = heldActivationControl.parentElement;
      if (wrapper) {
        wrapper.dataset.ytafIgnoreClickUntil = String(Date.now() + 1000);
      }
      if (evt.type === 'keyup') heldActivationControl = null;
      evt.preventDefault();
      evt.stopPropagation();
      return false;
    }

    if (menuOpen && isActivationKey && evt.type !== 'keydown') {
      evt.preventDefault();
      evt.stopPropagation();
      return false;
    }

    if (evt.type === 'keyup' && eventDirection) {
      if (heldDirection === eventDirection) {
        heldDirection = null;
      }
      evt.preventDefault();
      evt.stopPropagation();
      return false;
    }

    if (evt.type === 'keydown' && menuOpen) {
      if (!focusInsideMenu) {
        evt.preventDefault();
        evt.stopPropagation();
        captureMenuFocus();
      }

      const direction = eventDirection;
      if (direction) {
        evt.preventDefault();
        evt.stopPropagation();
        const now = Date.now();
        const focused = document.activeElement;
        if (gainEditing && focused && focused.id === '__non_dolby_gain') {
          if (direction === 'left' || direction === 'right') {
            if (heldDirection !== direction || now - heldDirectionAt >= 90) {
              heldDirection = direction;
              heldDirectionAt = now;
              adjustGain(direction === 'right' ? 1 : -1);
            }
          }
          // Keep the focus on the slider until OK or Back exits editing.
          return false;
        }
        if (
          evt.repeat ||
          (heldDirection === direction && now - heldDirectionAt < 400)
        ) {
          return false;
        }
        heldDirection = direction;
        heldDirectionAt = now;
        queueDirectionMove(direction);
        return false;
      }

      if (isActivationKey) {
        evt.preventDefault();
        evt.stopPropagation();
        if (evt.repeat) return false;
        const focusedElement = document.querySelector(':focus');
        if (focusedElement && focusedElement.id) {
          heldActivationControl = focusedElement;
          // prevent the synthetic click from toggling again
          const wrapper = focusedElement.parentElement;
          if (wrapper) {
            wrapper.dataset.ytafIgnoreClickUntil = String(Date.now() + 1000);
          }
          const kind = focusedElement.dataset.ytafControl;
          if (kind === 'category') {
            const page = focusedElement.dataset.ytafPage;
            if (page !== activePage) selectPage(page);
            enterPage();
          } else if (kind === 'choice') {
            choiceTools.cycle(focusedElement.id);
          } else if (kind === 'action') {
            focusedElement.__ytafActivate?.();
          } else if (kind === 'range') {
            setGainEditing(!gainEditing);
          } else if (kind !== 'info') {
            checkboxTools.toggleCheck(focusedElement.id);
          }
        }
        return false;
      }

    }

    if (isGreenKey(evt)) {
      console.info('Taking over!');
      evt.preventDefault();
      evt.stopPropagation();
      const now = Date.now();
      if (evt.type === 'keydown' && !evt.repeat && now - lastGreenKeyAt > 350) {
        lastGreenKeyAt = now;
        if (!isContainerOpen()) {
          openContainer();
        } else {
          closeContainer();
        }
      }
      return false;
    }

    const nativeColorGesture = parseNativeColorGestureEvent(evt);
    if (nativeColorGesture) {
      consumeShortcutEvent(evt);
      if (evt.type === 'keydown' && !evt.repeat && !menuOpen) {
        const action =
          buttonMappings[nativeColorGesture.color][nativeColorGesture.gesture];
        executeButtonAction(action);
      }
      return false;
    }

    if (!nativeColorSupport.nativeColor) {
      const rawColor = parseRawColorKeyEvent(evt);
      if (rawColor === 'red' || rawColor === 'yellow') {
        if (evt.type === 'keyup' && handledRawColorKey === rawColor) {
          handledRawColorKey = null;
          consumeShortcutEvent(evt);
          return false;
        }
        if (evt.type === 'keypress' && handledRawColorKey === rawColor) {
          consumeShortcutEvent(evt);
          return false;
        }
        if (!menuOpen) {
          const action = buttonMappings[rawColor].short;
          if (action && action !== 'unassigned' && action !== 'visualizer' && action !== 'screen_off') {
            if (evt.type === 'keydown' && !evt.repeat && executeButtonAction(action)) {
              handledRawColorKey = rawColor;
              consumeShortcutEvent(evt);
              return false;
            }
          }
        }
      }
    }

    const digit = !menuOpen ? parseDigitKeyEvent(evt) : null;
    if (digit !== null) {
      const action = buttonMappings[digit];
      if (action && action !== 'unassigned') {
        if (evt.type === 'keyup' && handledDigitKey === digit) {
          handledDigitKey = null;
          consumeShortcutEvent(evt);
          return false;
        }
        if (evt.type === 'keypress' && handledDigitKey === digit) {
          consumeShortcutEvent(evt);
          return false;
        }
        if (
          evt.type === 'keydown' &&
          !evt.repeat &&
          !isDigitShortcutSuppressed(evt, document, window) &&
          executeButtonAction(action)
        ) {
          handledDigitKey = digit;
          consumeShortcutEvent(evt);
          return false;
        }
      }
    }

    if (
      evt.type === 'keydown' &&
      evt.charCode == 0 &&
      evt.keyCode == 187
    ) {
      // char '='
      if (!isContainerOpen()) {
        openContainer();
        evt.preventDefault();
        evt.stopPropagation();
      } else {
        closeContainer();
        evt.preventDefault();
        evt.stopPropagation();
      }
    }
    return true;
  };

  // Red, Green, Yellow, Blue
  // 403, 404, 405, 406
  // ---, 172, 170, 191
  document.addEventListener('keydown', eventHandler, true);
  document.addEventListener('keypress', eventHandler, true);
  document.addEventListener('keyup', eventHandler, true);
  // YouTube's visible player controls can reclaim focus after handling a key.
  // While our menu is open, keep focus modal and restore the last menu item.
  document.addEventListener('focus', guardMenuFocus, true);

  setTimeout(() => {
    showNotification(text('openHint'), 3000, 'green');
  }, 2000);
}

export function showNotification(text, time = 3000, variant = 'yellow') {
  console.info('Show notification: ' + text);
  if (!document.querySelector('.ytaf-notification-container')) {
    console.info('Adding notification container');
    const c = document.createElement('div');
    c.classList.add('ytaf-notification-container');
    document.body.appendChild(c);
  }

  const elm = document.createElement('div');
  const elmInner = document.createElement('div');
  elmInner.textContent = text;
  elmInner.classList.add('message');
  elmInner.classList.add(`message-${variant}`);
  elmInner.classList.add('message-hidden');
  elm.appendChild(elmInner);
  const notificationContainer = document.querySelector('.ytaf-notification-container');
  if (!notificationContainer) return;
  notificationContainer.appendChild(elm);

  setTimeout(() => {
    elmInner.classList.remove('message-hidden');
  }, 100);
  setTimeout(() => {
    elmInner.classList.add('message-hidden');
    setTimeout(() => {
      if (elm.parentNode) elm.parentNode.removeChild(elm);
    }, 1000);
  }, time);
}
