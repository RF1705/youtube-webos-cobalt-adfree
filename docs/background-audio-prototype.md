# Native background audio (Issue #143)

Experimental branch based on current main, retaining the native Starfish
playback changes. No change to audio/video playback or app permissions.

## Screen-off behavior

- Blue press starts a gesture; key repeat is ignored.
- Blue release before 700 ms schedules one native tvpower turnOffScreen
  request after 150 ms, allowing the system to finish handling the release.
  No sleep or blocking wait is introduced.
- Other input and background transitions cancel pending gestures.
- Subscribe to tvpower/power/getPowerState on the app-named Luna bus.
  Dispatch alone never marks the panel off; actual state notifications do.
- Let webOS wake on normal input. Never swallow unrelated keys on the basis
  of stale local screen state. If Blue starts while Screen Off is observed,
  it cannot schedule another off request on release; if the panel is still
  observed off, request turnOnScreen. Volume/power are not used to send wake
  requests.
- A rejected subscription must not break remote navigation. Blue toggle
  after native wake may be ambiguous when notifications are unavailable;
  test on each device. Native tvpower permissions remain device-dependent.

## Long press / visualizer

The gesture dispatcher distinguishes a hold of at least 700 ms on release
from a short press. It logs the visualizer request, but does **not** currently
show a visualization or switch playback mode.

The shared Starfish A/V implementation receives compressed AAC or Opus
packets, not decoded PCM. Do not route an active HTMLMediaElement through
Web Audio just to test visualization: it may mute hardware playback and
LG's browser does not support createMediaElementSource. A fake animation,
microphone capture or global audio capture is not a substitute for an
app-local spectrum.

The isolated BackgroundAudioSpectrum implementation now analyzes 2048
real mono PCM samples using a Hann-windowed FFT, producing 24 logarithmic
frequency bands with normalized dBFS levels. Host tests cover silence,
known low/high tones, amplitude and invalid input. It is not yet attached
to the player or renderer.

Remaining integration experiment:
1. Reuse an existing software decoder on a bounded, best-effort copy of
   this app's unencrypted audio packets (AAC/Opus), separate from playback.
   Verify codec support, seek/reset handling and CPU cost. Do not change
   Starfish timestamps, feeding, routing or decode mode.
2. Pass decoded PCM to BackgroundAudioSpectrum and publish low-rate spectrum
   snapshots. Align with playback time and stop on pause/seek/exit.
3. Render a dim moving spectrum; explicitly handle the native exported
   video plane, which can remain visible under an HTML overlay. Restore
   video geometry and input on exit, and disable cleanly on unsupported
   paths. Validate on real hardware before enabling this mode.

## Hardware test matrix

- Build the Cobalt runtime from this branch, package its artifact from
  the same branch, install the resulting IPK (not a webapp-only update).
- Playing video: short Blue press should turn the physical panel off once
  after release, with uninterrupted audio; repeat with a remote held still.
- While dark: volume/mute should not request wake; pointer movement or
  OK/arrow should wake through webOS. Verify the following key works and
  no stale wake request produces -102.
- Test Blue while off, rapid repeats, a canceled gesture, missing keyup,
  focus changes, app exit, playback transitions and a rejected subscription.
- Hold Blue for >=700 ms and release: no short-press screen-off request;
  log the long-press action. No visualizer is displayed yet.
- Capture logs tagged [background-audio] and note webOS version/model,
  rooted status, and whether getPowerState subscription actually delivers
  both Screen Off and Active.
- Prior hardware evidence: LG 55NANO80SPA, rooted, webOS 6.5; issue comment
  https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/143#issuecomment-7494821830.
  Non-rooted and webOS 26 still require verification.

## Host regression test

```sh
c++ -std=c++14 -Wall -Wextra -Werror -I cobalt-platform/webos/arm \
  scripts/test-background-audio-gesture.cc -o /tmp/background-audio-test
/tmp/background-audio-test
```

This tests timing, repeat filtering, wake state, cancellation and tick wrap;
it is not an SDL/Luna integration or hardware test.
