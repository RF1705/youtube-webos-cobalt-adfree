#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
test_dir="$(mktemp -d "${TMPDIR:-/tmp}/ytaf-sysprops-tests.XXXXXX")"
trap 'rm -rf "$test_dir"' EXIT

mkdir -p "$test_dir/include/starboard/common" "$test_dir/include/starboard/webos"
ln -s "$repo_root/cobalt-platform/webos/arm" "$test_dir/include/starboard/webos/arm"

cat > "$test_dir/include/starboard/configuration.h" <<'EOF'
#ifndef STARBOARD_CONFIGURATION_H_
#define STARBOARD_CONFIGURATION_H_
#define SB_API_VERSION 13
#endif
EOF

cat > "$test_dir/include/starboard/common/log.h" <<'EOF'
#ifndef STARBOARD_COMMON_LOG_H_
#define STARBOARD_COMMON_LOG_H_
struct SbTestNullLog {
  template <typename T>
  SbTestNullLog& operator<<(const T&) {
    return *this;
  }
};
#define SB_DLOG(level) SbTestNullLog()
#endif
EOF

cat > "$test_dir/include/starboard/common/string.h" <<'EOF'
#ifndef STARBOARD_COMMON_STRING_H_
#define STARBOARD_COMMON_STRING_H_
#include <cstddef>
#include <cstring>
namespace starboard {
inline size_t strlcpy(char* dst, const char* src, size_t dst_size) {
  const size_t len = std::strlen(src);
  if (dst_size > 0) {
    const size_t copy = len < dst_size - 1 ? len : dst_size - 1;
    std::memcpy(dst, src, copy);
    dst[copy] = '\0';
  }
  return len;
}
}  // namespace starboard
#endif
EOF

cat > "$test_dir/include/starboard/system.h" <<'EOF'
#ifndef STARBOARD_SYSTEM_H_
#define STARBOARD_SYSTEM_H_
typedef enum SbSystemDeviceType {
  kSbSystemDeviceTypeBlueRayDiskPlayer,
  kSbSystemDeviceTypeGameConsole,
  kSbSystemDeviceTypeOverTheTopBox,
  kSbSystemDeviceTypeSetTopBox,
  kSbSystemDeviceTypeTV,
  kSbSystemDeviceTypeDesktopPC,
  kSbSystemDeviceTypeUnknown,
} SbSystemDeviceType;

typedef enum SbSystemPropertyId {
  kSbSystemPropertyCertificationScope,
  kSbSystemPropertyChipsetModelNumber,
  kSbSystemPropertyFirmwareVersion,
  kSbSystemPropertyFriendlyName,
  kSbSystemPropertyManufacturerName,
  kSbSystemPropertyBrandName = kSbSystemPropertyManufacturerName,
  kSbSystemPropertyModelName,
  kSbSystemPropertyModelYear,
  kSbSystemPropertySystemIntegratorName,
  kSbSystemPropertyPlatformName,
  kSbSystemPropertySpeechApiKey,
  kSbSystemPropertyUserAgentAuxField,
} SbSystemPropertyId;

SbSystemDeviceType SbSystemGetDeviceType();
bool SbSystemGetProperty(SbSystemPropertyId property_id,
                         char* out_value,
                         int value_length);
#endif
EOF

"${CXX:-c++}" -std=c++14 -Wall -Wextra -Werror \
  -fsanitize=undefined -fno-sanitize-recover=all \
  -I"$test_dir/include" -I"$repo_root/cobalt-platform/webos/arm" \
  $(pkg-config --cflags json-c) \
  "$repo_root/scripts/test-webos-system-properties.cc" \
  "$repo_root/cobalt-platform/webos/arm/webos_system_properties.cc" \
  "$repo_root/cobalt-platform/webos/arm/system_get_property.cc" \
  "$repo_root/cobalt-platform/webos/arm/system_get_device_type.cc" \
  $(pkg-config --libs json-c) \
  -o "$test_dir/test-webos-system-properties"

"$test_dir/test-webos-system-properties"
