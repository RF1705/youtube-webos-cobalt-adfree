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

  // Generalized 18-bit ColorBindings tests.
  assert(YtafColorBindings().load() == kDefaultColorBindings);
  assert(!ColorKeyHasAnyBinding(ColorKey::kRed));
  assert(!ColorKeyHasAnyBinding(ColorKey::kYellow));
  assert(ColorKeyHasAnyBinding(ColorKey::kBlue));
  assert(GetYtafColorActionMode(ColorKey::kBlue, ColorGesture::kSingle) == ColorActionMode::kVisualizer);
  assert(GetYtafColorActionMode(ColorKey::kBlue, ColorGesture::kDouble) == ColorActionMode::kScreenOff);
  assert(GetYtafColorActionMode(ColorKey::kBlue, ColorGesture::kLong) == ColorActionMode::kUnassigned);
  assert(!SetYtafColorBindings(-1));
  assert(!SetYtafColorBindings(kColorBindingsMask + 1));

  // Encode RED: short=webapp(3), double=unassigned(0), long=screen_off(2)
  // Encode YELLOW: short=visualizer(1), double=webapp(3), long=unassigned(0)
  // Encode BLUE: short=screen_off(2), double=unassigned(0), long=unassigned(0)
  const int encoded =
      (static_cast<int>(ColorActionMode::kWebapp) << ColorBindingShift(ColorKey::kRed, ColorGesture::kSingle)) |
      (static_cast<int>(ColorActionMode::kScreenOff) << ColorBindingShift(ColorKey::kRed, ColorGesture::kLong)) |
      (static_cast<int>(ColorActionMode::kVisualizer) << ColorBindingShift(ColorKey::kYellow, ColorGesture::kSingle)) |
      (static_cast<int>(ColorActionMode::kWebapp) << ColorBindingShift(ColorKey::kYellow, ColorGesture::kDouble)) |
      (static_cast<int>(ColorActionMode::kScreenOff) << ColorBindingShift(ColorKey::kBlue, ColorGesture::kSingle));
  assert(SetYtafColorBindings(encoded));
  assert(ColorKeyHasAnyBinding(ColorKey::kRed));
  assert(ColorKeyHasAnyBinding(ColorKey::kYellow));
  assert(ColorKeyHasAnyBinding(ColorKey::kBlue));
  assert(GetYtafColorActionMode(ColorKey::kRed, ColorGesture::kSingle) == ColorActionMode::kWebapp);
  assert(GetYtafColorActionMode(ColorKey::kRed, ColorGesture::kDouble) == ColorActionMode::kUnassigned);
  assert(GetYtafColorActionMode(ColorKey::kRed, ColorGesture::kLong) == ColorActionMode::kScreenOff);
  assert(GetYtafColorActionMode(ColorKey::kYellow, ColorGesture::kSingle) == ColorActionMode::kVisualizer);
  assert(GetYtafColorActionMode(ColorKey::kYellow, ColorGesture::kDouble) == ColorActionMode::kWebapp);
  assert(GetYtafColorActionMode(ColorKey::kBlue, ColorGesture::kSingle) == ColorActionMode::kScreenOff);

  // SetYtafBlueBindings must preserve RED and YELLOW bits.
  assert(SetYtafBlueBindings(9));
  assert(GetYtafColorActionMode(ColorKey::kRed, ColorGesture::kSingle) == ColorActionMode::kWebapp);
  assert(GetYtafColorActionMode(ColorKey::kRed, ColorGesture::kLong) == ColorActionMode::kScreenOff);
  assert(GetYtafColorActionMode(ColorKey::kYellow, ColorGesture::kSingle) == ColorActionMode::kVisualizer);
  assert(GetYtafColorActionMode(ColorKey::kYellow, ColorGesture::kDouble) == ColorActionMode::kWebapp);
  assert(GetYtafColorActionMode(ColorKey::kBlue, ColorGesture::kSingle) == ColorActionMode::kVisualizer);
  assert(GetYtafColorActionMode(ColorKey::kBlue, ColorGesture::kDouble) == ColorActionMode::kScreenOff);

  // Zero-delay short-only (webapp/visualizer): fires immediately on press, ignores repeat/release.
  const int red_short_webapp =
      static_cast<int>(ColorActionMode::kWebapp) << ColorBindingShift(ColorKey::kRed, ColorGesture::kSingle);
  assert(SetYtafColorBindings(red_short_webapp));
  const auto red_short_caps = GetColorKeyCapabilities(ColorKey::kRed);
  assert(red_short_caps.has_short && !red_short_caps.has_double && !red_short_caps.has_long);
  assert(red_short_caps.fire_short_on_press);
  g.Cancel();
  assert(g.Press(ColorKey::kRed, 100, false, false, red_short_caps) == Action::kSingle);
  assert(g.Press(ColorKey::kRed, 150, true, false, red_short_caps) == Action::kNone);
  assert(g.Release(ColorKey::kRed, 200, true, red_short_caps) == Action::kNone);
  assert(!g.pending());

  // Short-only visualizer also fires immediately on press.
  const int yellow_short_vis =
      static_cast<int>(ColorActionMode::kVisualizer) << ColorBindingShift(ColorKey::kYellow, ColorGesture::kSingle);
  assert(SetYtafColorBindings(yellow_short_vis));
  assert(GetColorKeyCapabilities(ColorKey::kYellow).fire_short_on_press);

  // Short-only Screen Off must NOT fire on press, fires immediately on release (no pending timer).
  const int blue_short_off =
      static_cast<int>(ColorActionMode::kScreenOff) << ColorBindingShift(ColorKey::kBlue, ColorGesture::kSingle);
  assert(SetYtafColorBindings(blue_short_off));
  const auto blue_off_caps = GetColorKeyCapabilities(ColorKey::kBlue);
  assert(blue_off_caps.has_short && !blue_off_caps.fire_short_on_press);
  assert(g.Press(ColorKey::kBlue, 300, false, false, blue_off_caps) == Action::kNone);
  assert(g.Release(ColorKey::kBlue, 340, false, blue_off_caps) == Action::kSingle);
  assert(!g.pending());

  // Short + Long (no double): < 700ms fires short immediately on release, >= 700ms fires long.
  const int red_short_long =
      (static_cast<int>(ColorActionMode::kWebapp) << ColorBindingShift(ColorKey::kRed, ColorGesture::kSingle)) |
      (static_cast<int>(ColorActionMode::kWebapp) << ColorBindingShift(ColorKey::kRed, ColorGesture::kLong));
  assert(SetYtafColorBindings(red_short_long));
  const auto sl_caps = GetColorKeyCapabilities(ColorKey::kRed);
  assert(sl_caps.has_short && !sl_caps.has_double && sl_caps.has_long && !sl_caps.fire_short_on_press);
  assert(g.Press(ColorKey::kRed, 1000, false, false, sl_caps) == Action::kNone);
  assert(g.Release(ColorKey::kRed, 1200, false, sl_caps) == Action::kSingle);
  assert(!g.pending());
  assert(g.Press(ColorKey::kRed, 2000, false, false, sl_caps) == Action::kNone);
  assert(g.Release(ColorKey::kRed, 2700, false, sl_caps) == Action::kLong);
  assert(!g.pending());

  // Long-only: short tap returns kNone immediately with no pending timer; >= 700ms fires kLong.
  const int red_long_only =
      static_cast<int>(ColorActionMode::kWebapp) << ColorBindingShift(ColorKey::kRed, ColorGesture::kLong);
  assert(SetYtafColorBindings(red_long_only));
  const auto l_caps = GetColorKeyCapabilities(ColorKey::kRed);
  assert(!l_caps.has_short && !l_caps.has_double && l_caps.has_long && !l_caps.fire_short_on_press);
  assert(g.Press(ColorKey::kRed, 3000, false, false, l_caps) == Action::kNone);
  assert(g.Release(ColorKey::kRed, 3100, false, l_caps) == Action::kNone);
  assert(!g.pending());
  assert(g.Press(ColorKey::kRed, 4000, false, false, l_caps) == Action::kNone);
  assert(g.Release(ColorKey::kRed, 4700, false, l_caps) == Action::kLong);

  // Competing Short + Double: waits kDelayMs, emits PollColor with matching key.
  const int yellow_sd =
      (static_cast<int>(ColorActionMode::kWebapp) << ColorBindingShift(ColorKey::kYellow, ColorGesture::kSingle)) |
      (static_cast<int>(ColorActionMode::kWebapp) << ColorBindingShift(ColorKey::kYellow, ColorGesture::kDouble));
  const int red_sd =
      (static_cast<int>(ColorActionMode::kWebapp) << ColorBindingShift(ColorKey::kRed, ColorGesture::kSingle)) |
      (static_cast<int>(ColorActionMode::kWebapp) << ColorBindingShift(ColorKey::kRed, ColorGesture::kDouble));
  assert(SetYtafColorBindings(yellow_sd | red_sd));
  const auto y_sd_caps = GetColorKeyCapabilities(ColorKey::kYellow);
  const auto r_sd_caps = GetColorKeyCapabilities(ColorKey::kRed);
  assert(g.Press(ColorKey::kYellow, 5000, false, false, y_sd_caps) == Action::kNone);
  assert(g.Release(ColorKey::kYellow, 5050, false, y_sd_caps) == Action::kNone);
  assert(g.pending());
  assert(g.PollColor(5399).action == Action::kNone);
  const auto poll_res = g.PollColor(5400);
  assert(poll_res.key == ColorKey::kYellow && poll_res.action == Action::kSingle);

  // Cross-key isolation: pending RED + press YELLOW must NOT emit kDouble; releasing BLUE ignores RED.
  assert(g.Press(ColorKey::kRed, 6000, false, false, r_sd_caps) == Action::kNone);
  assert(g.Release(ColorKey::kRed, 6050, false, r_sd_caps) == Action::kNone);
  assert(g.pending());
  assert(g.Press(ColorKey::kYellow, 6100, false, false, y_sd_caps) == Action::kNone);
  assert(g.IsHolding(ColorKey::kYellow) && !g.IsHolding(ColorKey::kRed));
  assert(g.Release(ColorKey::kBlue, 6120, false, blue_off_caps) == Action::kNone);
  assert(g.IsHolding(ColorKey::kYellow));
  assert(g.Release(ColorKey::kYellow, 6150, false, y_sd_caps) == Action::kNone);
  assert(g.PollColor(6500).key == ColorKey::kYellow);

  // Native wake safety on any bound color key when panel is off.
  assert(g.Press(ColorKey::kRed, 7000, false, true, r_sd_caps) == Action::kNone);
  assert(g.Release(ColorKey::kRed, 7050, true, r_sd_caps) == Action::kWake);
  assert(g.Press(ColorKey::kYellow, 7100, false, true, y_sd_caps) == Action::kNone);
  assert(g.Release(ColorKey::kYellow, 7150, false, y_sd_caps) == Action::kNone);

  // Wraparound with ColorKey API.
  assert(g.Press(ColorKey::kRed, UINT32_MAX - 100, false, false, r_sd_caps) == Action::kNone);
  assert(g.Release(ColorKey::kRed, UINT32_MAX - 50, false, r_sd_caps) == Action::kNone);
  assert(g.PollColor(299).key == ColorKey::kRed);

  // Restore default.
  assert(SetYtafColorBindings(kDefaultColorBindings));
}
