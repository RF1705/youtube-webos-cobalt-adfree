# Native background audio (Issue #143)

Experimental branch based on current main, retaining the native Starfish
playback changes. No change to audio/video playback or app permissions.

## Screen-off behavior

- Blue press starts a gesture; key repeat is ignored.
- The first short Blue release opens a 350 ms double-click window.
  The second short press/release within the gesture executes the configured
  double-click action; otherwise execute the configured single-click action
  after the deadline. No sleep or blocking wait is introduced.
- Other deliberate input and background transitions cancel pending gestures.
  Pointer motion during the click sequence is ignored to avoid canceling
  a double click due to Magic Remote jitter.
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

## Blue click / visualizer

By default, click Blue once to toggle the visualizer or double-click Blue
(within 350 ms) to request native Screen Off. A single click waits for the
window to expire; a double click does not trigger the single action first.
Both functions are configurable in the Green menu under Playback: single
click, double click, hold for at least 700 ms and release, or disabled.
Choosing an occupied gesture swaps the two assignments. Left/right cycle
five spectrum styles (vertical, mirrored, horizontal, Spectrum Wave and
Radial Spectrum) in both directions.
Other navigation or pointer input exits the visualizer and consumes the
exit gesture rather than passing it through to YouTube. Volume, mute and
power keys do not explicitly exit it. Backgrounding or ending the shared player releases analysis state.
The decoder runs independently of the Starfish pipeline and never outputs
sound or changes playback rate, routing, codec selection or timestamps.

- Existing Cobalt libopus decodes mono/stereo mapping-family-0 Opus.
- The already bundled FDK-AAC loader handles raw AAC-LC access units using
  the two-byte AudioSpecificConfig. Complete matching ADTS frames are
  detected directly; three consecutive hard RAW failures switch to ADTS,
  wrapping raw access units with a validated seven-byte header. The fallback
  persists across packet gaps until a stream reset; repeated ADTS errors
  back off for one second. No new runtime libraries are packaged.
  The actual loaded decoder library path, transport, configuration and first
  successful PCM format are logged.
- Only accepted, unencrypted audio packets from the shared Starfish A/V
  path are copied. The queue is capped at 512 packets / 2 MiB; lock
  contention or overflow drops analysis packets, not playback packets.
  On activation a bounded, non-mutating visit of the existing replay history
  primes the queue. The analysis thread sleeps while disabled and releases
  its decoder on reset/deactivation.
- Decode against the native media clock: Opus uses an 80 ms lead and 250 ms
  late limit; AAC uses a 200 ms lead and 1 s late limit to accommodate the
  projected native clock. Sustained silent, paused or stale output becomes
  completely black; seeks/reloads reset analysis. Clock alignment is approximate, not
  sample-accurate. Five-second cumulative analysis diagnostics report queue
  depth, head timestamp offset, packet counts, decoder errors and FFT output;
  decoder failure codes are rate-limited.
- 2048-sample mono PCM, Hann-windowed FFT, 24 logarithmic bands, dBFS.
- Spectrum Wave interpolates FFT bands into three dim, smoothly varying
  layered traces. It is an artistic spectrum, not a time-domain waveform.
  Radial Spectrum uses 24 dotted frequency rays, a bass-responsive inner
  ring and slow rotation. The GLES2 renderer batches smooth wave strips
  and signed-distance quads (rounded bars, circular points, local glow).
  It uses one draw call and a bounded vertex buffer; no extra libraries,
  textures, framebuffer or fullscreen blur. On incompatible contexts,
  shader/link/upload/draw failure falls back to the scissor-clear path.
  Render performance and appearance still require on-device verification.
- Render a black opaque background and dim moving spectra immediately
  before Cobalt's existing display EGL swap. All modes, including fallback,
  remain black during sustained silence. Force a refresh approximately every
  33 ms (30 fps target), plus a final UI redraw on exit. Restore GL state
  and mark the overwritten framebuffer invalid for partial redraw.
- The native video plane is deliberately left alone: opaque alpha should
  cover a normal punch-out plane below the UI, but this depends on LG's
  compositor and must be confirmed on each supported hardware generation.
- Legacy/DRM/non-shared media paths do not provide this tap and visualization
  is unavailable there. No fake spectrum, microphone, system audio capture,
  second audio output, or privilege escalation is used.

## Hardware test matrix

- Build the Cobalt runtime from this branch, package its artifact from
  the same branch, install the resulting IPK (not a webapp-only update).
- Playing video: double-click Blue should turn the physical panel off once,
  without flashing the visualizer, with uninterrupted audio; repeat with
  a remote held still and with the Magic Remote pointer visible.
- While dark: volume should not request wake; mute may wake the panel at
  the webOS system level. Pointer movement or
  OK/arrow should wake through webOS. Verify the following key works and
  no stale wake request produces -102.
- Test Blue while off, rapid repeats, a canceled gesture, missing keyup,
  focus changes, app exit, playback transitions and a rejected subscription.
- Single-click Blue during eligible Opus or AAC playback: spectrum appears
  after the double-click window, audio stays uninterrupted, no screen-off
  request, video plane is fully covered. Check pause/resume, seeking, rate
  changes, left/right style cycling (without seeking), a later single click,
  reversed/disabled mappings, persistence across app restart,
  navigation (without activating YouTube), volume, pointer movement, and
  whether the original UI and native video restore immediately.
- Repeat on the legacy backend: the visualization action must be a no-op, not mute or
  obscure playback. Measure CPU load and check A/V stability on older TVs.
- Capture logs tagged [background-audio] and note webOS version/model,
  rooted status, and whether getPowerState subscription actually delivers
  both Screen Off and Active.
- Prior hardware evidence: LG 55NANO80SPA, rooted, webOS 6.5; issue comment
  https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/143#issuecomment-7500205776.
  Screen Off and Opus visualization passed on commit f258c2c; the AAC live
  spectrum was blank. At 35d05de all three Opus modes and exit-key consumption
  passed; AAC packets arrived on time, but DecodeFrame returned 5
  (AAC_DEC_UNKNOWN). The ADTS fallback is a targeted hypothesis, not a
  confirmed firmware fix. See issue comment 7521022703.
  Non-rooted and webOS 26 still require verification.

## Host regression test

```sh
c++ -std=c++14 -Wall -Wextra -Werror -I cobalt-platform/webos/arm \
  scripts/test-background-audio-gesture.cc -o /tmp/background-audio-test
/tmp/background-audio-test
```

This tests timing, repeat filtering, wake state, cancellation and tick wrap.
The spectrum unit test and test-background-audio-decoders.py additionally
exercise the actual analysis worker using real Opus and raw AAC packets,
including a 500 ms AAC clock offset, cyclic style selection, original ADTS
frames and synthesized ADTS after three injected RAW code-5 failures.
CI builds FDK-AAC from the pinned source for the latter. These host tests
are not a Cobalt ARM cross-build or an SDL/Luna/GL/compositor hardware test.
