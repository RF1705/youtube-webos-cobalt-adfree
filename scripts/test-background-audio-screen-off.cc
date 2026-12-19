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

  // Sync dispatch failure enters pure-black fallback immediately.
  assert(fallback.BeginRequest(100, 1, false) == Event::kEnterFallback);
  assert(fallback.state() == State::kBlackFallback && fallback.black_fallback());
  assert(fallback.Remaining(200) == 0);

  // Reset returns to idle cleanly.
  fallback.Reset();
  assert(fallback.state() == State::kIdle);

  // Async failure matching active request enters fallback; stale IDs ignored.
  assert(fallback.BeginRequest(1000, 2, true) == Event::kNone);
  assert(fallback.pending() && fallback.request_id() == 2);
  assert(fallback.Remaining(1200) == 1300);
  assert(fallback.Poll(1200, false, 1) == Event::kNone);
  assert(fallback.Poll(1250, false, 2) == Event::kEnterFallback);
  assert(fallback.black_fallback() && fallback.request_id() == 0);

  // Belated native panel off exits fallback cleanly.
  assert(fallback.Poll(1400, true, 0) == Event::kExitFallback);
  assert(fallback.state() == State::kIdle);

  // Native panel turning off before timeout confirms native Screen Off.
  assert(fallback.BeginRequest(2000, 3, true) == Event::kNone);
  assert(fallback.Poll(2500, false, 0) == Event::kNone);
  assert(fallback.Poll(2700, true, 0) == Event::kNativeConfirmed);
  assert(fallback.state() == State::kIdle && !fallback.black_fallback());

  // Timeout without panel turning off enters pure-black fallback.
  assert(fallback.BeginRequest(3000, 4, true) == Event::kNone);
  assert(fallback.Poll(4499, false, 0) == Event::kNone);
  assert(fallback.Remaining(4499) == 1);
  assert(fallback.Poll(4500, false, 0) == Event::kEnterFallback);
  assert(fallback.black_fallback());

  // Reset cancels pending request.
  assert(fallback.BeginRequest(5000, 5, true) == Event::kNone);
  fallback.Reset();
  assert(fallback.state() == State::kIdle);
  assert(fallback.Poll(7000, false, 5) == Event::kNone);

  // Uint32 tick wrap-around.
  const uint32_t base = std::numeric_limits<uint32_t>::max() - 500;
  assert(fallback.BeginRequest(base, 6, true) == Event::kNone);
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
