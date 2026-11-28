import { configRead } from './config.js';
import { collectVideoTiles, rememberTile, patchTile } from './dearrow-tiles.mjs';
import { createBrandingClient } from './dearrow-api.mjs';

export function installDeArrowPreload() {
  if (window.__ytafDeArrow) return;
  const videos = new Map(), owners = new Map();
  const stats = { responses: 0, tiles: 0, requests: 0, errors: 0, lastError: '', titles: 0, thumbnails: 0, imageErrors: 0 };
  const enabled = () => Boolean(configRead('enableDeArrow'));
  const request = id => new Promise((resolve, reject) => {
    stats.requests++;
    const xhr = new XMLHttpRequest();
    const fail = reason => { stats.errors++; stats.lastError = reason; reject(new Error(reason)); };
    xhr.open('GET', 'https://sponsor.ajay.app/api/branding?videoID=' + encodeURIComponent(id), true);
    xhr.timeout = 8000;
    xhr.onload = () => {
      if (xhr.status === 404) return resolve(null);
      if (xhr.status !== 200) return fail('HTTP ' + xhr.status);
      try { resolve(JSON.parse(xhr.responseText)); } catch (_) { fail('Invalid JSON'); }
    };
    xhr.onerror = () => fail('Network/CORS error');
    xhr.ontimeout = () => fail('Timeout');
    xhr.onabort = () => fail('Aborted');
    xhr.send();
  });
  const get = createBrandingClient(request, Date.now, enabled);
  function notify() {
    if (typeof window.__ytafDeArrowSweep === 'function') window.__ytafDeArrowSweep();
  }
  function apply(video) {
    const title = enabled() && configRead('enableDeArrowTitles') && video.branding?.title || null;
    const thumb = enabled() && configRead('enableDeArrowThumbnails') && video.thumb || null;
    video.tiles.forEach(tile => patchTile(tile, title, thumb));
  }
  function ensure(id) {
    let v = videos.get(id);
    if (!v && videos.size < 500) { v = { id, tiles: [], original: null, originalThumb: null, branding: null, thumb: null }; videos.set(id, v); }
    return v;
  }
  function lookup(v) {
    if (!v || !enabled() || v.pending || Date.now() < (v.retryAt || 0)) return;
    v.pending = true;
    get(v.id).then(branding => {
      v.pending = false;
      v.retryAt = Date.now() + (branding ? 1800000 : 60000);
      v.branding = branding;
      if (!enabled()) return;
      apply(v); notify();
    });
  }
  window.__ytafDeArrow = { videos, owners, stats, ensure, lookup, apply, notify };
  window.__ytafDeArrowResponse = response => {
    if (!enabled()) return;
    stats.responses++;
    collectVideoTiles(response).forEach(tile => {
      stats.tiles++;
      const v = ensure(tile.id);
      if (!v) return;
      if (!v.tiles.some(t => t.title === tile.title && t.thumbnail === tile.thumbnail) && v.tiles.length < 32) {
        const rec = rememberTile(tile);
        v.tiles.push(rec);
        if (!v.original) v.original = rec.originalTitle;
        if (!v.originalThumb) v.originalThumb = rec.thumbnails?.[0]?.url;
      }
      apply(v); lookup(v);
    });
    notify();
  };
  document.addEventListener('ytaf-config-changed', event => {
    if (!['enableDeArrow','enableDeArrowTitles','enableDeArrowThumbnails'].includes(event.detail?.key)) return;
    videos.forEach(v => { apply(v); if (enabled()) lookup(v); });
    notify();
  });
}
