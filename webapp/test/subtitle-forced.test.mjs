import assert from 'node:assert/strict';
import test from 'node:test';
import { patchSubtitleTranslateResponse } from '../src/subtitle-translate.mjs';

function translate(tracks) {
  const renderer = { captionTracks: tracks, audioTracks: [{ captionTrackIndices: [0, 1] }] };
  const response = { captions: { playerCaptionsTracklistRenderer: renderer } };
  patchSubtitleTranslateResponse(response, 'de', 'de');
  patchSubtitleTranslateResponse(response, 'de', 'de');
  return renderer;
}

function englishAsr() {
  return { kind: 'asr', languageCode: 'en', baseUrl: '/api/timedtext?lang=en&kind=asr' };
}

test('forced German captions do not replace a full German translation', () => {
  const forced = { kind: 'forced', languageCode: 'de', baseUrl: '/api/timedtext?lang=de' };
  const renderer = translate([forced, englishAsr()]);
  assert.equal(renderer.captionTracks[0], forced);
  assert.equal(renderer.captionTracks[2].baseUrl, '/api/timedtext?lang=en&kind=asr&tlang=de');
  assert.deepEqual(renderer.audioTracks[0].captionTrackIndices, [0, 1, 2]);
});

test('forced captions never outrank full ASR captions as translation sources', () => {
  for (const marker of [
    { kind: 'forced' },
    { vssId: 'f.fr' },
    { baseUrl: '/api/timedtext?lang=fr&kind=forced' }
  ]) {
    const forced = { languageCode: 'fr', baseUrl: '/api/timedtext?lang=fr', ...marker };
    const renderer = translate([forced, englishAsr()]);
    assert.equal(renderer.captionTracks[2].baseUrl, '/api/timedtext?lang=en&kind=asr&tlang=de');
  }
});
