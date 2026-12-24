# webOS Widevine investigation (#202)

This branch is an experimental continuation of the verified #202 diagnostic
build. It now contains the first native CDM initialization implementation. It does **not** yet implement DRM playback or claim Widevine support.

## First milestone: confirm DRM and runtime prerequisites

The test report for #202 showed different itags in Guest Mode and signed-in mode.
The same itags occur in DRM-protected TVHTML5 formats reported in yt-dlp #12563.
This is strong circumstantial evidence, not proof until the player response
shows DRM metadata.

The diagnostic build records:

- `drmAdaptiveFormats` and `drmFormats` counts plus allowlisted `drmFamilies`
  per format. A missing field is distinguished from a present empty array.
- Calls and results of the player's existing EME
  `navigator.requestMediaKeySystemAccess` negotiation, including allowlisted
  security robustness values. The native result and promise are unchanged.
- Visibility, readability and ELF class/machine of the LG Widevine CE, WV CDM
  and secure-video-path libraries from the actual Cobalt application process,
  not from an SSH root shell. No library is loaded or invoked.

No license requests, EME sessions, provisioning or credentials are generated
by the diagnostics. No DRM checks are disabled, no support is falsely advertised,
and no license URLs, tokens, PSSH, keys or session IDs are recorded.

## On-device validation

Build and install the regular TV IPK (not the PJTR variant) from this branch.
Fully close the app, clear the old log when possible, and open the same video
first as a guest and then after signing in. Save the results separately.

```sh
grep -F '[YTAF media]' /tmp/cobalt-starterless.log
```

Look for `drm-library`, `player-response`, `adaptive-format`, `eme-request`
and `eme-result`. Test with Developer Mode as well as root. The read-only probe
reports a readable ARM32 ELF, not whether the vendor CDM is actually usable
from a native app.

## Confirmed on the maintainer's TV

The original diagnostic IPK returned 38 adaptive formats with no DRM on an
ordinary video. A guest-mode failing response had 58 adaptive formats, all
DRM-protected. H.264 MP4 formats listed WIDEVINE and PLAYREADY; VP9 WebM listed
WIDEVINE. EME rejected Widevine, and all three firmware Widevine/SVP libraries
were readable ARM32 ELF files inside the application process. DRM is therefore
a concrete playback blocker, independent of the HE-AAC investigation.

## Native CDM10 initialization test

The experimental native implementation loads the existing LG firmware
`/usr/lib/libwvcdm_shared.so` with `RTLD_NOW | RTLD_LOCAL` and resolves the LG
CDM module entry points. It creates a real CDM10 instance using the published
LG webOS ABI, requests hardware-secure codecs, handles initialization and
host timers, and destroys the instance before deinitializing/unloading.
It requests neither persistent state nor distinctive identifiers. Unsupported
host protection/attestation/storage services report genuine failure.
No session, license request, decrypt operation or capability override occurs.

Rebuild the **native Cobalt runtime** from this branch, then build/install the
TV IPK. Fully close the app first (do not launch a running/preloaded instance).
From the TV SSH shell:

```sh
luna-send -n 1 luna://com.webos.applicationManager/launch \\
  '{"id":"youtube.leanback.v4","params":{"ytafWidevineInitTest":true}}'
sleep 8
grep -F '[YTAF media] widevine-init' /tmp/cobalt-starterless.log | tail -n 25
```

The app deliberately exits after this test; the next normal launch is unchanged.
A 20-second watchdog terminates the dedicated test if a synchronous CDM call
hangs. `create-instance-ok` verifies that the CDM accepted the LG ABI and key
system. `initialization-accepted` verifies the initialization callback, **not**
license acquisition, security level or playback. `dlopen-failed`,
`required-export-missing`, `create-instance-rejected`, `initialization-rejected`
and `initialization-timeout` identify different failure stages. A last line
without an exit code may indicate a synchronous vendor crash or timeout.
For a manually launched native binary, the equivalent opt-in flag is
`--ytaf-widevine-init-test`; an SSH-root binary launch does not prove access
from the application sandbox. Use the OS launch test above for that purpose.

Host-side tests use mock shared objects built against the same LG interface:
`bash scripts/test-webos-widevine-cdm.sh`. They validate the lifecycle,
missing exports, negative responses and timeout, not actual firmware DRM.

## Follow-up after the first native test

On the maintainer's TV, LG's CDM10 module loaded, the instance was created,
and the initialization returned but was rejected. The vendor printed its
Widevine 16 OP-TEE build banner; the kernel showed decoder activity but
no specific CDM rejection reason. The expanded probe logs the names of host
callbacks, initialization result, and numeric rejection/status codes only.
It never logs session data, raw rejection text, identifiers or challenges.

The original launch parameter remains the hardware-secure initialization
test. A second cold launch can explicitly compare initialization without
requesting hardware-secure codecs:

```sh
luna-send -n 1 luna://com.webos.applicationManager/launch \
  '{"id":"youtube.leanback.v4","params":{"ytafWidevineInitTest":"cdm-only"}}'
```

This comparison is **initialization only**, not a software decrypt path,
security-level fallback, or a request for a license. Both modes deny
persistent-state and distinctive-identifier use and report unavailable host
services truthfully. Neither enables EME or starts playback.

## Native initialization blocked on the tested TV

Both explicit initialization modes rejected through CDM's
`OnInitialized(false)` without additional host service requests. The
running Cobalt process's app sandbox did not expose the OP-TEE device nodes
that exist on the host. This is a concrete platform limitation for the
secure path on this device; no change to the CDM configuration can provide
a missing authorized platform interface. Kodi issue #1951 reports a similar
limitation for older webOS versions using the same CDM version.

The standalone [webOS DRM Probe](../webos-eme-probe/README.md) tests the two
documented platform interfaces from a separate normal web application:
system-browser EME and the PlayReady DRM service. It does not replace the
Cobalt or YouTube app. The native CDM result is not a test of these other
platform interfaces.

## Architecture decision: documented PlayReady service vs. EME

The maintainer's standalone DRM Probe succeeded in all cases: system-browser
Widevine default, HW_SECURE_ALL, HW_SECURE_DECODE, and PlayReady EME accepted
access, created MediaKeys and attached them to a video element. Its own
PlayReady system-service client was also loaded and unloaded. This confirms
that ordinary web applications on the device can initialize LG's DRM stack;
it is not a license or actual playback test. MediaKeys belong to the system
browser's media element and cannot be transferred into Cobalt.

LG's documented service supports PlayReady pre/post-acquisition and passes a
DRM client ID to its URL-based media pipeline through `option.drm`. It
does not expose the generic CDM operation set needed by EME:
generateRequest, opaque message callback, update, key-status callback,
temporary sessions and the encrypted-sample/secure-output contract.
The LG guide specifically directs MSE players to EME. Our Starfish path uses
BUFFERSTREAM (demuxed audio/video samples), and currently rejects any
encrypted buffers. Setting only `option.drm.clientId` would not provide
license exchange or establish a protected sample handoff. Do not treat
service-load success as evidence of Cobalt DRM playback.

The device's `libplayreadycdm.so` contains the same CDM10 entry point names
as the Widevine module. This makes its actual EME-compatible native CDM the
next candidate to validate, rather than trying to translate EME into the
documented URL-playback DRM service. The same initialization-only loader
now supports PlayReady, using the fixed firmware library and actual key
system `com.microsoft.playready`. The loader checks real exports and the
module must accept interface version 10. Run only on an explicit cold launch:

```sh
luna-send -n 1 luna://com.webos.applicationManager/launch \
  '{"id":"youtube.leanback.v4","params":{"ytafPlayReadyInitTest":true}}'

grep -F '[YTAF media] playready-init' /tmp/cobalt-starterless.log | tail -n 40
```

As a distinct opt-in comparison, `"ytafPlayReadyInitTest":"cdm-only"`
requests initialization without hardware-secure codecs, not a playback
fallback. No key system support is advertised, no license session starts
and no encrypted input is accepted by Starfish. A successful CDM
initialization is necessary but not sufficient for native DRM playback.
If neither direct CDM can initialize in the native sandbox, the supported
alternative is a system-browser playback backend that owns the full
protected video element and original license exchange, rather than
transferring keys between processes.

References:
- https://webostv.developer.lge.com/develop/guides/drm-content-playback
- https://webostv.developer.lge.com/develop/references/drm
- https://webostv.developer.lge.com/develop/references/drm-message
- https://webostv.developer.lge.com/develop/guides/mediaoption-parameter
- https://www.w3.org/TR/encrypted-media/

## Next milestone: standards-compliant native DRM

Before implementing playback, establish a supported or authorized native
CDM/secure-output interface for each targeted firmware, including the
Widevine 16.3 CE library reported on the maintainer's TV. Cobalt 25's internal
Widevine backend uses private build dependencies and is not directly
compatible with the vendor library. Validate with authorized Widevine test
content and the original license server, starting with EME key-system support
and session lifecycle; preserve license security requirements and secure
output. Do not copy device credentials, distribute the proprietary library,
modify DRM enforcement, or expose clear samples where protected output is
required.

References:

- https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/202
- https://github.com/yt-dlp/yt-dlp/issues/12563
- https://webostv.developer.lge.com/develop/specifications/streaming-protocol-drm
