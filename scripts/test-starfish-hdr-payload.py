#!/usr/bin/env python3
"""Exercise the actual shared Starfish HDR payload builder, without a TV SDK."""
import json
import os
from pathlib import Path
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parent.parent
SOURCE = ROOT / "cobalt-platform/webos/arm/starfish_av_components.cc"

source = SOURCE.read_text()
builder = source[source.index("bool IsFiniteAndPositive("):
                 source.index("std::string Base64(")]
fixture = r'''
#include <cassert>
#include <cmath>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <sstream>
#include <string>

enum SbMediaVideoCodec { kSbMediaVideoCodecH264, kSbMediaVideoCodecVp9,
                         kSbMediaVideoCodecAv1 };
enum SbMediaTransferId { kSbMediaTransferIdBt709 = 1,
                        kSbMediaTransferIdSmpteSt2084 = 16,
                        kSbMediaTransferIdAribStdB67 = 18 };
enum SbMediaRangeId { kSbMediaRangeIdLimited = 1, kSbMediaRangeIdFull = 2 };
struct SbMediaMasteringMetadata {
  float primary_r_chromaticity_x = 0, primary_r_chromaticity_y = 0;
  float primary_g_chromaticity_x = 0, primary_g_chromaticity_y = 0;
  float primary_b_chromaticity_x = 0, primary_b_chromaticity_y = 0;
  float white_point_chromaticity_x = 0, white_point_chromaticity_y = 0;
  float luminance_min = 0, luminance_max = 0;
};
struct SbMediaColorMetadata {
  SbMediaTransferId transfer = kSbMediaTransferIdBt709;
  int primaries = 9, matrix = 9;
  SbMediaRangeId range = kSbMediaRangeIdLimited;
  unsigned bits_per_channel = 10;
  SbMediaMasteringMetadata mastering_metadata{};
  unsigned max_cll = 0, max_fall = 0;
};
''' + builder + r'''
int main() {
  unsetenv("YTAF_VP9_HDR_FALLBACK");
  SbMediaColorMetadata m;
  bool fallback = true;
  auto emit = [&](SbMediaVideoCodec codec, bool expected) {
    const auto payload = BuildHdrInfoPayload(m, codec, &fallback);
    assert(fallback == expected);
    std::cout << (payload.empty() ? "null" : payload) << '\n';
  };
  // 10-bit SDR (including VP9 profile 2) is not HDR.
  emit(kSbMediaVideoCodecVp9, false);
  m.transfer = kSbMediaTransferIdSmpteSt2084;
  emit(kSbMediaVideoCodecVp9, true);
  m.bits_per_channel = 12;
  m.transfer = kSbMediaTransferIdAribStdB67;
  m.range = kSbMediaRangeIdFull;
  emit(kSbMediaVideoCodecVp9, true);
  m.bits_per_channel = 8;
  emit(kSbMediaVideoCodecVp9, false);
  m.bits_per_channel = 10;
  emit(kSbMediaVideoCodecAv1, false);
  emit(kSbMediaVideoCodecH264, false);
  setenv("YTAF_VP9_HDR_FALLBACK", "0", 1);
  emit(kSbMediaVideoCodecVp9, false);
  // Actual metadata must survive unchanged even with the fallback disabled.
  m.transfer = kSbMediaTransferIdSmpteSt2084;
  m.range = kSbMediaRangeIdLimited;
  m.max_cll = 1000;
  m.max_fall = 400;
  m.mastering_metadata.luminance_max = 1000;
  m.mastering_metadata.luminance_min = 0.01f;
  emit(kSbMediaVideoCodecVp9, false);
  emit(kSbMediaVideoCodecAv1, false);
  unsetenv("YTAF_VP9_HDR_FALLBACK");
  emit(kSbMediaVideoCodecVp9, false);
  // Preserve partial real metadata rather than manufacture missing values.
  m.mastering_metadata = {};
  m.max_fall = 0;
  emit(kSbMediaVideoCodecVp9, false);
}
'''

with tempfile.TemporaryDirectory(prefix="ytaf-hdr-payload-") as tmp:
    cc = Path(tmp) / "test.cc"
    exe = Path(tmp) / "test"
    cc.write_text(fixture)
    subprocess.run([os.environ.get("CXX", "c++"), "-std=c++14", "-Wall",
                    "-Wextra", "-Werror", "-fsanitize=undefined",
                    "-fno-sanitize-recover=all", str(cc), "-o", str(exe)], check=True)
    sdr, pq, hlg, eight, av1, h264, disabled, real, real_av1, real_enabled, partial = [
        json.loads(line) for line in subprocess.check_output([str(exe)], text=True).splitlines()
    ]
    assert all(v is None for v in (sdr, eight, av1, h264, disabled))
    unknown = {"maxContentLightLevel": 0, "maxPicAverageLightLevel": 0}
    assert pq == {"hdrType": "HDR10", "sei": unknown,
                  "vui": {"transferCharacteristics": 16, "colorPrimaries": 9,
                          "matrixCoeffs": 9, "videoFullRangeFlag": False}}
    assert hlg == {"hdrType": "HLG", "sei": unknown,
                   "vui": {"transferCharacteristics": 18, "colorPrimaries": 9,
                           "matrixCoeffs": 9, "videoFullRangeFlag": True}}
    assert real == real_av1 == real_enabled
    assert real["sei"] == {"maxContentLightLevel": 1000,
                           "maxPicAverageLightLevel": 400,
                           "minDisplayMasteringLuminance": 100,
                           "maxDisplayMasteringLuminance": 10000000}
    assert partial["sei"] == {"maxContentLightLevel": 1000}
print("VP9 HDR fallback and existing SDR/AV1/static metadata behavior passed")
