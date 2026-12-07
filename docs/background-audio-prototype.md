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

## Long press / visualizer (experimental)

Hold Blue for at least 700 ms and release to toggle the visualizer. Short
Blue still requests native Screen Off after its delay. Other navigation
or pointer input exits the visualizer; volume/power keys do not explicitly
exit it. Backgrounding or ending the shared player releases analysis state.
The decoder runs independently of the Starfish pipeline and never outputs
sound or changes playback rate, routing, codec selection or timestamps.

- Existing Cobalt libopus decodes mono/stereo mapping-family-0 Opus.
- The already bundled FDK-AAC loader decodes raw AAC-LC access units using
  the two-byte AudioSpecificConfig. No new runtime libraries are packaged.
- Only accepted, unencrypted audio packets from the shared Starfish A/V
  path are copied. The queue is capped at 512 packets / 2 MiB; lock
  contention or overflow drops analysis packets, not playback packets.
  On activation a bounded, non-mutating visit of the existing replay history
  primes the queue. The analysis thread sleeps while disabled and releases
  its decoder on reset/deactivation.
- Decode against the native media clock (80 ms lead, discard packets more
  than 250 ms late). Paused/stale output is silent, and seeks/reloads reset
  analysis. Clock alignment is approximate, not sample-accurate.
- 2048-sample mono PCM, Hann-windowed FFT, 24 logarithmic bands, dBFS.
- Render a black opaque background and dim moving bars immediately before
  Cobalt's existing display EGL swap. Force a refresh approximately every
  40 ms (25 fps target), plus a final UI redraw on exit. Restore GL state
  and mark the overwritten framebuffer invalid for partial redraw.
- The native video plane is deliberately left alone: opaque alpha should
  cover a normal punch-out plane below the UI, but this depends on LG's
  compositor and must be confirmed on each supported hardware generation.
- Legacy/DRM/non-shared media paths do not provide this tap and long press
  is unavailable there. No fake spectrum, microphone, system audio capture,
  second audio output, or privilege escalation is used.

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
- Hold Blue for >=700 ms and release during eligible Opus or AAC playback:
  spectrum appears, audio stays uninterrupted, no short-press screen-off
  request, video plane is fully covered. Check pause/resume, seeking, rate
  changes, another long press, navigation, volume, pointer movement, and
  whether the original UI and native video restore immediately.
- Repeat on the legacy backend: long press must be a no-op, not mute or
  obscure playback. Measure CPU load and check A/V stability on older TVs.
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

This tests timing, repeat filtering, wake state, cancellation and tick wrap.
The spectrum unit test and test-background-audio-decoders.py additionally
exercise the actual analysis worker using real Opus and raw AAC packets.
CI builds FDK-AAC from the pinned source for the latter. These host tests
are not a Cobalt ARM cross-build or an SDL/Luna/GL/compositor hardware test.
