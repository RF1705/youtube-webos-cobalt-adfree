#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT
platform=cobalt-platform/webos/arm
flags=(-std=c++14 -Wall -Wextra -Werror -fno-exceptions -fno-rtti "-I$platform" "-I$platform/widevine_cdm/include")
for mode in versioned unversioned incomplete; do
  extra=()
  case "$mode" in
    unversioned) extra+=(-DMOCK_UNVERSIONED);;
    incomplete) extra+=(-DMOCK_INCOMPLETE);;
  esac
  "${CXX:-c++}" "${flags[@]}" "${extra[@]}" -fPIC -shared \
    scripts/test-webos-widevine-cdm-mock.cc -o "$build/$mode.so"
done
"${CXX:-c++}" "${flags[@]}" scripts/test-webos-widevine-cdm.cc \
  "$platform/widevine_cdm_probe.cc" -pthread -ldl -o "$build/test"
"$build/test" "$build/versioned.so" "$build/unversioned.so" "$build/incomplete.so"
