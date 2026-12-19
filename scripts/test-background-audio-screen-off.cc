#include "background_audio_screen_off.h"

#include <cassert>
#include <cstdint>
#include <limits>

using starboard::shared::webos::BackgroundAudioPointerGuard;
using starboard::shared::webos::BackgroundScreenOffFallback;
using State = BackgroundScreenOffFallback::State;
using Event = BackgroundScreenOffFallback::Event;

namespace {

void TestPointerGuard() {
  BackgroundAudioPointerGuard guard;

  // Inactive guard exits immediately on non-zero movement and ignores (0, 0).
  assert(!guard.ShouldExit(0, 0, 0));
  assert(guard.ShouldExit(0, 1, 0));

  // Grace window suppresses post-activation hand wobble, even large motion.
  guard.Activate(1000);
  assert(!guard.ShouldExit(1000, 100, 100));
  assert(!guard.ShouldExit(1399, -120, 80));

  // Zero deltas never exit.
  assert(!guard.ShouldExit(1500, 0, 0));

  // Oscillating jitter is absorbed.
  for (int i = 0; i < 10; ++i) {
    assert(!guard.ShouldExit(1500 + i * 20, i % 2 ? -6 : 6, i % 2 ? 4 : -4));
  }

  // Tremors separated by >= kIdleResetMs never accumulate.
  for (int i = 0; i < 20; ++i) {
    assert(!guard.ShouldExit(2000 + i * 120000, 20, 0));
  }

  // Slow continuous drift spanning >= kWindowMs resets instead of exiting.
  for (int i = 0; i < 20; ++i) {
    assert(!guard.ShouldExit(5000000 + i * 180, 7, 0));
  }

  // Deliberate multi-step displacement exits once >= kThresholdPx (48 px).
  guard.Activate(6000);
  assert(!guard.ShouldExit(6450, 20, 0));
  assert(!guard.ShouldExit(6500, 20, 0));
  assert(guard.ShouldExit(6550, 10, 0));

  // Single large flick (including diagonal/negative) exits immediately.
  guard.Activate(7000);
  assert(guard.ShouldExit(7400, -34, -34));  // 34^2 + 34^2 = 2312 >= 2304

  // Uint32 wrap-around and extreme signed deltas do not trigger UB.
  const uint32_t base = std::numeric_limits<uint32_t>::max() - 100;
  guard.Activate(base);
  assert(!guard.ShouldExit(base + 300, 100, 100));
  assert(guard.ShouldExit(base + 400, std::numeric_limits<int>::max(),
                          std::numeric_limits<int>::min()));

  guard.Reset();
  assert(guard.ShouldExit(base + 500, 1, 0));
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
  TestScreenOffFallback();
  return 0;
}
