#ifndef STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_GESTURE_H_
#define STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_GESTURE_H_

#include <atomic>
#include <cstdint>

namespace starboard {
namespace shared {
namespace webos {

// Single atomic setting shared between the web UI and SDL event thread.
// Encoding: visualizer gesture + 4 * screen-off gesture.
// Each gesture is 0=disabled, 1=single, 2=double, 3=long.
// A nonzero gesture can belong to at most one function.
enum class BlueAction { kDisabled, kVisualizer, kScreenOff };
enum class BlueGesture { kDisabled, kSingle, kDouble, kLong };
inline std::atomic<int>& YtafBlueBindings() {
  static std::atomic<int> bindings{9};
  return bindings;
}
inline bool SetYtafBlueBindings(int bindings) {
  if (bindings < 0 || bindings > 15) return false;
  const int visualizer = bindings % 4;
  const int screen_off = bindings / 4;
  if (visualizer != 0 && visualizer == screen_off) return false;
  YtafBlueBindings().store(bindings, std::memory_order_relaxed);
  return true;
}
inline BlueAction GetYtafBlueAction(BlueGesture gesture) {
  const int bindings = YtafBlueBindings().load(std::memory_order_relaxed);
  const int value = static_cast<int>(gesture);
  if (!value) return BlueAction::kDisabled;
  if (value == bindings % 4) return BlueAction::kVisualizer;
  if (value == bindings / 4) return BlueAction::kScreenOff;
  return BlueAction::kDisabled;
}

// SDL-thread only. Single clicks wait until the double-click window expires;
// a double click never emits the single action first. Long holds take
// precedence over pending clicks and repeats never trigger an action. Unsigned subtraction tolerates the SDL tick counter wrap.
class BackgroundAudioGesture {
 public:
  enum class Action { kNone, kWake, kSingle, kDouble, kLong };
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
    if (now - down_ >= kLongPressMs) return Action::kLong;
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
