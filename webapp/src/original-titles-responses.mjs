const VIDEO_ID_EXACT_RE = /^[A-Za-z0-9_-]{11}$/;

export const RESPONSE_SCAN_MAX_NODES = 20000;
export const RESPONSE_SCAN_MAX_DEPTH = 24;
export const RESPONSE_TILES_PER_VIDEO = 8;
export const RESPONSE_CACHE_LIMIT = 1000;

const SKIP_KEYS = {
  responseContext: true,
  frameworkUpdates: true,
  onLongPressCommand: true,
  onSelectCommand: true,
  onFocusCommand: true,
  rendererContext: true,
  trackingParams: true
};

function isValidVideoId(id) {
  return typeof id === 'string' && VIDEO_ID_EXACT_RE.test(id);
}

export function isEligibleOriginalTitlesResponse(response) {
  if (
    !response ||
    typeof response !== 'object' ||
    response.videoDetails ||
    response.streamingData ||
    response.playerResponse ||
    response.botguardData
  ) {
    return false;
  }
  return (
    response.responseContext !== undefined ||
    response.continuationContents !== undefined ||
    response.contents !== undefined ||
    response.onResponseReceivedActions !== undefined ||
    response.onResponseReceivedEndpoints !== undefined
  );
}

function videoIdOfResponseTile(node) {
  const tile = node.tileRenderer;
  if (tile && typeof tile === 'object') {
    const type = tile.contentType;
    if (type && type !== 'TILE_CONTENT_TYPE_VIDEO') {
      return null;
    }
    return isValidVideoId(tile.contentId) ? tile.contentId : null;
  }

  const lockup = node.lockupViewModel;
  if (
    lockup &&
    typeof lockup === 'object' &&
    lockup.contentType === 'LOCKUP_CONTENT_TYPE_VIDEO'
  ) {
    return isValidVideoId(lockup.contentId) ? lockup.contentId : null;
  }

  return null;
}

function titleObjectOfResponseTile(node) {
  if (node.tileRenderer) {
    return node.tileRenderer.metadata?.tileMetadataRenderer?.title || null;
  }
  if (node.lockupViewModel) {
    return (
      node.lockupViewModel.metadata?.lockupMetadataViewModel?.title || null
    );
  }
  return null;
}

function readTitleText(titleObj) {
  if (!titleObj || typeof titleObj !== 'object') {
    return '';
  }
  if (typeof titleObj.content === 'string') {
    return titleObj.content;
  }
  if (typeof titleObj.simpleText === 'string') {
    return titleObj.simpleText;
  }
  if (Array.isArray(titleObj.runs)) {
    return titleObj.runs.map((run) => (run && run.text) || '').join('');
  }
  return '';
}

export function createOriginalTitlesResponseBridge(options) {
  const opts = options || {};
  const win = opts.win || (typeof window !== 'undefined' ? window : null);
  const readConfig =
    typeof opts.readConfig === 'function' ? opts.readConfig : () => true;
  const cacheLimit = Math.max(
    1,
    Number(opts.cacheLimit) || RESPONSE_CACHE_LIMIT
  );
  const tilesPerVideo = Math.max(
    1,
    Number(opts.tilesPerVideo) || RESPONSE_TILES_PER_VIDEO
  );
  const customGetDeArrowStatus =
    typeof opts.getDeArrowStatus === 'function' ? opts.getDeArrowStatus : null;

  // videoId -> Array<tileNode> (last tilesPerVideo seen in parsed responses)
  const videoTiles = new Map();
  // videoId -> resolved original title string (for instant zero-flicker patching on new responses)
  const resolvedTitles = new Map();
  // tileNode -> { titleObj, isLockup, content, simpleText, runs, appliedTitle }
  const patchedRecords = new Map();

  let onResponseUpdate = null;

  function getDeArrowStatus(videoId) {
    if (customGetDeArrowStatus) {
      return customGetDeArrowStatus(videoId);
    }
    if (!readConfig('enableDeArrow') || !readConfig('enableDeArrowTitles')) {
      return 'inactive';
    }
    if (win && typeof win.__ytafDeArrowTitleStatus === 'function') {
      try {
        return win.__ytafDeArrowTitleStatus(videoId);
      } catch (err) {
        return 'unknown';
      }
    }
    return 'unknown';
  }

  function restoreTileRecord(node, rec) {
    if (!rec || !rec.titleObj) {
      patchedRecords.delete(node);
      return false;
    }
    const currentText = readTitleText(rec.titleObj);
    let restored = false;
    // Only revert if this tile still carries the title we wrote (never clobber DeArrow).
    if (currentText === rec.appliedTitle) {
      if (rec.isLockup) {
        rec.titleObj.content = rec.content;
      } else {
        if (rec.simpleText === undefined) {
          delete rec.titleObj.simpleText;
        } else {
          rec.titleObj.simpleText = rec.simpleText;
        }
        if (rec.runs !== undefined) {
          rec.titleObj.runs = rec.runs;
        } else {
          delete rec.titleObj.runs;
        }
      }
      restored = true;
    }
    patchedRecords.delete(node);
    return restored;
  }

  function applyTitleToTileNode(node, videoId, originalTitle) {
    if (!node || !originalTitle) {
      return false;
    }
    const status = getDeArrowStatus(videoId);
    if (status === 'crowdsourced' || status === 'pending') {
      return false;
    }

    const titleObj = titleObjectOfResponseTile(node);
    if (!titleObj || typeof titleObj !== 'object') {
      return false;
    }

    const currentText = readTitleText(titleObj);
    const existing = patchedRecords.get(node);
    if (existing) {
      if (currentText === originalTitle) {
        existing.appliedTitle = originalTitle;
        return false;
      }
      // If DeArrow or another writer replaced our patched title, do not fight it.
      if (currentText !== existing.appliedTitle) {
        patchedRecords.delete(node);
        return false;
      }
      if (existing.isLockup) {
        titleObj.content = originalTitle;
      } else {
        titleObj.simpleText = originalTitle;
        delete titleObj.runs;
      }
      existing.appliedTitle = originalTitle;
      return true;
    }

    if (currentText === originalTitle) {
      return false;
    }

    const isLockup = typeof titleObj.content === 'string';
    if (!isLockup && titleObj.simpleText === undefined && !Array.isArray(titleObj.runs)) {
      return false;
    }

    patchedRecords.set(node, {
      titleObj,
      isLockup,
      content: isLockup ? titleObj.content : undefined,
      simpleText: isLockup ? undefined : titleObj.simpleText,
      runs: isLockup ? undefined : titleObj.runs,
      appliedTitle: originalTitle
    });

    if (isLockup) {
      titleObj.content = originalTitle;
    } else {
      titleObj.simpleText = originalTitle;
      delete titleObj.runs;
    }
    return true;
  }

  function rememberTile(videoId, node) {
    let list = videoTiles.get(videoId);
    if (!list) {
      list = [];
      videoTiles.set(videoId, list);
      while (videoTiles.size > cacheLimit) {
        const oldestId = videoTiles.keys().next().value;
        const oldestList = videoTiles.get(oldestId);
        if (oldestList) {
          for (let i = 0; i < oldestList.length; i += 1) {
            const rec = patchedRecords.get(oldestList[i]);
            if (rec) {
              restoreTileRecord(oldestList[i], rec);
            }
          }
        }
        videoTiles.delete(oldestId);
      }
    } else {
      // Refresh LRU insertion order.
      videoTiles.delete(videoId);
      videoTiles.set(videoId, list);
    }

    if (list.indexOf(node) === -1) {
      if (list.push(node) > tilesPerVideo) {
        const dropped = list.shift();
        const rec = patchedRecords.get(dropped);
        if (rec) {
          restoreTileRecord(dropped, rec);
        }
      }
    }
  }

  function setResolvedTitle(videoId, title) {
    if (!isValidVideoId(videoId) || typeof title !== 'string' || !title.trim()) {
      return;
    }
    const clean = title.trim();
    if (resolvedTitles.has(videoId)) {
      resolvedTitles.delete(videoId);
    }
    resolvedTitles.set(videoId, clean);
    while (resolvedTitles.size > cacheLimit) {
      const oldestKey = resolvedTitles.keys().next().value;
      resolvedTitles.delete(oldestKey);
    }
  }

  function processResponse(data) {
    if (!readConfig('enableOriginalVideoTitles')) {
      return [];
    }
    if (!isEligibleOriginalTitlesResponse(data)) {
      return [];
    }

    const foundIds = [];
    const seen = new Set();
    const queue = [data, 0];
    let index = 0;

    while (index < queue.length && index < RESPONSE_SCAN_MAX_NODES * 2) {
      const node = queue[index];
      const depth = queue[index + 1];
      index += 2;

      if (!node || typeof node !== 'object' || depth > RESPONSE_SCAN_MAX_DEPTH) {
        continue;
      }

      if (node.tileRenderer || node.lockupViewModel) {
        const videoId = videoIdOfResponseTile(node);
        if (videoId) {
          rememberTile(videoId, node);
          if (!seen.has(videoId)) {
            seen.add(videoId);
            foundIds.push(videoId);
          }
          const knownTitle = resolvedTitles.get(videoId);
          if (knownTitle) {
            applyTitleToTileNode(node, videoId, knownTitle);
          }
          continue;
        }
      }

      for (const key in node) {
        if (SKIP_KEYS[key]) {
          continue;
        }
        const value = node[key];
        if (value && typeof value === 'object') {
          queue.push(value, depth + 1);
        }
      }
    }

    if (foundIds.length && typeof onResponseUpdate === 'function') {
      try {
        onResponseUpdate(foundIds);
      } catch (err) {
        // Ignore listener errors.
      }
    }

    return foundIds;
  }

  function applyTitle(videoId, originalTitle) {
    if (!readConfig('enableOriginalVideoTitles')) {
      return 0;
    }
    if (!isValidVideoId(videoId) || typeof originalTitle !== 'string' || !originalTitle.trim()) {
      return 0;
    }
    const clean = originalTitle.trim();
    setResolvedTitle(videoId, clean);

    const list = videoTiles.get(videoId);
    if (!list || !list.length) {
      return 0;
    }
    let patchedCount = 0;
    for (let i = 0; i < list.length; i += 1) {
      if (applyTitleToTileNode(list[i], videoId, clean)) {
        patchedCount += 1;
      }
    }
    return patchedCount;
  }

  function unpatchResponses() {
    let restoredCount = 0;
    patchedRecords.forEach((rec, node) => {
      if (restoreTileRecord(node, rec)) {
        restoredCount += 1;
      }
    });
    patchedRecords.clear();
    videoTiles.clear();
    return restoredCount;
  }

  function clearResolvedTitles() {
    resolvedTitles.clear();
  }

  function setOnResponseUpdate(fn) {
    onResponseUpdate = typeof fn === 'function' ? fn : null;
  }

  function getStats() {
    return {
      trackedVideos: videoTiles.size,
      patchedTiles: patchedRecords.size,
      resolvedTitles: resolvedTitles.size
    };
  }

  return {
    processResponse,
    applyTitle,
    unpatchResponses,
    clearResolvedTitles,
    setOnResponseUpdate,
    getStats
  };
}

export function installOriginalTitlesPreload(win, readConfig) {
  const targetWin = win || (typeof window !== 'undefined' ? window : null);
  if (!targetWin || typeof readConfig !== 'function') {
    return null;
  }
  if (targetWin.__ytafOriginalTitlesBridge) {
    return targetWin.__ytafOriginalTitlesBridge;
  }

  const bridge = createOriginalTitlesResponseBridge({
    win: targetWin,
    readConfig
  });

  targetWin.__ytafOriginalTitlesBridge = bridge;
  targetWin.__ytafOriginalTitlesResponse = (response) => {
    bridge.processResponse(response);
  };

  return bridge;
}
