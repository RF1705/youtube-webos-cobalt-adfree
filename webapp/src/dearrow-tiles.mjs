import { validVideoId, videoIdFromUrl } from './dearrow-api.mjs';

export function collectVideoTiles(response) {
  const found = [], queue = [[response, 0]];
  const skip = /^(responseContext|frameworkUpdates|trackingParams|onLongPressCommand|onSelectCommand|onFocusCommand|navigationEndpoint)$/;
  for (let i = 0; i < queue.length && i < 20000; i++) {
    const [node, depth] = queue[i];
    if (!node || typeof node !== 'object' || depth > 24) continue;
    const tile = node.tileRenderer;
    const renderer = node.videoRenderer || node.compactVideoRenderer || node.gridVideoRenderer;
    if (tile && (!tile.contentType || tile.contentType === 'TILE_CONTENT_TYPE_VIDEO')) {
      const id = tile.contentId || tile.onSelectCommand?.watchEndpoint?.videoId || tile.navigationEndpoint?.watchEndpoint?.videoId;
      if (validVideoId(id)) {
        found.push({ id, title: tile.metadata?.tileMetadataRenderer?.title, thumbnail: tile.header?.tileHeaderRenderer?.thumbnail });
        continue;
      }
    }
    if (renderer && validVideoId(renderer.videoId)) {
      found.push({ id: renderer.videoId, title: renderer.title, thumbnail: renderer.thumbnail });
      continue;
    }
    for (const key of Object.keys(node)) {
      if (!skip.test(key) && node[key] && typeof node[key] === 'object' && queue.length < 20000)
        queue.push([node[key], depth + 1]);
    }
  }
  return found;
}

export function readTitle(title) {
  if (!title) return null;
  if (typeof title.simpleText === 'string') return title.simpleText;
  return Array.isArray(title.runs) ? title.runs.map(r => r.text || '').join('') : null;
}

export function rememberTile(tile) {
  return { ...tile, originalTitle: readTitle(tile.title), simpleText: tile.title?.simpleText,
    runs: tile.title?.runs, thumbnails: tile.thumbnail?.thumbnails };
}

export function patchTile(tile, title, thumbnail) {
  if (tile.title) {
    if (title) { tile.title.simpleText = title; delete tile.title.runs; }
    else {
      if (tile.simpleText === undefined) delete tile.title.simpleText; else tile.title.simpleText = tile.simpleText;
      if (tile.runs !== undefined) tile.title.runs = tile.runs; else delete tile.title.runs;
    }
  }
  if (tile.thumbnail && Array.isArray(tile.thumbnails)) {
    tile.thumbnail.thumbnails = thumbnail ? [{ url: thumbnail, width: 480, height: 270 }] : tile.thumbnails;
  }
}

export function identifyThumbnail(value, owners) {
  const url = String(value || '').match(/url\(["']?([^"')]+)["']?\)/)?.[1] || value;
  return owners.get(url) || videoIdFromUrl(url);
}
