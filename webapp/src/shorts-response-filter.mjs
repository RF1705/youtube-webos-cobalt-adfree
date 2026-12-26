const SHORTS_RESPONSE_KEYS = new Set([
  'reelShelfRenderer',
  'reelShelfViewModel',
  'shortsShelfRenderer',
  'shortsLockupViewModel',
  'reelItemRenderer'
]);

const TV_SHORTS_SHELF_RENDERER_TYPES = new Set([
  'TVHTML5_SHELF_RENDERER_TYPE_SHORTS',
  'TVHTML5_SHELF_RENDERER_TYPE_SHORTS_GRID'
]);
const TV_SHORTS_ICON_TYPE = 'YOUTUBE_SHORTS_FILL_24';
const SHORTS_LOCKUP_CONTENT_TYPE = 'LOCKUP_CONTENT_TYPE_SHORT';
const TV_SHORTS_TILE_STYLE = 'TILE_STYLE_YTLR_SHORTS';
const TV_SHORTS_TILE_CONTENT_TYPE = 'TILE_CONTENT_TYPE_SHORTS';
const TV_SHORTS_TILE_RENDERER_TYPE = 'TVHTML5_TILE_RENDERER_TYPE_SHORTS';

const HOLLOW_WRAPPER_KEYS = new Set([
  'shelfRenderer',
  'itemSectionRenderer',
  'richSectionRenderer',
  'richItemRenderer'
]);

const SHELF_LIST_RENDERER_KEYS = new Set([
  'horizontalListRenderer',
  'gridRenderer',
  'verticalListRenderer',
  'expandedShelfContentsRenderer'
]);

const PRIMARY_LIST_KEYS = ['items', 'contents', 'continuationItems'];

export function isShortsPath(value) {
  if (typeof value !== 'string') return false;

  const path = value.split(/[?#]/, 1)[0];
  return (
    path === '/shorts' ||
    path.startsWith('/shorts/') ||
    path === '/feed/shorts' ||
    path.startsWith('/feed/shorts/') ||
    path === 'https://www.youtube.com/shorts' ||
    path.startsWith('https://www.youtube.com/shorts/') ||
    path === 'https://www.youtube.com/feed/shorts' ||
    path.startsWith('https://www.youtube.com/feed/shorts/')
  );
}

function isShortsReelEndpoint(endpoint) {
  return Boolean(
    endpoint && typeof endpoint === 'object' && !Array.isArray(endpoint)
  );
}

function isShortsEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== 'object') return false;

  const path = endpoint.commandMetadata?.webCommandMetadata?.url;
  const browseId = endpoint.browseEndpoint?.browseId;
  return Boolean(
    isShortsPath(path) ||
      browseId === 'FEshorts' ||
      isShortsReelEndpoint(endpoint.reelWatchEndpoint)
  );
}

function hasShortsResponseKey(value) {
  for (const key of SHORTS_RESPONSE_KEYS) {
    if (Object.prototype.hasOwnProperty.call(value, key)) return true;
  }
  return false;
}

function isShortsLockupViewModel(lockup) {
  if (!lockup || typeof lockup !== 'object') return false;

  if (lockup.contentType === SHORTS_LOCKUP_CONTENT_TYPE) return true;

  const rendererOnTap = lockup.rendererContext?.commandContext?.onTap;
  const directOnTap = lockup.onTap;

  return Boolean(
    isShortsEndpoint(rendererOnTap?.innertubeCommand) ||
      isShortsEndpoint(rendererOnTap) ||
      isShortsEndpoint(directOnTap?.innertubeCommand) ||
      isShortsEndpoint(directOnTap)
  );
}

function isTvShortsTile(tile) {
  if (!tile || typeof tile !== 'object') return false;

  return Boolean(
    tile.style === TV_SHORTS_TILE_STYLE ||
      tile.contentType === TV_SHORTS_TILE_CONTENT_TYPE ||
      tile.tvhtml5ShelfRendererType === TV_SHORTS_TILE_RENDERER_TYPE ||
      isShortsEndpoint(tile.onSelectCommand) ||
      isShortsEndpoint(tile.navigationEndpoint)
  );
}

function hasShortsLink(value, content) {
  return Boolean(
    isShortsEndpoint(value.navigationEndpoint) ||
      isShortsEndpoint(value.guideEntryRenderer?.navigationEndpoint) ||
      isShortsEndpoint(value.onSelectCommand) ||
      isShortsEndpoint(value.command) ||
      isShortsEndpoint(value.videoRenderer?.navigationEndpoint) ||
      isShortsEndpoint(content?.videoRenderer?.navigationEndpoint) ||
      isShortsEndpoint(content?.shortsLockupViewModel?.onTap)
  );
}

function isTvShortsShelf(value) {
  if (!value || typeof value !== 'object') return false;

  const shelf = value.shelfRenderer;
  if (!shelf || typeof shelf !== 'object') return false;

  return (
    TV_SHORTS_SHELF_RENDERER_TYPES.has(shelf.tvhtml5ShelfRendererType) ||
    shelf.icon?.iconType === TV_SHORTS_ICON_TYPE
  );
}

function isTvShortsGuideEntry(value) {
  if (!value || typeof value !== 'object') return false;

  const entry = value.guideEntryRenderer;
  if (!entry || typeof entry !== 'object') return false;

  const reelWatchEndpoint = entry.navigationEndpoint?.reelWatchEndpoint;

  return Boolean(
    entry.icon?.iconType === TV_SHORTS_ICON_TYPE ||
      isShortsReelEndpoint(reelWatchEndpoint)
  );
}

function hasGuideRenderer(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 6) return false;

  if (Array.isArray(value)) {
    return value.some((entry) => hasGuideRenderer(entry, depth + 1));
  }

  if (
    value.guideRenderer ||
    value.guideSectionRenderer ||
    value.guideSubscriptionsSectionRenderer ||
    value.guideEntryRenderer
  ) {
    return true;
  }

  for (const key in value) {
    if (
      Object.prototype.hasOwnProperty.call(value, key) &&
      hasGuideRenderer(value[key], depth + 1)
    ) {
      return true;
    }
  }

  return false;
}

function hasNonEmptyContinuations(node) {
  return Boolean(
    node &&
      typeof node === 'object' &&
      Array.isArray(node.continuations) &&
      node.continuations.length > 0
  );
}

function isEmptyContentSlot(content, depth = 0) {
  if (!content || typeof content !== 'object' || depth > 6) return false;
  if (hasNonEmptyContinuations(content)) return false;

  if (Array.isArray(content)) {
    return content.length === 0;
  }

  for (const key in content) {
    if (!Object.prototype.hasOwnProperty.call(content, key)) continue;
    if (key === 'trackingParams' || key === 'continuations') continue;
    if (!isEmptyRenderer(content[key], depth + 1, key)) {
      return false;
    }
  }

  return true;
}

function isEmptyRenderer(renderer, depth = 0, rendererKey = '') {
  if (!renderer || typeof renderer !== 'object' || depth > 6) return false;
  if (
    !SHELF_LIST_RENDERER_KEYS.has(rendererKey) &&
    hasNonEmptyContinuations(renderer)
  ) {
    return false;
  }

  let checkedContainer = false;

  if (Array.isArray(renderer.items)) {
    if (renderer.items.length > 0) return false;
    checkedContainer = true;
  }

  if (Array.isArray(renderer.contents)) {
    if (renderer.contents.length > 0) return false;
    checkedContainer = true;
  }

  if (
    renderer.content &&
    typeof renderer.content === 'object' &&
    !Array.isArray(renderer.content)
  ) {
    if (!isEmptyContentSlot(renderer.content, depth + 1)) return false;
    checkedContainer = true;
  }

  return checkedContainer;
}

function isHollowWrapperEntry(entry) {
  if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return false;

  let matchedWrapper = false;
  for (const key in entry) {
    if (!Object.prototype.hasOwnProperty.call(entry, key)) continue;
    if (key === 'trackingParams') continue;
    if (!HOLLOW_WRAPPER_KEYS.has(key)) return false;
    if (!isEmptyRenderer(entry[key], 0, key)) return false;
    matchedWrapper = true;
  }

  return matchedWrapper;
}

function getPrimaryListKey(obj) {
  for (let i = 0; i < PRIMARY_LIST_KEYS.length; i += 1) {
    const key = PRIMARY_LIST_KEYS[i];
    if (Array.isArray(obj[key])) return key;
  }
  return null;
}

function adjustSelectedIndex(index, removedIndices, newLength) {
  if (typeof index !== 'number' || !Number.isInteger(index) || index < 0) {
    return index;
  }

  let removedBefore = 0;
  for (let i = 0; i < removedIndices.length; i += 1) {
    if (removedIndices[i] < index) {
      removedBefore += 1;
    }
  }

  const shifted = Math.max(0, index - removedBefore);
  if (newLength <= 0) return 0;
  return Math.min(shifted, newLength - 1);
}

export function isShortsResponseEntry(value) {
  if (!value || typeof value !== 'object') return false;

  const content =
    value.richItemRenderer?.content ||
    value.tileRenderer?.content ||
    value.content;

  return Boolean(
    isTvShortsShelf(value) ||
      isTvShortsGuideEntry(value) ||
      isTvShortsTile(value.tileRenderer) ||
      isTvShortsTile(content?.tileRenderer) ||
      isShortsLockupViewModel(value.lockupViewModel) ||
      isShortsLockupViewModel(content?.lockupViewModel) ||
      isShortsLockupViewModel(value) ||
      hasShortsResponseKey(value) ||
      content?.shortsLockupViewModel ||
      content?.reelItemRenderer ||
      hasShortsLink(value, content)
  );
}

function stripShortsFromArray(list, depth, removedIndices) {
  let changed = false;

  for (let index = list.length - 1; index >= 0; index -= 1) {
    const entry = list[index];
    if (isShortsResponseEntry(entry)) {
      list.splice(index, 1);
      changed = true;
      if (removedIndices) removedIndices.push(index);
      continue;
    }

    const childChanged = stripShortsFromBrowseResponse(entry, depth + 1);
    if (childChanged) {
      changed = true;
      if (isHollowWrapperEntry(entry)) {
        list.splice(index, 1);
        if (removedIndices) removedIndices.push(index);
      }
    }
  }

  return changed;
}

export function stripShortsFromBrowseResponse(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 32) return false;

  if (Array.isArray(value)) {
    return stripShortsFromArray(value, depth, null);
  }

  let changed = false;
  const hasSelectedIndex =
    typeof value.selectedIndex === 'number' ||
    typeof value.initialSelectedIndex === 'number';
  const primaryListKey = hasSelectedIndex ? getPrimaryListKey(value) : null;

  for (const key in value) {
    if (!Object.prototype.hasOwnProperty.call(value, key)) continue;

    if (SHORTS_RESPONSE_KEYS.has(key)) {
      delete value[key];
      changed = true;
      continue;
    }

    if (key === primaryListKey) {
      const removedIndices = [];
      const listChanged = stripShortsFromArray(
        value[key],
        depth + 1,
        removedIndices
      );
      if (listChanged) {
        changed = true;
        if (removedIndices.length > 0) {
          if (typeof value.selectedIndex === 'number') {
            value.selectedIndex = adjustSelectedIndex(
              value.selectedIndex,
              removedIndices,
              value[key].length
            );
          }
          if (typeof value.initialSelectedIndex === 'number') {
            value.initialSelectedIndex = adjustSelectedIndex(
              value.initialSelectedIndex,
              removedIndices,
              value[key].length
            );
          }
        }
      }
      continue;
    }

    if (stripShortsFromBrowseResponse(value[key], depth + 1)) {
      changed = true;
    }
  }

  return changed;
}

export function isBrowseResponse(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;

  return Boolean(
    !value.videoDetails &&
      !value.streamingData &&
      (value.contents ||
        value.continuationContents ||
        value.onResponseReceivedActions ||
        value.onResponseReceivedCommands ||
        value.onResponseReceivedEndpoints)
  );
}

export function isGuideResponse(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (value.videoDetails || value.streamingData) return false;

  return hasGuideRenderer(value);
}
