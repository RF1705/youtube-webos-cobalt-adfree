#!/usr/bin/env python3
"""Host regression test compiling the real StarfishVideoDecoder against minimal stubs.

Verifies that StarfishVideoDecoder::WriteInputBuffers() (and sibling methods)
degrade safely when Initialize() fails before creating decoder_thread_, and
continue to schedule FeedBuffer normally when Initialize() succeeds.
"""

from pathlib import Path
import subprocess
import tempfile

REPO_ROOT = Path(__file__).resolve().parent.parent
DECODER_CC = REPO_ROOT / "cobalt-platform/webos/arm/starfish_video_decoder.cc"
DECODER_H = REPO_ROOT / "cobalt-platform/webos/arm/starfish_video_decoder.h"
COLOR_METADATA_H = REPO_ROOT / "cobalt-platform/webos/arm/starfish_color_metadata.h"
OPTIONAL_APIS_H = REPO_ROOT / "cobalt-platform/webos/arm/starfish_optional_apis.h"

STUB_HEADERS = {
    "starfish-media-pipeline/StarfishMediaAPIs.h": r"""
#ifndef STUB_STARFISH_MEDIA_APIS_H_
#define STUB_STARFISH_MEDIA_APIS_H_

#include <cstdint>
#include <string>

enum {
  PF_EVENT_TYPE_FRAMEREADY = 1,
  PF_EVENT_TYPE_STR_STATE_UPDATE__UNLOADCOMPLETED = 2,
  PF_EVENT_TYPE_STR_STATE_UPDATE__LOADCOMPLETED = 3,
  PF_EVENT_TYPE_INT_NEED_DATA = 4,
  PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM = 5,
  PF_EVENT_TYPE_INT_ERROR = 6,
  PF_EVENT_TYPE_STR_ERROR = 7,
};

struct StarfishStubCounters {
  int load_calls = 0;
  int feed_calls = 0;
  int stop_calls = 0;
  int unload_calls = 0;
};

inline StarfishStubCounters& GetStarfishCounters() {
  static StarfishStubCounters counters;
  return counters;
}

class StarfishMediaAPIs {
 public:
  using Callback = void (*)(int, int64_t, const char*, void*);
  void notifyForeground() {}
  std::string getMediaID() const { return "stub-media-id"; }
  bool Load(const char*, Callback, void*) {
    ++GetStarfishCounters().load_calls;
    return true;
  }
  bool setHdrInfo(const char*) { return true; }
  std::string Feed(const char*) {
    ++GetStarfishCounters().feed_calls;
    return "Ok";
  }
  bool Play() { return true; }
  bool Pause() { return true; }
  bool SetPlayRate(const char*) { return true; }
  bool pushEOS() { return true; }
  bool flush() { return true; }
  bool setTimeToDecode(const char*) { return true; }
  bool Stop() {
    ++GetStarfishCounters().stop_calls;
    return true;
  }
  bool Unload() {
    ++GetStarfishCounters().unload_calls;
    return true;
  }
};

#endif
""",
    "starboard/common/log.h": r"""
#ifndef STUB_STARBOARD_COMMON_LOG_H_
#define STUB_STARBOARD_COMMON_LOG_H_

#include <cassert>
#include <sstream>

struct StubLogSink {
  template <typename T>
  StubLogSink& operator<<(const T&) {
    return *this;
  }
};

#define SB_LOG(level) StubLogSink()
#define SB_DCHECK(cond) assert(cond)

#endif
""",
    "starboard/common/string.h": r"""
#ifndef STUB_STARBOARD_COMMON_STRING_H_
#define STUB_STARBOARD_COMMON_STRING_H_

#include <cstdarg>
#include <cstdio>
#include <string>
#include <vector>

namespace starboard {

inline std::string FormatString(const char* format, ...) {
  va_list args;
  va_start(args, format);
  va_list copy;
  va_copy(copy, args);
  const int needed = std::vsnprintf(nullptr, 0, format, copy);
  va_end(copy);
  if (needed <= 0) {
    va_end(args);
    return std::string();
  }
  std::vector<char> buffer(static_cast<size_t>(needed) + 1);
  std::vsnprintf(buffer.data(), buffer.size(), format, args);
  va_end(args);
  return std::string(buffer.data(), static_cast<size_t>(needed));
}

}  // namespace starboard

#endif
""",
    "starboard/common/scoped_ptr.h": r"""
#ifndef STUB_STARBOARD_COMMON_SCOPED_PTR_H_
#define STUB_STARBOARD_COMMON_SCOPED_PTR_H_

#include <memory>

namespace starboard {

template <typename T>
using scoped_ptr = std::unique_ptr<T>;

template <typename T>
using scoped_refptr = std::shared_ptr<T>;

}  // namespace starboard

#endif
""",
    "starboard/common/mutex.h": r"""
#ifndef STUB_STARBOARD_COMMON_MUTEX_H_
#define STUB_STARBOARD_COMMON_MUTEX_H_

namespace starboard {

class Mutex {
 public:
  void Acquire() {}
  void Release() {}
};

}  // namespace starboard

#endif
""",
    "starboard/common/condition_variable.h": r"""
#ifndef STUB_STARBOARD_COMMON_CONDITION_VARIABLE_H_
#define STUB_STARBOARD_COMMON_CONDITION_VARIABLE_H_

#include <cstdint>

#include "starboard/common/mutex.h"

namespace starboard {

class ConditionVariable {
 public:
  explicit ConditionVariable(const Mutex&) {}
  bool WaitTimed(int64_t) { return true; }
  void Broadcast() {}
};

}  // namespace starboard

#endif
""",
    "starboard/media.h": r"""
#ifndef STUB_STARBOARD_MEDIA_H_
#define STUB_STARBOARD_MEDIA_H_

#include <cstdint>

using SbTime = int64_t;
constexpr SbTime kSbTimeMillisecond = 1000;
constexpr SbTime kSbTimeSecond = 1000000;

using SbDecodeTarget = void*;
constexpr SbDecodeTarget kSbDecodeTargetInvalid = nullptr;

enum SbThreadPriority {
  kSbThreadPriorityHigh = 1,
};

enum SbPlayerError {
  kSbPlayerErrorDecode = 0,
};

enum SbMediaVideoCodec {
  kSbMediaVideoCodecNone = 0,
  kSbMediaVideoCodecH264 = 1,
  kSbMediaVideoCodecVp9 = 2,
  kSbMediaVideoCodecAv1 = 3,
};

enum SbMediaTransferId {
  kSbMediaTransferIdUnspecified = 0,
  kSbMediaTransferIdSmpteSt2084 = 16,
  kSbMediaTransferIdAribStdB67 = 18,
};

enum SbMediaRangeId {
  kSbMediaRangeIdUnspecified = 0,
  kSbMediaRangeIdFull = 2,
};

struct SbMediaMasteringMetadata {
  float primary_r_chromaticity_x = 0.0f;
  float primary_r_chromaticity_y = 0.0f;
  float primary_g_chromaticity_x = 0.0f;
  float primary_g_chromaticity_y = 0.0f;
  float primary_b_chromaticity_x = 0.0f;
  float primary_b_chromaticity_y = 0.0f;
  float white_point_chromaticity_x = 0.0f;
  float white_point_chromaticity_y = 0.0f;
  float luminance_min = 0.0f;
  float luminance_max = 0.0f;
};

struct SbMediaColorMetadata {
  unsigned int bits_per_channel = 0;
  SbMediaTransferId transfer = kSbMediaTransferIdUnspecified;
  int primaries = 0;
  int matrix = 0;
  SbMediaRangeId range = kSbMediaRangeIdUnspecified;
  SbMediaMasteringMetadata mastering_metadata{};
  unsigned int max_cll = 0;
  unsigned int max_fall = 0;
};

struct SbMediaVideoSampleInfo {
  int frame_width = 1920;
  int frame_height = 1080;
  const char* max_video_capabilities = nullptr;
  SbMediaColorMetadata color_metadata{};
};

#endif
""",
    "starboard/shared/starboard/media/mime_type.h": r"""
#ifndef STUB_STARBOARD_MIME_TYPE_H_
#define STUB_STARBOARD_MIME_TYPE_H_

#include <string>

namespace starboard {
namespace shared {
namespace starboard {
namespace media {

class MimeType {
 public:
  explicit MimeType(const std::string&) {}
  bool is_valid() const { return false; }
  int GetParamIntValue(const char*, int default_value) const {
    return default_value;
  }
  float GetParamFloatValue(const char*, float default_value) const {
    return default_value;
  }
};

}  // namespace media
}  // namespace starboard
}  // namespace shared
}  // namespace starboard

#endif
""",
    "starboard/shared/starboard/player/job_queue.h": r"""
#ifndef STUB_STARBOARD_JOB_QUEUE_H_
#define STUB_STARBOARD_JOB_QUEUE_H_

#include <functional>
#include <vector>

namespace starboard {
namespace shared {
namespace starboard {
namespace player {

class JobQueue {
 public:
  class JobOwner {
   public:
    virtual ~JobOwner() = default;
    bool BelongsToCurrentThread() const { return true; }
    void Schedule(std::function<void()> job) {
      pending_jobs_.push_back(std::move(job));
    }
    void CancelPendingJobs() { pending_jobs_.clear(); }
    void DrainScheduledJobsForTest() {
      auto jobs = std::move(pending_jobs_);
      pending_jobs_.clear();
      for (auto& job : jobs) {
        job();
      }
    }

   private:
    std::vector<std::function<void()>> pending_jobs_;
  };
};

}  // namespace player
}  // namespace starboard
}  // namespace shared
}  // namespace starboard

#endif
""",
    "starboard/shared/starboard/player/job_thread.h": r"""
#ifndef STUB_STARBOARD_JOB_THREAD_H_
#define STUB_STARBOARD_JOB_THREAD_H_

#include <cstdint>
#include <functional>

#include "starboard/media.h"

namespace starboard {
namespace shared {
namespace starboard {
namespace player {

class JobThread {
 public:
  JobThread(const char*, int64_t, SbThreadPriority) {}
  bool BelongsToCurrentThread() const { return true; }
  void Schedule(std::function<void()> job, SbTime = 0) { job(); }
  void ScheduleAndWait(std::function<void()> job) { job(); }
};

}  // namespace player
}  // namespace starboard
}  // namespace shared
}  // namespace starboard

#endif
""",
    "starboard/shared/starboard/player/filter/video_decoder_internal.h": r"""
#ifndef STUB_STARBOARD_VIDEO_DECODER_INTERNAL_H_
#define STUB_STARBOARD_VIDEO_DECODER_INTERNAL_H_

#include <cstddef>
#include <cstdint>
#include <functional>
#include <string>
#include <vector>

#include "starboard/common/scoped_ptr.h"
#include "starboard/media.h"

namespace starboard {
namespace shared {
namespace starboard {
namespace player {

class InputBuffer {
 public:
  InputBuffer(const uint8_t* data, int size, SbTime timestamp)
      : data_(data), size_(size), timestamp_(timestamp) {}
  const uint8_t* data() const { return data_; }
  int size() const { return size_; }
  SbTime timestamp() const { return timestamp_; }
  const SbMediaVideoSampleInfo& video_sample_info() const {
    return video_sample_info_;
  }

 private:
  const uint8_t* data_;
  int size_;
  SbTime timestamp_;
  SbMediaVideoSampleInfo video_sample_info_{};
};

class VideoFrame {
 public:
  explicit VideoFrame(SbTime timestamp) : timestamp_(timestamp), eos_(false) {}
  static scoped_refptr<VideoFrame> CreateEOSFrame() {
    auto frame = std::make_shared<VideoFrame>(0);
    frame->eos_ = true;
    return frame;
  }
  bool is_end_of_stream() const { return eos_; }
  SbTime timestamp() const { return timestamp_; }

 private:
  SbTime timestamp_;
  bool eos_;
};

namespace filter {

class VideoDecoder {
 public:
  using InputBuffer = ::starboard::shared::starboard::player::InputBuffer;
  using VideoFrame = ::starboard::shared::starboard::player::VideoFrame;

  enum Status {
    kNeedMoreInput = 0,
    kBufferFull = 1,
  };

  using InputBuffers = std::vector<scoped_refptr<InputBuffer>>;
  using DecoderStatusCB =
      std::function<void(Status, const scoped_refptr<VideoFrame>&)>;
  using ErrorCB = std::function<void(SbPlayerError, const std::string&)>;

  virtual ~VideoDecoder() = default;
  virtual void Initialize(const DecoderStatusCB&, const ErrorCB&) = 0;
  virtual size_t GetPrerollFrameCount() const = 0;
  virtual SbTime GetPrerollTimeout() const = 0;
  virtual size_t GetMaxNumberOfCachedFrames() const = 0;
  virtual bool NeedsResetOnEverySeek() const { return false; }
  virtual void SetSeekTime(SbTime) {}
  virtual void SetPause(bool) {}
  virtual void SetPlaybackRate(double) {}
  virtual void WriteInputBuffers(const InputBuffers&) = 0;
  virtual void WriteEndOfStream() = 0;
  virtual void Reset() = 0;
  virtual SbDecodeTarget GetCurrentDecodeTarget() = 0;
};

}  // namespace filter
}  // namespace player
}  // namespace starboard
}  // namespace shared
}  // namespace starboard

#endif
""",
    "starboard/webos/arm/application_sdl.h": r"""
#ifndef STUB_APPLICATION_SDL_H_
#define STUB_APPLICATION_SDL_H_

#include <string>

namespace starboard {
namespace shared {
namespace webos {

class ApplicationSdl {
 public:
  static ApplicationSdl* Get() {
    static ApplicationSdl instance;
    return &instance;
  }

  void set_acquire_succeeds(bool succeeds) { acquire_succeeds_ = succeeds; }
  int release_calls() const { return release_calls_; }

  bool AcquireExportedVideoWindow() { return acquire_succeeds_; }
  void ReleaseExportedVideoWindow() { ++release_calls_; }
  void SetVideoPaused(bool) {}
  void SetVideoResolution(int, int) {}
  void ConfigureFullscreenVideo() {}
  const std::string& GetExportedWindowId() const { return window_id_; }
  bool UsesAcbVideo() const { return false; }
  void SetStarfishMediaId(const std::string&) {}
  void OnStarfishEvent(int, const char*) {}

 private:
  bool acquire_succeeds_ = false;
  int release_calls_ = 0;
  std::string window_id_ = "stub-window-id";
};

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif
""",
}

TEST_MAIN = r"""
#include <cassert>
#include <cstdint>
#include <iostream>
#include <memory>
#include <string>
#include <vector>

#include "starboard/webos/arm/application_sdl.h"
#include "starboard/webos/arm/starfish_video_decoder.h"

namespace {

using starboard::shared::starboard::player::InputBuffer;
using starboard::shared::starboard::player::VideoFrame;
using starboard::shared::starboard::player::filter::VideoDecoder;
using starboard::shared::webos::ApplicationSdl;
using starboard::shared::webos::StarfishVideoDecoder;

VideoDecoder::InputBuffers MakeSingleBuffer() {
  static const uint8_t kSample[] = {0x00, 0x00, 0x01, 0x09};
  VideoDecoder::InputBuffers buffers;
  buffers.push_back(std::make_shared<InputBuffer>(kSample, sizeof(kSample), 0));
  return buffers;
}

void TestWriteInputBuffersAfterFailedInitialize() {
  ApplicationSdl::Get()->set_acquire_succeeds(false);
  GetStarfishCounters() = StarfishStubCounters{};

  int status_calls = 0;
  bool saw_eos = false;
  int error_calls = 0;
  std::string last_error;

  {
    StarfishVideoDecoder decoder(kSbMediaVideoCodecAv1);
    decoder.Initialize(
        [&](VideoDecoder::Status, const starboard::scoped_refptr<VideoFrame>& frame) {
          ++status_calls;
          if (frame && frame->is_end_of_stream()) {
            saw_eos = true;
          }
        },
        [&](SbPlayerError, const std::string& msg) {
          ++error_calls;
          last_error = msg;
        });

    // Must not dereference null decoder_thread_ or abort on SB_DCHECK.
    decoder.WriteInputBuffers(MakeSingleBuffer());
    decoder.SetPause(true);
    decoder.SetPlaybackRate(1.0);
    decoder.Reset();
    decoder.WriteEndOfStream();
  }

  assert(saw_eos);
  assert(status_calls == 1);
  assert(GetStarfishCounters().load_calls == 0);
  assert(GetStarfishCounters().feed_calls == 0);
  assert(error_calls == 0);  // scheduled on JobOwner, cancelled by Reset()
  (void)last_error;
}

void TestWriteInputBuffersBeforeInitialize() {
  GetStarfishCounters() = StarfishStubCounters{};
  StarfishVideoDecoder decoder(kSbMediaVideoCodecVp9);
  decoder.WriteInputBuffers(MakeSingleBuffer());
  assert(GetStarfishCounters().load_calls == 0);
  assert(GetStarfishCounters().feed_calls == 0);
}

void TestWriteInputBuffersAfterSuccessfulInitialize() {
  ApplicationSdl::Get()->set_acquire_succeeds(true);
  GetStarfishCounters() = StarfishStubCounters{};
  const int releases_before = ApplicationSdl::Get()->release_calls();

  {
    StarfishVideoDecoder decoder(kSbMediaVideoCodecH264);
    decoder.Initialize(
        [](VideoDecoder::Status, const starboard::scoped_refptr<VideoFrame>&) {},
        [](SbPlayerError, const std::string&) { assert(false); });
    decoder.WriteInputBuffers(MakeSingleBuffer());
    assert(GetStarfishCounters().load_calls == 1);
    assert(GetStarfishCounters().feed_calls == 1);
  }

  assert(GetStarfishCounters().stop_calls == 1);
  assert(GetStarfishCounters().unload_calls == 1);
  assert(ApplicationSdl::Get()->release_calls() == releases_before + 1);
}

std::vector<std::string> g_hdr_payloads;

extern "C" bool _ZN17StarfishMediaAPIs10setHdrInfoEPKc(StarfishMediaAPIs*,
                                                      const char* payload) {
  g_hdr_payloads.emplace_back(payload ? payload : "");
  return true;
}

void TestHdrFallbackFromInitialColorMetadata() {
  ApplicationSdl::Get()->set_acquire_succeeds(true);
  GetStarfishCounters() = StarfishStubCounters{};
  g_hdr_payloads.clear();

  SbMediaColorMetadata hdr10{};
  hdr10.bits_per_channel = 10;
  hdr10.primaries = 9;
  hdr10.transfer = kSbMediaTransferIdSmpteSt2084;
  hdr10.matrix = 9;
  hdr10.max_cll = 1100;
  hdr10.max_fall = 180;

  {
    StarfishVideoDecoder decoder(kSbMediaVideoCodecVp9, hdr10);
    decoder.Initialize(
        [](VideoDecoder::Status, const starboard::scoped_refptr<VideoFrame>&) {},
        [](SbPlayerError, const std::string&) { assert(false); });
    // InputBuffer carries default/zeroed color_metadata (Cobalt 25 / SB 14).
    decoder.WriteInputBuffers(MakeSingleBuffer());
    assert(GetStarfishCounters().load_calls == 1);
    assert(g_hdr_payloads.size() == 1);
    assert(g_hdr_payloads[0].find("\"hdrType\":\"HDR10\"") != std::string::npos);
    assert(g_hdr_payloads[0].find("\"maxContentLightLevel\":1100") !=
           std::string::npos);
    assert(g_hdr_payloads[0].find("\"maxPicAverageLightLevel\":180") !=
           std::string::npos);

    // Subsequent zeroed buffer after Reset() stays clean and deduplicated.
    decoder.Reset();
    decoder.WriteInputBuffers(MakeSingleBuffer());
    assert(GetStarfishCounters().feed_calls == 2);
  }
}

}  // namespace

int main() {
  TestWriteInputBuffersAfterFailedInitialize();
  TestWriteInputBuffersBeforeInitialize();
  TestWriteInputBuffersAfterSuccessfulInitialize();
  TestHdrFallbackFromInitialColorMetadata();
  std::cout << "StarfishVideoDecoder null decoder_thread_ and HDR fallback tests passed\n";
  return 0;
}
"""


def main() -> None:
    with tempfile.TemporaryDirectory(prefix="ytaf-decoder-guard-test-") as tmp:
        root = Path(tmp)
        include_root = root / "include"
        for rel_path, content in STUB_HEADERS.items():
            target = include_root / rel_path
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_text(content, encoding="utf-8")

        header_link = include_root / "starboard/webos/arm/starfish_video_decoder.h"
        header_link.parent.mkdir(parents=True, exist_ok=True)
        header_link.symlink_to(DECODER_H)
        (include_root / "starboard/webos/arm/starfish_color_metadata.h").symlink_to(
            COLOR_METADATA_H
        )
        (include_root / "starboard/webos/arm/starfish_optional_apis.h").symlink_to(
            OPTIONAL_APIS_H
        )

        test_cc = root / "test_main.cc"
        test_cc.write_text(TEST_MAIN, encoding="utf-8")
        exe = root / "test_decoder_guard"

        subprocess.run(
            [
                "c++",
                "-std=c++14",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-fsanitize=undefined",
                "-fno-sanitize-recover=all",
                "-rdynamic",
                f"-I{include_root}",
                str(DECODER_CC),
                str(test_cc),
                "-ldl",
                "-o",
                str(exe),
            ],
            check=True,
        )
        subprocess.run([str(exe)], check=True)


if __name__ == "__main__":
    main()
