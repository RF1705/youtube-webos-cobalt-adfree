import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import vm from 'node:vm';

test('startup hooks preserve the playback context when serializing player requests', () => {
  // Run the entry point's local side-effect scripts without booting the UI.
  const entry = new URL('../src/adblock-main.js', import.meta.url);
  const source = readFileSync(entry, 'utf8');
  const context = vm.createContext({ self: {} });
  const scripts = /^import\s+['"](\.\/[^'"]+)['"];/gm;
  for (const [, name] of source.matchAll(scripts)) {
    if (name === './ui.js') continue;
    const file = new URL(name.endsWith('.js') ? name : name + '.js', entry);
    vm.runInContext(readFileSync(file, 'utf8'), context, { filename: name });
  }

  for (const original of [{}, { isInlinePlaybackNoAd: false }, { isInlinePlaybackNoAd: true }]) {
    context.request = { playbackContext: { contentPlaybackContext: { ...original } } };
    const expected = JSON.stringify(context.request);
    assert.equal(vm.runInContext('JSON.stringify(request)', context), expected);
    assert.deepEqual(context.request.playbackContext.contentPlaybackContext, original);
  }
});
