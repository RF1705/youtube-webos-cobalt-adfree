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
  CycleBackgroundAudioVisualizer(1);
  assert(visualizer_mode.load() == (initial_mode + 1) % kModeCount);
  CycleBackgroundAudioVisualizer(1);
  CycleBackgroundAudioVisualizer(1);
  assert(visualizer_mode.load() == initial_mode);
  CycleBackgroundAudioVisualizer(-1);
  assert(visualizer_mode.load() == (initial_mode + kModeCount - 1) % kModeCount);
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
  std::vector<std::vector<uint8_t>> aac_packets;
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
    if (decoder.Decode(packet, &levels)) ++outputs;
    pts += 21333; off += size;
  }
  assert(outputs > 3);
  assert(*std::max_element(levels.begin(), levels.end()) > 0.1f);
  decoder.Reset();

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
        "starboard/once.h": "#pragma once\n#define SB_ONCE_INITIALIZE_FUNCTION(T,F) T* F(){ static T instance; return &instance; }\n",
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
                    "-lopus", "-lGLESv2", "-ldl", "-o", str(binary)], check=True)
    subprocess.run([str(binary), str(root / "scripts/fixtures/aac/stereo-48k.aac")],
                   check=True, timeout=30)
print("Native visualizer: real Opus, raw AAC-LC, worker, reset and FFT passed")
