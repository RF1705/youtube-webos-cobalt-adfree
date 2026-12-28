// Ported from NicholasBly/youtube-webos (GPL-3.0), upstream ff1c93e97d5059b4e206a1de57aab6a933676033.
// DeArrow (https://dearrow.ajay.app): crowdsourced titles and thumbnails in
// place of clickbait ones, on the tiles of shelves and grids. Off by default;
// configured under General.
//
// A branding lookup takes a request per video, which the JSON.parse hook
// cannot wait for, so it works in two halves:
//   1. applyDeArrow() runs in the parse hook (adblock/parse-hook.js) and
//      writes what is already decided into every tile of the response, so
//      those render right the first time; videos not seen before are queued
//      for a lookup (lookup.js).
//   2. When a lookup lands, the tiles already on screen are patched
//      (sweep.js). Tiles are rebuilt as the user moves around, so the sweep
//      also follows every parse and key press.
// What is shown follows the extension: the top title or thumbnail unless it
// is the original or voted below zero (a locked one always wins), with the
// extension's own title formatter (src/vendor/dearrow).
import { configRead, configAddChangeListener } from './config-adapter.js';
import { CACHE_LIMIT, DEARROW_CONFIG_KEYS, SWEEP_DELAY } from './constants.js';
import { videos, nextGeneration } from './state.js';
import { forgetThumbs, thumbsFull, thumbOwner } from './thumbs.js';
import { patchResponseTiles, unpatchResponses, applyToVideo } from './tiles.js';
import { sweepTiles, seedVisibleTiles } from './sweep.js';
import { queueLookups, clearQueue, setChangeHandler } from './lookup.js';
import { log } from './log.js';

export { titleFormattingSupported } from './titles.js';

export const diagnostics = { responses: 0, videos: 0 };
let sweepTimer = null;

/** Reports DeArrow's title ownership state for a videoId so other title features defer to DeArrow. */
export function getDeArrowTitleStatus(videoId) {
  if (!configRead('enableDeArrow') || !configRead('dearrowCrowdTitles')) {
    return 'inactive';
  }
  const video = videos.get(videoId);
  if (!video) return 'unknown';
  if (!video.resolved) return 'pending';
  return video.title ? 'crowdsourced' : 'none';
}

function notifyDeArrowTitleUpdate(videoId) {
  if (
    typeof window !== 'undefined' &&
    typeof window.__ytafOnDeArrowTitleUpdate === 'function'
  ) {
    try {
      window.__ytafOnDeArrowTitleUpdate(videoId || null);
    } catch (err) {
      // Ignore listener errors.
    }
  }
}

if (typeof window !== 'undefined') {
  window.__ytafDeArrowTitleStatus = getDeArrowTitleStatus;
  window.__ytafDeArrowThumbOwner = thumbOwner;
}

/** Drops the sweep waiting for its moment. */
function cancelSweep() {
  clearTimeout(sweepTimer);
  sweepTimer = null;
}

/** Sweeps the rendered tiles SWEEP_DELAY from now, once however often it is asked. */
function scheduleSweep() {
  if (sweepTimer || !configRead('enableDeArrow')) return;
  sweepTimer = setTimeout(() => {
    sweepTimer = null;
    sweepTiles(false, queueLookups);
    notifyDeArrowTitleUpdate(null);
  }, SWEEP_DELAY);
}

/** Puts YouTube's own titles and thumbnails back on screen; a pending sweep would undo it. */
function restoreTiles() {
  cancelSweep();
  sweepTiles(true);
}

/**
 * Forgets everything (too many videos remembered, or DeArrow switched off):
 * originals back on screen and in the stored responses while they are still
 * known, then the videos, the queue and the thumbnails, whose blobs are freed.
 */
function wipe() {
  log.debug('Forgetting', videos.size, 'videos');
  restoreTiles();
  unpatchResponses();
  nextGeneration();
  videos.clear();
  clearQueue();
  forgetThumbs();
  notifyDeArrowTitleUpdate(null);
}

/**
 * The parse hook's step (adblock/parse-hook.js) for an InnerTube response:
 * its video tiles get what is decided, new videos are queued for a lookup,
 * and the rendered tiles are swept a moment later. Player responses carry no
 * tiles and are skipped.
 */
export function applyDeArrow(data, responseType) {
  if (!configRead('enableDeArrow') || !data || typeof data !== 'object' || responseType === 'PLAYER') return;
  // Before any patching: a wipe in the middle of a response would free blobs
  // this same response was just given.
  if (videos.size >= CACHE_LIMIT || thumbsFull()) wipe();
  const found = patchResponseTiles(data);
  diagnostics.responses++;
  diagnostics.videos += found.length;
  if (found.length) queueLookups(found);
  scheduleSweep();
}

/**
 * A DeArrow setting changed: everything is decided again (answers already
 * fetched are reused), visible screen tiles first, then remaining cached videos
 * newest first. Turned off, YouTube's own come back everywhere and everything
 * DeArrow kept goes with them: up to BLOB_BUDGET of thumbnail copies would
 * otherwise stay in memory for the rest of the session.
 */
function onSettingsChange() {
  if (!configRead('enableDeArrow')) {
    wipe();
    return;
  }
  nextGeneration();
  // Stored responses get the new output as they are parsed again.
  unpatchResponses();
  clearQueue();
  const ids = [];
  videos.forEach((video, videoId) => {
    ids.push(videoId);
  });
  // Seed tiles already visible on screen (e.g. when toggled ON after page load).
  const visible = seedVisibleTiles();
  const seen = new Set(visible);
  const ordered = visible.slice();
  for (let i = ids.length - 1; i >= 0; i--) {
    if (!seen.has(ids[i])) {
      seen.add(ids[i]);
      ordered.push(ids[i]);
    }
  }
  if (ordered.length) {
    queueLookups(ordered);
    scheduleSweep();
  } else {
    notifyDeArrowTitleUpdate(null);
  }
}

// A video decided: the tiles of the stored responses get it now, for the next
// time YouTube draws them, and the ones on screen with the sweep.
setChangeHandler((video, videoId) => {
  applyToVideo(video);
  scheduleSweep();
  if (!video.title) {
    notifyDeArrowTitleUpdate(videoId);
  }
});
DEARROW_CONFIG_KEYS.forEach((key) => {
  configAddChangeListener(key, onSettingsChange);
});

// Moving around is what makes the app build new tiles, so a key press is the
// cheapest sign that tiles may need patching again.
document.addEventListener(
  'keydown',
  () => {
    if (configRead('enableDeArrow')) scheduleSweep();
  },
  true
);
