# webOS DRM Probe

Standalone WAM/HTML5 test app using its own application ID
`com.rf1705.drmprobe`. It can coexist with both Cobalt and the official
YouTube application. It contains no playback implementation and no content.
The source is part of the experimental Widevine investigation; it is not
included in the Cobalt runtime or its IPK.

## Build and run

Use the repository's **Package webOS DRM Probe** workflow, or build locally:

```sh
npm ci --no-audit --no-fund
./node_modules/.bin/ares-package --no-minify --outdir . webos-eme-probe
```

Install the resulting IPK using the same developer-mode app installation
mechanism as other webOS apps, then launch **DRM Probe**. Press OK on
**Run tests** and wait for the results. A photo of the results is sufficient;
the same lines are printed to the Web Inspector console.

## What this checks

- Whether EME is exposed in the packaged app, and whether the system browser
  accepts and creates MediaKeys for Widevine (default, HW_SECURE_ALL and
  HW_SECURE_DECODE) and PlayReady, with an H.264/AAC MP4 configuration.
- Whether the created MediaKeys can be attached to a video element.
- Whether the public webOS DRM service permits an app-owned PlayReady client
  to be created and immediately unloaded. It uses the official JS service
  API if present, or its system PalmServiceBridge transport otherwise.
  No DRM messages or license sessions are created.

The probe does not request protected content, media key sessions, device
identifiers, license URLs or decryption. Normal EME configuration negotiation
uses optional distinctive-identifier and persistent-state requirements
for a temporary session type; no session is actually created. The browser
and service retain all permission and security decisions. An accepted
configuration or MediaKeys object does not establish licensing or playback
support. A missing EME API in an insecure origin is also not a firmware-wide
failure. The service test is not a Widevine CDM and is not equivalent to
PlayReady EME challenge/response compatibility with YouTube.

Official references:
- https://webostv.developer.lge.com/develop/specifications/streaming-protocol-drm
- https://webostv.developer.lge.com/develop/references/drm
- https://webostv.developer.lge.com/develop/guides/drm-content-playback
