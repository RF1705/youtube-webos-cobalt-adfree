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
  static constexpr uint32_t kGraceMs = 4000;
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

  bool active() const { return active_; }

  bool InGraceWindow(uint32_t now_ms) const {
    return active_ && ElapsedSince(now_ms, activated_at_) < kGraceMs;
  }

  bool ShouldExit(uint32_t now_ms, int xrel, int yrel) {
    if (xrel == 0 && yrel == 0) return false;
    if (!active_) return true;
    if (ElapsedSince(now_ms, activated_at_) < kGraceMs) {
      has_motion_ = false;
      acc_x_ = 0;
      acc_y_ = 0;
      return false;
    }
    if (!has_motion_ || ElapsedSince(now_ms, last_motion_at_) >= kIdleResetMs ||
        ElapsedSince(now_ms, window_start_) >= kWindowMs) {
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

  static uint32_t ElapsedSince(uint32_t now_ms, uint32_t start_ms) {
    const uint32_t diff = now_ms - start_ms;
    // Treat differences >= 2^31 ms as `now_ms` preceding `start_ms` rather
    // than an expired window due to unsigned underflow.
    return diff < 0x80000000u ? diff : 0u;
  }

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

enum class BackgroundOverlayMode {
  kNone,
  kVisualizer,
  kBlackScreen,
  kNativeScreenOffPending,
  kNativeScreenOff,
};

enum class BackgroundOverlayKey {
  kOther,
  kLeft,
  kRight,
  kPassthrough,
};

enum class BackgroundOverlayKeyResult {
  kForward,
  kConsume,
  kCycleLeft,
  kCycleRight,
  kExit,
};

enum class BackgroundOverlayPointerResult {
  kForward,
  kConsume,
  kExit,
};

inline BackgroundOverlayKeyResult EvaluateBackgroundOverlayKeyDown(
    BackgroundOverlayMode mode, BackgroundOverlayKey key, bool repeat) {
  if (key == BackgroundOverlayKey::kPassthrough) {
    return BackgroundOverlayKeyResult::kForward;
  }
  switch (mode) {
    case BackgroundOverlayMode::kVisualizer:
      if (repeat) return BackgroundOverlayKeyResult::kConsume;
      if (key == BackgroundOverlayKey::kLeft) {
        return BackgroundOverlayKeyResult::kCycleLeft;
      }
      if (key == BackgroundOverlayKey::kRight) {
        return BackgroundOverlayKeyResult::kCycleRight;
      }
      return BackgroundOverlayKeyResult::kExit;
    case BackgroundOverlayMode::kBlackScreen:
      return repeat ? BackgroundOverlayKeyResult::kConsume
                    : BackgroundOverlayKeyResult::kExit;
    case BackgroundOverlayMode::kNone:
    case BackgroundOverlayMode::kNativeScreenOffPending:
    case BackgroundOverlayMode::kNativeScreenOff:
      return BackgroundOverlayKeyResult::kForward;
  }
  return BackgroundOverlayKeyResult::kForward;
}

inline BackgroundOverlayPointerResult EvaluateBackgroundOverlayPointerMotion(
    BackgroundOverlayMode mode, BackgroundAudioPointerGuard* guard,
    uint32_t now_ms, int xrel, int yrel) {
  switch (mode) {
    case BackgroundOverlayMode::kVisualizer:
    case BackgroundOverlayMode::kBlackScreen:
      return (guard && guard->ShouldExit(now_ms, xrel, yrel))
                 ? BackgroundOverlayPointerResult::kExit
                 : BackgroundOverlayPointerResult::kConsume;
    case BackgroundOverlayMode::kNativeScreenOffPending:
    case BackgroundOverlayMode::kNativeScreenOff:
      return (guard && guard->InGraceWindow(now_ms))
                 ? BackgroundOverlayPointerResult::kConsume
                 : BackgroundOverlayPointerResult::kForward;
    case BackgroundOverlayMode::kNone:
      return BackgroundOverlayPointerResult::kForward;
  }
  return BackgroundOverlayPointerResult::kForward;
}

inline BackgroundOverlayPointerResult
EvaluateBackgroundOverlayPointerButtonOrWheel(BackgroundOverlayMode mode) {
  switch (mode) {
    case BackgroundOverlayMode::kVisualizer:
    case BackgroundOverlayMode::kBlackScreen:
      return BackgroundOverlayPointerResult::kExit;
    case BackgroundOverlayMode::kNone:
    case BackgroundOverlayMode::kNativeScreenOffPending:
    case BackgroundOverlayMode::kNativeScreenOff:
      return BackgroundOverlayPointerResult::kForward;
  }
  return BackgroundOverlayPointerResult::kForward;
}

inline bool IsBackgroundOverlayOrScreenOffActive(bool visualizer_active,
                                                 bool black_screen_active,
                                                 bool panel_off,
                                                 bool screen_off_pending) {
  return visualizer_active || black_screen_active || panel_off ||
         screen_off_pending;
}

inline bool CanAutoStartBackgroundVisualizer(bool source_available,
                                             bool visualizer_active,
                                             bool black_screen_active,
                                             bool panel_off,
                                             bool screen_off_pending,
                                             bool gesture_in_progress) {
  return source_available &&
         !IsBackgroundOverlayOrScreenOffActive(
             visualizer_active, black_screen_active, panel_off,
             screen_off_pending) &&
         !gesture_in_progress;
}

// Tracks whether a native tvpower Screen Off request succeeded or should fall
// back to a pure-black #000000 overlay. SDL-thread only.
class BackgroundScreenOffFallback {
 public:
  static constexpr uint32_t kTimeoutMs = 1500;

  enum class State { kIdle, kPendingNative, kBlackFallback, kNativeOff };
  enum class Event { kNone, kEnterFallback, kExitFallback, kNativeConfirmed };

  State state() const { return state_; }
  bool pending() const { return state_ == State::kPendingNative; }
  bool black_fallback() const { return state_ == State::kBlackFallback; }
  uint32_t request_id() const { return request_id_; }
  bool owns_native_off() const {
    return state_ == State::kNativeOff || state_ == State::kPendingNative ||
           (state_ == State::kBlackFallback && native_request_outstanding_);
  }
  bool ShouldRestorePanelOnShutdown(bool panel_off) const {
    return panel_off && owns_native_off();
  }

  void Reset() {
    state_ = State::kIdle;
    request_id_ = 0;
    native_request_outstanding_ = false;
  }

  uint32_t Remaining(uint32_t now_ms) const {
    if (state_ != State::kPendingNative) return 0;
    const uint32_t elapsed = ElapsedSince(now_ms, requested_at_);
    return elapsed >= kTimeoutMs ? 0 : kTimeoutMs - elapsed;
  }

  Event BeginRequest(uint32_t now_ms, uint32_t request_id, bool dispatched) {
    if (!dispatched) {
      state_ = State::kBlackFallback;
      request_id_ = 0;
      native_request_outstanding_ = false;
      return Event::kEnterFallback;
    }
    state_ = State::kPendingNative;
    request_id_ = request_id;
    requested_at_ = now_ms;
    native_request_outstanding_ = true;
    return Event::kNone;
  }

  Event Poll(uint32_t now_ms, bool panel_off, uint32_t failed_request_id) {
    const bool request_failed =
        request_id_ != 0 && failed_request_id == request_id_;
    switch (state_) {
      case State::kPendingNative:
        if (panel_off) {
          state_ = State::kNativeOff;
          request_id_ = 0;
          native_request_outstanding_ = false;
          return Event::kNativeConfirmed;
        }
        if (request_failed) {
          state_ = State::kBlackFallback;
          request_id_ = 0;
          native_request_outstanding_ = false;
          return Event::kEnterFallback;
        }
        if (ElapsedSince(now_ms, requested_at_) >= kTimeoutMs) {
          // Keep request_id_ and native_request_outstanding_ so a belated
          // panel-off reconciles ownership and a late rejection clears it.
          state_ = State::kBlackFallback;
          return Event::kEnterFallback;
        }
        return Event::kNone;
      case State::kBlackFallback:
        if (request_failed) {
          request_id_ = 0;
          native_request_outstanding_ = false;
        }
        if (panel_off) {
          state_ = native_request_outstanding_ ? State::kNativeOff : State::kIdle;
          request_id_ = 0;
          native_request_outstanding_ = false;
          return Event::kExitFallback;
        }
        return Event::kNone;
      case State::kNativeOff:
        if (!panel_off) state_ = State::kIdle;
        return Event::kNone;
      case State::kIdle:
        return Event::kNone;
    }
    return Event::kNone;
  }

 private:
  static uint32_t ElapsedSince(uint32_t now_ms, uint32_t start_ms) {
    const uint32_t diff = now_ms - start_ms;
    // Treat differences >= 2^31 ms as `now_ms` preceding `start_ms` rather
    // than an immediate timeout due to unsigned underflow.
    return diff < 0x80000000u ? diff : 0u;
  }

  State state_ = State::kIdle;
  uint32_t request_id_ = 0;
  uint32_t requested_at_ = 0;
  bool native_request_outstanding_ = false;
};

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif  // STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_SCREEN_OFF_H_
