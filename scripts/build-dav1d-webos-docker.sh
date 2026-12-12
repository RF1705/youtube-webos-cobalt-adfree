#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cobalt_root="${COBALT_SOURCE_DIR:-$repo_root/workdir/cobalt-23.lts.6}"
sdk_volume="${WEBOS_LINUX_SDK_VOLUME:-ytaf-webos-linux-sdk}"
codec_image="${WEBOS_CODEC_BUILD_IMAGE:-cobalt-build-webos-codecs:latest}"
"$repo_root/scripts/ensure-webos-codec-image.sh"
parallel="${DAV1D_PARALLEL:-4}"
tools_dir="$cobalt_root/out/python-tools"
# Keep the old API for Starboard 13; Starboard 14 uses the modern dav1d API.
version="0.5.2"
archive_type="tar.gz"
sha256="34180d4c48f65785242c3062b2e098d4c9388b384a8480a5466eb4e452dc4af9"
if [[ "$(git -C "$cobalt_root" describe --tags --exact-match 2>/dev/null || true)" == 25.lts.60 ]]; then
  version="1.5.5"
  archive_type="tar.xz"
  sha256="ca96b1d0ba3f01f55de7231d775892b64994ba061aaeeaaa4f662a390b3abf9e"
fi
archive="$cobalt_root/out/downloads/dav1d-$version.$archive_type"
if [[ "$version" == 0.5.2 ]]; then
  url="https://code.videolan.org/videolan/dav1d/-/archive/$version/dav1d-$version.tar.gz"
else
  url="https://download.videolan.org/videolan/dav1d/$version/dav1d-$version.tar.xz"
fi
source_dir="$cobalt_root/out/dav1d-$version-source"
build_dir="$cobalt_root/out/dav1d-webos-official"
meson="$tools_dir/bin/meson"

if ! docker volume inspect "$sdk_volume" >/dev/null 2>&1; then
  echo "Missing Docker SDK volume: $sdk_volume" >&2
  exit 3
fi

if [[ ! -f "$source_dir/meson.build" ]]; then
  mkdir -p "$(dirname "$archive")" "$source_dir"
  if [[ ! -f "$archive" ]]; then
    curl --fail --location --retry 3 \
      "$url" \
      --output "$archive"
  fi
  echo "$sha256  $archive" \
    | shasum -a 256 --check
  tar -xf "$archive" --strip-components=1 -C "$source_dir"
fi

if [[ ! -x "$meson" ]]; then
  mkdir -p "$tools_dir"
  docker run --rm --platform linux/amd64 \
    -v "$cobalt_root:/code" \
    "$codec_image" \
    python3 -m pip install --disable-pip-version-check \
      --no-warn-script-location --target /code/out/python-tools meson==0.63.3
fi

# Create the build directory on the host so it remains writable by the invoking
# user after Meson/Ninja populate it from the root-running Docker container.
mkdir -p "$build_dir"

if [[ -f "$build_dir/build.ninja" ]]; then
  # The GN link path is shared by both API versions. Never reuse an archive
  # configured for a different version in an existing source checkout.
  if ! python3 -c 'import json,sys; sys.exit(json.load(open(sys.argv[1]))["version"] != sys.argv[2])' \
      "$build_dir/meson-info/intro-projectinfo.json" "$version"; then
    echo "dav1d version mismatch: remove $build_dir and rebuild for $version" >&2
    exit 4
  fi
fi

if [[ ! -f "$build_dir/build.ninja" ]]; then
  docker run --rm --platform linux/amd64 \
    -v "$repo_root:/workspace:ro" \
    -v "$cobalt_root:/code" \
    -v "$sdk_volume:/sdk" \
    -e PYTHONPATH=/code/out/python-tools \
    "$codec_image" \
    python3 /code/out/python-tools/bin/meson setup \
      /code/out/dav1d-webos-official /code/out/dav1d-$version-source \
      --cross-file /workspace/cobalt-platform/webos-arm-dav1d-cross.ini \
      --default-library=static \
      --buildtype=minsize \
      -Denable_tools=false \
      -Denable_examples=false \
      -Denable_tests=false \
      -Dlogging=false
fi

docker run --rm --platform linux/amd64 \
  -v "$repo_root:/workspace:ro" \
  -v "$cobalt_root:/code" \
  -v "$sdk_volume:/sdk" \
  -w /code/out/dav1d-webos-official \
  -e PYTHONPATH=/code/out/python-tools \
  "$codec_image" \
  ninja -j "$parallel" src/libdav1d.a

test -s "$build_dir/src/libdav1d.a"
mkdir -p "$build_dir/public/dav1d"
cp "$source_dir/include/dav1d/"*.h "$build_dir/public/dav1d/"
# Older dav1d generates version.h; current releases ship it in the source.
if [[ -f "$build_dir/include/dav1d/version.h" ]]; then
  cp "$build_dir/include/dav1d/version.h" "$build_dir/public/dav1d/version.h"
fi
test -s "$build_dir/public/dav1d/version.h"
echo "ARM dav1d archive: $build_dir/src/libdav1d.a"
