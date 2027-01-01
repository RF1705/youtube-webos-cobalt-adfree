# YouTube webOS Cobalt AdFree

[![CI](https://github.com/RF1705/youtube-webos-cobalt-adfree/actions/workflows/ci.yml/badge.svg?branch=main)](https://github.com/RF1705/youtube-webos-cobalt-adfree/actions/workflows/ci.yml)
[![Latest release](https://img.shields.io/github/v/release/RF1705/youtube-webos-cobalt-adfree?label=latest%20release)](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases/latest)
[![Downloads](https://img.shields.io/github/downloads/RF1705/youtube-webos-cobalt-adfree/total?label=downloads)](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases)

Unofficial Cobalt-based YouTube modification for LG webOS TVs with ad blocking and SponsorBlock support.

The app runs on **Cobalt 25 LTS (25.lts.60) / Starboard 14**. Press **GREEN** on your LG remote to open settings.

> This project is unofficial and is not affiliated with YouTube, Google, LG or webOS.

![YouTube webOS Cobalt AdFree settings](docs/images/settings.webp)

![YouTube playback with SponsorBlock segments and dislike counts](docs/images/playback.webp)

## What's new in v3.3.0

- **Widevine on webOS 24 and later** — DRM-protected videos now also play on newer TVs (webOS 9–11, Widevine 17.1). Tested on two rooted TVs; TVs without root are untested ([#276](https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/276), [#286](https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/286)).
- **Auto-translated subtitles** — Watch videos with YouTube's translated subtitles in 33 languages. Choose a language under **GREEN → Playback → Auto-translate subtitles** (off by default). Thanks to [@Dani-VP](https://github.com/Dani-VP).
- **Catalan** — New interface language. Thanks to [@seergi893](https://github.com/seergi893).
- **Cast picker name** — Phones show your TV's name instead of a placeholder. Thanks to [@repparw](https://github.com/repparw).

### New in v3.2.3

- **High CPU usage fixed** — In versions 3.2.1 and 3.2.2, the app could keep a full CPU core busy after browsing or switching videos ([#285](https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/285)). A bug in Cobalt's UDP code, used for HTTP/3, kept waking the network thread. HTTP/3 stays enabled.

### New in v3.2.2

- **Startup crash fixed** — On some webOS TVs, versions 3.1.0 to 3.2.1 closed a few seconds after launch because the TV's own Widevine library crashed ([#280](https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/280)). The Widevine check now runs in a separate process, so the app keeps running. DRM-protected videos remain unavailable on those TVs.

### New in v3.2.1

- **[Original video titles](#original-video-titles)** — Prefer the uploader’s title over YouTube’s automatic translation. Enable **GREEN → Appearance → Original video titles**.
- **HTTP/3** — When QUIC is enabled, Cobalt 25 now defaults to QUIC v1 (RFC 9000), replacing the obsolete Q046 protocol.

Thanks to [@Dani-VP](https://github.com/Dani-VP) for both changes.

## Features

- YouTube for LG webOS TVs
- Advertisement blocking
- SponsorBlock with per-channel exceptions
- Experimental [Widevine DRM playback](#widevine-drm) on supported devices
- Return YouTube Dislike support
- Automatic account selection on startup, app return and cast/shared links
- Optional [original video titles](#original-video-titles) from YouTube (off by default)
- Optional [DeArrow](https://dearrow.ajay.app/) community titles and thumbnails (off by default)
- Optional YouTube logo hiding
- Smooth playback speed switching, including pause/resume and seeking
- Optional playback quality preference (Auto, highest available, or a 2160p/1440p/1080p cap)
- Video queue: long-press a video and add it to the queue for sequential playback
- Optional automatic subtitle activation per video (off by default; respects manual changes)
- Optional auto-translated subtitles in 33 languages (off by default)
- Optional **Disable AV1 (prefer VP9)** toggle in Playback settings for preferring VP9 bitrate/detail or troubleshooting AV1 playback (8K streams require AV1; restart the app after toggling)
- Optional Shorts visibility and hiding of video end-screen cards
- Optional pure-black OLED menus
- Optional OLED-friendly on-screen clock
- Native screen-off background audio (device-dependent), with a pure-black screen fallback
- Real-time GPU-accelerated audio visualizer (five spectrum styles, with legacy rendering fallback)
- Configurable BLUE button gestures for background audio
- Native Dolby Digital / Dolby Digital Plus passthrough and experimental Dolby Atmos
- Native [Eclipsa Audio (IAMF)](docs/eclipsa-audio.md) on TVs that support it (confirmed on an LG G5)
- Configurable AAC/Opus volume balance (0–100%)
- AV1 and VP9 HDR playback on compatible hardware
- Optional autostart integration
- Native starterless Cobalt 25 LTS runtime (Starboard 14) without the legacy LG Cobalt starter binary
- LG Magic Remote scroll wheel integration, native pointer behavior and dedicated Pause button support
- Local LG TV information and unified persistent storage for rooted and Developer Mode installations
- Improved webOS launch/DIAL handling and bundled AAC decoder for livestreams
- Installable `.ipk` package

The configuration screen can be opened with the **GREEN** button on the LG remote.
While a video is playing, press **1** to decrease playback speed or **3** to increase it. Press **0** to toggle subtitles. If your remote has no number keys, use YouTube’s on-screen playback controls.

### Widevine DRM

> [!IMPORTANT]
> On **webOS 5–7**, some TVs require **root access** to play Widevine-protected videos. On affected MediaTek models, the app needs the Homebrew Channel on a rooted TV to access the secure hardware. Developer Mode alone is insufficient on these models.
>
> **webOS 24 and later** (shown as webOS 9–11 on the TV) works without the Homebrew Channel’s help on the rooted TVs tested so far. TVs without root are untested.

The app checks Widevine support at startup. Availability depends on your TV’s chipset and firmware. If Widevine is unavailable, you can still watch unprotected videos. See the [Widevine compatibility notes](docs/webos-widevine-investigation.md) for technical details.

### Background audio & visualization

| Remote control | Action |
| --- | --- |
| **BLUE** (single click) | Toggle the audio visualizer during supported playback (default) |
| **BLUE** (double click within 350 ms) | Request native Screen Off while audio continues (default) |
| **BLUE** (long press, at least 700 ms and release) | Disabled by default; configurable |
| **LEFT / RIGHT** (in visualizer) | Cycle through vertical bars, mirrored bars, horizontal center-out bands, Spectrum Wave and Radial Spectrum |
| Other navigation or pointer input (in visualizer) | Exit the visualizer without triggering the underlying YouTube action |
| **Volume / Mute / Power** | Remain native system controls |

In the **GREEN** settings menu under **Button mapping**, configure **Screen Off** and **Audio Visualizer** independently. Choose single click, double click, long press or disabled. Assigning an occupied gesture swaps the two assignments. The settings are saved automatically.

The five styles use a smooth OpenGL ES renderer with rounded bars, continuous waves and circular radial dots, local glow and automatic fallback to the original renderer if necessary. Sustained silence fades smoothly to a black screen, and paused playback clears the visualizer. The selected style is saved across app restarts; OLED pixel shifting is retained.

Normal wake input is handled by webOS. Native Screen Off depends on firmware and TV power-service permissions. If the panel cannot be turned off, the app renders a pure-black screen instead; audio playback continues. The visualizer uses actual decoded audio from the unencrypted shared Starfish playback path; legacy and DRM paths are not supported. Screen Off and both Opus VOD and AAC live-stream visualization (including the AAC transport fix) have been confirmed on a rooted LG webOS 6.5 TV. Non-rooted devices and webOS 26 still need verification. See the [hardware test results in #143](https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/143#issuecomment-7564027667). See [background audio details and test notes](docs/background-audio-prototype.md).

### On-screen clock

Under **GREEN → Appearance**, enable the optional on-screen clock and choose whether it is always visible, only shown in menus, or only shown during playback. Choose a screen corner and a 12-hour or 24-hour format. The clock is off by default and periodically shifts its position to reduce OLED burn-in risk.

### Dolby audio and volume balance

Native AC3 and E-AC3 passthrough is enabled by default for supported streams and hardware. Dolby Digital 5.1 has been tested on real hardware. Atmos signaling is experimental and requires a compatible stream, TV, audio output configuration and sound system.

To reduce volume differences between Dolby and non-Dolby playback, open **GREEN → Playback → AAC / Opus volume (Dolby balance)**:

1. Navigate to the volume slider and press **OK** to enter adjustment mode.
2. Use **LEFT / RIGHT** to adjust the level from 0% to 100% in 1% increments (hold to repeat).
3. Press **OK** or **Back** to exit adjustment mode.

You can also drag the slider using the Magic Remote pointer. Changes take effect immediately and are saved automatically. The default is 70%; 0% mutes the supported AAC/Opus playback path, while 100% applies no additional attenuation. Dolby passthrough and the TV's native volume controls are unaffected.

### Video queue

Hold **OK** on a video tile and choose **Add to queue**. Add more videos from the home feed, search results or recommendations. The queue is local to the current app session and does not create a YouTube playlist. After the current video finishes, queued videos play in the order they were added; once the queue is empty, normal YouTube behavior resumes.

The **Queue** row under the player lists the remaining videos. Select a video to play it now, long-press a queued video to remove it, or select **Clear queue** to empty the list. The queue row is built from YouTube TV's watch-next response; cached views may refresh the row on the next navigation. The feature is independent of ad blocking and SponsorBlock.

**Queue** below **Subscriptions** in the left navigation opens the queue as a page of its own. While a video is playing, select **Show queue as playlist** in the queue row to open it as a column on the right, similar to a playlist on the YouTube website. **Up/Down** selects a video and **OK** plays it, **Right** reaches the buttons to move it up (↑) or remove it (✕), and **Back** closes it. The video keeps playing beside the column. You can also assign the same action to a remote button under **GREEN → Button mapping**.

### SponsorBlock settings

Under **GREEN → SponsorBlock**, choose a mode for each segment category: **Auto skip**, **Ask first**, **Markers only**, or **Off**. Existing enabled categories keep auto-skipping; disabled categories stay off. With Ask first, press **OK** (or click the hint with the Magic Remote) while the unobtrusive skip hint is visible. Doing nothing keeps the video playing.

While watching a video, select **Add current channel** at the top of SponsorBlock settings to disable skipping for that channel. Open **Channel exceptions** to see all saved channels and select **Remove** next to any entry. The app displays channel names whenever available and can look up missing names from YouTube when the settings are open. Timeline markers remain visible for enabled categories. Exceptions are identified by channel ID and stored locally; skipping waits for matching channel metadata whenever exceptions exist.

### DeArrow settings

Under **Appearance** (from v3.1.0; **General** in v3.0.1), enable DeArrow to show separate switches for community titles and thumbnails. Both start enabled and keep their settings when DeArrow is switched off. You can hide the YouTube logo independently.

DeArrow uses the [SponsorBlock/DeArrow API](https://wiki.sponsor.ajay.app/w/API_Docs/DeArrow) and its thumbnail service. When enabled, video IDs are sent to these services; original branding is kept when no replacement is available. Community branding is provided by DeArrow contributors. See [DeArrow](https://dearrow.ajay.app/) for attribution and service information.

### Original video titles

Press **GREEN**, open **Appearance** and turn on **Original video titles**. The app looks up titles through YouTube’s own `/oembed` endpoint and caches them for the current session. This option is off by default and makes no extra requests while disabled.

If DeArrow community titles are enabled, they take priority. When no community title is available, the app tries the uploader’s title. If that lookup fails, the title shown by YouTube stays in place.

### Video lookup services

You can turn off each lookup in the **GREEN** menu.

| Service | Default | What identifies the video |
| --- | --- | --- |
| SponsorBlock | On | The first 4 characters of a hash of the video ID, not the ID itself |
| Return YouTube Dislike | On | The video ID |
| DeArrow | Off | The video ID |
| Original video titles (YouTube oEmbed) | Off | The video URL containing the video ID |

## Installation

Install the stable `.ipk` using Homebrew Channel, webOS Device Manager, `ares-cli`, or the webOS app install service on rooted devices.

On the [latest stable release](https://github.com/RF1705/youtube-webos-cobalt-adfree/releases/latest), open **Assets** and choose the file for your device.

| Device | Package name |
| --- | --- |
| LG webOS TV | `youtube.leanback.v4_<version>_arm.ipk` |
| LG webOS projector | `youtube.leanback.v4-pjtr_<version>_arm.ipk` |

Both variants use the same Cobalt runtime. The TV package uses the original `youtube.leanback.v4` application id to preserve YouTube sign-in and phone pairing compatibility. Installing it replaces the official YouTube application.

> **Storage migration and downgrade warning (v3.0.1 onward):** Cobalt now uses
> `APPDIR/storage/` on both rooted and Developer Mode installations. On launch,
> existing nonempty savegames in the app directory are moved into `storage/`,
> replacing conflicting files without a backup. If both locations contain
> a profile, you may need to sign in again after the upgrade. A downgrade
> to an older version may create a separate profile or appear to lose your
> login and settings.
> Re-upgrading can overwrite the newer profile with the old-version profile.
> Developers testing older builds should back up their savegames before
> switching versions.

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

The current Cobalt 25 LTS runtime (`25.lts.60`, Starboard 14) is built directly for webOS and packaged without an LG Cobalt starter binary. Build helpers and platform patches are contained in `cobalt-platform/` and `scripts/`.

Relevant build scripts include:

- `scripts/build-starterless-cobalt-docker.sh` — builds Cobalt for webOS
- `scripts/package-starterless-cobalt.sh` — creates the application package
- `scripts/build-sdl-webos-docker.sh` — builds the SDL webOS platform dependency

### Build with GitHub Actions

The native runtime and application package are built in two separate manual workflows:

1. Run [Build starterless Cobalt](https://github.com/RF1705/youtube-webos-cobalt-adfree/actions/workflows/build-starterless-cobalt.yml). Select the source branch, upstream Cobalt ref (default: `25.lts.60`), build type (`devel` or `gold`) and compiler parallelism.
2. After the build succeeds, copy its GitHub Actions run ID.
3. Run [Package starterless Cobalt IPK](https://github.com/RF1705/youtube-webos-cobalt-adfree/actions/workflows/package-starterless-ipk.yml) on the intended packaging branch, preferably the same source revision, and enter the run ID as `cobalt_run_id`. Optionally specify the package version; otherwise the version from `starterless-cobalt/appinfo.json` is used.
4. Download the generated IPK from the packaging workflow's artifacts.

The packaging workflow verifies the runtime archive checksum before packaging. The original build artifact must still be available.

## Development

The web application sources are in `webapp/`.

Run the webapp tests with:

```sh
cd webapp
# Node.js 24
npm install
npm test
```

## Compatibility

Compatibility depends on the webOS version, TV platform, firmware and Cobalt/Starboard runtime. Not every older webOS model has been verified with Cobalt 25. Native Screen Off and Dolby output also depend on device capabilities, firmware and permissions. Dolby Atmos remains experimental.

Please use the [issue tracker](https://github.com/RF1705/youtube-webos-cobalt-adfree/issues) for compatibility reports and include your device model, webOS version, app version and relevant playback details (codec, HDR or audio format).

## License

This is a **multi-license project**. The webapp is GPL-3.0-only; project-owned native Starboard/webOS integration uses BSD-3-Clause; upstream Cobalt, SDL-webOS, GCC runtimes, and other dependencies keep their respective terms. See [license scope and third-party notices](LICENSES/README.md). Redistributed IPKs include the relevant license texts in `content/licenses/`.

### DeArrow implementation

The DeArrow feature modules in `webapp/src/dearrow/` are ported from [NicholasBly/youtube-webos](https://github.com/NicholasBly/youtube-webos/tree/ff1c93e97d5059b4e206a1de57aab6a933676033/src/features/dearrow) (GPL-3.0). Changes: configuration, network/logging adapters, legacy title formatter, text badge and integration with this project's Cobalt preload. Press 7 with DeArrow enabled to toggle the diagnostic overlay. Original thumbnail fallback is retained.
