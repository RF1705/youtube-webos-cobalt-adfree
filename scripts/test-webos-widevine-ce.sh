#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT
include="$build/include"
mkdir -p "$include/starboard/shared/starboard/"{drm,player}
# Compile the adapter against the actual Starboard 25.lts.60 DRM API.
# Other platform-only dependencies are minimal host test shims.
upstream=https://raw.githubusercontent.com/youtube/cobalt/da2dfd8b59d31d4540128dfcda67ce40404577eb
for path in starboard/drm.h starboard/shared/starboard/drm/drm_system_internal.h; do
  if [[ -n "${YTAF_COBALT_SOURCE_DIR:-}" ]]; then
    cp "$YTAF_COBALT_SOURCE_DIR/$path" "$include/$path"
  else
    curl -fsSL --retry 5 --retry-delay 2 "$upstream/$path" -o "$include/$path"
  fi
done
cat > "$include/starboard/export.h" <<'HEADER'
#pragma once
#define SB_EXPORT
#define SB_C_FORCE_INLINE inline
HEADER
cat > "$include/starboard/types.h" <<'HEADER'
#pragma once
#include <stdint.h>
#include <stddef.h>
#define kSbInvalidInt (-1)
HEADER
cat > "$include/starboard/shared/internal_only.h" <<'HEADER'
#pragma once
HEADER
cat > "$include/starboard/shared/starboard/player/input_buffer_internal.h" <<'HEADER'
#pragma once
#include "starboard/drm.h"
#include "starboard/media.h"
#include <vector>
namespace starboard { namespace shared { namespace starboard { namespace player {
class InputBuffer {
 public:
  explicit InputBuffer(const SbDrmSampleInfo* info, SbMediaType type = kSbMediaTypeVideo)
      : info_(info), type_(type) {}
  const SbDrmSampleInfo* drm_info() const { return info_; }
  const uint8_t* data() const { return data_.data(); }
  int size() const { return data_.size(); }
  int64_t timestamp() const { return 19000; }
  SbMediaType sample_type() const { return type_; }
  void SetDecryptedContent(std::vector<uint8_t> v) { data_ = v; info_ = nullptr; }
 private:
  const SbDrmSampleInfo* info_;
  SbMediaType type_;
  std::vector<uint8_t> data_{1,2,3,4};
};
} } } }
HEADER
cat > "$include/starboard/media.h" <<'HEADER'
#pragma once
enum SbMediaVideoCodec { kSbMediaVideoCodecNone, kSbMediaVideoCodecH264, kSbMediaVideoCodecVp9, kSbMediaVideoCodecAv1 };
enum SbMediaAudioCodec { kSbMediaAudioCodecNone, kSbMediaAudioCodecAac, kSbMediaAudioCodecOpus };
enum SbMediaType { kSbMediaTypeVideo, kSbMediaTypeAudio };
HEADER
cat > "$include/starboard/system.h" <<'HEADER'
#pragma once
#include <cstring>
enum SbSystemPropertyId { kSbSystemPropertyModelName, kSbSystemPropertyBrandName };
enum SbSystemPathId { kSbSystemPathStorageDirectory };
inline bool SbSystemGetPath(SbSystemPathId, char*, int) { return false; }
inline bool SbSystemGetProperty(SbSystemPropertyId, char* b, int n) {
  if (n < 5) return false;
  std::memcpy(b, "mock", 5);
  return true;
}
HEADER
platform=cobalt-platform/webos/arm
flags=(-std=c++14 -Wall -Wextra -Werror -fno-exceptions -fno-rtti "-I$include" "-I$platform")
"${CXX:-c++}" "${flags[@]}" -fPIC -shared scripts/test-webos-widevine-ce-mock.cc -o "$build/ce-mock.so"
"${CXX:-c++}" "${flags[@]}" "-DYTAF_CE_TEST_LIBRARY=\"$build/ce-mock.so\"" \
  scripts/test-webos-widevine-ce.cc "$platform/widevine_ce/backend.cc" -pthread -ldl -o "$build/ce-test"
"$build/ce-test"

# Without a device CDM nothing may be advertised or created.
"${CXX:-c++}" "${flags[@]}" "-DYTAF_CE_TEST_LIBRARY=\"$build/missing.so\"" -DYTAF_TEST_NO_CDM \
  scripts/test-webos-widevine-ce.cc "$platform/widevine_ce/backend.cc" -pthread -ldl -o "$build/ce-missing"
"$build/ce-missing"

# The same holds for a CDM that cannot reach the secure hardware.
"${CXX:-c++}" "${flags[@]}" "-DYTAF_CE_TEST_LIBRARY=\"$build/ce-mock.so\"" -DYTAF_TEST_NO_CDM \
  scripts/test-webos-widevine-ce.cc "$platform/widevine_ce/backend.cc" -pthread -ldl -o "$build/ce-no-tee"
YTAF_MOCK_NO_TEE=1 "$build/ce-no-tee"

# A CDM that crashes or hangs on first use must not take the app with it (#280).
YTAF_MOCK_CRASH=1 "$build/ce-no-tee" 2> "$build/crash.log"
grep -q 'probe-crash signal=11' "$build/crash.log"
grep -q 'probe-crash stack ce-mock.so+0x' "$build/crash.log"
grep -q 'probe-process crashed code=11' "$build/crash.log"
"${CXX:-c++}" "${flags[@]}" "-DYTAF_CE_TEST_LIBRARY=\"$build/ce-mock.so\"" -DYTAF_TEST_NO_CDM \
  -DYTAF_CE_PROBE_TIMEOUT_MS=500 scripts/test-webos-widevine-ce.cc "$platform/widevine_ce/backend.cc" \
  -pthread -ldl -o "$build/ce-hang"
YTAF_MOCK_HANG=1 "$build/ce-hang"

# 16.4 shares the interface of 16.3; other major versions must stay unused.
YTAF_MOCK_VERSION=16.4.0 "$build/ce-test"
for version in 14.0.0 15.1.0 16.40.0 17.1.1 17.2.0 18.0.0; do
  YTAF_MOCK_VERSION="$version" "$build/ce-no-tee"
done

# 17.x has its own class layout. The slots come from LG's wrapper library.
"${CXX:-c++}" "${flags[@]}" -fPIC -shared scripts/test-webos-widevine-ce17-mock.cc -o "$build/ce17-mock.so"
"${CXX:-c++}" "${flags[@]}" "-DYTAF_CE_TEST_LIBRARY=\"$build/ce17-mock.so\"" \
  "-DYTAF_CE_TEST_WRAPPER=\"$build/ce17-mock.so\"" \
  scripts/test-webos-widevine-ce.cc "$platform/widevine_ce/backend.cc" -pthread -ldl -o "$build/ce17-test"
for version in 17.1.1 17.1.2; do
  YTAF_MOCK_VERSION="$version" "$build/ce17-test" 2> "$build/ce17.log" || { cat "$build/ce17.log"; exit 1; }
done
# The test lets the CDM reject its first sample.
grep -q 'cdm17-first-decrypt-status 105' "$build/ce17.log"
! grep -q 'cdm17-unknown-call' "$build/ce17.log" || { cat "$build/ce17.log"; exit 1; }
# Without LG's wrapper library the slots are unknown and 17.x stays unused.
"${CXX:-c++}" "${flags[@]}" "-DYTAF_CE_TEST_LIBRARY=\"$build/ce17-mock.so\"" \
  "-DYTAF_CE_TEST_WRAPPER=\"$build/missing.so\"" -DYTAF_TEST_NO_CDM \
  scripts/test-webos-widevine-ce.cc "$platform/widevine_ce/backend.cc" -pthread -ldl -o "$build/ce17-no-wrapper"
YTAF_MOCK_VERSION=17.1.2 "$build/ce17-no-wrapper"
echo "Widevine CE adapter tests passed"
