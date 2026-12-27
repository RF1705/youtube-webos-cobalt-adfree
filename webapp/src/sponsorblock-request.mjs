import { sha256Hex } from './sha256.mjs';

const HASH_PREFIX_LENGTH = 4;

// Only a short hash prefix leaves the TV. The server answers with every video
// sharing that prefix, so it is not told which one is being watched.
export function skipSegmentsUrl(api, videoId, categories) {
  const categoryParams = categories
    .map((category) => `category=${encodeURIComponent(category)}`)
    .join('&');
  const prefix = sha256Hex(videoId).substring(0, HASH_PREFIX_LENGTH);
  return `${api}/skipSegments/${prefix}?${categoryParams}&actionType=skip&actionType=poi`;
}

export function segmentsForVideo(results, videoId) {
  if (!Array.isArray(results)) return [];
  const match = results.find((entry) => entry && entry.videoID === videoId);
  return Array.isArray(match?.segments) ? match.segments : [];
}
