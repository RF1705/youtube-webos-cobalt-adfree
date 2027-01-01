# Eclipsa Audio (IAMF)

On TVs that support it, the app hands the original IAMF stream to LG's own
player (Starfish). There is no software decoder and no transcoding. Requested in
[#133](https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/133).

## Detection

LG lists the codecs of the media pipeline in
`/etc/umediaserver/device_codec_capability_config.json`. The app offers IAMF to
YouTube only if that file contains `"name" : "IAMF"` and the shared Starfish
backend runs in its default mode. An unreadable file counts as unsupported.
Otherwise YouTube picks another format.

Model year, webOS version and GStreamer plugins are not used: webOS 25/26
reportedly installs the IAMF decoder element on some older boards too.

## Playback

- `codec.audio` is `IAMF`, with `iamfInfo: {"channels": 2, "sampleRate": 48}`.
  Chromium's MP4 parser always reports IAMF as stereo; the descriptors carry the
  real layout.
- Cobalt's MP4 demuxer puts the IAMF descriptors in front of every sample. The
  samples go to Starfish unchanged, without a `streamHeader`.
- As with Dolby, the AAC/Opus volume balance and the audio visualizer do not apply.
- After a native error, IAMF stays off until the app restarts. No other decoder
  could take over, so YouTube has to choose another format.

LG's player is expected to decode IAMF to PCM, so an IAMF bitstream over HDMI is
not expected.

## Tested

[LG G5 on webOS 11.2](https://github.com/RF1705/youtube-webos-cobalt-adfree/issues/133#issuecomment-8272069982)
with an eARC soundbar: AV1 in 1080p and 4K, pause and seeking. The first video
after the app started still used AAC, because YouTube asked for IAMF only
afterwards.

Test videos: https://www.youtube.com/watch?v=ItvQeAkpG-M and
https://www.youtube.com/watch?v=CD7n92qPuq4
