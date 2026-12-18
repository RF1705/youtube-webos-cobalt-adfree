# Native IAMF / Eclipsa Audio (issue #133)

Scope: native compressed-stream delivery to LG Starfish only. Do not bundle
libiamf, transcode, or change existing Dolby/Opus/AAC paths. Leave IAMF
unadvertised until native support has been established on actual hardware.
YouTube should retain its normal alternate-stream selection when IAMF is not
supported; availability of E-AC-3 is content/client dependent.

## First step: collect firmware evidence

On a compatible TV (ideally a 2025/2026 LG model with IAMF-capable firmware),
run the read-only probe via SSH:

```sh
sh /tmp/probe-webos-iamf.sh
```

Copy `scripts/probe-webos-iamf.sh` to /tmp first. Run the same probe on an
older TV for a negative control. No media playback, system config changes,
or changes to the current YouTube application are required.

Look for IAMF in the uMediaServer codec capability config, native Starfish
libraries and GStreamer plugins. These are clues, not sufficient conditions
for enabling the codec. A missing string is not proof of no support. Do not
derive support purely from a model year or a webOS major version.

## Verified source starting points

The current main branch packages Cobalt 25.lts.60 / Starboard 14. In the
upstream 25.lts.60 source:

- `starboard/media.h` exposes `kSbMediaAudioCodecIamf` only from API 15.
- `media/base/starboard_utils.cc` similarly gates the Chromium to Starboard
  codec mapping and IAMF channel-layout handling.
- `starboard/shared/starboard/media/mime_util.cc` gates the MP4 IAMF case.
- `starboard/linux/shared/media_is_audio_supported.cc` currently gates IAMF
  support on API 15 and ENABLE_IAMF_DECODE; that software decoder gate must
  not become the capability policy for this native-only port.
- The MP4 demuxer (`media/formats/mp4/mp4_stream_parser.cc`) has IAMF support
  behind ENABLE_PLATFORM_IAMF_AUDIO; it prepends IA descriptors from the
  iacb box to every IA sample. Verify the native framing requirements before
  changing or forwarding that representation.
- Our `cobalt-platform/webos/arm/starfish_av_components.cc` has distinct
  compressed Dolby, Opus and AAC configurations and builds the Starfish
  Load JSON in Owner. IAMF must get its own selection and packet handling,
  not be interpreted as Dolby, Opus or AAC. Account for the Cobalt 25
  overlay when making changes.

## Native integration after firmware evidence

1. Confirm the native Load codec token, required config fields, supported
   IAMF profiles and packet framing against a working native player.
2. Backport the necessary codec/MIME mapping without enabling the software
   decoder or raising the global Starboard ABI version. Audit all relevant
   build flags and validation paths.
3. Add a conservative firmware capability check. Default false for unknown
   firmware. Use the same gate in MIME support and native player selection.
4. Add a separate IAMF native stream path with the verified descriptor and
   packet handling. Keep existing codecs unchanged. Reject unhandled
   configurations rather than advertising support optimistically.
5. Verify stream selection, A/V sync, seeking, representation switches,
   pause/resume, error handling and clean teardown on real hardware. A
   native Load success is not proof of HDMI bitstream passthrough: verify
   the actual format at a compatible receiver/soundbar as a separate test.

## Regression matrix

| TV | IAMF availability | Expected result |
| --- | --- | --- |
| Older TV / unknown firmware | No verified native capability | No IAMF advertisement; normal YouTube audio selection |
| Supported TV, ordinary video | No IAMF stream offered | Existing audio path unchanged |
| Supported TV, IAMF video | Verified native capability | IAMF can be selected and delivered natively |
| Supported TV + compatible receiver | Verified native capability | Verify actual HDMI output format independently |

Test videos from the issue:
- https://www.youtube.com/watch?v=ItvQeAkpG-M
- https://www.youtube.com/watch?v=CD7n92qPuq4

Tracking: https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/133

This initial branch does not enable IAMF playback or alter advertised codec
support. A hardware capability probe and working native stream evidence are
the prerequisites for the actual runtime patch.
