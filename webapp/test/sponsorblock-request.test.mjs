import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sha256Hex } from '../src/sha256.mjs';
import { segmentsForVideo, skipSegmentsUrl } from '../src/sponsorblock-request.mjs';

test('sha256Hex matches the platform implementation across block boundaries', () => {
  for (let length = 0; length <= 130; length += 1) {
    const value = 'aZ09_-'.repeat(22).substring(0, length);
    assert.equal(sha256Hex(value), createHash('sha256').update(value).digest('hex'));
  }
});

test('request URL carries a hash prefix and never the video ID', () => {
  const url = skipSegmentsUrl('https://example.test/api', 'dQw4w9WgXcQ', ['sponsor', 'poi_highlight']);
  assert.equal(
    url,
    'https://example.test/api/skipSegments/5f6b?category=sponsor&category=poi_highlight&actionType=skip&actionType=poi'
  );
});

test('only segments of the requested video are used', () => {
  const own = [{ category: 'sponsor', segment: [1, 2] }];
  const results = [
    { videoID: 'other', segments: [{ category: 'sponsor', segment: [5, 6] }] },
    { videoID: 'mine', segments: own }
  ];
  assert.equal(segmentsForVideo(results, 'mine'), own);
  assert.deepEqual(segmentsForVideo(results, 'missing'), []);
  assert.deepEqual(segmentsForVideo(null, 'mine'), []);
});
