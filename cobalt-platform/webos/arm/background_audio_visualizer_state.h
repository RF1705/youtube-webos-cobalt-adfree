#ifndef STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_VISUALIZER_STATE_H_
#define STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_VISUALIZER_STATE_H_

#include "background_audio_visualizer_mesh.h"
#include "webos_storage_path.h"

#include <errno.h>
#include <fcntl.h>
#include <unistd.h>

#include <algorithm>
#include <cctype>
#include <cmath>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <string>

namespace starboard {
namespace shared {
namespace webos {

// Pure C++14 state machine for visualizer level smoothing, silence hold/fade,
// pause clear, and revision resets. Keeps exact zero during sustained silence
// so OLED panels remain pure #000000 without bottom pixels.
class BackgroundAudioLevelSmoother {
 public:
  using Geometry = BackgroundAudioVisualizerGeometry;
  using Mesh = BackgroundAudioVisualizerMesh;
  using Levels = Mesh::Levels;

  static constexpr uint32_t kSilenceHoldMs = 300;
  static constexpr uint32_t kSilenceFadeMs = 1700;
  static constexpr uint32_t kPauseFadeMs = 180;
  static constexpr uint32_t kNominalFrameMs = 33;

  void Reset() {
    levels_.fill(0.0f);
    fade_origin_.fill(0.0f);
    initialized_ = false;
    silence_active_ = false;
    fade_active_ = false;
    pause_fade_ = false;
    last_revision_ = 0;
    last_step_ms_ = 0;
    silence_start_ms_ = 0;
    fade_start_ms_ = 0;
  }

  const Levels& levels() const { return levels_; }

  const Levels& Step(uint32_t now_ms, uint32_t revision, bool playing,
                     const Levels& input) {
    uint32_t dt_ms = 0;
    if (!initialized_ || revision != last_revision_) {
      levels_.fill(0.0f);
      fade_origin_.fill(0.0f);
      silence_active_ = false;
      fade_active_ = false;
      pause_fade_ = false;
      initialized_ = true;
      last_revision_ = revision;
      last_step_ms_ = now_ms;
      if (!playing || Mesh::Silent(input)) {
        return levels_;
      }
      dt_ms = kNominalFrameMs;
    } else {
      dt_ms = std::min<uint32_t>(now_ms - last_step_ms_, 250u);
      last_step_ms_ = now_ms;
    }

    const bool input_silent = Mesh::Silent(input);
    if (playing && !input_silent) {
      silence_active_ = false;
      fade_active_ = false;
      pause_fade_ = false;
      if (dt_ms > 0) {
        const float steps =
            static_cast<float>(dt_ms) / static_cast<float>(kNominalFrameMs);
        const float attack = 1.0f - std::pow(1.0f - 0.65f, steps);
        const float release = 1.0f - std::pow(1.0f - 0.18f, steps);
        for (std::size_t i = 0; i < levels_.size(); ++i) {
          const float target = Geometry::Level(input[i]);
          const float factor = target > levels_[i] ? attack : release;
          levels_[i] = Geometry::Level(levels_[i] + (target - levels_[i]) * factor);
        }
      }
      return levels_;
    }

    if (!playing) {
      if (Mesh::Silent(levels_)) {
        levels_.fill(0.0f);
        silence_active_ = false;
        fade_active_ = false;
        pause_fade_ = false;
        return levels_;
      }
      if (!fade_active_ || !pause_fade_) {
        fade_origin_ = levels_;
        fade_start_ms_ = now_ms;
        fade_active_ = true;
        pause_fade_ = true;
        silence_active_ = false;
      }
      const uint32_t elapsed = now_ms - fade_start_ms_;
      if (elapsed >= kPauseFadeMs) {
        levels_.fill(0.0f);
        fade_active_ = false;
        pause_fade_ = false;
      } else {
        const float u =
            static_cast<float>(elapsed) / static_cast<float>(kPauseFadeMs);
        const float gain = (1.0f - u) * (1.0f - u);
        for (std::size_t i = 0; i < levels_.size(); ++i) {
          levels_[i] = fade_origin_[i] * gain;
        }
      }
      return levels_;
    }

    // Active playback with silent input: hold briefly to bridge speech pauses,
    // then smoothly fade to exact 0.0f (total ~2s).
    if (Mesh::Silent(levels_)) {
      levels_.fill(0.0f);
      silence_active_ = false;
      fade_active_ = false;
      pause_fade_ = false;
      return levels_;
    }
    if (!silence_active_ || pause_fade_) {
      silence_active_ = true;
      pause_fade_ = false;
      fade_active_ = false;
      silence_start_ms_ = now_ms;
    }
    const uint32_t silent_elapsed = now_ms - silence_start_ms_;
    if (silent_elapsed < kSilenceHoldMs) {
      if (dt_ms > 0) {
        const float coast = std::exp(-static_cast<float>(dt_ms) / 1500.0f);
        for (float& level : levels_) {
          level *= coast;
        }
      }
      return levels_;
    }
    if (silent_elapsed < kSilenceHoldMs + kSilenceFadeMs) {
      if (!fade_active_) {
        fade_origin_ = levels_;
        fade_active_ = true;
      }
      const uint32_t fade_elapsed = silent_elapsed - kSilenceHoldMs;
      const float u =
          static_cast<float>(fade_elapsed) / static_cast<float>(kSilenceFadeMs);
      const float gain = (1.0f - u) * (1.0f - u);
      for (std::size_t i = 0; i < levels_.size(); ++i) {
        levels_[i] = fade_origin_[i] * gain;
      }
      return levels_;
    }

    levels_.fill(0.0f);
    silence_active_ = false;
    fade_active_ = false;
    return levels_;
  }

 private:
  Levels levels_{};
  Levels fade_origin_{};
  bool initialized_ = false;
  bool silence_active_ = false;
  bool fade_active_ = false;
  bool pause_fade_ = false;
  uint32_t last_revision_ = 0;
  uint32_t last_step_ms_ = 0;
  uint32_t silence_start_ms_ = 0;
  uint32_t fade_start_ms_ = 0;
};

// Native persistence for the selected visualizer style. Shares
// webos_storage_path.h with get_home_directory.cc so Cobalt and visualizer
// preferences always resolve the exact same directory.
class BackgroundAudioVisualizerPrefs {
 public:
  static bool IsWritableDir(const std::string& dir) {
    return IsWritableStorageDirectory(dir);
  }

  static std::string SelectStorageDirectory(const std::string& home,
                                            const std::string& exe_path) {
    return SelectWebosStorageDirectory(home, exe_path);
  }

  static std::string ResolveStoragePath(
      const char* filename = ".ytaf-visualizer-mode") {
    if (!filename || !*filename) return std::string();
    const std::string dir = ResolveWebosStorageDirectory();
    if (dir.empty()) return std::string();
    return dir + "/" + filename;
  }

  static unsigned LoadMode(const std::string& path, unsigned mode_count) {
    if (path.empty() || mode_count == 0) return 0;
    const int fd = open(path.c_str(), O_RDONLY);
    if (fd < 0) return 0;
    char buffer[32];
    const ssize_t bytes = read(fd, buffer, sizeof(buffer) - 1);
    close(fd);
    if (bytes <= 0) return 0;
    buffer[bytes] = '\0';
    const char* start = buffer;
    const char* end = buffer + bytes;
    while (start < end && IsAsciiSpace(*start)) ++start;
    while (end > start && IsAsciiSpace(*(end - 1))) --end;
    if (start == end) return 0;
    unsigned value = 0;
    for (const char* p = start; p < end; ++p) {
      if (*p < '0' || *p > '9') return 0;
      const unsigned digit = static_cast<unsigned>(*p - '0');
      if (value >= mode_count) return 0;
      if (value > (UINT32_MAX - digit) / 10u) return 0;
      value = value * 10u + digit;
    }
    return value < mode_count ? value : 0;
  }

  static bool SaveMode(const std::string& path, unsigned mode,
                       unsigned mode_count) {
    if (path.empty() || mode >= mode_count) return false;
    char buffer[32];
    const int length = std::snprintf(buffer, sizeof(buffer), "%u\n", mode);
    if (length <= 0 || static_cast<std::size_t>(length) >= sizeof(buffer)) {
      return false;
    }
    const std::string tmp = path + ".tmp";
    const int fd = open(tmp.c_str(), O_WRONLY | O_CREAT | O_TRUNC, 0664);
    if (fd < 0) return false;
    const char* cursor = buffer;
    std::size_t remaining = static_cast<std::size_t>(length);
    bool ok = true;
    while (remaining > 0) {
      const ssize_t written = write(fd, cursor, remaining);
      if (written < 0) {
        if (errno == EINTR) continue;
        ok = false;
        break;
      }
      if (written == 0) {
        ok = false;
        break;
      }
      cursor += written;
      remaining -= static_cast<std::size_t>(written);
    }
    if (close(fd) != 0) ok = false;
    if (!ok || rename(tmp.c_str(), path.c_str()) != 0) {
      unlink(tmp.c_str());
      return false;
    }
    return true;
  }

 private:
  static bool IsAsciiSpace(char c) {
    return c == ' ' || c == '\t' || c == '\r' || c == '\n';
  }
};

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif  // STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_VISUALIZER_STATE_H_
