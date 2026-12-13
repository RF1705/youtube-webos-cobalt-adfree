# Cobalt 25 LTS migration for webOS

Use `experimental/cobalt25` and upstream `25.lts.60` at
`da2dfd8b59d31d4540128dfcda67ce40404577eb`. The first ARMv7 softfp
experiment uses Starboard API 14 (the minimum on this tag), C++17 and
the existing webOS SDK. Keep production on Cobalt 23 pending TV tests.

## Source checks

```sh
git clone --depth 1 --branch 25.lts.60 https://github.com/youtube/cobalt.git /tmp/cobalt25
python3 scripts/audit-cobalt25-patches.py /tmp/cobalt25
# Optional installation and host syntax checks on a disposable checkout
python3 scripts/audit-cobalt25-patches.py /tmp/cobalt25 --install
bash scripts/test-cobalt25-sources.sh /tmp/cobalt25
```

The audit stages both YTAF patches, then the platform patches in installer
order, generated font and renderer edits and the versioned webOS overlay.
The Cobalt 23 demuxer stop patch is redundant on this revision.
`SbPlayerPipeline::OnDemuxerStreamRead` checks `stopped_` before looking
up the stream and guards both the stream and bridge before use.

The default audit leaves the working tree and index untouched. The install
option requires fresh sources and applies the staged changes in one Git operation.
The host test checks selected C++ units on x86-64. It does not link Cobalt
or compile the SDK-dependent SDL and Starfish implementations.

## First ARM build

In Actions choose **Build starterless Cobalt**, select **experimental/cobalt25**
and explicitly enter **25.lts.60**, **devel** and **4** jobs. GitHub may show
the default branch's Cobalt 23 input. The workflow prepares a fresh checkout,
installs the patches, copies the generated web assets and attempts GN/Ninja.
A successful run produces a runtime archive marked `sb14` and a build log.

## First test IPK (2.9.x)

ARM build and compatibility audit succeeded at 0b7da369d209. Use
**Package starterless Cobalt IPK**, branch **experimental/cobalt25**,
with runtime run ID **49130522960** and version **2.9.0** (or leave the
version empty to use this test default). No new ARM build is needed for
packaging-only changes.

The workflow uses the separate ID `youtube.leanback.cobalt25` and title
**YouTube Cobalt 25 (Beta)**. DIAL, voice/query routing and GIP registration
metadata are omitted to avoid claiming the production application's
integrations. This test package does not replace `youtube.leanback.v4`.
It does not guarantee isolated storage: on rooted TVs the runtime may
still use a shared writable HOME. Do not run both versions concurrently
until storage behavior is verified.

Before releasing, verify SDK and runtime compatibility, direct startup, remote
input, microphone, Starfish video, audio sync, codec changes, repeated seeks,
background playback, resume, network recovery and shutdown. Test on rooted
and unrooted TVs. Hardware validation is still pending. Keep stable releases
on Cobalt 23 until testing is complete.
