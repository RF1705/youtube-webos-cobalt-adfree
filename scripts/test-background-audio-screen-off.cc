#include "background_audio_screen_off.h"

#include <cassert>
#include <cstdint>
#include <limits>

using starboard::shared::webos::BackgroundAudioPointerGuard;
using starboard::shared::webos::BackgroundOverlayKey;
using starboard::shared::webos::BackgroundOverlayKeyResult;
using starboard::shared::webos::BackgroundOverlayMode;
using starboard::shared::webos::BackgroundOverlayPointerResult;
using starboard::shared::webos::BackgroundScreenOffFallback;
using starboard::shared::webos::CanAutoStartBackgroundVisualizer;
using starboard::shared::webos::EvaluateBackgroundOverlayKeyDown;
using starboard::shared::webos::EvaluateBackgroundOverlayPointerButtonOrWheel;
using starboard::shared::webos::EvaluateBackgroundOverlayPointerMotion;
using starboard::shared::webos::IsBackgroundOverlayOrScreenOffActive;
using State = BackgroundScreenOffFallback::State;
using Event = BackgroundScreenOffFallback::Event;

namespace {

void TestPointerGuard() {
  static_assert(BackgroundAudioPointerGuard::kGraceMs == 4000,
                "post-entry pointer grace window must be 4000 ms");
  BackgroundAudioPointerGuard guard;

  // Inactive guard exits immediately on non-zero movement and ignores (0, 0).
  assert(!guard.active());
  assert(!guard.InGraceWindow(0));
  assert(!guard.ShouldExit(0, 0, 0));
  assert(guard.ShouldExit(0, 1, 0));

  // 4000 ms grace window suppresses post-activation hand wobble and putting
  // the Magic Remote down, even for large motion, with zero carryover.
  guard.Activate(1000);
  assert(guard.active());
  assert(guard.InGraceWindow(1000));
  assert(!guard.ShouldExit(1000, 100, 100));
  assert(guard.InGraceWindow(2500));
  assert(!guard.ShouldExit(2500, -150, 120));
  assert(guard.InGraceWindow(4999));
  assert(!guard.ShouldExit(4999, -120, 80));
  assert(!guard.InGraceWindow(5000));

  // Zero deltas never exit.
  assert(!guard.ShouldExit(5000, 0, 0));
  // Small motion right after grace expires does not carry over suppressed delta.
  assert(!guard.ShouldExit(5000, 10, 0));

  // Oscillating jitter is absorbed.
  for (int i = 0; i < 10; ++i) {
    assert(!guard.ShouldExit(5700 + i * 20, i % 2 ? -6 : 6, i % 2 ? 4 : -4));
  }

  // Tremors separated by >= kIdleResetMs never accumulate.
  for (int i = 0; i < 20; ++i) {
    assert(!guard.ShouldExit(6500 + i * 120000, 20, 0));
  }

  // Slow continuous drift spanning >= kWindowMs resets instead of exiting.
  for (int i = 0; i < 20; ++i) {
    assert(!guard.ShouldExit(5000000 + i * 180, 7, 0));
  }

  // Deliberate multi-step displacement exits once >= kThresholdPx (48 px).
  guard.Activate(6000);
  assert(!guard.ShouldExit(9999, 200, 200));
  assert(!guard.ShouldExit(10050, 20, 0));
  assert(!guard.ShouldExit(10100, 20, 0));
  assert(guard.ShouldExit(10150, 10, 0));

  // Single large flick (including diagonal/negative) exits immediately.
  guard.Activate(12000);
  assert(!guard.ShouldExit(15999, -34, -34));
  assert(guard.ShouldExit(16000, -34, -34));  // 34^2 + 34^2 = 2312 >= 2304

  // Backward timestamp does not underflow and expire the grace window.
  guard.Activate(20000);
  assert(guard.InGraceWindow(19999));
  assert(!guard.ShouldExit(19999, 100, 100));

  // Uint32 wrap-around and extreme signed deltas do not trigger UB.
  const uint32_t base = std::numeric_limits<uint32_t>::max() - 1000;
  guard.Activate(base);
  assert(guard.InGraceWindow(base + 3999));
  assert(!guard.ShouldExit(base + 3999, 100, 100));
  assert(!guard.InGraceWindow(base + 4000));
  assert(guard.ShouldExit(base + 4000, std::numeric_limits<int>::max(),
                          std::numeric_limits<int>::min()));

  guard.Reset();
  assert(!guard.active());
  assert(!guard.InGraceWindow(base + 4001));
  assert(guard.ShouldExit(base + 4500, 1, 0));
}

void TestOverlayInputAndGracePolicy() {
  using Mode = BackgroundOverlayMode;
  using Key = BackgroundOverlayKey;
  using KeyResult = BackgroundOverlayKeyResult;
  using PointerResult = BackgroundOverlayPointerResult;

  BackgroundAudioPointerGuard guard;

  // Audio Visualizer (manual or auto-start) shares 4000 ms grace window.
  guard.Activate(10000);
  assert(EvaluateBackgroundOverlayPointerMotion(
             Mode::kVisualizer, &guard, 10000, 200, 200) ==
         PointerResult::kConsume);
  assert(EvaluateBackgroundOverlayPointerMotion(
             Mode::kVisualizer, &guard, 13999, -300, 150) ==
         PointerResult::kConsume);
  // LEFT/RIGHT cycles styles immediately inside the 4000 ms grace window.
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kVisualizer, Key::kLeft,
                                          false) == KeyResult::kCycleLeft);
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kVisualizer, Key::kRight,
                                          false) == KeyResult::kCycleRight);
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kVisualizer, Key::kLeft,
                                          true) == KeyResult::kConsume);
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kVisualizer, Key::kRight,
                                          true) == KeyResult::kConsume);
  // Deliberate keys (BACK/OK/UP/DOWN/toggle) and pointer click/wheel exit
  // immediately inside the 4000 ms grace window.
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kVisualizer, Key::kOther,
                                          false) == KeyResult::kExit);
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kVisualizer, Key::kOther,
                                          true) == KeyResult::kConsume);
  assert(EvaluateBackgroundOverlayPointerButtonOrWheel(Mode::kVisualizer) ==
         PointerResult::kExit);
  // Volume / Mute / Power remain native system passthrough controls.
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kVisualizer, Key::kPassthrough,
                                          false) == KeyResult::kForward);
  // Re-entering resets the 4000 ms grace window cleanly.
  guard.Activate(13500);
  assert(EvaluateBackgroundOverlayPointerMotion(
             Mode::kVisualizer, &guard, 17499, 200, 200) ==
         PointerResult::kConsume);
  // After 4000 ms, small jitter stays absorbed and deliberate motion exits.
  assert(EvaluateBackgroundOverlayPointerMotion(
             Mode::kVisualizer, &guard, 17500, 12, 0) ==
         PointerResult::kConsume);
  assert(EvaluateBackgroundOverlayPointerMotion(
             Mode::kVisualizer, &guard, 17550, 40, 0) == PointerResult::kExit);

  // Pure-black #000000 Screen Off fallback shares 4000 ms grace window.
  guard.Activate(30000);
  assert(EvaluateBackgroundOverlayPointerMotion(
             Mode::kBlackScreen, &guard, 30000, 250, -250) ==
         PointerResult::kConsume);
  assert(EvaluateBackgroundOverlayPointerMotion(
             Mode::kBlackScreen, &guard, 33999, 250, -250) ==
         PointerResult::kConsume);
  // Deliberate keys (including LEFT/RIGHT) and click/wheel wake immediately.
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kBlackScreen, Key::kLeft,
                                          false) == KeyResult::kExit);
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kBlackScreen, Key::kRight,
                                          false) == KeyResult::kExit);
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kBlackScreen, Key::kOther,
                                          false) == KeyResult::kExit);
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kBlackScreen, Key::kOther,
                                          true) == KeyResult::kConsume);
  assert(EvaluateBackgroundOverlayPointerButtonOrWheel(Mode::kBlackScreen) ==
         PointerResult::kExit);
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kBlackScreen, Key::kPassthrough,
                                          false) == KeyResult::kForward);
  // Re-entering resets the 4000 ms grace window cleanly.
  guard.Activate(33000);
  assert(EvaluateBackgroundOverlayPointerMotion(
             Mode::kBlackScreen, &guard, 36999, 100, 100) ==
         PointerResult::kConsume);
  assert(EvaluateBackgroundOverlayPointerMotion(
             Mode::kBlackScreen, &guard, 37000, 20, 0) ==
         PointerResult::kConsume);
  assert(EvaluateBackgroundOverlayPointerMotion(
             Mode::kBlackScreen, &guard, 37050, 30, 0) == PointerResult::kExit);

  // Native Screen Off pending & confirmed suppress pointer motion inside grace
  // window, then forward once grace expires.
  for (Mode native_mode :
       {Mode::kNativeScreenOffPending, Mode::kNativeScreenOff}) {
    guard.Activate(40000);
    assert(EvaluateBackgroundOverlayPointerMotion(native_mode, &guard, 40000,
                                                  100, 100) ==
           PointerResult::kConsume);
    assert(EvaluateBackgroundOverlayPointerMotion(native_mode, &guard, 43999,
                                                  100, 100) ==
           PointerResult::kConsume);
    assert(EvaluateBackgroundOverlayPointerMotion(native_mode, &guard, 44000,
                                                  1, 0) ==
           PointerResult::kForward);
    guard.Reset();
    assert(EvaluateBackgroundOverlayPointerMotion(native_mode, &guard, 40001,
                                                  1, 0) ==
           PointerResult::kForward);
    assert(EvaluateBackgroundOverlayKeyDown(native_mode, Key::kOther, false) ==
           KeyResult::kForward);
    assert(EvaluateBackgroundOverlayPointerButtonOrWheel(native_mode) ==
           PointerResult::kForward);
  }

  // Normal mode always forwards.
  guard.Activate(50000);
  assert(EvaluateBackgroundOverlayPointerMotion(Mode::kNone, &guard, 50000, 10,
                                                10) == PointerResult::kForward);
  assert(EvaluateBackgroundOverlayKeyDown(Mode::kNone, Key::kOther, false) ==
         KeyResult::kForward);
  assert(EvaluateBackgroundOverlayPointerButtonOrWheel(Mode::kNone) ==
         PointerResult::kForward);

  // Auto-start & overlay-active guards.
  assert(!IsBackgroundOverlayOrScreenOffActive(false, false, false, false));
  assert(IsBackgroundOverlayOrScreenOffActive(true, false, false, false));
  assert(IsBackgroundOverlayOrScreenOffActive(false, true, false, false));
  assert(IsBackgroundOverlayOrScreenOffActive(false, false, true, false));
  assert(IsBackgroundOverlayOrScreenOffActive(false, false, false, true));

  assert(CanAutoStartBackgroundVisualizer(true, false, false, false, false,
                                          false));
  assert(!CanAutoStartBackgroundVisualizer(false, false, false, false, false,
                                           false));
  assert(!CanAutoStartBackgroundVisualizer(true, true, false, false, false,
                                           false));
  assert(!CanAutoStartBackgroundVisualizer(true, false, true, false, false,
                                           false));
  assert(!CanAutoStartBackgroundVisualizer(true, false, false, true, false,
                                           false));
  assert(!CanAutoStartBackgroundVisualizer(true, false, false, false, true,
                                           false));
  assert(!CanAutoStartBackgroundVisualizer(true, false, false, false, false,
                                           true));
}

void TestScreenOffFallback() {
  BackgroundScreenOffFallback fallback;
  assert(fallback.state() == State::kIdle);
  assert(!fallback.pending() && !fallback.black_fallback());

  // Sync dispatch failure enters pure-black fallback without native ownership.
  assert(fallback.BeginRequest(100, 1, false) == Event::kEnterFallback);
  assert(fallback.state() == State::kBlackFallback && fallback.black_fallback());
  assert(!fallback.owns_native_off());
  assert(!fallback.ShouldRestorePanelOnShutdown(true));
  assert(fallback.Remaining(200) == 0);

  // Reset returns to idle cleanly.
  fallback.Reset();
  assert(fallback.state() == State::kIdle);
  assert(!fallback.ShouldRestorePanelOnShutdown(true));

  // Async failure matching active request enters fallback and clears ownership;
  // stale IDs are ignored.
  assert(fallback.BeginRequest(1000, 2, true) == Event::kNone);
  assert(fallback.pending() && fallback.request_id() == 2);
  assert(fallback.owns_native_off());
  assert(fallback.Remaining(1200) == 1300);
  assert(fallback.Poll(1200, false, 1) == Event::kNone);
  assert(fallback.Poll(1250, false, 2) == Event::kEnterFallback);
  assert(fallback.black_fallback() && fallback.request_id() == 0);
  assert(!fallback.owns_native_off());

  // Independent panel off after an explicit rejection exits fallback without
  // claiming ownership on shutdown.
  assert(fallback.Poll(1400, true, 0) == Event::kExitFallback);
  assert(fallback.state() == State::kIdle);
  assert(!fallback.ShouldRestorePanelOnShutdown(true));

  // Native panel turning off before timeout confirms native Screen Off and
  // retains ownership until the panel wakes up again.
  assert(fallback.BeginRequest(2000, 3, true) == Event::kNone);
  assert(fallback.Poll(2500, false, 0) == Event::kNone);
  assert(fallback.Poll(2700, true, 0) == Event::kNativeConfirmed);
  assert(fallback.state() == State::kNativeOff && !fallback.black_fallback());
  assert(fallback.owns_native_off());
  assert(fallback.ShouldRestorePanelOnShutdown(true));
  assert(!fallback.ShouldRestorePanelOnShutdown(false));
  // Waking the panel releases ownership so a later independent off is untouched.
  assert(fallback.Poll(2900, false, 0) == Event::kNone);
  assert(fallback.state() == State::kIdle && !fallback.owns_native_off());
  assert(!fallback.ShouldRestorePanelOnShutdown(true));

  // Request started at a newer tick than an earlier captured timestamp must
  // not underflow and trigger an immediate black fallback.
  assert(fallback.BeginRequest(1001, 40, true) == Event::kNone);
  assert(fallback.Remaining(1000) == BackgroundScreenOffFallback::kTimeoutMs);
  assert(fallback.Poll(1000, false, 0) == Event::kNone);
  assert(fallback.pending());
  fallback.Reset();

  // Timeout keeps native request ownership so belated panel-off is restored on
  // shutdown (both before and after polling the belated panel-off event).
  assert(fallback.BeginRequest(3000, 4, true) == Event::kNone);
  assert(fallback.Poll(4499, false, 0) == Event::kNone);
  assert(fallback.Remaining(4499) == 1);
  assert(fallback.Poll(4500, false, 0) == Event::kEnterFallback);
  assert(fallback.black_fallback() && fallback.request_id() == 4);
  assert(fallback.owns_native_off());
  assert(fallback.ShouldRestorePanelOnShutdown(true));
  assert(fallback.Poll(4700, true, 0) == Event::kExitFallback);
  assert(fallback.state() == State::kNativeOff && fallback.request_id() == 0);
  assert(fallback.ShouldRestorePanelOnShutdown(true));

  // Timeout followed by a late async rejection clears native ownership.
  assert(fallback.BeginRequest(5000, 5, true) == Event::kNone);
  assert(fallback.Poll(6500, false, 0) == Event::kEnterFallback);
  assert(fallback.owns_native_off() && fallback.request_id() == 5);
  assert(fallback.Poll(6600, false, 5) == Event::kNone);
  assert(fallback.black_fallback() && !fallback.owns_native_off());
  assert(fallback.request_id() == 0);
  assert(fallback.Poll(6700, true, 0) == Event::kExitFallback);
  assert(fallback.state() == State::kIdle);
  assert(!fallback.ShouldRestorePanelOnShutdown(true));

  // Reset cancels pending request.
  assert(fallback.BeginRequest(7000, 6, true) == Event::kNone);
  fallback.Reset();
  assert(fallback.state() == State::kIdle);
  assert(!fallback.owns_native_off());
  assert(fallback.Poll(9000, false, 6) == Event::kNone);

  // Uint32 tick wrap-around, including earlier tick right before wrap.
  assert(fallback.BeginRequest(0, 7, true) == Event::kNone);
  assert(fallback.Remaining(std::numeric_limits<uint32_t>::max()) ==
         BackgroundScreenOffFallback::kTimeoutMs);
  assert(fallback.Poll(std::numeric_limits<uint32_t>::max(), false, 0) ==
         Event::kNone);
  fallback.Reset();

  const uint32_t base = std::numeric_limits<uint32_t>::max() - 500;
  assert(fallback.BeginRequest(base, 8, true) == Event::kNone);
  assert(fallback.Remaining(base + 1499) == 1);
  assert(fallback.Poll(base + 1499, false, 0) == Event::kNone);
  assert(fallback.Poll(base + 1500, false, 0) == Event::kEnterFallback);
}

}  // namespace

int main() {
  TestPointerGuard();
  TestOverlayInputAndGracePolicy();
  TestScreenOffFallback();
  return 0;
}
