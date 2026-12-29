#!/usr/bin/env bash
# Host syntax check only. No TV SDK or generated GN files required.
set -euo pipefail
cd "${1:?expected an installed Cobalt 25 checkout}"
grep -q '^sb_api_version = 14$' starboard/webos/arm/args.gn
grep -q 'ReadYtafPreloadScript' cobalt/browser/web_module.cc
# The actual Window context is created by the templated overload, not the
# parameterless V8 method. The native bridge must be installed before Execute.
python3 - <<'PY'
from pathlib import Path
source = Path("cobalt/browser/web_module.cc").read_text()
window = source.index("window_, web_context_->environment_settings());")
bridge = source.index("->InstallYtafMediaDiagnosticLog();", window)
execute = source.index("->Execute(", window)
assert window < bridge < execute, "Media diagnostic bridge must be registered before preload"
native = Path("cobalt/script/v8c/v8c_global_environment.cc").read_text()
method = native.split("void V8cGlobalEnvironment::InstallYtafMediaDiagnosticLog()", 1)[1]
assert 'context->Global()->Set(' in method.split("\n}\n", 1)[0]
PY
# Starboard 14 ScopedFile forwards POSIX flags directly to open().
grep -Fq 'starboard::ScopedFile file(path.c_str(), O_RDONLY);' cobalt/browser/web_module.cc
grep -q 'adblockPreload.js' cobalt/adblock/content/BUILD.gn
grep -q 'TryCreateStarfishAvComponents' starboard/linux/shared/player_components_factory.cc
grep -Fq 'net::DefaultSupportedQuicVersions()' cobalt/network/url_request_context.cc
grep -Fq 'net::DefaultSupportedQuicVersions()' cobalt/network/network_module.cc
! grep -Fq 'ParsedQuicVersion::Q046()' cobalt/network/url_request_context.cc
! grep -Fq 'ParsedQuicVersion::Q046()' cobalt/network/network_module.cc
# Issue 285: the plain Write() path must drop its persistent write watch.
if grep -A1 -F 'void UDPSocketStarboard::StopWatchingSocketForWriting() {' \
  net/socket/udp_socket_starboard.cc | grep -Fq 'watching()'; then
  echo 'UDP write watch fix is missing' >&2
  exit 1
fi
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
# Exercise the real timezone implementation on the host without the TV SDK.
cat > "$tmp_dir/timezone_test.cc" <<'EOF'
#include <stdio.h>
#include "starboard/time_zone.h"
int main() {
  puts(SbTimeZoneGetName());
}
EOF
"${CXX:-c++}" "${cxx_flags[@]}" \
  starboard/shared/linux/time_zone_get_name.cc "$tmp_dir/timezone_test.cc" \
  -ljson-c -o "$tmp_dir/timezone_test"
test "$(TZ=Europe/Berlin "$tmp_dir/timezone_test")" = Europe/Berlin
test "$(TZ=:/usr/share/zoneinfo/America/New_York "$tmp_dir/timezone_test")" = America/New_York
test "$(TZ=UTC "$tmp_dir/timezone_test")" = Etc/UTC
test -n "$(TZ='CET-1CEST,M3.5.0,M10.5.0/3' "$tmp_dir/timezone_test")"
# Execute the actual Enhanced Audio video stream conversion from the patched
# Cobalt source with the real Starboard headers (no TV SDK needed).
python3 - "$tmp_dir/hdr_metadata_test.cc" <<'PY'
from pathlib import Path
import re
import sys

source = Path("cobalt/media/base/sbplayer_bridge.cc").read_text()
match = re.search(
    r"^void SetStreamInfo\(\s*const SbMediaVideoStreamInfo& stream_info,\s*"
    r"CobaltExtensionEnhancedAudioMediaVideoSampleInfo\* sample_info\) \{"
    r".*?^\}", source, re.M | re.S)
if not match:
    raise SystemExit("Enhanced Audio video stream conversion not found")
Path(sys.argv[1]).write_text(
    '#include <cassert>\n#include "starboard/extension/enhanced_audio.h"\n'
    '#define DCHECK(x) assert(x)\n' + match.group(0) + '\n')
PY
cat >> "$tmp_dir/hdr_metadata_test.cc" <<'EOF'
int main() {
  SbMediaVideoStreamInfo source = {};
  source.codec = kSbMediaVideoCodecVp9;
  source.mime = "video/webm";
  source.max_video_capabilities = "";
  source.frame_width = 3840;
  source.frame_height = 2160;
  auto& color = source.color_metadata;
  color.bits_per_channel = 10;
  color.primaries = kSbMediaPrimaryIdBt2020;
  color.transfer = kSbMediaTransferIdSmpteSt2084;
  color.matrix = kSbMediaMatrixIdBt2020NonconstantLuminance;
  color.range = kSbMediaRangeIdLimited;
  color.mastering_metadata.luminance_max = 1000.0f;
  color.mastering_metadata.luminance_min = 0.01f;
  color.max_cll = 1000;
  color.max_fall = 400;
  CobaltExtensionEnhancedAudioMediaVideoSampleInfo sample = {};
  auto& copied = sample.stream_info.color_metadata;
  SetStreamInfo(source, &sample);
  assert(copied.bits_per_channel == 10);
  assert(copied.primaries == color.primaries);
  assert(copied.transfer == color.transfer);
  assert(copied.matrix == color.matrix);
  assert(copied.range == color.range);
  assert(copied.mastering_metadata.luminance_max == 1000.0f);
  assert(copied.mastering_metadata.luminance_min == 0.01f);
  assert(copied.max_cll == 1000 && copied.max_fall == 400);
  // HLG and SDR must also propagate, clearing stale HDR10 metadata.
  color = {};
  color.bits_per_channel = 10;
  color.primaries = kSbMediaPrimaryIdBt2020;
  color.transfer = kSbMediaTransferIdAribStdB67;
  SetStreamInfo(source, &sample);
  assert(copied.transfer == kSbMediaTransferIdAribStdB67);
  assert(copied.max_cll == 0 && copied.max_fall == 0);
  assert(copied.mastering_metadata.luminance_max == 0.0f);
  color = {};
  color.bits_per_channel = 8;
  color.primaries = kSbMediaPrimaryIdBt709;
  color.transfer = kSbMediaTransferIdBt709;
  SetStreamInfo(source, &sample);
  assert(copied.bits_per_channel == 8);
  assert(copied.primaries == kSbMediaPrimaryIdBt709);
  assert(copied.transfer == kSbMediaTransferIdBt709);
}
EOF
"${CXX:-c++}" "${cxx_flags[@]}" "$tmp_dir/hdr_metadata_test.cc" \
  -o "$tmp_dir/hdr_metadata_test"
"$tmp_dir/hdr_metadata_test"
echo "Enhanced Audio HDR/HLG/SDR metadata propagation passed."
echo "Cobalt 25 host syntax, storage symbol and timezone checks passed."
