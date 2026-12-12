#include "background_audio_gesture.h"
#include <cassert>
#include <cstdint>

using starboard::shared::webos::BackgroundAudioGesture;
using Action = BackgroundAudioGesture::Action;

int main() {
  BackgroundAudioGesture g;
  assert(g.Release(10, false) == Action::kNone);
  g.Press(100, false, false);
  assert(g.Poll(800) == Action::kNone);
  // Hold, including auto-repeat: no short press or screen-off.
  g.Press(800, true, false);
  assert(g.Release(850, false) == Action::kLongPress);
  assert(!g.pending());
  g.Press(900, false, false);
  assert(g.Release(950, false) == Action::kNone);
  assert(g.pending() && g.Remaining(950) == 150);
  assert(g.Poll(1099) == Action::kNone);
  assert(g.Poll(1100) == Action::kScreenOff);
  assert(g.Poll(1101) == Action::kNone);
  // Native wake before release must not turn the screen off again.
  g.Press(1200, false, true);
  assert(g.Release(1250, false) == Action::kNone);
  assert(!g.pending());
  g.Press(1300, false, true);
  assert(g.Release(1350, true) == Action::kWake);
  g.Press(1400, false, false);
  g.Release(1450, false);
  g.Cancel();
  assert(g.Poll(2000) == Action::kNone);
  g.Press(2100, false, false);
  g.Cancel();
  assert(g.Release(2150, false) == Action::kNone);
  // Ignore orphan repeat and keyup after a focus change.
  g.Press(2200, true, false);
  assert(g.Release(2250, false) == Action::kNone);
  g.Press(UINT32_MAX - 100, false, false);
  assert(g.Release(UINT32_MAX - 50, false) == Action::kNone);
  assert(g.Poll(98) == Action::kNone);
  assert(g.Poll(99) == Action::kScreenOff);
}
