#ifndef STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_GESTURE_H_
#define STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_GESTURE_H_

#include <atomic>
#include <cstdint>

namespace starboard {
namespace shared {
namespace webos {

// Single atomic setting shared between the web UI and SDL event thread.
// 18-bit layout: 3 colors (red=0, yellow=1, blue=2) x 3 gestures
// (short=0, double=1, long=2) x 2 bits (ColorActionMode 0..3).
enum class ColorKey : int { kNone = -1, kRed = 0, kYellow = 1, kBlue = 2 };
enum class ColorGesture : int { kDisabled = 0, kSingle = 1, kDouble = 2, kLong = 3 };
enum class ColorActionMode : int {
  kUnassigned = 0,
  kVisualizer = 1,
  kScreenOff = 2,
  kWebapp = 3,
};

// Backwards-compatible Blue-only enums retained for existing callers/tests.
enum class BlueAction { kDisabled, kVisualizer, kScreenOff };
enum class BlueGesture { kDisabled, kSingle, kDouble, kLong };

constexpr int kColorBindingsMask = (1 << 18) - 1;
constexpr int kColorKeySliceMask = 0x3F;
// Default: BLUE short = Visualizer (1), BLUE double = Screen Off (2).
constexpr int kDefaultColorBindings = (1 << 12) | (2 << 14);

inline int ColorBindingShift(ColorKey key, ColorGesture gesture) {
  return (static_cast<int>(key) * 3 + (static_cast<int>(gesture) - 1)) * 2;
}

inline std::atomic<int>& YtafColorBindings() {
  static std::atomic<int> bindings{kDefaultColorBindings};
  return bindings;
}

inline bool SetYtafColorBindings(int bindings) {
  if (bindings < 0 || bindings > kColorBindingsMask) return false;
  YtafColorBindings().store(bindings, std::memory_order_relaxed);
  return true;
}

inline ColorActionMode DecodeColorActionMode(int bindings,
                                             ColorKey key,
                                             ColorGesture gesture) {
  const int key_index = static_cast<int>(key);
  const int gesture_value = static_cast<int>(gesture);
  if (key_index < 0 || key_index > 2 || gesture_value < 1 || gesture_value > 3) {
    return ColorActionMode::kUnassigned;
  }
  const int shift = ColorBindingShift(key, gesture);
  return static_cast<ColorActionMode>((bindings >> shift) & 0x3);
}

inline ColorActionMode GetYtafColorActionMode(ColorKey key,
                                              ColorGesture gesture) {
  return DecodeColorActionMode(
      YtafColorBindings().load(std::memory_order_relaxed), key, gesture);
}

inline bool ColorKeyHasAnyBinding(ColorKey key) {
  const int key_index = static_cast<int>(key);
  if (key_index < 0 || key_index > 2) return false;
  const int bindings = YtafColorBindings().load(std::memory_order_relaxed);
  return ((bindings >> (key_index * 6)) & kColorKeySliceMask) != 0;
}

inline bool SetYtafBlueBindings(int bindings) {
  if (bindings < 0 || bindings > 15) return false;
  const int visualizer = bindings % 4;
  const int screen_off = bindings / 4;
  if (visualizer != 0 && visualizer == screen_off) return false;
  int blue_slice = 0;
  if (visualizer != 0) {
    blue_slice |= static_cast<int>(ColorActionMode::kVisualizer)
                  << ((visualizer - 1) * 2);
  }
  if (screen_off != 0) {
    blue_slice |= static_cast<int>(ColorActionMode::kScreenOff)
                  << ((screen_off - 1) * 2);
  }
  const int blue_shift = static_cast<int>(ColorKey::kBlue) * 6;
  const int clear_mask = ~(kColorKeySliceMask << blue_shift);
  std::atomic<int>& store = YtafColorBindings();
  int current = store.load(std::memory_order_relaxed);
  while (!store.compare_exchange_weak(
      current, (current & clear_mask) | (blue_slice << blue_shift),
      std::memory_order_relaxed, std::memory_order_relaxed)) {
  }
  return true;
}

inline BlueAction GetYtafBlueAction(BlueGesture gesture) {
  switch (GetYtafColorActionMode(ColorKey::kBlue,
                                 static_cast<ColorGesture>(gesture))) {
    case ColorActionMode::kVisualizer:
      return BlueAction::kVisualizer;
    case ColorActionMode::kScreenOff:
      return BlueAction::kScreenOff;
    case ColorActionMode::kUnassigned:
    case ColorActionMode::kWebapp:
      return BlueAction::kDisabled;
  }
  return BlueAction::kDisabled;
}

struct ColorKeyCapabilities {
  bool has_short = false;
  bool has_double = false;
  bool has_long = false;
  bool fire_short_on_press = false;
};

inline ColorKeyCapabilities GetColorKeyCapabilities(ColorKey key) {
  ColorKeyCapabilities caps;
  const int bindings = YtafColorBindings().load(std::memory_order_relaxed);
  const ColorActionMode short_mode =
      DecodeColorActionMode(bindings, key, ColorGesture::kSingle);
  const ColorActionMode double_mode =
      DecodeColorActionMode(bindings, key, ColorGesture::kDouble);
  const ColorActionMode long_mode =
      DecodeColorActionMode(bindings, key, ColorGesture::kLong);
  caps.has_short = short_mode != ColorActionMode::kUnassigned;
  caps.has_double = double_mode != ColorActionMode::kUnassigned;
  caps.has_long = long_mode != ColorActionMode::kUnassigned;
  // Never fire Screen Off on keydown so the trailing keyup cannot wake the panel.
  caps.fire_short_on_press = caps.has_short && !caps.has_double &&
                             !caps.has_long &&
                             short_mode != ColorActionMode::kScreenOff;
  return caps;
}

// SDL-thread only. Single clicks only wait for the double-click window when a
// double-click action is configured; a double click never emits the single
// action first. Long holds take precedence over pending clicks and repeats
// never trigger an action. Unsigned subtraction tolerates SDL tick wrap.
class BackgroundAudioGesture {
 public:
  enum class Action { kNone, kWake, kSingle, kDouble, kLong };
  struct Result {
    ColorKey key;
    Action action;
  };
  static constexpr uint32_t kLongPressMs = 700;
  static constexpr uint32_t kDelayMs = 350;

  Action Press(ColorKey key,
               uint32_t now,
               bool repeat,
               bool panel_off,
               const ColorKeyCapabilities& caps) {
    if (key == ColorKey::kNone || repeat) return Action::kNone;
    if (held_ && active_key_ == key) return Action::kNone;
    if (held_ && active_key_ != key) {
      held_ = false;
      fired_on_press_ = false;
      pending_ = false;
      second_ = false;
    }
    if (pending_ && active_key_ != key) {
      pending_ = false;
    }
    second_ = pending_ && active_key_ == key && Remaining(now) != 0 && !panel_off;
    pending_ = false;
    active_key_ = key;
    held_ = true;
    fired_on_press_ = false;
    was_off_ = panel_off;
    down_ = now;
    if (!panel_off && !second_ && caps.fire_short_on_press) {
      fired_on_press_ = true;
      return Action::kSingle;
    }
    return Action::kNone;
  }

  Action Release(ColorKey key,
                 uint32_t now,
                 bool panel_off,
                 const ColorKeyCapabilities& caps) {
    if (!held_ || active_key_ != key) return Action::kNone;
    held_ = false;
    const bool second = second_;
    second_ = false;
    if (fired_on_press_) {
      fired_on_press_ = false;
      active_key_ = ColorKey::kNone;
      return Action::kNone;
    }
    if (was_off_ || panel_off) {
      active_key_ = ColorKey::kNone;
      return panel_off ? Action::kWake : Action::kNone;
    }
    if (now - down_ >= kLongPressMs && (caps.has_long || caps.has_double)) {
      active_key_ = ColorKey::kNone;
      return Action::kLong;
    }
    if (second) {
      active_key_ = ColorKey::kNone;
      return Action::kDouble;
    }
    if (!caps.has_double) {
      active_key_ = ColorKey::kNone;
      return caps.has_short ? Action::kSingle : Action::kNone;
    }
    pending_ = true;
    released_ = now;
    return Action::kNone;
  }

  Result PollColor(uint32_t now) {
    if (!pending_ || Remaining(now) != 0) return {ColorKey::kNone, Action::kNone};
    pending_ = false;
    const ColorKey key = active_key_;
    active_key_ = ColorKey::kNone;
    return {key, Action::kSingle};
  }

  void Press(uint32_t now, bool repeat, bool panel_off) {
    Press(ColorKey::kBlue, now, repeat, panel_off, {true, true, true, false});
  }

  Action Release(uint32_t now, bool panel_off) {
    return Release(ColorKey::kBlue, now, panel_off, {true, true, true, false});
  }

  Action Poll(uint32_t now) { return PollColor(now).action; }

  void Cancel() {
    held_ = false;
    fired_on_press_ = false;
    pending_ = false;
    second_ = false;
    active_key_ = ColorKey::kNone;
  }

  bool IsHolding(ColorKey key) const { return held_ && active_key_ == key; }
  bool pending() const { return pending_; }
  bool in_progress() const { return pending_ || held_; }
  uint32_t Remaining(uint32_t now) const {
    const uint32_t elapsed = now - released_;
    return elapsed >= kDelayMs ? 0 : kDelayMs - elapsed;
  }

 private:
  ColorKey active_key_ = ColorKey::kNone;
  bool held_ = false;
  bool fired_on_press_ = false;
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
