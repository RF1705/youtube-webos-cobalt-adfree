#ifndef STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_GESTURE_H_
#define STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_GESTURE_H_

#include <atomic>
#include <cstdint>

namespace starboard {
namespace shared {
namespace webos {

// Single atomic setting shared between the web UI and SDL event thread.
// Ternary encoding: single + 3 * double; 0=disabled, 1=visualizer, 2=off.
enum class BlueAction { kDisabled = 0, kVisualizer = 1, kScreenOff = 2 };
inline std::atomic<int>& YtafBlueActions() {
  static std::atomic<int> actions{7};
  return actions;
}
inline bool SetYtafBlueActions(int actions) {
  if (actions < 0 || actions > 8) return false;
  YtafBlueActions().store(actions, std::memory_order_relaxed);
  return true;
}
inline BlueAction GetYtafBlueAction(bool double_click) {
  const int actions = YtafBlueActions().load(std::memory_order_relaxed);
  return static_cast<BlueAction>(double_click ? actions / 3 : actions % 3);
}

// SDL-thread only. Single clicks wait until the double-click window expires;
// a double click never emits the single action first. Long holds and repeats
// are not clicks. Unsigned subtraction tolerates the SDL tick counter wrap.
class BackgroundAudioGesture {
 public:
  enum class Action { kNone, kWake, kSingle, kDouble };
  static constexpr uint32_t kLongPressMs = 700;
  static constexpr uint32_t kDelayMs = 350;

  void Press(uint32_t now, bool repeat, bool panel_off) {
    if (repeat || held_) return;
    second_ = pending_ && Remaining(now) != 0 && !panel_off;
    pending_ = false;
    held_ = true;
    was_off_ = panel_off;
    down_ = now;
  }

  Action Release(uint32_t now, bool panel_off) {
    if (!held_) return Action::kNone;
    held_ = false;
    const bool second = second_;
    second_ = false;
    if (was_off_ || panel_off)
      return panel_off ? Action::kWake : Action::kNone;
    if (now - down_ >= kLongPressMs)
      return second ? Action::kSingle : Action::kNone;
    if (second) return Action::kDouble;
    pending_ = true;
    released_ = now;
    return Action::kNone;
  }

  void Cancel() {
    held_ = false;
    pending_ = false;
    second_ = false;
  }

  bool pending() const { return pending_; }
  bool in_progress() const { return pending_ || held_; }
  uint32_t Remaining(uint32_t now) const {
    const uint32_t elapsed = now - released_;
    return elapsed >= kDelayMs ? 0 : kDelayMs - elapsed;
  }

  Action Poll(uint32_t now) {
    if (!pending_ || Remaining(now) != 0) return Action::kNone;
    pending_ = false;
    return Action::kSingle;
  }

 private:
  bool held_ = false;
  bool was_off_ = false;
  bool pending_ = false;
  bool second_ = false;
  uint32_t down_ = 0;
  uint32_t released_ = 0;
};

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif
