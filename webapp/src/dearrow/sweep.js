// Ported from NicholasBly/youtube-webos (GPL-3.0), upstream ff1c93e97d5059b4e206a1de57aab6a933676033.
// DeArrow on screen: the rendered tiles brought in line with what is decided
// for their videos, or put back to YouTube's own. A tile is matched to its
// video by the thumbnail it shows (YouTube's URL carries the id, DeArrow's
// small copies are looked up), and only text or images this feature wrote
// are ever put back. The DeArrow badge YouTube draws from the responses
// (tiles.js) gets the logo here, or is hidden while the badge is off.
import { configRead } from './config-adapter.js';
import { SELECTORS } from './selectors.js';
import { VIDEO_ID_RE, BADGE_MARK, CACHE_LIMIT } from './constants.js';
const logoUrl = '';
import './dearrow.css';
import { videos } from './state.js';
import { thumbOwner } from './thumbs.js';

// The URL inside a CSS background-image value (double-quoted, single-quoted, or unquoted).
const BACKGROUND_URL_RE = /url\(["']?([^"')]+)["']?\)/;

/**
 * Replaces an element's text, editing its one text node where it has one: the
 * renderer keeps a handle on that node and reuses the tile for other videos.
 */
function setText(el, text) {
  const first = el.firstChild;
  if (first && first.nodeType === 3 && !first.nextSibling) first.nodeValue = text;
  else el.textContent = text;
}

/** Extracts the videoId and thumbnail URL from a rendered tile's thumbnail container. */
function extractThumbInfo(thumbEl) {
  if (!thumbEl) return null;
  const background = thumbEl.style ? thumbEl.style.backgroundImage : '';
  if (background) {
    const shown = BACKGROUND_URL_RE.exec(background);
    const thumbUrl = shown ? shown[1] : null;
    const owner = thumbUrl && thumbOwner(thumbUrl);
    const match = owner ? null : VIDEO_ID_RE.exec(thumbUrl || background);
    const videoId = owner || (match && match[1]) || null;
    if (videoId) return { videoId, thumbUrl, imgEl: null };
  }
  const imgEl = typeof thumbEl.querySelector === 'function' ? thumbEl.querySelector('img') : null;
  const src = imgEl && imgEl.src;
  if (src) {
    const owner = thumbOwner(src);
    const match = owner ? null : VIDEO_ID_RE.exec(src);
    const videoId = owner || (match && match[1]) || null;
    if (videoId) return { videoId, thumbUrl: src, imgEl };
  }
  return null;
}

/** Registers a rendered DOM tile in `videos` if not already known. */
function seedTile(tile, info) {
  if (videos.has(info.videoId) || videos.size >= CACHE_LIMIT) return false;
  const titleEl = tile.querySelector(SELECTORS.TILE_TITLE);
  videos.set(info.videoId, {
    original: titleEl ? titleEl.textContent : null,
    originalThumb: info.thumbUrl || null,
    duration: null,
    raw: null,
    fetched: false,
    fetching: null,
    title: null,
    thumb: null,
    resolved: false,
    shownTitle: null,
    shownThumb: null,
    crowdTitle: false,
    crowdThumb: false,
    tiles: null
  });
  return true;
}

/**
 * Discovers all video tiles currently rendered on screen (e.g. when DeArrow is
 * toggled ON after the page already loaded) and seeds unknown ones into `videos`.
 * Returns visible video IDs in screen order.
 */
export function seedVisibleTiles() {
  const tiles = document.querySelectorAll(SELECTORS.TILE);
  const visible = [];
  const seen = new Set();
  for (let i = 0; i < tiles.length; i++) {
    const thumbEl = tiles[i].querySelector(SELECTORS.THUMBNAIL_TILE);
    const info = extractThumbInfo(thumbEl);
    if (!info) continue;
    seedTile(tiles[i], info);
    if (!seen.has(info.videoId)) {
      seen.add(info.videoId);
      visible.push(info.videoId);
    }
  }
  return visible;
}

/** One tile's thumbnail: DeArrow's on top (`want`), or YouTube's back when DeArrow put one there. */
function sweepThumb(thumbEl, video, want, info) {
  if (info && info.imgEl && !(thumbEl.style && thumbEl.style.backgroundImage)) {
    const currentSrc = info.imgEl.src || '';
    if (want) {
      if (!video.originalThumb && currentSrc && currentSrc !== want) {
        video.originalThumb = currentSrc;
      }
      if (currentSrc !== want) info.imgEl.src = want;
      video.shownThumb = want;
    } else if (
      video.shownThumb &&
      video.originalThumb &&
      currentSrc.indexOf(video.shownThumb) !== -1
    ) {
      info.imgEl.src = video.originalThumb;
      video.shownThumb = null;
    }
    return;
  }

  const background = thumbEl.style.backgroundImage;
  if (want) {
    if (!video.originalThumb && info && info.thumbUrl && info.thumbUrl !== want) {
      video.originalThumb = info.thumbUrl;
    }
    // On top, not just present: Max Thumbnail Quality can layer an upgraded
    // original over whatever the tile shows.
    const at = background.indexOf(want);
    if (at === -1 || at > 5) thumbEl.style.backgroundImage = `url("${want}")`;
    video.shownThumb = want;
  } else if (
    video.shownThumb &&
    video.originalThumb &&
    background.indexOf(video.shownThumb) !== -1
  ) {
    thumbEl.style.backgroundImage = `url("${video.originalThumb}")`;
    video.shownThumb = null;
  }
}

/** One tile's title: DeArrow's (`want`), or YouTube's back when the text is still DeArrow's. */
function sweepTitle(titleEl, video, want) {
  if (want) {
    if (!video.original && titleEl.textContent && titleEl.textContent !== want) {
      video.original = titleEl.textContent;
    }
    if (titleEl.textContent !== want) setText(titleEl, want);
    video.shownTitle = want;
  } else if (video.shownTitle && video.original && titleEl.textContent === video.shownTitle) {
    setText(titleEl, video.original);
    video.shownTitle = null;
  }
}

const BADGE_CLASS = 'ytaf-dearrow-badge';

/**
 * The DeArrow badges YouTube drew in a tile (the text BADGE_MARK): the logo
 * drawn over the mark, or with `hide` the whole badge hidden (DeArrow or its
 * badge switched off, until YouTube draws the tile again without it).
 */
function sweepBadges(tile, hide) {
  const meta = tile.querySelector(SELECTORS.TILE_METADATA);
  if (!meta) return;
  const elements = meta.getElementsByTagName('*');
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i];
    if (el.firstElementChild || el.textContent !== BADGE_MARK) continue;
    // The badge itself: the highest element that holds the mark and nothing else.
    let badge = el;
    while (
      badge.parentNode &&
      badge.parentNode !== meta &&
      badge.parentNode.textContent === BADGE_MARK
    ) {
      badge = badge.parentNode;
    }
    badge.style.display = hide ? 'none' : '';
    if (!el.classList.contains(BADGE_CLASS)) {
      el.classList.add(BADGE_CLASS);
      if (logoUrl) el.style.backgroundImage = `url("${logoUrl}")`;
    }
  }
}

/**
 * Brings every rendered tile in line with what is decided for its video; with
 * `restoreAll`, puts back every original this feature replaced (DeArrow off).
 */
export function sweepTiles(restoreAll, onDiscovered) {
  if (restoreAll && videos.size === 0) return;
  const tiles = document.querySelectorAll(SELECTORS.TILE);
  const hideBadges = restoreAll || !configRead('dearrowShowBadge');
  const discovered = [];
  for (let i = 0; i < tiles.length; i++) {
    sweepBadges(tiles[i], hideBadges);
    const thumbEl = tiles[i].querySelector(SELECTORS.THUMBNAIL_TILE);
    const info = extractThumbInfo(thumbEl);
    if (!info) continue;
    const video = videos.get(info.videoId);
    if (!video) {
      if (!restoreAll && seedTile(tiles[i], info)) {
        discovered.push(info.videoId);
      }
      continue;
    }
    sweepThumb(thumbEl, video, restoreAll ? null : video.thumb, info);
    const titleEl = tiles[i].querySelector(SELECTORS.TILE_TITLE);
    if (titleEl) sweepTitle(titleEl, video, restoreAll ? null : video.title);
  }
  if (discovered.length && typeof onDiscovered === 'function') {
    onDiscovered(discovered);
  }
}
