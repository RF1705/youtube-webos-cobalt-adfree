# YouTube webOS Cobalt AdFree

[![CI](https://github.com/RF1705/youtube-webos-cobalt-adfree/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/RF1705/youtube-webos-cobalt-adfree/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/RF1705/youtube-webos-cobalt-adfree?label=latest%20release)](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/RF1705/youtube-webos-cobalt-adfree/total?label=downloads)](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases)

Unofficial Cobalt-based YouTube modification for LG webOS TVs with ad blocking and SponsorBlock support.

The **v2.1.0 stable release** introduces native screen-off background audio and an experimental real-time audio visualizer, improves HDR compatibility on webOS 4.5, restores screensaver behavior at the end of playback, and reduces vendor log noise. Version 2.0 introduced the starterless Cobalt architecture, while v2.0.4 improved Developer Mode storage, remote control compatibility, account selection and UI customization. See the [v2.0.0 release notes](docs/release-v2.0.0.md) for architectural background.

> This project is unofficial and is not affiliated with YouTube, Google, LG or webOS.

![YouTube webOS Cobalt AdFree settings](docs/images/settings.webp)

![YouTube playback with SponsorBlock segments and dislike counts](docs/images/playback.webp)

## What's new in v2.1.0

- **Native Screen Off:** turn off the TV panel while continuing audio playback, with improved remote gesture handling and native wake behavior ([#198](https://github.com/RF1705/youtube-webos-cobalt-adfree/pull/198)).
- **Experimental audio visualizer:** real-time, 24-band FFT spectrum derived from decoded Opus/AAC audio, with three selectable visualization styles and no changes to native audio playback ([#198](https://github.com/RF1705/youtube-webos-cobalt-adfree/pull/198)).
- **HDR compatibility:** fix a missing Starfish API symbol that could crash HDR videos and Shorts on webOS 4.5, while preserving the existing HDR path on newer firmware ([#201](https://github.com/RF1705/youtube-webos-cobalt-adfree/pull/201)).
- **Screensaver recovery:** pause the native Starfish session at end of playback so the TV screensaver can activate again ([#188](https://github.com/RF1705/youtube-webos-cobalt-adfree/pull/188)).
- **Cleaner native logs:** suppress noisy vendor stdout by default while retaining Cobalt and Starboard diagnostics, with opt-in vendor logging for troubleshooting ([#192](https://github.com/RF1705/youtube-webos-cobalt-adfree/pull/192)).

See the [release notes](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases/tag/v2.1.0) and [full changelog](https://github.com/RF1705/youtube-webos-cobalt-adfree/compare/v2.0.4...v2.1.0) for details.

## Features

- YouTube for LG webOS TVs
- Advertisement blocking
- SponsorBlock support
- Return YouTube Dislike support
- Automatic account selection on startup, app return and cast/shared links
- Optional [DeArrow](https://dearrow.ajay.app/) community titles and thumbnails (off by default)
- Optional YouTube logo hiding
- Smooth playback speed switching, including pause/resume and seeking
- Optional playback quality preference (Auto, highest available, or a 2160p/1440p/1080p cap)
- Optional automatic subtitle activation per video (off by default; respects manual changes)
- Optional **Disable AV1 (prefer VP9)** toggle in Playback settings for preferring VP9 bitrate/detail or troubleshooting AV1 playback (8K streams require AV1; restart the app after toggling)
- Optional Shorts visibility and hiding of video end-screen cards
- Optional pure-black OLED menus
- Native screen-off background audio (device-dependent)
- Experimental real-time audio visualizer (five spectrum styles in current development builds; three in v2.1.0)
- Optional autostart integration
- Native starterless Cobalt runtime without the legacy LG Cobalt starter binary
- LG Magic Remote scroll wheel integration, native pointer behavior and dedicated Pause button support
- Native LG TV identification and persistent storage for Developer Mode
- Improved webOS launch/DIAL handling and bundled AAC decoder for livestreams
- Installable `.ipk` package

The configuration screen can be opened with the **GREEN** button on the LG remote.
While a video is playing, press **1** to decrease playback speed or **3** to increase it. Press **0** to toggle subtitles.

### Background audio & visualization

| Remote control | Action |
| --- | --- |
| **BLUE** (short press) | Request native Screen Off while audio continues |
| **BLUE** (hold for at least 700 ms, then release) | Toggle the experimental audio visualizer during supported playback |
| **LEFT / RIGHT** (in visualizer) | Cycle vertical bars, mirrored bars and horizontal center-out bands; development builds also include Spectrum Wave and Radial Spectrum |
| Other navigation or pointer input (in visualizer) | Exit the visualizer without triggering the underlying YouTube action |
| **Volume / Mute / Power** | Remain native system controls |

Normal wake input is handled by webOS. Native Screen Off depends on firmware and TV power-service permissions. The visualizer uses actual decoded audio from the unencrypted shared Starfish playback path; legacy and DRM paths are not supported. Screen Off and both Opus VOD and AAC live-stream visualization (including the AAC transport fix) have been confirmed on a rooted LG webOS 6.5 TV. Non-rooted devices and webOS 26 still need verification. See the [hardware test results in #143](https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/143#issuecomment-7564027667). See [background audio details and test notes](docs/background-audio-prototype.md).

### DeArrow settings

In **General**, enable DeArrow to show separate switches for community titles and thumbnails. Both start enabled and keep their settings when DeArrow is switched off. You can hide the YouTube logo independently.

DeArrow uses the [SponsorBlock/DeArrow API](https://wiki.sponsor.ajay.app/w/API_Docs/DeArrow) and its thumbnail service. When enabled, video IDs are sent to these services; original branding is kept when no replacement is available. Community branding is provided by DeArrow contributors. See [DeArrow](https://dearrow.ajay.app/) for attribution and service information.

## Installation

Download the stable `.ipk` from the [GitHub releases page](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases/latest) and install it using Homebrew Channel, webOS Device Manager, `ares-cli`, or the webOS app install service on rooted devices.

Current stable package: [`youtube.leanback.v4_2.1.0_arm.ipk`](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases/download/v2.1.0/youtube.leanback.v4_2.1.0_arm.ipk).

The package uses the original `youtube.leanback.v4` application id to preserve YouTube sign-in and phone pairing compatibility. Installing it replaces the official YouTube application.

### Homebrew Channel repository

Add the following custom repository in Homebrew Channel:

```text
https://raw.githubusercontent.com/RF1705/youtube-webos-cobalt-adfree/main/repo.json
```

The stable Homebrew Channel entry is automatically synchronized when a new stable release is published. Do not install this package alongside another Homebrew package using the same `youtube.leanback.v4` application id.

### webOS 4 preinstalled YouTube (squashfs overlay)

On some webOS 4 TVs where YouTube is preinstalled as a system app (a read-only squashfs `data.img` with a writable overlay at `/media/cryptofs/apps/usr/palm/applications/youtube.leanback.v4`), installing via `luna://com.webos.appInstallService/dev/install` fails with `errorCode: -5` (`"Failed to extract package"`).

Do **not** unmount or remove the factory squashfs image—the overlay `lowerdir` provides `drm.nfz`, and removing it breaks launch with `errorCode: -302` (`"Failed to identify a proper DRM file"`).

Manual workaround on rooted TVs:

1. Keep the factory squashfs image mounted in place.
2. Extract `data.tar.gz` from the `.ipk` and copy `usr/palm/applications/youtube.leanback.v4/` over the writable overlay directory (`/media/cryptofs/apps/usr/palm/applications/youtube.leanback.v4`) so the new `cobalt`, `appinfo.json`, `content/`, and `lib/` override the `lowerdir`.
3. Keep the directories writable by `gid 5000` (see [#70](https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/70)).
4. Reboot the TV so SAM re-reads `appinfo.json`.

The `.ipk`'s `appinfo.json` already sets `"checkUpdateOnLaunch": false` so webOS 4 does not prompt to overwrite the app with the LG Store version on launch after reboot.

## Autostart

The package declares `supportGIP` in its `appinfo.json`, which lets webOS register it as an input source. To start YouTube automatically with the TV, register it from a shell with Luna access (for example over SSH on a rooted TV):

```sh
# enable
luna-send-pub -n 1 'luna://com.webos.service.eim/addDevice' '{"appId":"youtube.leanback.v4","pigImage":"","mvpdIcon":""}'
# disable
luna-send-pub -n 1 'luna://com.webos.service.eim/deleteDevice' '{"appId":"youtube.leanback.v4"}'
```

If YouTube was registered before updating, run the disable command first, then the enable command again, and reboot the TV.

## Building

Clone the repository:

```sh
git clone https://github.com/RF1705/youtube-webos-cobalt-adfree.git
cd youtube-webos-cobalt-adfree
```

The current Cobalt runtime is built directly for webOS and packaged without an LG Cobalt starter binary. Build helpers and platform patches are contained in `cobalt-platform/` and `scripts/`.

Relevant build scripts include:

- `scripts/build-starterless-cobalt-docker.sh` — builds Cobalt for webOS
- `scripts/package-starterless-cobalt.sh` — creates the application package
- `scripts/build-sdl-webos-docker.sh` — builds the SDL webOS platform dependency

### Build with GitHub Actions

The native runtime and application package are built in two separate manual workflows:

1. Run [Build starterless Cobalt](https://github.com/RF1705/youtube-webos-cobalt-adfree/actions/workflows/build-starterless-cobalt.yml). Select the source branch, upstream Cobalt ref (default: `23.lts.6`), build type (`devel` or `gold`) and compiler parallelism.
2. After the build succeeds, copy its GitHub Actions run ID.
3. Run [Package starterless Cobalt IPK](https://github.com/RF1705/youtube-webos-cobalt-adfree/actions/workflows/package-starterless-ipk.yml) on the intended packaging branch, preferably the same source revision, and enter the run ID as `cobalt_run_id`. Optionally specify the package version; otherwise the version from `starterless-cobalt/appinfo.json` is used.
4. Download the generated IPK from the packaging workflow's artifacts.

The packaging workflow verifies the runtime archive checksum before packaging. The original build artifact must still be available.

## Development

The web application sources are in `webapp/`.

Run the webapp tests with:

```sh
cd webapp
npm install
npm test
```

## Compatibility

Compatibility depends on the webOS version, TV platform, firmware and Cobalt/Starboard runtime. Please use the issue tracker for current device reports and compatibility problems.

## License

This is a **multi-license project**. The webapp is GPL-3.0-only; project-owned native Starboard/webOS integration uses BSD-3-Clause; upstream Cobalt, SDL-webOS, GCC runtimes, and other dependencies keep their respective terms. See [license scope and third-party notices](LICENSES/README.md). Redistributed IPKs include the relevant license texts in `content/licenses/`.

DeArrow TV response and DOM integration follows the architectural approach of [NicholasBly/youtube-webos](https://github.com/NicholasBly/youtube-webos).

### DeArrow implementation

The DeArrow feature modules in `webapp/src/dearrow/` are ported from [NicholasBly/youtube-webos](https://github.com/NicholasBly/youtube-webos/tree/ff1c93e97d5059b4e206a1de57aab6a933676033/src/features/dearrow) (GPL-3.0). Changes: configuration, network/logging adapters, legacy title formatter, text badge and integration with this project's Cobalt preload. Press 7 with DeArrow enabled to toggle the diagnostic overlay. Original thumbnail fallback is retained.
