import { configRead } from './config';
import { showNotification } from './ui';
import { text } from './languages/index.js';
import {
  sponsorBlockCategories as categories,
  sponsorBlockCategoryConfig as categoryConfig,
  sponsorBlockCategoryColors as categoryColors
} from './sponsorblock-categories.js';
import { getSponsorBlockSkipTarget } from './sponsorblock-skip-target.mjs';
import { segmentsForVideo, skipSegmentsUrl } from './sponsorblock-request.mjs';

import {
  ACTIONS_KEY, EXCLUSIONS_KEY, categoryAction, currentChannel, playbackVideoId,
  channelAllowsSkip, segmentKey, eligibleSegments
} from './sponsorblock-policy.mjs';
import { isNativeBackgroundOverlayActive } from './visualizer-auto-start-controller.mjs';

const sponsorblockAPI = 'https://sponsor.ajay.app/api';
const markerAttribute = 'data-ytaf-sponsorblock-marker';
const markerContainerAttribute = 'data-ytaf-sponsorblock-container';

let controller = null;

export function userScriptStartSponsorBlock() {
  if (controller) return;

  controller = new SponsorBlockController();
  window.sponsorblock = controller;
  controller.start();
}

function categoryLabel(category) {
  return text('sponsorBlock', category);
}

function actionFor(category) {
  return categoryAction(configRead(ACTIONS_KEY), category, configRead(categoryConfig[category]));
}

function enabledCategories() {
  return categories.filter(category => actionFor(category) !== 'off');
}

function getCurrentVideoId() {
  return playbackVideoId(window, document);
}

function getVideoDuration(video, segments) {
  if (video && Number.isFinite(video.duration) && video.duration > 0) {
    return video.duration;
  }

  const responseDuration = Number(window.ytInitialPlayerResponse?.videoDetails?.lengthSeconds);
  if (Number.isFinite(responseDuration) && responseDuration > 0) {
    return responseDuration;
  }

  return segments.reduce((duration, segment) => Math.max(duration, segment.segment[1]), 0);
}

function normalizeSegments(results, videoId) {
  if (!results) return [];

  let segments = [];
  if (Array.isArray(results)) {
    if (results[0]?.segment) {
      segments = results;
    } else {
      const match = results.find((entry) => entry.videoID === videoId);
      segments = Array.isArray(match?.segments) ? match.segments : [];
    }
  } else if (Array.isArray(results.segments)) {
    segments = results.segments;
  }

  const allowed = enabledCategories();
  return segments
    .filter((entry) => {
      if (!entry || !Array.isArray(entry.segment) || entry.segment.length < 2) return false;
      if (entry.actionType && entry.actionType !== 'skip') return false;
      if (!allowed.includes(entry.category)) return false;

      const start = Number(entry.segment[0]);
      const end = Number(entry.segment[1]);
      return Number.isFinite(start) && Number.isFinite(end) && end > start;
    })
    .map((entry) => ({
      ...entry,
      segment: [Number(entry.segment[0]), Number(entry.segment[1])]
    }))
    .sort((a, b) => a.segment[0] - b.segment[0]);
}

function extractHighlightTime(results, videoId) {
  if (!results) return null;

  let segments = [];
  if (Array.isArray(results)) {
    if (results[0]?.segment) {
      segments = results;
    } else {
      const match = results.find((entry) => entry.videoID === videoId);
      segments = Array.isArray(match?.segments) ? match.segments : [];
    }
  } else if (Array.isArray(results.segments)) {
    segments = results.segments;
  }

  for (let i = 0; i < segments.length; i += 1) {
    const entry = segments[i];
    if (
      entry &&
      entry.category === 'poi_highlight' &&
      entry.actionType === 'poi' &&
      Array.isArray(entry.segment) &&
      entry.segment.length >= 1
    ) {
      const time = Number(entry.segment[0]);
      if (Number.isFinite(time) && time >= 0) {
        return time;
      }
    }
  }

  return null;
}

function requestJSON(url, onSuccess, onFailure) {
  const xhr = new XMLHttpRequest();
  xhr.open('GET', url, true);
  xhr.timeout = 8000;
  xhr.onload = () => {
    const body = xhr.responseText || '';
    if (xhr.status === 404) {
      onSuccess([]);
      return;
    }
    if (xhr.status < 200 || xhr.status >= 300) {
      onFailure(new Error(`SponsorBlock returned ${xhr.status}`), xhr.status, body);
      return;
    }

    try {
      onSuccess(JSON.parse(body), xhr.status, body);
    } catch (err) {
      onFailure(err, xhr.status, body);
    }
  };
  xhr.onerror = () => onFailure(new Error('SponsorBlock request failed'), xhr.status);
  xhr.ontimeout = () => onFailure(new Error('SponsorBlock request timed out'), xhr.status);
  xhr.send();
}

function isSponsorBlockMarkerNode(node) {
  if (!node || node.nodeType !== 1) return false;

  return Boolean(
    node.hasAttribute?.(markerContainerAttribute) ||
    node.hasAttribute?.(markerAttribute) ||
    node.closest?.(`[${markerContainerAttribute}]`)
  );
}

// Nur das eigene Einfügen ignorieren. Wird der Container von YouTube entfernt,
// muss die Mutation verarbeitet werden, damit er am neuen DOM-Knoten wieder erscheint.
function isOnlySponsorBlockMarkerAddition(mutation) {
  if (mutation.type !== 'childList') return false;

  const addedNodes = Array.prototype.slice.call(mutation.addedNodes || []);
  const removedNodes = Array.prototype.slice.call(mutation.removedNodes || []);

  return (
    addedNodes.length > 0 &&
    removedNodes.length === 0 &&
    addedNodes.every(isSponsorBlockMarkerNode)
  );
}

function getClosest(element, selector) {
  if (!element || element.nodeType !== 1) return null;
  if (element.closest) return element.closest(selector);

  const matches =
    element.matches ||
    element.webkitMatchesSelector ||
    element.mozMatchesSelector ||
    element.msMatchesSelector;

  let current = element;
  while (current && current.nodeType === 1) {
    if (matches && matches.call(current, selector)) return current;
    current = current.parentNode;
  }

  return null;
}

function getMarkerHost(progressBar, track) {
  // Marker direkt im Track verankern. Der aeussere Wrapper verliert sein
  // inline "position: relative", sobald YouTube die Leiste neu rendert; die
  // absolut positionierten Marker springen dann an eine falsche Stelle.
  // Im Track selbst ist der Versatz konstant 0/0.
  if (track) return track;
  return getClosest(progressBar, 'ytlr-multi-markers-player-bar-renderer') || progressBar;
}

// Volle Breite der Fortschrittsleiste. Aktuelle YouTube-TV-Builds liefern
// kein "segment" mehr, sondern "cue-ranges" bzw. "slider" mit gleicher
// Geometrie. Reihenfolge = Prioritaet, damit aeltere DOMs unveraendert bleiben.
const TRACK_IDOM_KEYS = ['segment', 'cue-ranges', 'slider'];

function findTrackElement(progressBar) {
  const children = progressBar.children || [];

  for (let keyIndex = 0; keyIndex < TRACK_IDOM_KEYS.length; keyIndex += 1) {
    const trackKey = TRACK_IDOM_KEYS[keyIndex];

    // Der aktuelle YouTube-DOM:
    // progress-bar enthält den Track als direktes Kind.
    for (let childIndex = 0; childIndex < children.length; childIndex += 1) {
      if (children[childIndex].getAttribute?.('idomkey') === trackKey) {
        return children[childIndex];
      }
    }

    // Fallback, falls YouTube noch einen Wrapper ergänzt.
    const nested = progressBar.querySelector(`[idomkey="${trackKey}"]`);
    if (nested) return nested;
  }

  return null;
}

function findProgressBarParts() {
  const selectors = [
    'ytlr-multi-markers-player-bar-renderer',
    'ytlr-multi-markers-player-bar-renderer [idomkey="progress-bar"]',
    '[idomkey="progress-bar"].afTAdb',
    '[idomkey="progress-bar"]'
  ];

  const visited = [];
  let fallback = null;

  for (let selectorIndex = 0; selectorIndex < selectors.length; selectorIndex += 1) {
    const progressBars = document.querySelectorAll(selectors[selectorIndex]);

    for (let barIndex = 0; barIndex < progressBars.length; barIndex += 1) {
      const progressBar = progressBars[barIndex];
      if (visited.includes(progressBar)) continue;
      visited.push(progressBar);

      const segment = findTrackElement(progressBar);
      if (!segment) continue;

      const rect = progressBar.getBoundingClientRect();
      const result = { progressBar, segment };

      if (!fallback) fallback = result;

      if (
        (progressBar.offsetWidth || rect.width) > 0 &&
        (progressBar.offsetHeight || rect.height) > 0
      ) {
        return result;
      }
    }
  }

  return fallback;
}

class SponsorBlockController {
  video = null;
  active = true;
  videoID = null;
  segments = [];
  highlightTime = null;
  skippableCategories = [];
  fetchStatus = 'idle';
  fetchError = '';
  responseCount = 'n/a';
  lastStatus = 'n/a';
  requestUrl = '';
  lastBody = '';
  lastSkipText = 'none';
  markerStatus = 'none';
  domObserver = null;
  progressBar = null;
  progressSegment = null;
  overlay = null;
  markerHost = null;
  markerNodes = [];
  lastMarkerFrameHash = null;
  markerCheckFrame = null;
  isProcessing = false;
  attachVideoTimeout = null;
  nextSkipTimeout = null;
  nextSkipDeadline = null;
  skipPollInterval = null;
  skipHandler = null;
  markerHandler = null;
  hashChangeHandler = null;
  navigateFinishHandler = null;
  configChangeHandler = null;
  uiVisibilityChangeHandler = null;
  requestToken = 0;
  skipped = {};
  prompted = {};
  pendingPrompt = null;
  promptNode = null;
  promptUiBlocked = false;

  start() {
    this.syncVideoState();
    this.startSkipPoller();
    if (configRead('enableSponsorBlock')) this.observePlayerUI();
    this.hashChangeHandler = () => this.syncVideoState();
    this.navigateFinishHandler = () => this.syncVideoState();
    window.addEventListener('hashchange', this.hashChangeHandler, true);
    document.addEventListener('yt-navigate-finish', this.navigateFinishHandler, true);
    this.configChangeHandler = (event) => {
      const key = event?.detail?.key;
      if (key !== 'enableSponsorBlock' && key !== ACTIONS_KEY && key !== EXCLUSIONS_KEY && !Object.values(categoryConfig).includes(key)) return;

      // Reload the current video so enabled categories, markers and skipping agree.
      this.clearPrompt();
      const currentVideoId = getCurrentVideoId();
      if (configRead('enableSponsorBlock') && currentVideoId) {
        this.loadVideo(currentVideoId);
        this.attachVideo();
      } else this.reset();
    };
    document.addEventListener('ytaf-config-changed', this.configChangeHandler, true);
    this.uiVisibilityChangeHandler = (event) => {
      this.promptUiBlocked = Boolean(event.detail?.open);
      if (this.promptUiBlocked) this.clearPrompt();
    };
    document.addEventListener('ytaf-ui-visibility-changed', this.uiVisibilityChangeHandler);
  }

  destroy() {
    this.clearPrompt();
    this.active = false;
    this.requestToken += 1;

    if (this.domObserver) {
      this.domObserver.disconnect();
      this.domObserver = null;
    }
    if (this.markerCheckFrame !== null) {
      window.cancelAnimationFrame(this.markerCheckFrame);
      this.markerCheckFrame = null;
    }
    this.progressBar = null;
    this.progressSegment = null;
    this.removeOverlay();

    this.cancelSkipTimer();
    if (this.skipPollInterval) {
      window.clearInterval(this.skipPollInterval);
      this.skipPollInterval = null;
    }
    if (this.attachVideoTimeout) {
      window.clearTimeout(this.attachVideoTimeout);
      this.attachVideoTimeout = null;
    }
    if (this.video) {
      this.video.removeEventListener('play', this.skipHandler);
      this.video.removeEventListener('pause', this.skipHandler);
      this.video.removeEventListener('timeupdate', this.skipHandler);
      this.video.removeEventListener('durationchange', this.skipHandler);
      if (this.markerHandler) {
        this.video.removeEventListener('durationchange', this.markerHandler);
        this.video.removeEventListener('loadedmetadata', this.markerHandler);
      }
      this.video = null;
    }
    if (this.hashChangeHandler) {
      window.removeEventListener('hashchange', this.hashChangeHandler, true);
      this.hashChangeHandler = null;
    }
    if (this.navigateFinishHandler) {
      document.removeEventListener('yt-navigate-finish', this.navigateFinishHandler, true);
      this.navigateFinishHandler = null;
    }
    if (this.configChangeHandler) {
      document.removeEventListener('ytaf-config-changed', this.configChangeHandler, true);
      this.configChangeHandler = null;
    }
    if (this.uiVisibilityChangeHandler) {
      document.removeEventListener('ytaf-ui-visibility-changed', this.uiVisibilityChangeHandler);
      this.uiVisibilityChangeHandler = null;
    }
  }

  syncVideoState() {
    if (!configRead('enableSponsorBlock')) {
      this.reset();
      return;
    }

    const nextVideoId = getCurrentVideoId();
    if (!nextVideoId) {
      if (this.videoID) this.reset();
      return;
    }

    if (nextVideoId !== this.videoID) this.loadVideo(nextVideoId);
    this.attachVideo();
  }

  reset() {
    this.clearPrompt();
    this.prompted = {};
    this.requestToken += 1;
    this.videoID = null;
    this.segments = [];
    this.highlightTime = null;
    this.skippableCategories = [];
    this.fetchStatus = 'disabled';
    this.fetchError = '';
    this.responseCount = 'n/a';
    this.lastStatus = 'n/a';
    this.requestUrl = '';
    this.lastBody = '';
    this.lastSkipText = 'none';
    this.markerStatus = 'none';
    this.removeOverlay();
    this.progressBar = null;
    this.progressSegment = null;
    this.skipped = {};

    if (this.domObserver) {
      this.domObserver.disconnect();
      this.domObserver = null;
    }
    if (this.markerCheckFrame !== null) {
      window.cancelAnimationFrame(this.markerCheckFrame);
      this.markerCheckFrame = null;
    }
    this.cancelSkipTimer();
  }

  observePlayerUI() {
    if (this.domObserver) {
      this.domObserver.disconnect();
      this.domObserver = null;
    }

    const observeTarget = document.body || document.documentElement;
    if (!observeTarget) {
      this.markerStatus = 'waiting-for-document';
      return;
    }

    this.domObserver = new MutationObserver((mutations) => {
      if (this.isProcessing || !this.active) return;

      let shouldCheck = false;

      for (const mutation of mutations) {
        // Das eigene Einfügen darf keinen neuen Durchlauf auslösen.
        if (isOnlySponsorBlockMarkerAddition(mutation)) continue;

        if (mutation.type === 'childList') {
          shouldCheck = true;
          break;
        }
        if (mutation.type === 'attributes') {
          const playerBar = getClosest(this.progressBar, 'ytlr-progress-bar');
          if (mutation.target === this.progressBar || mutation.target === playerBar) {
            shouldCheck = true;
            break;
          }
        }
      }

      if (shouldCheck) this.queueProgressBarCheck();
    });

    this.domObserver.observe(observeTarget, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['class', 'style', 'hidden']
    });

    this.checkForProgressBar();
  }

  queueProgressBarCheck() {
    if (this.markerCheckFrame !== null || !this.active) return;

    this.markerCheckFrame = window.requestAnimationFrame(() => {
      this.markerCheckFrame = null;
      if (!this.active || this.isProcessing) return;

      this.isProcessing = true;
      try {
        if (this.videoID && this.video && this.video.isConnected === false) this.attachVideo();
        this.checkForProgressBar();
      } finally {
        this.isProcessing = false;
      }
    });
  }

  stopMarkerObserver() {
    if (this.domObserver) {
      this.domObserver.disconnect();
      this.domObserver = null;
    }
    if (this.markerCheckFrame !== null) {
      window.cancelAnimationFrame(this.markerCheckFrame);
      this.markerCheckFrame = null;
    }
  }

  removeOverlay() {
    this.markerNodes.forEach((marker) => marker.parentNode?.removeChild(marker));
    this.markerNodes = [];
    this.markerHost = null;
    this.lastMarkerFrameHash = null;
    this.overlay = null;
  }

  syncOverlayWithSegment() {
    if (!this.markerNodes.length || !this.progressSegment || !this.markerHost) return;

    const duration = getVideoDuration(this.video, this.segments);
    if (!duration) return;

    const hostRect = this.markerHost.getBoundingClientRect();
    const segmentRect = this.progressSegment.getBoundingClientRect();
    const frame = {
      left: Math.round(segmentRect.left - hostRect.left),
      top: Math.round(segmentRect.top - hostRect.top),
      width: Math.round(segmentRect.width),
      height: Math.max(2, Math.round(segmentRect.height))
    };
    const frameHash = `${frame.left}:${frame.top}:${frame.width}:${frame.height}`;
    if (frameHash === this.lastMarkerFrameHash) return;

    this.lastMarkerFrameHash = frameHash;
    this.markerNodes.forEach((marker, index) => {
      const segment = this.segments[index];
      if (!marker || !segment) return;

      const startRatio = Math.max(0, Math.min(1, segment.segment[0] / duration));
      const endRatio = Math.max(startRatio, Math.min(1, segment.segment[1] / duration));
      marker.style.setProperty('left', `${Math.round(frame.left + frame.width * startRatio)}px`, 'important');
      marker.style.setProperty(
        'width',
        `${Math.max(2, Math.round(frame.width * Math.max(0.0018, endRatio - startRatio)))}px`,
        'important'
      );
      marker.style.setProperty('top', `${frame.top}px`, 'important');
      marker.style.setProperty('height', `${frame.height}px`, 'important');
    });
  }

  findExistingOverlay(progressBar) {
    const host = getMarkerHost(progressBar, this.progressSegment);
    const connected =
      this.markerNodes.length &&
      this.markerHost === host &&
      this.markerNodes.every((marker) => marker.isConnected && marker.parentNode === host);
    return connected ? this.markerNodes[0] : null;
  }

  checkForProgressBar() {
    // Der TV-Client hält während Overlay-Animationen mehrere kurzlebige
    // Fortschrittsleisten im DOM. Solange unser v1-Host noch verbunden ist,
    // darf die Suche nicht auf einen davon umspringen.
    const hasConnectedMarkers =
      this.markerNodes.length &&
      this.markerHost?.isConnected &&
      this.progressBar?.isConnected &&
      this.progressSegment?.isConnected &&
      this.markerNodes.every((marker) => marker.isConnected && marker.parentNode === this.markerHost);
    if (hasConnectedMarkers) {
      this.syncOverlayWithSegment();
      this.markerStatus = `rendered ${this.markerNodes.length}`;
      return;
    }

    const parts = findProgressBarParts();
    if (!parts) {
      this.progressBar = null;
      this.progressSegment = null;
      this.markerStatus = 'waiting-for-progress-bar';
      return;
    }

    this.progressBar = parts.progressBar;
    this.progressSegment = parts.segment;

    const existingOverlay = this.findExistingOverlay(this.progressBar);
    if (existingOverlay) {
      this.overlay = existingOverlay;
      this.syncOverlayWithSegment();
      this.markerStatus = `rendered ${this.markerNodes.length}`;
      return;
    }

    this.removeOverlay();
    this.drawOverlay();
  }

  attachVideo() {
    if (this.attachVideoTimeout) {
      window.clearTimeout(this.attachVideoTimeout);
      this.attachVideoTimeout = null;
    }

    const nextVideo = document.querySelector('video');
    if (!nextVideo) {
      this.attachVideoTimeout = window.setTimeout(() => this.attachVideo(), 100);
      return;
    }

    if (nextVideo === this.video) {
      this.startSkipPoller();
      this.scheduleSkip();
      return;
    }

    if (this.video) {
      this.video.removeEventListener('play', this.skipHandler);
      this.video.removeEventListener('pause', this.skipHandler);
      this.video.removeEventListener('timeupdate', this.skipHandler);
      this.video.removeEventListener('durationchange', this.skipHandler);
      if (this.markerHandler) {
        this.video.removeEventListener('durationchange', this.markerHandler);
        this.video.removeEventListener('loadedmetadata', this.markerHandler);
      }
    }

    this.clearPrompt();
    this.video = nextVideo;
    this.skipHandler = () => this.scheduleSkip();
    this.markerHandler = () => this.queueProgressBarCheck();
    this.video.addEventListener('play', this.skipHandler);
    this.video.addEventListener('pause', this.skipHandler);
    this.video.addEventListener('timeupdate', this.skipHandler);
    this.video.addEventListener('durationchange', this.skipHandler);
    this.video.addEventListener('durationchange', this.markerHandler);
    this.video.addEventListener('loadedmetadata', this.markerHandler);
    this.startSkipPoller();
    this.scheduleSkip();
  }

  loadVideo(videoId) {
    this.clearPrompt();
    this.prompted = {};
    this.cancelSkipTimer();
    const requestToken = ++this.requestToken;
    this.videoID = videoId;
    this.segments = [];
    this.highlightTime = null;
    this.skipped = {};
    this.fetchStatus = 'fetching';
    this.fetchError = '';
    this.responseCount = 'n/a';
    this.lastStatus = 'n/a';
    this.lastBody = '';
    this.lastSkipText = 'none';
    this.markerStatus = 'none';
    this.removeOverlay();
    this.progressBar = null;
    this.progressSegment = null;

    const requestCategories = [...enabledCategories(), 'poi_highlight'];
    this.requestUrl = skipSegmentsUrl(sponsorblockAPI, videoId, requestCategories);

    requestJSON(
      this.requestUrl,
      (results, status = 200) => {
        // The response also covers other videos; keep only the current one.
        const segments = segmentsForVideo(results, videoId);
        this.handleSegments(segments, status, JSON.stringify(segments), requestToken);
      },
      (err, status = 'n/a', body = '') => this.handleError(err, status, body, requestToken)
    );
  }

  handleSegments(results, status, body, requestToken) {
    if (requestToken !== this.requestToken || this.videoID !== getCurrentVideoId()) return;

    this.lastStatus = status;
    this.lastBody = String(body || '').substring(0, 180);
    this.responseCount = Array.isArray(results) ? results.length : results ? 1 : 0;
    this.segments = normalizeSegments(results, this.videoID);
    this.highlightTime = extractHighlightTime(results, this.videoID);
    this.skippableCategories = enabledCategories();
    this.fetchStatus = this.segments.length ? 'segments-loaded' : 'no-segments';
    this.fetchError = '';
    this.attachVideo();
    this.scheduleSkip();
    this.observePlayerUI();
  }

  handleError(err, status, body, requestToken) {
    if (requestToken !== this.requestToken || this.videoID !== getCurrentVideoId()) return;

    this.lastStatus = status;
    this.lastBody = String(body || '').substring(0, 180);
    this.fetchStatus = 'fetch-error';
    this.fetchError = err?.message || String(err);
    this.segments = [];
    this.highlightTime = null;
    console.warn('[SponsorBlock] fetch failed:', err);
  }

  drawOverlay() {
    if (!this.progressBar || !this.progressSegment || !this.segments.length) {
      this.markerStatus = this.segments.length ? 'waiting-for-progress-bar' : 'no-segments';
      return;
    }

    const existingOverlay = this.findExistingOverlay(this.progressBar);
    if (existingOverlay) {
      this.overlay = existingOverlay;
      this.syncOverlayWithSegment();
      this.markerStatus = `rendered ${this.markerNodes.length}`;
      return;
    }

    const duration = getVideoDuration(this.video, this.segments);
    if (!duration) {
      this.markerStatus = 'missing-duration';
      return;
    }

    const host = getMarkerHost(this.progressBar, this.progressSegment);
    if (!host) {
      this.markerStatus = 'waiting-for-stable-anchor';
      return;
    }

    const hostStyle = window.getComputedStyle(host);
    if (hostStyle.position === 'static') {
      host.style.setProperty('position', 'relative', 'important');
    }
    host.classList.add('ytaf-sponsorblock-marker-host');
    host.style.setProperty('overflow', 'visible', 'important');

    const hostRect = host.getBoundingClientRect();
    const trackRect = this.progressSegment.getBoundingClientRect();
    const frame = {
      left: Math.round(trackRect.left - hostRect.left),
      top: Math.round(trackRect.top - hostRect.top),
      width: Math.round(trackRect.width),
      height: Math.max(2, Math.round(trackRect.height))
    };

    if (!frame.width) {
      this.markerStatus = 'missing-progress-bar-width';
      return;
    }

    this.markerHost = host;
    this.lastMarkerFrameHash = `${frame.left}:${frame.top}:${frame.width}:${frame.height}`;

    let renderedCount = 0;

    this.segments.forEach((segmentData) => {
      const start = Math.max(0, segmentData.segment[0]);
      const end = Math.min(duration, segmentData.segment[1]);
      if (end <= start) return;

      const marker = document.createElement('div');
      marker.className = 'ytaf-sponsorblock-marker';
      marker.setAttribute(markerAttribute, 'true');
      marker.style.setProperty('position', 'absolute', 'important');
      marker.style.setProperty('display', 'block', 'important');
      marker.style.setProperty('pointer-events', 'none', 'important');
      marker.style.setProperty('z-index', '2147483646', 'important');
      marker.style.setProperty('opacity', '0.7', 'important');
      marker.style.setProperty('min-width', '2px', 'important');
      marker.style.setProperty('right', 'auto', 'important');
      marker.style.setProperty('bottom', 'auto', 'important');
      marker.style.setProperty('margin', '0', 'important');
      marker.style.setProperty('padding', '0', 'important');
      marker.style.setProperty('transform', 'none', 'important');
      marker.style.setProperty('-webkit-transform', 'none', 'important');
      marker.style.setProperty(
        'left',
        `${Math.round(frame.left + frame.width * (start / duration))}px`,
        'important'
      );
      marker.style.setProperty(
        'width',
        `${Math.max(2, Math.round(frame.width * Math.max(0.0018, (end - start) / duration)))}px`,
        'important'
      );
      marker.style.setProperty('top', `${frame.top}px`, 'important');
      marker.style.setProperty('height', `${frame.height}px`, 'important');
      marker.style.backgroundColor = categoryColors[segmentData.category] || '#ffff00';
      marker.title = categoryLabel(segmentData.category);
      marker.setAttribute('data-ytaf-video-id', this.videoID || '');
      host.appendChild(marker);
      this.markerNodes.push(marker);
      renderedCount += 1;
    });

    if (!renderedCount) {
      this.markerStatus = 'no-valid-markers';
      return;
    }

    this.overlay = this.markerNodes[0] || null;
    this.markerStatus = `rendered ${renderedCount}`;

    console.info(
      '[SponsorBlock] markers rendered:',
      renderedCount,
      'video:',
      this.videoID
    );
  }

  renderMarkers() {
    this.checkForProgressBar();
  }

  clearPrompt() {
    this.promptNode?.parentNode?.removeChild(this.promptNode);
    this.promptNode = null;
    this.pendingPrompt = null;
  }

  canSkip() {
    if (!this.videoID || !this.active || !configRead('enableSponsorBlock') || !this.video ||
        this.video.paused || this.video.ended || this.video.seeking ||
        this.videoID !== getCurrentVideoId()) return false;
    const exceptions = configRead(EXCLUSIONS_KEY);
    return !exceptions?.length || channelAllowsSkip(exceptions, currentChannel(window, document, this.videoID));
  }

  canPrompt() {
    if (this.promptUiBlocked || isNativeBackgroundOverlayActive(window)) return false;
    const focus = document.activeElement;
    if (focus?.closest?.('input, textarea, select, [contenteditable="true"], [role="textbox"]')) return false;
    return !Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"]')).some(node => {
      const style = window.getComputedStyle(node);
      return style.display !== 'none' && style.visibility !== 'hidden' &&
        node.getClientRects().length && node.getAttribute('aria-hidden') !== 'true';
    });
  }

  showPrompt(segment) {
    const button = document.createElement('button');
    button.className = 'ytaf-sponsorblock-prompt';
    button.tabIndex = -1;
    button.textContent = text('sponsorBlock', 'askSkip').replace('{category}', categoryLabel(segment.category));
    button.style.borderLeftColor = categoryColors[segment.category] || '#00d400';
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', event => {
      event.preventDefault();
      event.stopPropagation();
      this.confirmPrompt();
    });
    this.pendingPrompt = {segment, token: this.requestToken, video: this.video};
    this.promptNode = button;
    this.prompted[segmentKey(segment)] = true;
    document.body.appendChild(button);
  }

  confirmPrompt() {
    const pending = this.pendingPrompt;
    if (!pending) return false;
    const {segment, token, video} = pending;
    const time = this.video?.currentTime;
    this.clearPrompt();
    if (token !== this.requestToken || video !== this.video || !this.canSkip() ||
        !this.canPrompt() || actionFor(segment.category) !== 'ask' ||
        time < segment.segment[0] || time >= segment.segment[1] - 0.15) return false;
    return this.performSkip([segment]);
  }

  performSkip(segments) {
    const currentTime = this.video.currentTime;
    const end = Math.max(...segments.map(segment => segment.segment[1]));
    const target = getSponsorBlockSkipTarget(end, this.video.duration, currentTime);
    if (target === null || target <= currentTime) return false;
    segments.forEach(segment => { this.skipped[segmentKey(segment)] = true; });
    this.video.currentTime = target;
    this.lastSkipText = `${segments[0].category} ${currentTime.toFixed(1)}-${end.toFixed(1)}`;
    showNotification(`${text('sponsorBlock', 'skipping')} ${categoryLabel(segments[0].category)}`, 1600, 'yellow');
    return true;
  }

  skipCurrentSegment() {
    if (!this.canSkip()) return false;
    const {auto} = eligibleSegments(this.segments, this.video.currentTime, actionFor, this.skipped, this.prompted);
    return auto.length ? this.performSkip(auto) : this.confirmPrompt();
  }

  manualSkipOrHighlight() {
    if (!this.videoID || !this.active || !this.video || this.video.ended ||
        this.videoID !== getCurrentVideoId()) {
      return false;
    }
    if (this.pendingPrompt && this.confirmPrompt()) {
      return 'skipped';
    }
    const currentTime = Number(this.video.currentTime);
    if (Number.isFinite(currentTime)) {
      const matching = this.segments.filter(
        (segment) =>
          segment &&
          Array.isArray(segment.segment) &&
          currentTime >= segment.segment[0] &&
          currentTime < segment.segment[1] - 0.15
      );
      if (matching.length && this.performSkip(matching)) {
        return 'skipped';
      }
      if (Number.isFinite(this.highlightTime) && this.highlightTime >= 0) {
        const duration = Number(this.video.duration);
        const target =
          Number.isFinite(duration) && duration > 0
            ? Math.max(0, Math.min(duration - 0.1, this.highlightTime))
            : this.highlightTime;
        if (Math.abs(currentTime - target) >= 0.5) {
          this.video.currentTime = target;
          showNotification(text('sponsorBlock', 'highlightJump'), 1600, 'yellow');
          return 'highlight';
        }
      }
    }
    showNotification(text('sponsorBlock', 'noSegmentToSkip'), 1600, 'yellow');
    return 'none';
  }

  cancelSkipTimer() {
    if (this.nextSkipTimeout !== null) window.clearTimeout(this.nextSkipTimeout);
    this.nextSkipTimeout = null;
    this.nextSkipDeadline = null;
  }

  scheduleSkip() {
    if (!this.canSkip()) {
      this.cancelSkipTimer();
      this.clearPrompt();
      return;
    }
    const time = this.video.currentTime;
    if (this.pendingPrompt) {
      const [start, end] = this.pendingPrompt.segment.segment;
      if (time < start || time >= end - 0.15 || !this.canPrompt()) this.clearPrompt();
      else return;
    }
    const {ask, auto} = eligibleSegments(this.segments, time, actionFor, this.skipped, this.prompted);
    if (ask && this.canPrompt()) {
      this.cancelSkipTimer();
      this.showPrompt(ask);
      return;
    }
    if (auto.length) {
      this.cancelSkipTimer();
      if (this.performSkip(auto)) return;
    }

    const next = this.segments.find(segment =>
      actionFor(segment.category) === 'auto' && !this.skipped[segmentKey(segment)] &&
      segment.segment[0] > time);
    if (!next) { this.cancelSkipTimer(); return; }
    const delay = (next.segment[0] - time) * 1000 / Math.max(0.1, this.video.playbackRate || 1);
    const deadline = Date.now() + delay;
    if (this.nextSkipTimeout !== null && Math.abs(this.nextSkipDeadline - deadline) < 150) return;
    this.cancelSkipTimer();
    this.nextSkipDeadline = deadline;
    const token = this.requestToken;
    this.nextSkipTimeout = window.setTimeout(() => {
      this.nextSkipTimeout = null;
      this.nextSkipDeadline = null;
      if (token === this.requestToken) this.scheduleSkip();
    }, delay);
  }

  startSkipPoller() {
    if (this.skipPollInterval) return;

    this.skipPollInterval = window.setInterval(() => {
      try {
        if (!configRead('enableSponsorBlock')) return;
        const id = getCurrentVideoId();
        if (id !== this.videoID) this.syncVideoState();
        else if (id && this.segments.length) this.scheduleSkip();
      } catch (err) {
        console.warn('[SponsorBlock] skip poll failed:', err);
      }
    }, 250);
  }
}
