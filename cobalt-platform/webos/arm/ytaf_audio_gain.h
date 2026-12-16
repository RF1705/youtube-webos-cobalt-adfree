#ifndef STARBOARD_WEBOS_ARM_YTAF_AUDIO_GAIN_H_
#define STARBOARD_WEBOS_ARM_YTAF_AUDIO_GAIN_H_

#include <atomic>

namespace starboard {
namespace shared {
namespace webos {

// Shared process-wide setting between H5vcc and the Starfish worker.
// A function-local static in an inline function has one identity across TUs.
inline std::atomic<int>& YtafNonDolbyGainPercent() {
  static std::atomic<int> gain{70};
  return gain;
}

inline bool SetYtafNonDolbyGainPercent(int percent) {
  if (percent < 40 || percent > 100 || percent % 10 != 0) return false;
  YtafNonDolbyGainPercent().store(percent, std::memory_order_relaxed);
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
