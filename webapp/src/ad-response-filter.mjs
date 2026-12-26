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
const VIDEO_AD_TILE_CONTENT_TYPE = 'TILE_CONTENT_TYPE_VIDEO_AD';
const AD_BADGE_STYLE_PATTERN = /^(?:METADATA_)?BADGE_STYLE(?:_TYPE)?_AD(?:_|$)/;

const AD_RENDERER_KEYS = [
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
  'adActionInterstitialRenderer'
];

const AD_METADATA_KEYS = [
  'adBadgeRenderer',
  'adDisclosureBannerViewModel',
  'adSlotMetadata',
  'adClickCommand'
];

const AD_BADGE_SKIP_KEYS = [
  'title',
  'headline',
  'description',
  'accessibility',
  'accessibilityData',
  'menu',
  'trackingParams',
  'clickTrackingParams',
  'streamingData',
  'responseContext'
];

const FEED_LIST_KEYS = ['contents', 'items', 'continuationItems'];
const SELECTION_INDEX_KEYS = ['selectedIndex', 'initialSelectedIndex'];
const FEED_CONTAINER_KEYS = [
  'horizontalListRenderer',
  'gridRenderer',
  'verticalListRenderer'
];
const HOLLOWABLE_WRAPPER_KEYS = [
  'shelfRenderer',
  'itemSectionRenderer',
  'richSectionRenderer',
  'richItemRenderer'
];
const LEAF_AD_ITEM_KEYS = ['tileRenderer', 'lockupViewModel', 'richItemRenderer'];

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function hasOwn(obj, key) {
  return Object.prototype.hasOwnProperty.call(obj, key);
}

function hasAnyKey(obj, keys) {
  for (let i = 0; i < keys.length; i += 1) {
    if (hasOwn(obj, keys[i]) && obj[keys[i]]) {
      return true;
    }
  }
  return false;
}

function hasExplicitAdMetadata(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 14) return false;

  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      if (hasExplicitAdMetadata(value[i], depth + 1)) {
        return true;
      }
    }
    return false;
  }

  if (
    hasAnyKey(value, AD_RENDERER_KEYS) ||
    hasAnyKey(value, AD_METADATA_KEYS) ||
    value.contentType === VIDEO_AD_TILE_CONTENT_TYPE
  ) {
    return true;
  }

  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    if (AD_BADGE_SKIP_KEYS.includes(key)) continue;

    const child = value[key];
    if (typeof child === 'string') {
      if (
        (key === 'style' || key === 'badgeStyle') &&
        AD_BADGE_STYLE_PATTERN.test(child)
      ) {
        return true;
      }
    } else if (child && typeof child === 'object') {
      if (hasExplicitAdMetadata(child, depth + 1)) {
        return true;
      }
    }
  }

  return false;
}

export function stripYouTubeAds(value, depth = 0) {
  if (!value || typeof value !== 'object' || depth > 8) return false;

  let changed = false;
  AD_KEYS.forEach((key) => {
    if (hasOwn(value, key)) {
      value[key] = Array.isArray(value[key]) ? [] : null;
      changed = true;
    }
  });

  Object.keys(value).forEach((key) => {
    const child = value[key];
    if (key === 'tvMastheadRenderer') {
      delete value[key];
      changed = true;
      return;
    }
    if (child && typeof child === 'object') {
      changed = stripYouTubeAds(child, depth + 1) || changed;
    }
  });

  return changed;
}

function isAdditionalAdEntry(value) {
  if (!isPlainObject(value)) return false;

  if (
    hasAnyKey(value, AD_RENDERER_KEYS) ||
    value.tileRenderer?.contentType === VIDEO_AD_TILE_CONTENT_TYPE ||
    value.richItemRenderer?.content?.adSlotRenderer ||
    value.tileRenderer?.content?.adSlotRenderer
  ) {
    return true;
  }

  for (let i = 0; i < LEAF_AD_ITEM_KEYS.length; i += 1) {
    const leaf = value[LEAF_AD_ITEM_KEYS[i]];
    if (isPlainObject(leaf) && hasExplicitAdMetadata(leaf, 0)) {
      return true;
    }
  }

  const reelEndpoints = [
    value.command?.reelWatchEndpoint,
    value.onSelectCommand?.reelWatchEndpoint,
    value.navigationEndpoint?.reelWatchEndpoint,
    value.reelItemRenderer?.navigationEndpoint?.reelWatchEndpoint,
    value.tileRenderer?.onSelectCommand?.reelWatchEndpoint
  ];

  return reelEndpoints.some((endpoint) => {
    const isAd = endpoint?.adClientParams?.isAd;

    return (
      isAd === true ||
      isAd === 'true' ||
      endpoint?.videoType === REEL_AD_VIDEO_TYPE
    );
  });
}

function adjustSelectionIndices(owner, removedIndex, newLength) {
  if (!isPlainObject(owner)) return;

  for (let i = 0; i < SELECTION_INDEX_KEYS.length; i += 1) {
    const key = SELECTION_INDEX_KEYS[i];
    const current = owner[key];
    if (typeof current !== 'number' || !Number.isInteger(current)) continue;

    let next = current > removedIndex ? current - 1 : current;
    if (newLength <= 0) {
      next = 0;
    } else if (next >= newLength) {
      next = newLength - 1;
    } else if (next < 0) {
      next = 0;
    }

    owner[key] = next;
  }
}

function stripAdditionalNode(value, depth, owner, nodeKey) {
  if (!value || typeof value !== 'object' || depth > 32) {
    return { changed: false, emptied: false };
  }

  let changed = false;

  if (Array.isArray(value)) {
    const beforeLength = value.length;

    for (let index = value.length - 1; index >= 0; index -= 1) {
      const entry = value[index];
      if (isAdditionalAdEntry(entry)) {
        value.splice(index, 1);
        adjustSelectionIndices(owner, index, value.length);
        changed = true;
      } else {
        const result = stripAdditionalNode(entry, depth + 1, null, null);
        if (result.changed) {
          changed = true;
        }
        if (result.emptied) {
          value.splice(index, 1);
          adjustSelectionIndices(owner, index, value.length);
          changed = true;
        }
      }
    }

    return {
      changed,
      emptied: changed && beforeLength > 0 && value.length === 0
    };
  }

  let listEmptied = false;
  let contentEmptied = false;
  let wrapperEmptied = false;

  const keys = Object.keys(value);
  for (let i = 0; i < keys.length; i += 1) {
    const key = keys[i];
    const child = value[key];

    if (AD_RENDERER_KEYS.includes(key)) {
      delete value[key];
      changed = true;
      continue;
    }

    if (!child || typeof child !== 'object') continue;

    if (isPlainObject(child) && isAdditionalAdEntry(child)) {
      delete value[key];
      changed = true;
      if (key === 'content') {
        contentEmptied = true;
      }
      continue;
    }

    const childOwner =
      Array.isArray(child) && FEED_LIST_KEYS.includes(key) ? value : null;
    const result = stripAdditionalNode(child, depth + 1, childOwner, key);

    if (result.changed) {
      changed = true;
    }
    if (result.emptied) {
      if (Array.isArray(child) && FEED_LIST_KEYS.includes(key)) {
        listEmptied = true;
      } else if (key === 'content' || FEED_CONTAINER_KEYS.includes(key)) {
        contentEmptied = true;
      } else if (HOLLOWABLE_WRAPPER_KEYS.includes(key)) {
        wrapperEmptied = true;
      }
    }
  }

  let emptied = false;
  if (nodeKey === 'content') {
    emptied = contentEmptied;
  } else if (FEED_CONTAINER_KEYS.includes(nodeKey)) {
    emptied = listEmptied;
  } else if (HOLLOWABLE_WRAPPER_KEYS.includes(nodeKey)) {
    emptied = listEmptied || contentEmptied;
  } else if (nodeKey === null) {
    emptied = wrapperEmptied;
  }

  return { changed, emptied };
}

// YouTube changes the nesting of browse and Shorts responses frequently. Remove
// the matching renderer wherever it occurs instead of relying on one response path.
export function stripAdditionalYouTubeAds(value, depth = 0) {
  return stripAdditionalNode(value, depth, null, null).changed;
}


