# YouTube webOS Cobalt AdFree

[![CI](https://github.com/RF1705/youtube-webos-cobalt-adfree/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/RF1705/youtube-webos-cobalt-adfree/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/RF1705/youtube-webos-cobalt-adfree?label=latest%20release)](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/RF1705/youtube-webos-cobalt-adfree/total?label=downloads)](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases)

Unofficial Cobalt-based YouTube modification for LG webOS TVs with ad blocking and SponsorBlock support.

The **v2.0.4 stable release** improves Developer Mode storage, native LG TV identification, remote control compatibility, account selection and UI customization. Version 2.0 introduced the starterless Cobalt architecture, while v2.0.1 and v2.0.2 improved playback speed switching, seeking and video quality. See the [v2.0.0 release notes](docs/release-v2.0.0.md) for architectural background.

> This project is unofficial and is not affiliated with YouTube, Google, LG or webOS.

![YouTube webOS Cobalt AdFree settings](docs/images/settings.webp)

![YouTube playback with SponsorBlock segments and dislike counts](docs/images/playback.webp)

## What's new in v2.0.4

- Persistent Cobalt storage in Developer Mode, fixing lost sign-in and settings after app restarts.
- Native LG webOS TV identification instead of generic Linux desktop metadata.
- Native Magic Remote cursor behavior, respecting TV pointer size settings.
- Support for dedicated Pause buttons and improved numeric input in PIN and modal dialogs.
- Optional pure-black OLED menus and an option to hide video end-screen cards (both opt-in).
- Automatic account selection when returning to the app or opening cast/shared video links.
- Improved Return YouTube Dislike lifecycle handling when switching videos.
- Localized playback quality settings and playback speed notifications, plus an app version badge in the settings header.

See the [release notes](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases/tag/v2.0.4) and [full changelog](https://github.com/RF1705/youtube-webos-cobalt-adfree/compare/v2.0.3...v2.0.4) for details.

## Features

- YouTube for LG webOS TVs
- Advertisement blocking
- SponsorBlock support
- Return YouTube Dislike support
- Automatic account selection on startup, app return and cast/shared links
- Smooth playback speed switching, including pause/resume and seeking
- Optional playback quality preference (Auto, highest available, or a 2160p/1440p/1080p cap)
- Optional Shorts visibility and hiding of video end-screen cards
- Optional pure-black OLED menus
- Optional autostart integration
- Native starterless Cobalt runtime without the legacy LG Cobalt starter binary
- LG Magic Remote scroll wheel integration, native pointer behavior and dedicated Pause button support
- Native LG TV identification and persistent storage for Developer Mode
- Improved webOS launch/DIAL handling and bundled AAC decoder for livestreams
- Installable `.ipk` package

The configuration screen can be opened with the **GREEN** button on the LG remote.
While a video is playing, press **1** to decrease playback speed or **3** to increase it. Press **0** to toggle subtitles.

## Installation

Download the stable `.ipk` from the [GitHub releases page](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases/latest) and install it using Homebrew Channel, webOS Device Manager, `ares-cli`, or the webOS app install service on rooted devices.

Current stable package: [`youtube.leanback.v4_2.0.4_arm.ipk`](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases/download/v2.0.4/youtube.leanback.v4_2.0.4_arm.ipk).

The package uses the original `youtube.leanback.v4` application id to preserve YouTube sign-in and phone pairing compatibility. Installing it replaces the official YouTube application.

### Homebrew Channel repository

Add the following custom repository in Homebrew Channel:

```text
https://raw.githubusercontent.com/RF1705/youtube-webos-cobalt-adfree/main/repo.json
```

The stable Homebrew Channel entry is automatically synchronized when a new stable release is published. Do not install this package alongside another Homebrew package using the same `youtube.leanback.v4` application id.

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
