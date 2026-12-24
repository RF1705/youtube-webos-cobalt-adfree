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
    curl -fsSL "$upstream/$path" -o "$include/$path"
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
namespace starboard { namespace shared { namespace starboard { namespace player { class InputBuffer; } } } }
HEADER
cat > "$include/starboard/media.h" <<'HEADER'
#pragma once
enum SbMediaVideoCodec { kSbMediaVideoCodecNone, kSbMediaVideoCodecH264, kSbMediaVideoCodecVp9 };
enum SbMediaAudioCodec { kSbMediaAudioCodecNone, kSbMediaAudioCodecAac };
HEADER
platform=cobalt-platform/webos/arm
flags=(-std=c++14 -Wall -Wextra -Werror -fno-exceptions -fno-rtti "-I$include" "-I$platform/widevine_cdm/include")
"${CXX:-c++}" "${flags[@]}" -fPIC -shared scripts/test-webos-widevine-cdm-mock.cc -o "$build/mock.so"
"${CXX:-c++}" "${flags[@]}" "-DYTAF_PLAYREADY_TEST_LIBRARY=\"$build/mock.so\"" \
  scripts/test-webos-playready-eme.cc "$platform/playready_drm_system.cc" -pthread -ldl -o "$build/test"
"$build/test"
