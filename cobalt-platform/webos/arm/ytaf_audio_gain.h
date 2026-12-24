#ifndef STARBOARD_WEBOS_ARM_YTAF_AUDIO_GAIN_H_
#define STARBOARD_WEBOS_ARM_YTAF_AUDIO_GAIN_H_

#include <atomic>
#include <cstdint>

namespace starboard {
namespace shared {
namespace webos {

// Shared process-wide setting between H5vcc and the Starfish worker.
// A function-local static in an inline function has one identity across TUs.
inline std::atomic<int>& YtafNonDolbyGainPercent() {
  static std::atomic<int> gain{70};
  return gain;
}

// Every accepted setting request is an event, even if its value is unchanged.
inline std::atomic<uint64_t>& YtafNonDolbyGainRevision() {
  static std::atomic<uint64_t> revision{0};
  return revision;
}

inline bool SetYtafNonDolbyGainPercent(int percent) {
  if (percent < 0 || percent > 100) return false;
  YtafNonDolbyGainPercent().store(percent, std::memory_order_relaxed);
  YtafNonDolbyGainRevision().fetch_add(1, std::memory_order_release);
  return true;
}

inline double YtafEffectiveAudioVolume(double volume, bool is_dolby) {
  if (is_dolby) return volume;
  return volume * YtafNonDolbyGainPercent().load(std::memory_order_relaxed) / 100.0;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif
