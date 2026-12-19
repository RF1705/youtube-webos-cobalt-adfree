#ifndef STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_SCREEN_OFF_H_
#define STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_SCREEN_OFF_H_

#include <algorithm>
#include <cstdint>

namespace starboard {
namespace shared {
namespace webos {

// Filters brief Magic Remote pointer jitter after entering the visualizer or
// pure-black fallback, while keeping deliberate pointer movement immediate.
// SDL-thread only; unsigned tick subtraction handles SDL_GetTicks() wrap.
class BackgroundAudioPointerGuard {
 public:
  static constexpr uint32_t kGraceMs = 400;
  static constexpr uint32_t kIdleResetMs = 600;
  static constexpr uint32_t kWindowMs = 1000;
  static constexpr int64_t kThresholdPx = 48;
  static constexpr int64_t kThresholdSq = kThresholdPx * kThresholdPx;

  void Activate(uint32_t now_ms) {
    active_ = true;
    activated_at_ = now_ms;
    has_motion_ = false;
    last_motion_at_ = now_ms;
    window_start_ = now_ms;
    acc_x_ = 0;
    acc_y_ = 0;
  }

  void Reset() {
    active_ = false;
    has_motion_ = false;
    acc_x_ = 0;
    acc_y_ = 0;
  }

  bool ShouldExit(uint32_t now_ms, int xrel, int yrel) {
    if (xrel == 0 && yrel == 0) return false;
    if (!active_) return true;
    if (now_ms - activated_at_ < kGraceMs) {
      has_motion_ = false;
      acc_x_ = 0;
      acc_y_ = 0;
      return false;
    }
    if (!has_motion_ || now_ms - last_motion_at_ >= kIdleResetMs ||
        now_ms - window_start_ >= kWindowMs) {
      acc_x_ = 0;
      acc_y_ = 0;
      window_start_ = now_ms;
      has_motion_ = true;
    }
    last_motion_at_ = now_ms;
    acc_x_ = ClampCoord(acc_x_ + static_cast<int64_t>(xrel));
    acc_y_ = ClampCoord(acc_y_ + static_cast<int64_t>(yrel));
    return acc_x_ * acc_x_ + acc_y_ * acc_y_ >= kThresholdSq;
  }

 private:
  static constexpr int64_t kMaxAccumulated = 1000000;

  static int64_t ClampCoord(int64_t value) {
    if (value < -kMaxAccumulated) return -kMaxAccumulated;
    if (value > kMaxAccumulated) return kMaxAccumulated;
    return value;
  }

  bool active_ = false;
  bool has_motion_ = false;
  uint32_t activated_at_ = 0;
  uint32_t last_motion_at_ = 0;
  uint32_t window_start_ = 0;
  int64_t acc_x_ = 0;
  int64_t acc_y_ = 0;
};

// Tracks whether a native tvpower Screen Off request succeeded or should fall
// back to a pure-black #000000 overlay. SDL-thread only.
class BackgroundScreenOffFallback {
 public:
  static constexpr uint32_t kTimeoutMs = 1500;

  enum class State { kIdle, kPendingNative, kBlackFallback };
  enum class Event { kNone, kEnterFallback, kExitFallback, kNativeConfirmed };

  State state() const { return state_; }
  bool pending() const { return state_ == State::kPendingNative; }
  bool black_fallback() const { return state_ == State::kBlackFallback; }
  uint32_t request_id() const { return request_id_; }

  void Reset() {
    state_ = State::kIdle;
    request_id_ = 0;
  }

  uint32_t Remaining(uint32_t now_ms) const {
    if (state_ != State::kPendingNative) return 0;
    const uint32_t elapsed = now_ms - requested_at_;
    return elapsed >= kTimeoutMs ? 0 : kTimeoutMs - elapsed;
  }

  Event BeginRequest(uint32_t now_ms, uint32_t request_id, bool dispatched) {
    if (!dispatched) {
      state_ = State::kBlackFallback;
      request_id_ = 0;
      return Event::kEnterFallback;
    }
    state_ = State::kPendingNative;
    request_id_ = request_id;
    requested_at_ = now_ms;
    return Event::kNone;
  }

  Event Poll(uint32_t now_ms, bool panel_off, uint32_t failed_request_id) {
    if (state_ == State::kPendingNative) {
      if (panel_off) {
        state_ = State::kIdle;
        request_id_ = 0;
        return Event::kNativeConfirmed;
      }
      if ((request_id_ != 0 && failed_request_id == request_id_) ||
          now_ms - requested_at_ >= kTimeoutMs) {
        state_ = State::kBlackFallback;
        request_id_ = 0;
        return Event::kEnterFallback;
      }
      return Event::kNone;
    }
    if (state_ == State::kBlackFallback && panel_off) {
      state_ = State::kIdle;
      return Event::kExitFallback;
    }
    return Event::kNone;
  }

 private:
  State state_ = State::kIdle;
  uint32_t request_id_ = 0;
  uint32_t requested_at_ = 0;
};

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif  // STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_SCREEN_OFF_H_
