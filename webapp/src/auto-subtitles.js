import { configRead } from './config.js';
import { currentVideoId } from './quality-preference.mjs';
import { ensureSubtitlesOn } from './subtitle-shortcut.js';

const POLL_MS = 500;
const MAX_POLLS = 20;

// Turns subtitles on once for each video when the user enabled the option.
export function installAutoSubtitles(win) {
  const doc = win && win.document;
  if (!doc || win.__ytafAutoSubtitlesInstalled) return false;
  win.__ytafAutoSubtitlesInstalled = true;

  let handledFor = null;
  let timer = null;

  function stop() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
  }

  function attempt(videoId, polls) {
    timer = null;
    if (currentVideoId(win) !== videoId) return;

    const result = ensureSubtitlesOn();
    if (result === 'done') {
      console.info('[ytaf] auto subtitles handled for', videoId);
      return;
    }
    if (polls + 1 >= MAX_POLLS) {
      console.warn('[ytaf] auto subtitles gave up for', videoId);
      return;
    }
    timer = setTimeout(() => attempt(videoId, polls + 1), POLL_MS);
  }

  function onPlayback() {
    if (!configRead('enableAutoSubtitles')) return;

    const videoId = currentVideoId(win);
    if (!videoId || videoId === handledFor) return;

    handledFor = videoId;
    stop();
    timer = setTimeout(() => attempt(videoId, 0), POLL_MS);
  }

  doc.addEventListener('playing', onPlayback, true);
  doc.addEventListener('loadeddata', onPlayback, true);
  doc.addEventListener(
    'ytaf-config-changed',
    (evt) => {
      if (evt && evt.detail && evt.detail.key === 'enableAutoSubtitles') {
        handledFor = null;
        stop();
        onPlayback();
      }
    },
    true
  );
  return true;
}
