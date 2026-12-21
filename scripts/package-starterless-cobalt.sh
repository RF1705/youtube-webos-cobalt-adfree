#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
build_dir="${COBALT_BUILD_DIR:-$repo_root/workdir/cobalt-23.lts.6/out/webos-arm-sbversion-13_devel}"
output_dir="${COBALT_PACKAGE_OUTPUT_DIR:-$repo_root/output}"
runtime_dir="${COBALT_RUNTIME_DIR:-$repo_root/starterless-cobalt/lib}"
webapp_output="${WEBAPP_OUTPUT_DIR:-$repo_root/webapp/output}"
package_id="$(jq -r '.id' "$repo_root/starterless-cobalt/appinfo.json")"
package_version="$(jq -r '.version' "$repo_root/starterless-cobalt/appinfo.json")"
ares_package="$(command -v ares-package || true)"

if [[ -z "$ares_package" && -x "$repo_root/node_modules/.bin/ares-package" ]]; then
  ares_package="$repo_root/node_modules/.bin/ares-package"
fi
if [[ -z "$ares_package" ]]; then
  echo "ares-package was not found. Install @webos-tools/cli first." >&2
  exit 2
fi
if [[ ! -x "$build_dir/cobalt" || ! -d "$build_dir/content" ]]; then
  echo "Missing completed starterless Cobalt build in: $build_dir" >&2
  exit 3
fi
if [[ ! -f "$runtime_dir/libstdc++.so.6" || ! -f "$runtime_dir/libgcc_s.so.1" ]]; then
  echo "Missing ARM C++ runtime libraries in: $runtime_dir" >&2
  exit 4
fi

# New runtimes load their private AAC dependency before firmware libraries.
# Earlier artifacts without this hook retain the original packaging inputs.
bundled_aac=0
if grep -aFq '$ORIGIN/lib/libfdk-aac.so' "$build_dir/cobalt"; then
  bundled_aac=1
  for asset in lib/libfdk-aac.so lib/fdk-aac-build.txt content/licenses/fdk-aac.txt; do
    if [[ ! -s "$build_dir/$asset" ]]; then
      echo "Missing bundled AAC runtime asset: $build_dir/$asset" >&2
      exit 4
    fi
  done
fi

# Never package a starterless binary from before the early-preload integration.
# Gold builds compile non-fatal LOG() strings out, so verify the runtime path
# that ReadYtafPreloadScript() must retain in the binary instead.
if ! grep -aFq '/web/adblock/adblockPreload.js' "$build_dir/cobalt"; then
  echo "Starterless Cobalt binary is stale and does not contain the YTAF early preload hook." >&2
  echo "Run scripts/build-starterless-cobalt-docker.sh first." >&2
  exit 5
fi

# This diagnostic branch requires the native Gold-safe log bridge. Do not
# silently reuse a regular runtime artifact that drops JavaScript diagnostics.
if ! grep -aFq 'ytafMediaDiagnosticLog' "$build_dir/cobalt" ||
   ! grep -aFq '[YTAF media] Native bridge registered' "$build_dir/cobalt"; then
  echo "Issue #202 diagnostic package requires a fresh diagnostic Cobalt build." >&2
  exit 5
fi

for asset in adblockMain.js adblockMain.css adblockPreload.js; do
  if [[ ! -s "$webapp_output/$asset" ]]; then
    echo "Missing current web asset: $webapp_output/$asset" >&2
    echo "Run make docker-make.npm before packaging." >&2
    exit 6
  fi
done
if ! grep -Fq '__shorts' "$webapp_output/adblockMain.js"; then
  echo "Current adblockMain.js does not contain the Shorts UI." >&2
  exit 7
fi
if ! grep -Fq '__ytafPreloadExecuted' "$webapp_output/adblockPreload.js"; then
  echo "Current adblockPreload.js does not contain the early Shorts hook." >&2
  exit 8
fi

if ! grep -Fq 'Diagnostics initialized' "$webapp_output/adblockPreload.js"; then
  echo "Issue #202 diagnostic preload is missing." >&2
  exit 8
fi

package_root="$(mktemp -d "${TMPDIR:-/tmp}/cobalt-starterless-package.XXXXXX")"
trap 'rm -rf "$package_root"' EXIT

cp "$repo_root/starterless-cobalt/appinfo.json" "$package_root/appinfo.json"
cp "$build_dir/cobalt" "$package_root/cobalt"
cp -R "$build_dir/content" "$package_root/content"

# Keep upstream notices and add repository/native/SDL/GCC license texts.
# cp -R merges into content/licenses without deleting Cobalt/FDK notices.
license_dir="$repo_root/LICENSES"
for notice in README.md NOTICE.txt GPL-3.0.txt BSD-3-Clause.txt BSD-3-Clause-Cobalt.txt Zlib-SDL.txt GCC-exception-3.1.txt; do
  if [[ ! -s "$license_dir/$notice" ]]; then
    echo "Missing required license notice: $license_dir/$notice" >&2
    exit 4
  fi
done
mkdir -p "$package_root/content/licenses"
cp -R "$license_dir/." "$package_root/content/licenses/"


# Cobalt's bundled package contains only the stock-style Roboto/symbol subset.
# Language, CJK and emoji fallback metadata points at webOS /usr/share/fonts.
system_fonts_source="$repo_root/cobalt-platform/webos/system_fonts/fonts.xml"
if [[ ! -s "$system_fonts_source" ]]; then
  echo "Missing webOS system font configuration: $system_fonts_source" >&2
  exit 5
fi
mkdir -p "$package_root/content/system_fonts"
cp -p "$system_fonts_source" "$package_root/content/system_fonts/fonts.xml"

# Always overlay the selected web assets at packaging time. For artifact-based
# packaging WEBAPP_OUTPUT_DIR may point at the runtime artifact itself, which
# keeps the IPK byte-for-byte aligned with the tested Cobalt content bundle.
adblock_target="$package_root/content/web/adblock"
mkdir -p "$adblock_target"
rm -rf "$adblock_target"/*
cp -p "$webapp_output/adblockMain.js" "$adblock_target/adblockMain.js"
cp -p "$webapp_output/adblockMain.css" "$adblock_target/adblockMain.css"
cp -p "$webapp_output/adblockPreload.js" "$adblock_target/adblockPreload.js"

# Development-only resources are not needed by the TV application. Leaving
# them out saves roughly 8 MB installed without removing runtime fonts or ICU.
rm -rf "$package_root/content/web/debug_remote" "$package_root/content/test"
# Incremental GN builds do not delete fonts from an earlier package profile.
# Keep only files referenced by the newly generated filtered fonts.xml so a
# previous standard-font build cannot silently add ~20 MB back to the IPK.
fonts_xml="$package_root/content/fonts/fonts.xml"
if [[ -f "$fonts_xml" ]]; then
  while IFS= read -r -d '' font_path; do
    font_name="$(basename "$font_path")"
    if ! grep -Fq ">$font_name<" "$fonts_xml"; then
      rm -f "$font_path"
    fi
  done < <(find "$package_root/content/fonts" -type f ! -name fonts.xml -print0)
fi
mkdir -p "$package_root/lib"
cp "$runtime_dir/libstdc++.so.6" "$package_root/lib/libstdc++.so.6"
cp "$runtime_dir/libgcc_s.so.1" "$package_root/lib/libgcc_s.so.1"
if [[ -f "$runtime_dir/libatomic.so.1" ]]; then
  cp "$runtime_dir/libatomic.so.1" "$package_root/lib/libatomic.so.1"
fi
if [[ "$bundled_aac" == 1 ]]; then
  cp "$build_dir/lib/libfdk-aac.so" "$package_root/lib/libfdk-aac.so"
  cp "$build_dir/lib/fdk-aac-build.txt" "$package_root/lib/fdk-aac-build.txt"
fi
for icon in icon.png mediumLargeIcon.png largeIcon.png extraLargeIcon.png; do
  cp "$repo_root/assets/$icon" "$package_root/$icon"
done
chmod +x "$package_root/cobalt"
# Writable Cobalt storage home for Developer Mode installs, where the jail's
# HOME (/media/developer) is not writable by the app user. Packaged as
# root:5000 0775 like every other directory; see get_home_directory.cc.
mkdir -p "$package_root/storage"
printf '%s\n' "Cobalt storage (cookies, sign-in) when HOME is not writable." \
  > "$package_root/storage/README.txt"

# Final guard on the exact package tree, not only the source/output directories.
# Missing system font metadata makes Cobalt abort during Skia initialization.
test -s "$package_root/content/system_fonts/fonts.xml"
cmp -s "$system_fonts_source" "$package_root/content/system_fonts/fonts.xml"
test -s "$adblock_target/adblockPreload.js"
grep -Fq '__shorts' "$adblock_target/adblockMain.js"
grep -Fq '__ytafPreloadExecuted' "$adblock_target/adblockPreload.js"

mkdir -p "$output_dir"
"$ares_package" --no-minify --outdir "$output_dir" "$package_root"

package_path="$(find "$output_dir" -maxdepth 1 -type f -name "${package_id}_${package_version}_*.ipk" -print -quit)"
if [[ -z "$package_path" ]]; then
  echo "ares-package succeeded but its output IPK was not found." >&2
  exit 9
fi
python3 "$repo_root/scripts/normalize-ipk-ownership.py" "$package_path"
python3 "$repo_root/scripts/verify-ipk-container.py" "$package_path"
echo "Youtube Cobalt AdFree package: $package_path"
