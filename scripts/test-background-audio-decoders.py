#!/usr/bin/env python3
"""Exercise the actual visualization worker/decoders on the host (no GL context)."""
import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser(description=__doc__)
parser.add_argument("cobalt", type=Path)
parser.add_argument("--library", type=Path, required=True)
args = parser.parse_args()
cobalt = args.cobalt.resolve()
platform = root / "cobalt-platform/webos/arm"

source = r'''
#include "starboard/webos/arm/background_audio_visualizer.cc"
#include <cassert>
#include <fstream>
#include <iterator>

using namespace starboard::shared::webos;

// Inject the reported firmware error only for RAW transport; ADTS is decoded
// by the real FDK library. This verifies recovery, not just header synthesis.
using namespace starboard::shared;
decltype(libfdkaac::aacDecoder_Open) real_open = nullptr;
decltype(libfdkaac::aacDecoder_DecodeFrame) real_decode = nullptr;
bool raw_transport = false;
unsigned raw_opens = 0, adts_opens = 0, forced_errors = 0;
HANDLE_AACDECODER TrackOpen(TRANSPORT_TYPE transport, UINT layers) {
  raw_transport = transport == TT_MP4_RAW;
  if (raw_transport) ++raw_opens;
  else if (transport == TT_MP4_ADTS) ++adts_opens;
  return real_open(transport, layers);
}
AAC_DECODER_ERROR FailRaw(HANDLE_AACDECODER handle, INT_PCM* pcm,
                          const INT size, const UINT flags) {
  if (raw_transport) {
    ++forced_errors;
    return AAC_DEC_UNKNOWN;
  }
  return real_decode(handle, pcm, size, flags);
}

int main(int argc, char** argv) {
  assert(argc == 2);
  assert(!ToggleBackgroundAudioVisualizer());
  int error = OPUS_OK;
  OpusEncoder* encoder = opus_encoder_create(48000, 2, OPUS_APPLICATION_AUDIO, &error);
  assert(encoder && error == OPUS_OK);
  std::vector<std::vector<uint8_t>> encoded;
  for (int p = 0; p < 15; ++p) {
    std::array<float, 960 * 2> pcm{};
    for (int i = 0; i < 960; ++i)
      pcm[i*2] = pcm[i*2+1] = 0.6f * std::sin(6.28318530718f * 1000 * (i+p*960)/48000);
    std::array<unsigned char, 4096> packet{};
    int n = opus_encode_float(encoder, pcm.data(), 960, packet.data(), packet.size());
    assert(n > 0);
    encoded.emplace_back(packet.begin(), packet.begin() + n);
  }
  opus_encoder_destroy(encoder);
  Decoder decoder;
  Spectrum::Levels levels{};
  int outputs = 0;
  for (size_t i = 0; i < encoded.size(); ++i) {
    Packet packet{};
    packet.opus = true; packet.channels = 2; packet.bytes = encoded[i];
    packet.pts = i * 20000;
    if (decoder.Decode(packet, &levels)) ++outputs;
  }
  assert(outputs >= 4);
  const auto peak = std::max_element(levels.begin(), levels.end()) - levels.begin();
  assert(peak >= 11 && peak <= 14 && levels[peak] > 0.5f);

  // The actual worker publishes real PCM-derived levels while its clock is
  // advancing. Stop, seek/reset and pause must not retain old levels.
  BackgroundAudioSource(true);
  assert(ToggleBackgroundAudioVisualizer());
  const unsigned initial_mode = visualizer_mode.load();
  assert(kModeCount == 5);
  for (unsigned i = 1; i <= kModeCount; ++i) {
    CycleBackgroundAudioVisualizer(1);
    assert(visualizer_mode.load() == (initial_mode + i) % kModeCount);
  }
  for (unsigned i = 1; i <= kModeCount; ++i) {
    CycleBackgroundAudioVisualizer(-1);
    assert(visualizer_mode.load() == (initial_mode + kModeCount - i) % kModeCount);
  }
  assert(BackgroundAudioActive());
  for (size_t i = 0; i < encoded.size(); ++i)
    BackgroundAudioPacket(true, 2, nullptr, 0, encoded[i].data(), encoded[i].size(), i*20000);
  // Best-effort enqueue can lose a packet to lock contention; provide
  // a steady source rather than requiring exact acceptance count.
  bool nonzero = false;
  for (int i = 0; i < 80 && !nonzero; ++i) {
    const int64_t pts = i * 20000;
    auto& p = encoded[i % encoded.size()];
    BackgroundAudioPacket(true, 2, nullptr, 0, p.data(), p.size(), pts);
    BackgroundAudioClock(pts, true);
    std::this_thread::sleep_for(std::chrono::milliseconds(20));
    const auto snapshot = GetAnalysis().Snapshot();
    nonzero = *std::max_element(snapshot.begin(), snapshot.end()) > 0.3f;
  }
  assert(nonzero);
  BackgroundAudioReset();
  assert(GetAnalysis().Snapshot() == Spectrum::Levels{});
  StopBackgroundAudioVisualizer();
  assert(!BackgroundAudioActive());
  BackgroundAudioSource(false);

  // The existing fixture contains real stereo AAC-LC ADTS frames. Strip
  // transport headers: Starfish provides raw access units + AudioSpecificConfig.
  decoder.Reset();
  std::ifstream in(argv[1], std::ios::binary);
  std::vector<uint8_t> bytes{std::istreambuf_iterator<char>(in), {}};
  assert(!bytes.empty());
  outputs = 0;
  std::vector<std::vector<uint8_t>> aac_packets, adts_packets;
  int64_t pts = 0;
  for (size_t off = 0; off < bytes.size();) {
    assert(off + 7 <= bytes.size());
    const uint8_t* p = bytes.data() + off;
    assert(p[0] == 0xff && (p[1] & 0xf0) == 0xf0);
    const size_t size = ((p[3] & 3) << 11) | (p[4] << 3) | (p[5] >> 5);
    const size_t header = (p[1] & 1) ? 7 : 9;
    assert(size > header && off + size <= bytes.size());
    Packet packet{};
    packet.opus = false; packet.channels = 2; packet.asc = {0x11, 0x90};
    packet.pts = pts;
    packet.bytes.assign(p + header, p + size);
    aac_packets.push_back(packet.bytes);
    adts_packets.emplace_back(p, p + size);
    if (decoder.Decode(packet, &levels)) ++outputs;
    pts += 21333; off += size;
  }
  assert(outputs > 3);
  assert(*std::max_element(levels.begin(), levels.end()) > 0.1f);
  decoder.Reset();

  const std::array<uint8_t, 2> config{0x11, 0x90};
  std::vector<uint8_t> wrapped;
  assert(WrapAdts(aac_packets.front(), config, &wrapped));
  assert(IsAdts(wrapped, config));
  assert(IsAdts(adts_packets.front(), config));
  assert(!IsAdts(wrapped, {0x12, 0x10}));
  auto invalid = wrapped;
  invalid.pop_back();
  assert(!IsAdts(invalid, config));
  assert(!WrapAdts(std::vector<uint8_t>(8192), config, &wrapped));
  assert(!WrapAdts(aac_packets.front(), {0x11, 0x80}, &wrapped));

  // Decode real ADTS packets without wrapping them twice.
  outputs = 0;
  pts = 0;
  for (auto& bytes : adts_packets) {
    Packet packet{};
    packet.channels = 2; packet.asc = config; packet.pts = pts;
    packet.bytes = bytes;
    if (decoder.Decode(packet, &levels)) ++outputs;
    pts += 21333;
  }
  assert(outputs > 3);
  assert(*std::max_element(levels.begin(), levels.end()) > 0.1f);
  decoder.Reset();

  // Force code 5 on RAW, exactly as observed on webOS. Verify the fallback
  // opens once, produces genuine FFT output and survives a timestamp gap.
  real_open = libfdkaac::aacDecoder_Open;
  real_decode = libfdkaac::aacDecoder_DecodeFrame;
  libfdkaac::aacDecoder_Open = TrackOpen;
  libfdkaac::aacDecoder_DecodeFrame = FailRaw;
  outputs = 0;
  pts = 0;
  for (size_t i = 0; i < aac_packets.size(); ++i) {
    if (i == aac_packets.size() / 2) pts += 250000;
    Packet packet{};
    packet.channels = 2; packet.asc = config; packet.pts = pts;
    packet.bytes = aac_packets[i];
    if (decoder.Decode(packet, &levels)) ++outputs;
    pts += 21333;
  }
  assert(forced_errors == 3 && raw_opens == 1 && adts_opens == 2);
  assert(outputs > 3);
  assert(*std::max_element(levels.begin(), levels.end()) > 0.1f);
  decoder.Reset();
  libfdkaac::aacDecoder_Open = real_open;
  libfdkaac::aacDecoder_DecodeFrame = real_decode;

  // Reproduce a live AAC presentation clock leading the packet timestamps
  // by 500 ms. The previous 250 ms discard policy dropped every packet.
  BackgroundAudioSource(true);
  assert(ToggleBackgroundAudioVisualizer());
  const uint8_t asc[] = {0x11, 0x90};
  nonzero = false;
  for (int i = 0; i < 80 && !nonzero; ++i) {
    const int64_t packet_pts = 10000000 + i * 21333;
    auto& p = aac_packets[i % aac_packets.size()];
    BackgroundAudioClock(packet_pts + 500000, true);
    BackgroundAudioPacket(false, 2, asc, sizeof(asc), p.data(), p.size(), packet_pts);
    std::this_thread::sleep_for(std::chrono::milliseconds(22));
    const auto snapshot = GetAnalysis().Snapshot();
    nonzero = *std::max_element(snapshot.begin(), snapshot.end()) > 0.1f;
  }
  assert(nonzero);
  StopBackgroundAudioVisualizer();
  BackgroundAudioSource(false);
  return 0;
}
'''

with tempfile.TemporaryDirectory(prefix="ytaf-visualizer-") as directory:
    tmp = Path(directory)
    stubs = tmp / "include"
    for name, content in {
        "starboard/common/log.h": "#pragma once\n#include <cassert>\n#include <sstream>\n#define SB_DCHECK(v) assert(v)\n#define SB_LOG(v) std::ostringstream()\n",
        "starboard/shared/internal_only.h": "#pragma once\n",
        # Match Starboard once.h: its singleton is heap-allocated and never
        # destroyed. A function-local object here unloaded FDK before the
        # static Analysis worker joined, causing an intermittent exit SIGSEGV.
        "starboard/once.h": "#pragma once\n#define SB_ONCE_INITIALIZE_FUNCTION(T,F) T* F(){ static T* instance = new T(); return instance; }\n",
    }.items():
        p = stubs / name
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(content)
    platform_link = stubs / "starboard/webos/arm"
    platform_link.parent.mkdir(parents=True, exist_ok=True)
    platform_link.symlink_to(platform, target_is_directory=True)
    opus_link = stubs / "third_party/opus/include"
    opus_link.parent.mkdir(parents=True)
    opus_link.symlink_to("/usr/include/opus", target_is_directory=True)
    app = tmp / "app"
    (app / "lib").mkdir(parents=True)
    shutil.copyfile(args.library, app / "lib/libfdk-aac.so")
    cpp = tmp / "test.cc"
    cpp.write_text(source)
    binary = app / "test"
    subprocess.run([os.environ.get("CXX", "c++"), "-std=c++14", "-Wall", "-Wextra",
                    "-Werror", "-pthread", "-fsanitize=undefined",
                    "-fno-sanitize-recover=all", "-DSTARBOARD_WEBOS",
                    "-I" + str(stubs), "-I" + str(cobalt), str(cpp),
                    str(cobalt / "starboard/shared/libfdkaac/libfdkaac_library_loader.cc"),
                    "-lopus", "-lGLESv2", "-lEGL", "-ldl", "-o", str(binary)], check=True)
    # Exercise process teardown repeatedly, not only the successful decode.
    for _ in range(5):
        subprocess.run([str(binary), str(root / "scripts/fixtures/aac/stereo-48k.aac")],
                       check=True, timeout=30)
print("Native visualizer: real Opus, RAW/ADTS AAC-LC, forced code-5 recovery, worker and FFT passed")
