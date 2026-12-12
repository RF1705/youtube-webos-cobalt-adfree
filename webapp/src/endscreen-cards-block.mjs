export const HIDE_ENDSCREEN_CARDS_CONFIG_KEY = 'hideEndscreenCards';

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasEndscreenRenderer(container) {
  return (
    isPlainObject(container) &&
    Object.prototype.hasOwnProperty.call(container, 'endscreen') &&
    isPlainObject(container.endscreen) &&
    Object.prototype.hasOwnProperty.call(
      container.endscreen,
      'endscreenRenderer'
    )
  );
}

// YouTube TVHTML5 delivers creator end-of-video overlay cards via
// `endscreen.endscreenRenderer` on /youtubei/v1/player responses (and wrapped
// `playerResponse` objects). Stripping it at JSON.parse time prevents Leanback
// from rendering the overlay cards or registering ghost focusable D-pad nodes,
// without affecting playback, captions, controls, or post-video Up Next screens.
export function stripEndscreenCards(value) {
  if (!isPlainObject(value)) {
    return false;
  }

  let changed = false;

  if (hasEndscreenRenderer(value)) {
    delete value.endscreen;
    changed = true;
  }

  if (hasEndscreenRenderer(value.playerResponse)) {
    delete value.playerResponse.endscreen;
    changed = true;
  }

  return changed;
}
