#ifndef STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_GESTURE_H_
#define STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_GESTURE_H_

#include <cstdint>

namespace starboard {
namespace shared {
namespace webos {

// SDL-thread only. Unsigned subtraction tolerates the SDL tick counter wrap.
class BackgroundAudioGesture {
 public:
  enum class Action { kNone, kWake, kLongPress, kScreenOff };
  static constexpr uint32_t kLongPressMs = 700;
  static constexpr uint32_t kDelayMs = 150;

  void Press(uint32_t now, bool repeat, bool panel_off) {
    if (repeat || held_) return;
    pending_ = false;
    held_ = true;
    was_off_ = panel_off;
    down_ = now;
  }

  Action Release(uint32_t now, bool panel_off) {
    if (!held_) return Action::kNone;
    held_ = false;
    if (was_off_ || panel_off)
      return panel_off ? Action::kWake : Action::kNone;
    if (now - down_ >= kLongPressMs) return Action::kLongPress;
    pending_ = true;
    released_ = now;
    return Action::kNone;
  }

  void Cancel() {
    held_ = false;
    pending_ = false;
  }

  bool pending() const { return pending_; }
  uint32_t Remaining(uint32_t now) const {
    const uint32_t elapsed = now - released_;
    return elapsed >= kDelayMs ? 0 : kDelayMs - elapsed;
  }

  Action Poll(uint32_t now) {
    if (!pending_ || Remaining(now) != 0) return Action::kNone;
    pending_ = false;
    return Action::kScreenOff;
  }

 private:
  bool held_ = false;
  bool was_off_ = false;
  bool pending_ = false;
  uint32_t down_ = 0;
  uint32_t released_ = 0;
};

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif
