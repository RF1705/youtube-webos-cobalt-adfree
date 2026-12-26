import { configRead } from './config.js';
import { isDigitShortcutSuppressed } from './button-mapping.mjs';
import './dearrow.css';
import './dearrow/dearrow.css';

let installed = false;
export function installDeArrow() {
  if (installed) return;
  installed = true;
  const sync = () => {
    const root = document.documentElement;
    if (!root || !root.classList) return;
    if (configRead('hideYouTubeLogo')) {
      root.classList.add('ytaf-hide-youtube-logo');
    } else {
      root.classList.remove('ytaf-hide-youtube-logo');
    }
  };
  document.addEventListener('ytaf-config-changed', e => { if (e.detail?.key === 'hideYouTubeLogo') sync(); });
  sync();
  // Diagnostic shortcut: press 7 while DeArrow is enabled to display counters.
  let panel, timer;
  let settingsMenuOpen = false;
  function isSettingsMenuOpen() {
    if (settingsMenuOpen) return true;
    const menu = typeof document.querySelector === 'function'
      ? document.querySelector('.ytaf-ui-container')
      : null;
    return Boolean(menu && menu.style && menu.style.display !== 'none' && menu.style.visibility !== 'hidden');
  }
  function hideDiagnostics() {
    if (panel && panel.parentNode) panel.parentNode.removeChild(panel);
    clearInterval(timer);
    timer = null;
  }
  document.addEventListener('ytaf-config-changed', e => {
    if (e.detail?.key === 'enableDeArrow' && !configRead('enableDeArrow')) hideDiagnostics();
  });
  document.addEventListener('ytaf-ui-visibility-changed', e => {
    settingsMenuOpen = Boolean(e.detail?.open);
  });
  document.addEventListener('keydown', e => {
    if (
      !configRead('enableDeArrow') ||
      e.defaultPrevented ||
      !(e.key === '7' || e.keyCode === 55) ||
      e.repeat ||
      isSettingsMenuOpen() ||
      isDigitShortcutSuppressed(e, document, window)
    ) {
      return;
    }
    if (!panel) {
      panel = document.createElement('pre');
      panel.style.cssText = 'position:fixed;top:24px;left:24px;z-index:2147483647;background:#111;color:#fff;padding:18px;font:22px monospace;pointer-events:none;';
    }
    const refresh = () => {
      const stats = typeof window.__ytafDeArrowDebug === 'function' ? window.__ytafDeArrowDebug() : {error:'Preload missing'};
      panel.textContent = 'DeArrow diagnostics\n' + Object.keys(stats).map(k => k + ': ' + stats[k]).join('\n') + '\nTV tiles: ' + document.querySelectorAll('ytlr-tile-renderer').length;
    };
    if (panel.parentNode) hideDiagnostics();
    else { refresh(); document.body.appendChild(panel); timer = setInterval(refresh,1000); }
    e.preventDefault(); e.stopPropagation();
  }, true);
}
