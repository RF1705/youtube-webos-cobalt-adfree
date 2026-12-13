#!/usr/bin/env bash
# Host syntax check only. No TV SDK or generated GN files required.
set -euo pipefail
cd "${1:?expected an installed Cobalt 25 checkout}"
grep -q '^sb_api_version = 14$' starboard/webos/arm/args.gn
grep -q 'ReadYtafPreloadScript' cobalt/browser/web_module.cc
grep -q 'adblockPreload.js' cobalt/adblock/content/BUILD.gn
grep -q 'TryCreateStarfishAvComponents' starboard/linux/shared/player_components_factory.cc
cxx_flags=( -std=c++17 -I. -Ithird_party/de265_includes
  -DSTARBOARD -DSTARBOARD_IMPLEMENTATION -DSTARBOARD_WEBOS -DSB_API_VERSION=14
  -DSB_IS_ARCH_X64=1 -DSB_IS_64_BIT=1 -DSB_SIZE_OF_POINTER=8 -DSB_SIZE_OF_LONG=8
  -DSB_IS_LITTLE_ENDIAN=1 -DSB_GN_GL_TYPE_IS_NONE=0
  '-DSTARBOARD_ATOMIC_INCLUDE="starboard/linux/x64x11/atomic_public.h"'
  '-DSTARBOARD_CONFIGURATION_INCLUDE="starboard/linux/x64x11/configuration_public.h"'
)
"${CXX:-c++}" "${cxx_flags[@]}" -fsyntax-only \
  starboard/shared/signal/{suspend_signals,system_request_freeze}.cc \
  starboard/shared/starboard/player/filter/{video_renderer_internal_impl,filter_based_player_worker_handler}.cc \
  starboard/shared/starboard/player/input_buffer_internal.cc \
  starboard/webos/arm/starfish_av_components.h \
  starboard/webos/arm/{log,player_set_bounds,system_get_device_type,system_get_property}.cc \
  starboard/linux/shared/{media_is_video_supported,system_get_path}.cc
# Verify the webOS override exports the exact Starboard 14 symbol, not
# the former SbUser overload. A syntax-only check cannot detect that mismatch.
tmp_dir=$(mktemp -d)
trap 'rm -rf "$tmp_dir"' EXIT
"${CXX:-c++}" "${cxx_flags[@]}" -c starboard/webos/arm/get_home_directory.cc \
  -o "$tmp_dir/get_home_directory.o"
"${NM:-nm}" -C --defined-only "$tmp_dir/get_home_directory.o" | \
  grep -F ' T starboard::shared::starboard::GetHomeDirectory(char*, int)'
echo "Cobalt 25 host syntax and storage symbol checks passed."
