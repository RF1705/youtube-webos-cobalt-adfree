import { configRead as read } from '../config.js';
const aliases = { dearrowCrowdTitles: 'enableDeArrowTitles', dearrowCrowdThumbnails: 'enableDeArrowThumbnails' };
const fixed = { dearrowTitleFormatting: 'disable', dearrowCleanEmojis: false, dearrowThumbnailFallback: 'original', dearrowShowBadge: true, upgradeThumbnails: false };
export function configRead(key) { return Object.prototype.hasOwnProperty.call(fixed,key) ? fixed[key] : read(aliases[key] || key); }
export function configAddChangeListener(key, callback) {
  if (Object.prototype.hasOwnProperty.call(fixed,key)) return;
  document.addEventListener('ytaf-config-changed', event => { if (event.detail && event.detail.key === (aliases[key] || key)) callback(); });
}
