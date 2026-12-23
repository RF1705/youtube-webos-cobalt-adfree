# webOS Widevine investigation (#202)

This branch is an experimental continuation of the verified #202 diagnostic
build. It does **not** implement DRM playback or claim Widevine support.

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
