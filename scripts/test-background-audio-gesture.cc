#include "background_audio_gesture.h"
#include <cassert>
#include <cstdint>

using namespace starboard::shared::webos;
using Action = BackgroundAudioGesture::Action;

int main() {
  BackgroundAudioGesture g;
  assert(GetYtafBlueAction(BlueGesture::kSingle) == BlueAction::kVisualizer);
  assert(GetYtafBlueAction(BlueGesture::kDouble) == BlueAction::kScreenOff);
  assert(GetYtafBlueAction(BlueGesture::kLong) == BlueAction::kDisabled);
  for (int i = 0; i < 16; ++i) {
    const int visualizer = i % 4, screen_off = i / 4;
    if (visualizer != 0 && visualizer == screen_off) {
      assert(!SetYtafBlueBindings(i));
      continue;
    }
    assert(SetYtafBlueBindings(i));
    for (int gesture = 1; gesture <= 3; ++gesture) {
      const auto expected = gesture == visualizer ? BlueAction::kVisualizer :
                            gesture == screen_off ? BlueAction::kScreenOff :
                            BlueAction::kDisabled;
      assert(GetYtafBlueAction(static_cast<BlueGesture>(gesture)) == expected);
    }
  }
  assert(!SetYtafBlueBindings(-1) && !SetYtafBlueBindings(16));
  assert(SetYtafBlueBindings(9));

  assert(g.Release(10, false) == Action::kNone);
  g.Press(100, false, false);
  g.Press(800, true, false);
  assert(g.Release(850, false) == Action::kLong);
  assert(!g.pending());
  g.Press(900, false, false);
  assert(g.Release(950, false) == Action::kNone);
  assert(g.pending() && g.Remaining(950) == 350);
  assert(g.Poll(1299) == Action::kNone);
  assert(g.Poll(1300) == Action::kSingle);
  assert(g.Poll(1301) == Action::kNone);
  // A later click is another single click, even when the visualizer is active.
  g.Press(2000, false, false);
  assert(g.Release(2050, false) == Action::kNone);
  assert(g.Poll(2400) == Action::kSingle);
  // Rapid two clicks emit exactly one double action.
  g.Press(3000, false, false);
  assert(g.Release(3050, false) == Action::kNone);
  g.Press(3300, false, false);
  g.Press(3310, true, false);
  assert(g.Poll(3400) == Action::kNone);
  assert(g.Release(3401, false) == Action::kDouble);
  assert(g.Poll(4000) == Action::kNone);
  // A second long hold supersedes the pending click.
  g.Press(4100, false, false);
  g.Release(4150, false);
  g.Press(4200, false, false);
  assert(g.Release(5000, false) == Action::kLong);
  assert(g.Poll(5400) == Action::kNone);
  // Native wake before release must not turn the screen off again.
  g.Press(5100, false, true);
  assert(g.Release(5150, false) == Action::kNone);
  assert(!g.pending());
  g.Press(5200, false, true);
  assert(g.Release(5250, true) == Action::kWake);
  g.Press(5300, false, false);
  g.Release(5350, false);
  g.Cancel();
  assert(g.Poll(6000) == Action::kNone);
  g.Press(6100, false, false);
  g.Cancel();
  assert(g.Release(6150, false) == Action::kNone);
  g.Press(6200, true, false);
  assert(g.Release(6250, false) == Action::kNone);
  g.Press(UINT32_MAX - 100, false, false);
  assert(g.Release(UINT32_MAX - 50, false) == Action::kNone);
  assert(g.Poll(298) == Action::kNone);
  assert(g.Poll(299) == Action::kSingle);
  g.Press(UINT32_MAX - 100, false, false);
  g.Release(UINT32_MAX - 50, false);
  g.Press(20, false, false);
  assert(g.Release(50, false) == Action::kDouble);
}
