import { configRead } from './config.js';
import { createBrandingClient, thumbnailUrl, videoIdFromUrl } from './dearrow-api.mjs';
import './dearrow.css';

const cards = 'ytlr-tile-renderer, ytlr-video-renderer, ytlr-compact-video-renderer, ytlr-grid-video-renderer, ytlr-video-with-context-renderer, ytlr-lockup-view-model, ytlr-tile-view-model, ytd-video-renderer, ytd-rich-grid-media';
const titles = '[idomkey="title"], .ytlr-tile-renderer-title, .ytlr-tile-metadata-renderer-title, .ytlr-video-renderer-title, #video-title, [class*="tile-title"]';
const states = new Map();
let installed = false, observer, scheduled = false;
const enabled = () => Boolean(configRead('enableDeArrow'));
function request(id) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('GET', 'https://sponsor.ajay.app/api/branding?videoID=' + encodeURIComponent(id), true);
    xhr.timeout = 8000;
    xhr.onload = () => {
      if (xhr.status === 404) return resolve(null);
      if (xhr.status !== 200) return reject(new Error('DeArrow HTTP ' + xhr.status));
      try { resolve(JSON.parse(xhr.responseText)); } catch (e) { reject(e); }
    };
    xhr.onerror = xhr.ontimeout = xhr.onabort = reject;
    xhr.send();
  });
}
const getBranding = createBrandingClient(request, Date.now, enabled);

function identity(card) {
  // Prefer navigation links, then original YouTube thumbnail URL.
  const links = card.querySelectorAll('a[href], [href]');
  for (let i = 0; i < links.length; i++) {
    const id = videoIdFromUrl(links[i].getAttribute('href'));
    if (id) return id;
  }
  const images = card.querySelectorAll('img, [style*="/vi/"], [style*="/vi_webp/"]');
  for (let i = 0; i < images.length; i++) {
    const id = videoIdFromUrl(images[i].getAttribute('src') || images[i].getAttribute('style'));
    if (id) return id;
  }
  return null;
}
function imageHost(card, id) {
  const images = card.querySelectorAll('img, [style*="/vi/"], [style*="/vi_webp/"]');
  for (let i = 0; i < images.length; i++) {
    const node = images[i];
    if (videoIdFromUrl(node.getAttribute('src') || node.getAttribute('style')) === id)
      return node.tagName.toLowerCase() === 'img' ? node.parentElement : node;
  }
  return null;
}
function restore(state) {
  if (state.title && state.title.textContent === state.replacement)
    state.title.textContent = state.original;
  if (state.overlay && state.overlay.parentNode) state.overlay.parentNode.removeChild(state.overlay);
  if (state.host && state.host.getAttribute('data-ytaf-dearrow-host') === 'true')
    state.host.removeAttribute('data-ytaf-dearrow-host');
  if (state.card) state.card.removeAttribute('data-ytaf-dearrow');
}
function visible(card) {
  const r = card.getBoundingClientRect();
  return r.width > 0 && r.height > 0 && r.bottom >= -150 && r.right >= -150 &&
    r.top <= window.innerHeight + 150 && r.left <= window.innerWidth + 150;
}
function apply(card, state, branding) {
  if (!enabled() || states.get(card) !== state || identity(card) !== state.id || !branding) return;
  if (configRead('enableDeArrowTitles') && branding.title) {
    const title = card.querySelector(titles);
    // Do not destroy structured renderer nodes or nested controls.
    if (title && title.children.length === 0 && title.textContent.trim()) {
      if (state.title !== title || title.textContent !== state.replacement) {
        state.title = title; state.original = title.textContent; state.replacement = branding.title;
        if (title.textContent !== branding.title) title.textContent = branding.title;
        card.setAttribute('data-ytaf-dearrow', 'true');
      }
    }
  }
  if (configRead('enableDeArrowThumbnails') && branding.timestamp !== null && !state.overlay && !state.imagePending && !state.imageFailed) {
    const host = imageHost(card, state.id);
    if (!host) return;
    state.imagePending = true;
    const image = document.createElement('img');
    image.className = 'ytaf-dearrow-thumbnail';
    image.setAttribute('aria-hidden', 'true');
    image.alt = '';
    image.onload = () => {
      state.imagePending = false;
      if (!enabled() || !configRead('enableDeArrowThumbnails') || states.get(card) !== state ||
          identity(card) !== state.id || !card.contains(host)) return;
      state.host = host; state.overlay = image;
      host.setAttribute('data-ytaf-dearrow-host', 'true');
      host.appendChild(image);
      card.setAttribute('data-ytaf-dearrow', 'true');
    };
    image.onerror = () => { state.imagePending = false; state.imageFailed = true; };
    image.src = thumbnailUrl(state.id, branding.timestamp);
  }
}
function scan() {
  scheduled = false;
  states.forEach((state, card) => {
    if (!document.documentElement.contains(card) || !enabled() || identity(card) !== state.id) {
      restore(state); states.delete(card);
    }
  });
  if (!enabled()) return;
  const nodes = document.querySelectorAll(cards);
  for (let i = 0; i < nodes.length; i++) {
    const card = nodes[i];
    if (!visible(card)) continue;
    const id = identity(card);
    if (!id) continue;
    let state = states.get(card);
    if (state) {
      if (state.overlay && !card.contains(state.overlay)) { state.overlay = null; state.host = null; }
      if (state.branding) apply(card, state, state.branding);
      if (state.pending || Date.now() < state.retryAt) continue;
    } else {
      state = { id, card }; states.set(card, state);
    }
    state.pending = true;
    getBranding(id).then(branding => {
      state.pending = false;
      state.retryAt = Date.now() + (branding ? 1800000 : 60000);
      state.branding = branding;
      apply(card, state, branding);
    });
  }
}
function schedule() {
  if (scheduled || !enabled()) return;
  scheduled = true;
  setTimeout(scan, 120);
}
function sync() {
  document.documentElement.classList.toggle('ytaf-hide-youtube-logo', Boolean(configRead('hideYouTubeLogo')));
  if (observer) observer.disconnect();
  states.forEach(restore); states.clear();
  if (enabled()) {
    observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src', 'href', 'style'], characterData: true });
    schedule();
  }
}
export function installDeArrow() {
  if (installed) return;
  installed = true;
  observer = new MutationObserver(schedule);
  document.addEventListener('ytaf-config-changed', event => {
    if (['enableDeArrow', 'enableDeArrowTitles', 'enableDeArrowThumbnails', 'hideYouTubeLogo'].includes(event.detail?.key)) sync();
  });
  window.addEventListener('scroll', schedule, true);
  window.addEventListener('resize', schedule);
  document.addEventListener('focus', schedule, true);
  sync();
}
