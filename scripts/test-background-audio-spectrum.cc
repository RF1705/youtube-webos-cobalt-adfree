#include "background_audio_spectrum.h"

#include <algorithm>
#include <array>
#include <cassert>
#include <cmath>
#include <limits>

using starboard::shared::webos::BackgroundAudioSpectrum;
using Spectrum = BackgroundAudioSpectrum;

int main() {
  std::array<float, Spectrum::kSamples> pcm{};
  auto silence = Spectrum::Analyze(pcm.data(), pcm.size(), 48000);
  for (float level : silence) assert(level == 0);
  assert(Spectrum::Analyze(nullptr, pcm.size(), 48000) == silence);
  assert(Spectrum::Analyze(pcm.data(), 3, 48000) == silence);
  assert(Spectrum::Analyze(pcm.data(), pcm.size(), 0) == silence);
  auto tone = [&](float hz, float amplitude) {
    for (std::size_t i = 0; i < pcm.size(); ++i)
      pcm[i] = amplitude * std::sin(6.28318530718f * hz * i / 48000);
    return Spectrum::Analyze(pcm.data(), pcm.size(), 48000);
  };
  auto bass = tone(187.5f, 0.7f);
  auto treble = tone(6000.0f, 0.7f);
  auto peak = [](const Spectrum::Levels& levels) {
    return std::max_element(levels.begin(), levels.end()) - levels.begin();
  };
  assert(peak(bass) >= 5 && peak(bass) <= 7);
  assert(peak(treble) >= 19 && peak(treble) <= 21);
  auto quiet = tone(6000.0f, 0.01f);
  assert(quiet[peak(treble)] < treble[peak(treble)]);
  pcm.fill(std::numeric_limits<float>::quiet_NaN());
  assert(Spectrum::Analyze(pcm.data(), pcm.size(), 48000) == silence);
}
