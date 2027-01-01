const AD_KEYS = [
  'adBreakHeartbeatParams',
  'adBreakParams',
  'adPlacements',
  'adSlots',
  'adSignalsInfo',
  'adVideoId',
  'playerAds'
];

const REEL_AD_VIDEO_TYPE = 'REEL_VIDEO_TYPE_AD';
const VIDEO_TILE_CONTENT_TYPE = 'TILE_CONTENT_TYPE_VIDEO';
const VIDEO_AD_TILE_CONTENT_TYPE = 'TILE_CONTENT_TYPE_VIDEO_AD';
const AD_BADGE_STYLE_PATTERN =
  /^(?:METADATA_|THUMBNAIL_OVERLAY_)?BADGE_STYLE(?:_TYPE)?_AD(?:$|_(?!FREE(?:_|$)))/;

const AD_RENDERER_KEY_SET = new Set([
  'adSlotRenderer',
  'tvMastheadRenderer',
  'tvMastheadAutoplayVideoRenderer',
  'promoShelfRenderer',
  'inFeedAdLayoutRenderer',
  'promotedSparklesWebRenderer',
  'promotedSparklesTextSearchRenderer',
  'displayAdRenderer',
  'promotedVideoRenderer',
  'compactPromotedVideoRenderer',
  'adPlacementRenderer',
  'adActionInterstitialRenderer',
  'primetimePromoRenderer',
  'statementBannerRenderer',
  'bannerPromoRenderer',
  'brandVideoSingletonRenderer',
  'brandVideoShelfRenderer',
  'mealbarPromoRenderer',
  'compactPromotedItemRenderer'
]);

const AD_METADATA_KEY_SET = new Set([
  'adBadgeRenderer',
  'adDisclosureBannerViewModel',
  'adSlotMetadata',
  'adClickCommand'
]);

const PROMO_BUTTON_OR_COMMAND_KEY_SET = new Set([
  'dismissButton',
  'dismissAction',
  'dismissCommand',
  'dismissalCommand',
  'actionButton',
  'offerButton',
  'ctaButton',
  'ypcOffersEndpoint',
  'ypcGetOffersEndpoint',
  'openPurchaseFlowCommand',
  'subscriptionOffersEndpoint'
]);

const AD_BADGE_SKIP_KEY_SET = new Set([
  'title',
  'headline',
  'description',
  'accessibility',
  'accessibilityData',
  'menu',
  'trackingParams',
  'clickTrackingParams',
  'loggingDirectives',
  'streamingData',
  'responseContext',
  'thumbnails',
  'serviceTrackingParams'
]);

const SKIP_TRAVERSAL_KEY_SET = new Set([
  'responseContext',
  'serviceTrackingParams',
  'trackingParams',
  'clickTrackingParams',
  'loggingDirectives',
  'streamingData',
  'thumbnails',
  'accessibility',
  'accessibilityData',
  'playbackTracking',
  'videoDetails',
  'microformat',
  'captions',
  'storyboards'
]);

const FEED_LIST_KEY_SET = new Set(['contents', 'items', 'continuationItems']);
const SELECTION_INDEX_KEYS = ['selectedIndex', 'initialSelectedIndex'];
const FEED_CONTAINER_KEY_SET = new Set([
  'horizontalListRenderer',
  'gridRenderer',
  'verticalListRenderer'
]);
const HOLLOWABLE_WRAPPER_KEY_SET = new Set([
  'shelfRenderer',
  'clusterShelfRenderer',
  'itemSectionRenderer',
  'richSectionRenderer',
  'richItemRenderer'
]);
const ORGANIC_CONTAINER_SIBLING_KEY_SET = new Set([
  'content',
  'contents',
  'items',
  'shelfRenderer',
  'clusterShelfRenderer',
  'sectionListRenderer',
  'tvSurfaceContentRenderer',
  'horizontalListRenderer',
  'gridRenderer',
  'verticalListRenderer'
]);

const FLAG_CHANGED = 1;
const FLAG_EMPTIED = 2;

const hasOwnProperty = Object.prototype.hasOwnProperty;

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj, key) {
  return hasOwnProperty.call(obj, key);
}

function hasContinuations(obj) {
  return Array.isArray(obj.continuations) && obj.continuations.length > 0;
}

function isReelAdEndpoint(endpoint) {
  if (!endpoint || typeof endpoint !== 'object') return false;
  const isAd = endpoint.adClientParams && endpoint.adClientParams.isAd;
  return (
    isAd === true ||
    isAd === 'true' ||
    endpoint.videoType === REEL_AD_VIDEO_TYPE
  );
}

function hasExplicitAdMetadata(value, depth) {
  if (!value || typeof value !== 'object' || depth > 14) return false;

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (hasExplicitAdMetadata(value[i], depth + 1)) {
        return true;
      }
    }
    return false;
  }

  if (value.contentType === VIDEO_AD_TILE_CONTENT_TYPE) {
    return true;
  }

  for (const key in value) {
    if (!hasOwn(value, key)) continue;

    const child = value[key];
    if (!child) continue;

    if (AD_RENDERER_KEY_SET.has(key) || AD_METADATA_KEY_SET.has(key)) {
      return true;
    }

    if (AD_BADGE_SKIP_KEY_SET.has(key)) continue;

    if (typeof child === 'string') {
      if (
        (key === 'style' || key === 'badgeStyle') &&
        AD_BADGE_STYLE_PATTERN.test(child)
      ) {
        return true;
      }
    } else if (typeof child === 'object') {
      if (hasExplicitAdMetadata(child, depth + 1)) {
        return true;
      }
    }
  }

  return false;
}

function hasPromoOrDismissControls(node, depth) {
  if (!node || typeof node !== 'object' || depth > 8) return false;

  if (Array.isArray(node)) {
    for (let i = 0; i < node.length; i += 1) {
      if (hasPromoOrDismissControls(node[i], depth + 1)) {
        return true;
      }
    }
    return false;
  }

  for (const key in node) {
    if (!hasOwn(node, key)) continue;
    const child = node[key];
    if (!child) continue;

    if (PROMO_BUTTON_OR_COMMAND_KEY_SET.has(key)) {
      return true;
    }

    if (
      key === 'tvhtml5Metadata' ||
      key === 'tileRenderer' ||
      SKIP_TRAVERSAL_KEY_SET.has(key)
    ) {
      continue;
    }

    if (
      typeof child === 'object' &&
      hasPromoOrDismissControls(child, depth + 1)
    ) {
      return true;
    }
  }

  return false;
}

function getShelfItems(shelf) {
  const content = shelf.content;
  if (isPlainObject(content)) {
    const container =
      content.horizontalListRenderer ||
      content.gridRenderer ||
      content.verticalListRenderer;
    if (isPlainObject(container) && Array.isArray(container.items)) {
      return container.items;
    }
  }
  if (Array.isArray(shelf.items)) return shelf.items;
  if (Array.isArray(shelf.contents)) return shelf.contents;
  return null;
}

function isOrganicVideoTile(entry) {
  if (!isPlainObject(entry)) return false;
  const tile = entry.tileRenderer;
  if (!isPlainObject(tile)) return false;
  if (tile.contentType === VIDEO_AD_TILE_CONTENT_TYPE) return false;
  if (hasExplicitAdMetadata(tile, 0)) return false;

  return (
    tile.contentType === VIDEO_TILE_CONTENT_TYPE ||
    (!tile.contentType &&
      Boolean(
        tile.onSelectCommand &&
          tile.onSelectCommand.watchEndpoint &&
          tile.onSelectCommand.watchEndpoint.videoId
      ))
  );
}

function isHideLogoUpsellShelf(value) {
  const shelf = value.shelfRenderer || value.clusterShelfRenderer;
  if (
    !isPlainObject(shelf) ||
    !isPlainObject(shelf.tvhtml5Metadata) ||
    shelf.tvhtml5Metadata.hideLogo !== true
  ) {
    return false;
  }

  for (const key in value) {
    if (!hasOwn(value, key)) continue;
    if (
      key !== 'shelfRenderer' &&
      key !== 'clusterShelfRenderer' &&
      ORGANIC_CONTAINER_SIBLING_KEY_SET.has(key) &&
      value[key]
    ) {
      return false;
    }
  }

  if (hasPromoOrDismissControls(shelf, 0)) {
    return true;
  }

  const items = getShelfItems(shelf);
  if (!items) {
    return !hasContinuations(shelf);
  }

  if (items.length === 0) {
    const container =
      isPlainObject(shelf.content) &&
      (shelf.content.horizontalListRenderer ||
        shelf.content.gridRenderer ||
        shelf.content.verticalListRenderer);
    if (
      hasContinuations(shelf) ||
      (isPlainObject(container) && hasContinuations(container))
    ) {
      return false;
    }
    return true;
  }

  for (let i = 0; i < items.length; i += 1) {
    if (isOrganicVideoTile(items[i])) {
      return false;
    }
  }

  return true;
}

export function stripYouTubeAds(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 8) return false;

  let changed = false;
  for (let i = 0; i < AD_KEYS.length; i += 1) {
    const key = AD_KEYS[i];
    if (hasOwn(value, key)) {
      value[key] = Array.isArray(value[key]) ? [] : null;
      changed = true;
    }
  }

  for (const key in value) {
    if (!hasOwn(value, key)) continue;
    const child = value[key];
    if (key === 'tvMastheadRenderer') {
      delete value[key];
      changed = true;
      continue;
    }
    if (child && typeof child === 'object' && !SKIP_TRAVERSAL_KEY_SET.has(key)) {
      changed = stripYouTubeAds(child, depth + 1) || changed;
    }
  }

  return changed;
}

function isAdditionalAdEntry(value) {
  if (!isPlainObject(value)) return false;

  let hasDirectAdRenderer = false;
  let hasOrganicSibling = false;
  for (const key in value) {
    if (!hasOwn(value, key)) continue;
    if (AD_RENDERER_KEY_SET.has(key) && value[key]) {
      hasDirectAdRenderer = true;
    } else if (ORGANIC_CONTAINER_SIBLING_KEY_SET.has(key) && value[key]) {
      hasOrganicSibling = true;
    }
  }

  if (hasDirectAdRenderer && !hasOrganicSibling) {
    return true;
  }

  if (isHideLogoUpsellShelf(value)) {
    return true;
  }

  const tile = value.tileRenderer;
  if (isPlainObject(tile)) {
    if (
      tile.contentType === VIDEO_AD_TILE_CONTENT_TYPE ||
      (tile.content && tile.content.adSlotRenderer) ||
      isReelAdEndpoint(
        tile.onSelectCommand && tile.onSelectCommand.reelWatchEndpoint
      )
    ) {
      return true;
    }
    return hasExplicitAdMetadata(tile, 0);
  }

  const lockup = value.lockupViewModel;
  if (isPlainObject(lockup)) {
    return hasExplicitAdMetadata(lockup, 0);
  }

  const richItem = value.richItemRenderer;
  if (isPlainObject(richItem)) {
    if (richItem.content && richItem.content.adSlotRenderer) {
      return true;
    }
    return hasExplicitAdMetadata(richItem, 0);
  }

  return (
    isReelAdEndpoint(value.command && value.command.reelWatchEndpoint) ||
    isReelAdEndpoint(
      value.onSelectCommand && value.onSelectCommand.reelWatchEndpoint
    ) ||
    isReelAdEndpoint(
      value.navigationEndpoint && value.navigationEndpoint.reelWatchEndpoint
    ) ||
    isReelAdEndpoint(
      value.reelItemRenderer &&
        value.reelItemRenderer.navigationEndpoint &&
        value.reelItemRenderer.navigationEndpoint.reelWatchEndpoint
    )
  );
}

function isSingleChildAdHolder(value) {
  if (!isPlainObject(value)) return false;

  let keyCount = 0;
  for (const key in value) {
    if (!hasOwn(value, key)) continue;
    keyCount += 1;
    if (keyCount > 1) return false;
  }

  return keyCount === 1 && isAdditionalAdEntry(value);
}

function isClearedLeafItem(entry) {
  if (!isPlainObject(entry)) return false;
  const leaf = entry.tileRenderer || entry.lockupViewModel;
  if (!isPlainObject(leaf)) return false;

  for (const key in entry) {
    if (!hasOwn(entry, key)) continue;
    if (
      key !== 'tileRenderer' &&
      key !== 'lockupViewModel' &&
      key !== 'trackingParams'
    ) {
      return false;
    }
  }
  return true;
}

function getPrimaryListKey(owner, ownerKey) {
  if (
    ownerKey === 'horizontalListRenderer' ||
    ownerKey === 'gridRenderer' ||
    ownerKey === 'verticalListRenderer' ||
    ownerKey === 'horizontalListContinuation' ||
    ownerKey === 'gridContinuation'
  ) {
    return 'items';
  }
  if (
    ownerKey === 'sectionListRenderer' ||
    ownerKey === 'itemSectionRenderer' ||
    ownerKey === 'sectionListContinuation'
  ) {
    return 'contents';
  }
  if (ownerKey === 'appendContinuationItemsAction') {
    return 'continuationItems';
  }

  let match = null;
  if (Array.isArray(owner.items)) match = 'items';
  if (Array.isArray(owner.contents)) {
    if (match) return null;
    match = 'contents';
  }
  if (Array.isArray(owner.continuationItems)) {
    if (match) return null;
    match = 'continuationItems';
  }
  return match;
}

function adjustSelectionIndices(owner, removedIndex, newLength) {
  if (!isPlainObject(owner)) return;

  for (let i = 0; i < SELECTION_INDEX_KEYS.length; i += 1) {
    const key = SELECTION_INDEX_KEYS[i];
    const current = owner[key];
    if (typeof current !== 'number' || !Number.isInteger(current)) continue;
    if (current < 0) continue;

    let next = current > removedIndex ? current - 1 : current;
    if (newLength <= 0) {
      next = 0;
    } else if (next >= newLength) {
      next = newLength - 1;
    }

    owner[key] = next;
  }
}

// Feed predicate and watch-grid compaction adapted from boop5/youtube-webos-cobalt-adfree
// (webapp/src/ad-response-filter.mjs, GPL-3.0). Keep the normal ad pass independent.
// The watch pivot uses a separate horizontal list for each line of its
// grid. A titled, independently paged or scrollable shelf is a different list.
function watchGridList(row) {
  const shelf = row?.shelfRenderer;
  if (shelf?.tvhtml5ShelfRendererType !== 'TVHTML5_SHELF_RENDERER_TYPE_GRID' ||
      shelf.ytafVideoQueueShelf || hasContinuations(shelf)) return null;
  const title = shelf.headerRenderer?.shelfHeaderRenderer?.title || shelf.shelfHeaderRenderer?.title ||
    shelf.headerRenderer?.title || shelf.title;
  if (title && (typeof title.simpleText !== 'string' || title.simpleText.trim())) return null;
  const list = shelf.content?.horizontalListRenderer;
  if (!Array.isArray(list?.items) || !list.items.length || hasContinuations(list) ||
      !Number.isInteger(list.visibleItemCount) || list.items.length > list.visibleItemCount) return null;
  return list.items.every(entry => {
    const item = entry?.richItemRenderer?.content || entry;
    const card = item?.tileRenderer || item?.lockupViewModel || item?.videoRenderer;
    return card && (!card.contentType || /_CONTENT_TYPE_VIDEO$/.test(card.contentType));
  }) ? list : null;
}

export function compactWatchRows(section, first = 1) {
  const rows = section?.contents;
  if (!Array.isArray(rows)) return false;
  let changed = false;
  for (let i = first; i < rows.length; i++) {
    const previous = watchGridList(rows[i - 1]);
    if (!previous || previous.items.length === previous.visibleItemCount) continue;
    const list = watchGridList(rows[i]);
    if (list?.visibleItemCount !== previous.visibleItemCount) continue;

    const start = previous.items.length;
    const count = Math.min(list.items.length, previous.visibleItemCount - start);
    // Follow a selected video across both the row and column boundaries.
    for (const key of SELECTION_INDEX_KEYS) {
      const column = list[key] ?? 0;
      if (!Number.isInteger(column) || column < 0) continue;
      if (section[key] === i && column < count) {
        section[key] = i - 1;
        previous[key] = start + column;
      }
      if (column > 0) list[key] = Math.max(0, column - count);
    }
    previous.items.push(...list.items.splice(0, count));
    changed = true;
    if (!list.items.length) {
      rows.splice(i, 1);
      adjustSelectionIndices(section, i, rows.length);
      i--;
    }
  }
  return changed;
}

// Share the list walk so multiple filters repair TV focus and empty shelves
// together. Only run card filters on actual feed lists.
function stripAdditionalNode(value, depth, owner, nodeKey, removeAds, removeCard) {
  if (!value || typeof value !== 'object' || depth > 32) {
    return 0;
  }
  // Cached watch responses may already contain the viewer's local queue.
  if (removeCard && (value.ytafVideoQueueShelf ||
      /playlist|autoplay|queue|menuRenderer|Endpoint|trackingParams/i.test(nodeKey || ''))) return 0;

  let changed = false;

  if (Array.isArray(value)) {
    const beforeLength = value.length;
    const feed = removeCard && (FEED_LIST_KEY_SET.has(nodeKey) || nodeKey === 'results');

    for (let index = value.length - 1; index >= 0; index -= 1) {
      const entry = value[index];
      if ((removeAds && isAdditionalAdEntry(entry)) || (feed && removeCard(entry))) {
        value.splice(index, 1);
        adjustSelectionIndices(owner, index, value.length);
        changed = true;
      } else if (!isClearedLeafItem(entry)) {
        const result = stripAdditionalNode(entry, depth + 1, null, null, removeAds, removeCard);
        if (result & FLAG_CHANGED) {
          changed = true;
        }
        if (result & FLAG_EMPTIED) {
          value.splice(index, 1);
          adjustSelectionIndices(owner, index, value.length);
          changed = true;
        }
      }
    }

    let flags = changed ? FLAG_CHANGED : 0;
    if (changed && beforeLength > 0 && value.length === 0) {
      flags |= FLAG_EMPTIED;
    }
    return flags;
  }

  let listEmptied = false;
  let contentEmptied = false;
  let wrapperEmptied = false;
  const primaryListKey =
    hasOwn(value, 'selectedIndex') || hasOwn(value, 'initialSelectedIndex')
      ? getPrimaryListKey(value, nodeKey)
      : null;

  for (const key in value) {
    if (!hasOwn(value, key)) continue;

    if (removeAds && AD_RENDERER_KEY_SET.has(key)) {
      delete value[key];
      changed = true;
      continue;
    }

    if (SKIP_TRAVERSAL_KEY_SET.has(key)) continue;

    const child = value[key];
    if (!child || typeof child !== 'object') continue;

    if (
      removeAds && (key === 'content' || key === 'header') &&
      isSingleChildAdHolder(child)
    ) {
      delete value[key];
      changed = true;
      if (key === 'content') {
        contentEmptied = true;
      }
      continue;
    }

    const childOwner =
      Array.isArray(child) && primaryListKey === key ? value : null;
    const result = stripAdditionalNode(child, depth + 1, childOwner, key, removeAds, removeCard);

    if (result & FLAG_CHANGED) {
      changed = true;
    }
    if (result & FLAG_EMPTIED) {
      if (Array.isArray(child) && FEED_LIST_KEY_SET.has(key)) {
        listEmptied = true;
      } else if (key === 'content' || FEED_CONTAINER_KEY_SET.has(key)) {
        contentEmptied = true;
      } else if (HOLLOWABLE_WRAPPER_KEY_SET.has(key)) {
        wrapperEmptied = true;
      }
    }
  }

  let emptied = false;
  if (nodeKey === 'content') {
    emptied = contentEmptied;
  } else if (FEED_CONTAINER_KEY_SET.has(nodeKey)) {
    emptied = listEmptied && !hasContinuations(value);
  } else if (HOLLOWABLE_WRAPPER_KEY_SET.has(nodeKey)) {
    emptied = (listEmptied || contentEmptied) && !hasContinuations(value);
  } else if (nodeKey === null) {
    emptied = wrapperEmptied;
  }

  let flags = changed ? FLAG_CHANGED : 0;
  if (emptied) {
    flags |= FLAG_EMPTIED;
  }
  return flags;
}

// YouTube changes the nesting of browse and Shorts responses frequently. Remove
// the matching renderer wherever it occurs instead of relying on one response path.
export function stripAdditionalYouTubeAds(value, depth = 0) {
  return Boolean(stripAdditionalNode(value, depth, null, null, true, null) & FLAG_CHANGED);
}

export function stripFeedCards(value, removeCard, removeAds = false) {
  return Boolean(stripAdditionalNode(value, 0, null, null, removeAds, removeCard) & FLAG_CHANGED);
}



