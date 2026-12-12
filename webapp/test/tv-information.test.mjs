import assert from 'node:assert/strict';
import test from 'node:test';
import { readTvInformation } from '../src/tv-information.mjs';

test('reads LG Cobalt native properties including underscore chipset', () => {
  const ua = 'Mozilla/5.0 (webOS.TV 6.5.0) Cobalt/23.lts.6.123-gold (unlike Gecko) V8/8.8 Starboard/13, LG_TV_LM21A_ATSC_0/03.51.17 (LG, 55NANO80SPA)';
  assert.deepEqual(readTvInformation(ua, { width: 1920, height: 1080 }), {
    brand: 'LG', model: '55NANO80SPA', webos: '6.5.0',
    firmware: '03.51.17', chipset: 'LM21A_ATSC', cobalt: '23.lts.6.123-gold',
    starboard: '13', screen: '1920 × 1080'
  });
});

test('missing native fields and firmware fallback are not invented', () => {
  const ua = 'Mozilla/5.0 (webOS.TV 10.3.1) Cobalt/23.lts.6.123-gold (unlike Gecko), LG_TV_Unknown_0/10.3.1 (LG, webOS_TV)';
  const result = readTvInformation(ua);
  assert.equal(result.webos, '10.3.1');
  for (const key of ['model', 'firmware', 'chipset', 'starboard', 'screen']) assert.equal(result[key], '', key);
});

test('ordinary browsers and missing screen APIs do not crash or invent TV details', () => {
  const result = readTvInformation('Mozilla/5.0 (Linux) Chrome/120', null);
  for (const value of Object.values(result)) assert.equal(value, '');
  assert.equal(readTvInformation('', { width: 0, height: 1080 }).screen, '');
});
