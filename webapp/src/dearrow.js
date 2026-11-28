import { configRead } from './config.js';
import { thumbnailUrl } from './dearrow-api.mjs';
import { identifyThumbnail } from './dearrow-tiles.mjs';
import './dearrow.css';

const cards = 'ytlr-tile-renderer, ytlr-video-renderer, ytlr-compact-video-renderer, ytd-video-renderer';
const titles = 'ytlr-tile-metadata-renderer yt-formatted-string, [idomkey="title"], #video-title';
const thumbs = 'ytlr-thumbnail-details, img';
let installed = false, timer = null, observer, activeImages = 0, imageBytes = 0;
const edits = new Map();
const enabled = () => Boolean(configRead('enableDeArrow'));
const core = () => window.__ytafDeArrow;

function setText(el, value) {
  if (el.textContent === value) return;
  if (el.firstChild?.nodeType === 3 && !el.firstChild.nextSibling) el.firstChild.nodeValue = value;
  else if (!el.children.length) el.textContent = value;
}
function currentImage(el) { return el.tagName.toLowerCase() === 'img' ? el.getAttribute('src') : el.style.backgroundImage; }
function setImage(el, value) {
  if (el.tagName.toLowerCase() === 'img') el.setAttribute('src', value);
  else el.style.backgroundImage = value;
}
function imageValue(el, url) { return el.tagName.toLowerCase() === 'img' ? url : 'url("' + url + '")'; }
function restore(el, record) {
  if (record.kind === 'title' && el.textContent === record.replacement) setText(el, record.original);
  if (record.kind === 'image' && currentImage(el) === record.replacement) setImage(el, record.original);
  edits.delete(el);
}
function getThumb(card, owners) {
  const nodes = card.querySelectorAll(thumbs);
  for (let i = 0; i < nodes.length; i++) {
    const id = identifyThumbnail(currentImage(nodes[i]), owners);
    if (id) return { el: nodes[i], id };
  }
  return null;
}
function write(el, kind, value, original, id) {
  if (!el || !value) return;
  const read = () => kind === 'title' ? el.textContent : currentImage(el);
  const old = edits.get(el);
  if (old && old.id !== id) edits.delete(el);
  const before = read();
  if (before === value) {
    if (!edits.has(el) && original && original !== before) edits.set(el, { kind, id, original, replacement: before });
    return;
  }
  if (kind === 'title') setText(el, value); else setImage(el, value);
  if (read() === before) return;
  const rec = edits.get(el);
  edits.set(el, { kind, id, original: rec && before === rec.replacement ? rec.original : before, replacement: read() });
  core().stats[kind === 'title' ? 'titles' : 'thumbnails']++;
}
function loadThumb(v) {
  if (!enabled() || !configRead('enableDeArrowThumbnails') || v.thumb || v.imagePending ||
      !v.branding || v.branding.timestamp === null || Date.now() < (v.imageRetryAt || 0) ||
      activeImages >= 2 || imageBytes >= 4 * 1024 * 1024) return;
  activeImages++; v.imagePending = true;
  const img = new Image();
  img.crossOrigin = 'anonymous';
  let finished = false;
  const timeout = setTimeout(() => finish(null), 12000);
  function finish(url) {
    if (finished) return;
    finished = true; clearTimeout(timeout); activeImages--; v.imagePending = false;
    img.onload = img.onerror = null;
    if (url) { v.thumb = url; imageBytes += url.length; core().owners.set(url, v.id); core().apply(v); }
    else { v.imageRetryAt = Date.now() + 30000; core().stats.imageErrors++; }
    schedule();
  }
  img.onerror = () => finish(null);
  img.onload = () => {
    try {
      const w = img.naturalWidth, h = img.naturalHeight;
      if (!w || !h) return finish(null);
      const canvas = document.createElement('canvas');
      const crop = Math.min(w, h * 16 / 9), height = crop * 9 / 16;
      canvas.width = Math.min(480, Math.round(crop)); canvas.height = Math.round(canvas.width * 9 / 16);
      canvas.getContext('2d').drawImage(img, (w-crop)/2, (h-height)/2, crop, height, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/jpeg', 0.85);
      finish(data && data.indexOf('data:image/') === 0 ? data + '#videoID=' + v.id : null);
    } catch (e) { core().stats.lastError = String(e); finish(null); }
  };
  img.src = thumbnailUrl(v.id, v.branding.timestamp);
}
function scan() {
  timer = null;
  const c = core();
  if (!c) return;
  edits.forEach((rec, el) => {
    if (!document.documentElement.contains(el)) edits.delete(el);
    else if (!enabled() || !configRead(rec.kind === 'title' ? 'enableDeArrowTitles' : 'enableDeArrowThumbnails')) restore(el, rec);
  });
  const nodes = document.querySelectorAll(cards);
  for (let i = 0; i < nodes.length; i++) {
    const card = nodes[i], image = getThumb(card, c.owners);
    if (!image) continue;
    const title = card.querySelector(titles);
    const v = enabled() ? c.ensure(image.id) : c.videos.get(image.id);
    if (!v) continue;
    if (!enabled() || !configRead('enableDeArrowTitles')) {
      if (title && v.original && title.textContent === v.branding?.title) setText(title, v.original);
    }
    if ((!enabled() || !configRead('enableDeArrowThumbnails')) && v.thumb && v.originalThumb &&
      String(currentImage(image.el)).indexOf(v.thumb) >= 0)
      setImage(image.el, imageValue(image.el, v.originalThumb));
    if (!enabled()) continue;
    const rect = card.getBoundingClientRect();
    if (rect.width <= 0 || rect.height <= 0 || rect.bottom < -150 || rect.right < -150 ||
      rect.top > window.innerHeight + 150 || rect.left > window.innerWidth + 150) continue;
    if (!v.original && title) v.original = title.textContent;
    if (!v.originalThumb) {
      const raw = currentImage(image.el);
      v.originalThumb = String(raw).match(/url\(["']?([^"')]+)["']?\)/)?.[1] || raw;
    }
    c.lookup(v);
    if (configRead('enableDeArrowTitles') && v.branding?.title && title)
      write(title, 'title', v.branding.title, v.original, v.id);
    if (configRead('enableDeArrowThumbnails')) {
      loadThumb(v);
      if (v.thumb) write(image.el, 'image', imageValue(image.el, v.thumb), imageValue(image.el, v.originalThumb), v.id);
    }
  }
}
function schedule() {
  if (timer !== null) return;
  timer = setTimeout(scan, 250);
}
function sync() {
  document.documentElement.classList.toggle('ytaf-hide-youtube-logo', Boolean(configRead('hideYouTubeLogo')));
  if (observer) observer.disconnect();
  if (enabled()) observer.observe(document.documentElement, { subtree: true, childList: true, attributes: true, attributeFilter: ['src','style'], characterData: true });
  schedule();
}
export function installDeArrow() {
  if (installed) return;
  installed = true;
  observer = new MutationObserver(schedule);
  window.__ytafDeArrowSweep = schedule;
  document.addEventListener('ytaf-config-changed', event => {
    if (['enableDeArrow','enableDeArrowTitles','enableDeArrowThumbnails','hideYouTubeLogo'].includes(event.detail?.key)) sync();
  });
  document.addEventListener('keydown', () => { if (enabled()) schedule(); }, true);
  window.addEventListener('scroll', () => { if (enabled()) schedule(); }, true);
  window.addEventListener('resize', schedule);
  sync();
}
