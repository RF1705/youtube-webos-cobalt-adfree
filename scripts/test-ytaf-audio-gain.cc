#include "ytaf_audio_gain.h"

#include <cassert>
#include <cmath>

using namespace starboard::shared::webos;

int main() {
  assert(YtafNonDolbyGainPercent().load() == 70);
  for (int i = 0; i <= 100; ++i) {
    assert(SetYtafNonDolbyGainPercent(i));
    assert(std::fabs(YtafEffectiveAudioVolume(0.8, false) - 0.8 * i / 100.0) < 1e-12);
    assert(YtafEffectiveAudioVolume(0.8, true) == 0.8);
  }
  assert(!SetYtafNonDolbyGainPercent(-1));
  assert(!SetYtafNonDolbyGainPercent(101));
  assert(YtafNonDolbyGainPercent().load() == 100);
}
