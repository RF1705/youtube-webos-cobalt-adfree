# webOS Widevine (#202)

This experimental branch uses Widevine through the TV's own CE CDM,
`/usr/lib/libwidevine_ce_cdm_shared.so` 16.3.0, with **software output**. It is
the only DRM backend and is always active; there is no launch flag.

## How it works

The setup follows
[sostk/webos-wpe-browser](https://github.com/sostk/webos-wpe-browser/tree/742fc141a1b27b9abd3b6e73fd4e2312cf129b46/drm/ocdm-widevine)
and upstream Cobalt's `starboard/shared/widevine/drm_system_widevine.cc`:
the CDM is initialized with `kNoSecureOutput`, decrypts each sample into
memory, and the player passes the sample to the normal Starfish pipeline.
Only decryption runs in software; video decoding stays in hardware.

- The code is `cobalt-platform/webos/arm/widevine_ce/backend.cc`.
- H.264 and VP9 with AAC or Opus are advertised, in MP4 and WebM, with CENC
  (AES-CTR) only.
- Robustness may be empty, `SW_SECURE_CRYPTO` or `SW_SECURE_DECODE`, the same
  set webos-wpe-browser gets from WebKit. `HW_SECURE_*` is refused. YouTube's
  startup check asks for VP9 with `HW_SECURE_ALL` or `SW_SECURE_DECODE`; for
  playback it falls back to a request without robustness.
  The license server still sees the CDM's real security level and decides.
- Without the library, with another CDM version, or when the CDM cannot reach
  the TV's secure hardware, no DRM is advertised. The app checks this once per
  start (`probe status=0` in the log means it works). The check runs in a second
  process, because the vendor library crashes on some TVs (#280); see
  `widevine_ce/probe_process.h`. The app itself starts the CDM only for a
  protected video.
- The CDM needs `/dev/tee0` on MediaTek TVs, but LG's sandbox rules expose it to
  native developer apps on Realtek TVs only. On a rooted TV the app asks the
  Homebrew Channel (`exec`) to add the node to its own sandbox; see
  `widevine_ce/tee_node.h`. Without root such a TV has no Widevine in this app.
- Several MediaKeys may exist at once, as YouTube creates overlapping ones.
- The CDM's files live in the app's private storage directory. Certificates of
  other applications are neither read nor copied.
- A CDM policy rejection fails the sample and is never bypassed. Keys,
  licenses, challenges and content are not logged.

One step differs from webos-wpe-browser: the device certificate request goes
through the application as an EME `individualization-request`, as in upstream
Cobalt. The app contains no provisioning address or API key.

## Verified on a TV

On an OLED65B19LA (MediaTek MT5889, webOS 6, rooted), build 09a68de played a
protected YouTube video in 1080p H.264: YouTube answered the individualization
request and granted a license for software output. With `/dev/tee0` removed from
the sandbox the same video stayed black, as the CDM could not create the
provisioning request (status 99999).

Not verified: VP9 and resolutions above 1080p, and other TV models.

CDM versions by webOS release, from webosbrew's firmware data: 4.5 has 14.0,
5 has 15.1, 6 has 16.3, 22 and 23 have 16.4, 24 and later have 17.1. The app
accepts 16.3 and 16.4. 16.4 exports the same entry points but is untested; the
others have a different interface: 17.1 is covered below, 14 and 15 are not used.

## webOS 24 and later (CDM 17.1.x, #276)

17.x puts the destructors first in every class, adds methods and drops the
`ClientInfo` argument of `Cdm::initialize()`. `widevine_ce/cdm17.h` maps it to
the 16.x interface. It reads the method order from the vtable of `CobaltCdm` in
the firmware's `libwidevine-wrapper.so`; if that fails, Widevine is not offered.

On an LG G5 (webOS 11, 17.1.2) the CDM creates an instance and a provisioning
request through `/dev/lg/se0`, without `/dev/tee0`. Licenses and decryption are
not confirmed there yet. The `DecryptionBatch` layout is assumed to be that of
16.x; `cdm17-first-decrypt` in the log marks the first use.

## Checking it on a TV

Start the app normally, play a protected video, then run:

```sh
grep -aE 'widevine-ce|eme-.*com.widevine.alpha' /tmp/cobalt-starterless.log | tail -n 80
```

A complete run shows, in this order: `initialize status=0`,
`create-instance-ok`, on first use `device-provisioning-request` and
`device-provisioning-response`, `generate-request`, `session-message`,
`update-session status=0`, `key-statuses`, `first-licensed-sample`.
`sample-rejected-by-cdm` means that the CDM refused the output.

Host tests with a mock CDM: `bash scripts/test-webos-widevine-ce.sh`. They do
not exercise the TV firmware or a real license.

## Removed earlier approaches

PlayReady, LG's CDM10 module `libwvcdm_shared.so`, the secure video path and
their probes were removed. On the maintainer's TV the CDM10 module initialized
only once `/dev/tee0` was available in the app sandbox. Its licenses were then
accepted, but playback through the secure video path failed when samples were
decrypted. The code is in the Git history up to `9adf639`.

## Licensing

`widevine_ce/` is GPL-3.0-only. Do not publish an IPK from this branch before
reviewing the combined licensing, see `LICENSES/README.md`. No proprietary CDM,
credential or certificate is redistributed.
