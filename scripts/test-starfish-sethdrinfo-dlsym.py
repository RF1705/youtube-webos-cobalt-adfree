#!/usr/bin/env python3
"""Host UBSan regression test for runtime dlsym resolution of StarfishMediaAPIs::setHdrInfo.

Verifies:
1. Unit behavior of InvokeStarfishSetHdrInfo (present true/false, absent nullptr,
   null arguments, and one-time diagnostic logging).
2. Real dlsym(RTLD_DEFAULT, "_ZN17StarfishMediaAPIs10setHdrInfoEPKc") resolution
   when the C++ member function symbol is exported by a shared library (webOS 5+).
3. Safe fallback without crash and one-time diagnostic log when the symbol is
   absent (webOS 4.5).
4. Zero undefined link-time references (nm -u) to
   _ZN17StarfishMediaAPIs10setHdrInfoEPKc in both the helper caller object and
   the compiled starfish_video_decoder.cc object.
"""

import os
from pathlib import Path
import subprocess
import tempfile

REPO_ROOT = Path(__file__).resolve().parent.parent
WEBOS_ARM = REPO_ROOT / "cobalt-platform/webos/arm"
DECODER_CC = WEBOS_ARM / "starfish_video_decoder.cc"
DECODER_H = WEBOS_ARM / "starfish_video_decoder.h"
OPTIONAL_APIS_H = WEBOS_ARM / "starfish_optional_apis.h"
AV_COMPONENTS_CC = WEBOS_ARM / "starfish_av_components.cc"

SYMBOL = "_ZN17StarfishMediaAPIs10setHdrInfoEPKc"
CXX = os.environ.get("CXX", "c++")
UBSAN_FLAGS = [
    "-std=c++14",
    "-Wall",
    "-Wextra",
    "-Werror",
    "-fsanitize=undefined",
    "-fno-sanitize-recover=all",
]

FAKE_LIB_HEADER = r"""
#ifndef FAKE_STARFISH_MEDIA_APIS_H_
#define FAKE_STARFISH_MEDIA_APIS_H_

#include <string>

class StarfishMediaAPIs {
 public:
  bool setHdrInfo(const char* payload);

  bool next_result = true;
  int calls = 0;
  const StarfishMediaAPIs* last_this = nullptr;
  std::string last_payload;
};

#endif
"""

FAKE_LIB_CC = r"""
#include "fake_starfish_media_apis.h"

bool StarfishMediaAPIs::setHdrInfo(const char* payload) {
  ++calls;
  last_this = this;
  last_payload = payload ? payload : "";
  return next_result;
}
"""

PRESENT_TEST_CC = r"""
#include <atomic>
#include <cassert>
#include <cstdio>
#include <cstring>
#include <string>

#include "fake_starfish_media_apis.h"
#include "starfish_optional_apis.h"

using starboard::shared::webos::InvokeStarfishSetHdrInfo;
using starboard::shared::webos::ResolveStarfishSetHdrInfo;
using starboard::shared::webos::StarfishSetHdrInfoStatus;
using starboard::shared::webos::TrySetStarfishHdrInfo;

namespace {

std::string ReadAll(FILE* stream) {
  std::rewind(stream);
  std::string out;
  char buf[256];
  while (size_t n = std::fread(buf, 1, sizeof(buf), stream)) {
    out.append(buf, n);
  }
  return out;
}

bool FakeFn(StarfishMediaAPIs* api, const char* payload) {
  ++api->calls;
  api->last_this = api;
  api->last_payload = payload ? payload : "";
  return api->next_result;
}

void TestUnitInvoke() {
  StarfishMediaAPIs api;
  std::atomic<bool> logged{false};
  FILE* log = std::tmpfile();
  assert(log != nullptr);

  // Present returning true.
  api.next_result = true;
  assert(InvokeStarfishSetHdrInfo(&FakeFn, &api, "{\"hdrType\":\"HLG\"}",
                                  &logged, log) ==
         StarfishSetHdrInfoStatus::kAccepted);
  assert(api.calls == 1);
  assert(api.last_this == &api);
  assert(api.last_payload == "{\"hdrType\":\"HLG\"}");
  assert(!logged.load());

  // Present returning false.
  api.next_result = false;
  assert(InvokeStarfishSetHdrInfo(&FakeFn, &api, "{\"hdrType\":\"HDR10\"}",
                                  &logged, log) ==
         StarfishSetHdrInfoStatus::kRejected);
  assert(api.calls == 2);
  assert(api.last_this == &api);
  assert(api.last_payload == "{\"hdrType\":\"HDR10\"}");
  assert(!logged.load());

  // Null arguments rejected safely without invoking fn.
  assert(InvokeStarfishSetHdrInfo(&FakeFn, nullptr, "{}", &logged, log) ==
         StarfishSetHdrInfoStatus::kRejected);
  assert(InvokeStarfishSetHdrInfo(&FakeFn, &api, nullptr, &logged, log) ==
         StarfishSetHdrInfoStatus::kRejected);
  assert(api.calls == 2);

  // Absent symbol (nullptr): skipped safely, one-time diagnostic log.
  assert(InvokeStarfishSetHdrInfo(nullptr, &api, "{\"hdrType\":\"HLG\"}",
                                  &logged, log) ==
         StarfishSetHdrInfoStatus::kUnavailable);
  assert(InvokeStarfishSetHdrInfo(nullptr, &api, "{\"hdrType\":\"HDR10\"}",
                                  &logged, log) ==
         StarfishSetHdrInfoStatus::kUnavailable);
  assert(logged.load());
  assert(api.calls == 2);

  const std::string output = ReadAll(log);
  std::fclose(log);
  const std::string expected =
      "[YTAF shared A/V] StarfishMediaAPIs::setHdrInfo unavailable; skipping\n";
  assert(output == expected);
}

void TestRealDlsymPresent() {
  assert(ResolveStarfishSetHdrInfo() != nullptr);

  StarfishMediaAPIs api;
  api.next_result = true;
  const char* hlg = "{\"hdrType\":\"HLG\",\"vui\":{\"transferCharacteristics\":18}}";
  assert(TrySetStarfishHdrInfo(&api, hlg) ==
         StarfishSetHdrInfoStatus::kAccepted);
  assert(api.calls == 1);
  assert(api.last_this == &api);
  assert(api.last_payload == hlg);

  api.next_result = false;
  const char* hdr10 = "{\"hdrType\":\"HDR10\"}";
  assert(TrySetStarfishHdrInfo(&api, hdr10) ==
         StarfishSetHdrInfoStatus::kRejected);
  assert(api.calls == 2);
  assert(api.last_this == &api);
  assert(api.last_payload == hdr10);
}

}  // namespace

int main() {
  TestUnitInvoke();
  TestRealDlsymPresent();
  return 0;
}
"""

ABSENT_TEST_CC = r"""
#include <cassert>

#include "starfish_optional_apis.h"

class StarfishMediaAPIs {
 public:
  int sentinel = 42;
};

using starboard::shared::webos::ResolveStarfishSetHdrInfo;
using starboard::shared::webos::StarfishSetHdrInfoStatus;
using starboard::shared::webos::TrySetStarfishHdrInfo;

int main() {
  assert(ResolveStarfishSetHdrInfo() == nullptr);

  StarfishMediaAPIs api;
  // Calling repeatedly must not crash and must log the unavailable notice once.
  assert(TrySetStarfishHdrInfo(&api, "{\"hdrType\":\"HLG\"}") ==
         StarfishSetHdrInfoStatus::kUnavailable);
  assert(TrySetStarfishHdrInfo(&api, "{\"hdrType\":\"HDR10\"}") ==
         StarfishSetHdrInfoStatus::kUnavailable);
  assert(api.sentinel == 42);
  return 0;
}
"""


def assert_no_undefined_symbol(obj_path: Path, symbol: str) -> None:
    nm = subprocess.run(
        ["nm", "-u", str(obj_path)],
        capture_output=True,
        text=True,
        check=True,
    )
    undefined = [line.strip().split()[-1] for line in nm.stdout.splitlines() if line.strip()]
    assert symbol not in undefined, (
        f"Unexpected undefined link-time reference to {symbol} in {obj_path}:\n{nm.stdout}"
    )


def verify_no_direct_calls_in_sources() -> None:
    for path in (AV_COMPONENTS_CC, DECODER_CC):
        text = path.read_text(encoding="utf-8")
        assert "->setHdrInfo(" not in text, (
            f"Direct link-time call to ->setHdrInfo( found in {path}"
        )


def verify_decoder_object_nm_u(root: Path) -> None:
    # Reuse the stub headers from test-starfish-video-decoder-guard.py, except
    # declare StarfishMediaAPIs::setHdrInfo out-of-line (non-inline) so any
    # direct call would emit an undefined symbol reference to SYMBOL.
    import importlib.util

    spec = importlib.util.spec_from_file_location(
        "decoder_guard", REPO_ROOT / "scripts/test-starfish-video-decoder-guard.py"
    )
    module = importlib.util.module_from_spec(spec)
    assert spec.loader is not None
    spec.loader.exec_module(module)

    include_root = root / "decoder_include"
    for rel_path, content in module.STUB_HEADERS.items():
        if rel_path == "starfish-media-pipeline/StarfishMediaAPIs.h":
            content = content.replace(
                "bool setHdrInfo(const char*) { return true; }",
                "bool setHdrInfo(const char*);",
            )
        target = include_root / rel_path
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(content, encoding="utf-8")

    arm_dir = include_root / "starboard/webos/arm"
    arm_dir.mkdir(parents=True, exist_ok=True)
    (arm_dir / "starfish_video_decoder.h").symlink_to(DECODER_H)
    (arm_dir / "starfish_color_metadata.h").symlink_to(
        WEBOS_ARM / "starfish_color_metadata.h"
    )
    (arm_dir / "starfish_optional_apis.h").symlink_to(OPTIONAL_APIS_H)

    decoder_obj = root / "starfish_video_decoder.o"
    subprocess.run(
        [
            CXX,
            *UBSAN_FLAGS,
            f"-I{include_root}",
            "-c",
            str(DECODER_CC),
            "-o",
            str(decoder_obj),
        ],
        check=True,
    )
    assert_no_undefined_symbol(decoder_obj, SYMBOL)


def main() -> None:
    verify_no_direct_calls_in_sources()

    with tempfile.TemporaryDirectory(prefix="ytaf-sethdrinfo-dlsym-") as tmp:
        root = Path(tmp)
        (root / "fake_starfish_media_apis.h").write_text(FAKE_LIB_HEADER, encoding="utf-8")
        (root / "fake_starfish_media_apis.cc").write_text(FAKE_LIB_CC, encoding="utf-8")
        (root / "present_test.cc").write_text(PRESENT_TEST_CC, encoding="utf-8")
        (root / "absent_test.cc").write_text(ABSENT_TEST_CC, encoding="utf-8")

        # 1. Build fake shared library exporting the real C++ mangled symbol.
        fake_so = root / "libfake_starfish_hdr.so"
        subprocess.run(
            [
                CXX,
                *UBSAN_FLAGS,
                "-fPIC",
                "-shared",
                f"-I{root}",
                str(root / "fake_starfish_media_apis.cc"),
                "-o",
                str(fake_so),
            ],
            check=True,
        )
        nm_def = subprocess.run(
            ["nm", "-D", "--defined-only", str(fake_so)],
            capture_output=True,
            text=True,
            check=True,
        )
        assert SYMBOL in nm_def.stdout, (
            f"Expected {SYMBOL} in {fake_so} exports:\n{nm_def.stdout}"
        )

        # 2. Compile and run present-symbol test (webOS 5+ / 6.5+).
        present_obj = root / "present_test.o"
        subprocess.run(
            [
                CXX,
                *UBSAN_FLAGS,
                f"-I{root}",
                f"-I{WEBOS_ARM}",
                "-c",
                str(root / "present_test.cc"),
                "-o",
                str(present_obj),
            ],
            check=True,
        )
        assert_no_undefined_symbol(present_obj, SYMBOL)

        present_bin = root / "present_test"
        subprocess.run(
            [
                CXX,
                *UBSAN_FLAGS,
                str(present_obj),
                "-Wl,--no-as-needed",
                str(fake_so),
                f"-Wl,-rpath,{root}",
                "-ldl",
                "-o",
                str(present_bin),
            ],
            check=True,
        )
        present_run = subprocess.run(
            [str(present_bin)], capture_output=True, text=True, check=True
        )
        assert not present_run.stderr, f"Unexpected stderr: {present_run.stderr!r}"

        # 3. Compile and run absent-symbol test (webOS 4.5).
        absent_obj = root / "absent_test.o"
        subprocess.run(
            [
                CXX,
                *UBSAN_FLAGS,
                f"-I{WEBOS_ARM}",
                "-c",
                str(root / "absent_test.cc"),
                "-o",
                str(absent_obj),
            ],
            check=True,
        )
        assert_no_undefined_symbol(absent_obj, SYMBOL)

        absent_bin = root / "absent_test"
        subprocess.run(
            [
                CXX,
                *UBSAN_FLAGS,
                str(absent_obj),
                "-ldl",
                "-o",
                str(absent_bin),
            ],
            check=True,
        )
        absent_run = subprocess.run(
            [str(absent_bin)], capture_output=True, text=True, check=True
        )
        expected_line = (
            "[YTAF shared A/V] StarfishMediaAPIs::setHdrInfo unavailable; skipping"
        )
        stderr_lines = absent_run.stderr.splitlines()
        assert stderr_lines == [expected_line], (
            f"Expected one-time unavailable log, got: {stderr_lines!r}"
        )

        # 4. Compile real starfish_video_decoder.cc and verify nm -u has no hard reference.
        verify_decoder_object_nm_u(root)

    print("StarfishMediaAPIs::setHdrInfo dlsym compatibility and nm -u tests passed")


if __name__ == "__main__":
    main()
