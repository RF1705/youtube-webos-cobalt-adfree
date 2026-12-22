#ifndef STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_SPECTRUM_H_
#define STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_SPECTRUM_H_

#include <algorithm>
#include <array>
#include <cmath>
#include <complex>
#include <cstddef>

namespace starboard {
namespace shared {
namespace webos {

// Pure DSP: a complete window of app-local, decoded mono PCM in [-1, 1].
// Call on a best-effort analysis worker, never on a playback or SDL thread.
// This does not acquire audio, modify playback, or draw anything.
class BackgroundAudioSpectrum {
 public:
  enum : std::size_t { kSamples = 2048, kBands = 24 };
  using Levels = std::array<float, kBands>;

  static Levels Analyze(const float* pcm, std::size_t count, int sample_rate) {
    Levels levels{};
    if (!pcm || count != kSamples || sample_rate < 8000 || sample_rate > 192000)
      return levels;
    constexpr float pi = 3.14159265358979323846f;
    std::array<std::complex<float>, kSamples> data;
    float window_sum = 0;
    for (std::size_t i = 0; i < kSamples; ++i) {
      const float w = 0.5f - 0.5f * std::cos(2 * pi * i / (kSamples - 1));
      const float sample = std::isfinite(pcm[i])
                               ? std::max(-1.0f, std::min(1.0f, pcm[i])) : 0;
      data[i] = {sample * w, 0};
      window_sum += w;
    }
    for (std::size_t i = 1, j = 0; i < kSamples; ++i) {
      std::size_t bit = kSamples >> 1;
      while (j & bit) { j ^= bit; bit >>= 1; }
      j ^= bit;
      if (i < j) std::swap(data[i], data[j]);
    }
    for (std::size_t len = 2; len <= kSamples; len <<= 1) {
      const std::complex<float> step = std::polar(1.0f, -2 * pi / len);
      for (std::size_t i = 0; i < kSamples; i += len) {
        std::complex<float> phase(1, 0);
        for (std::size_t j = 0; j < len / 2; ++j) {
          const auto a = data[i + j];
          const auto b = phase * data[i + j + len / 2];
          data[i + j] = a + b;
          data[i + j + len / 2] = a - b;
          phase *= step;
        }
      }
    }
    const float low = 40.0f;
    const float high = std::min(16000.0f, sample_rate * 0.5f);
    const float range = std::log(high / low);
    std::array<bool, kBands> populated{};
    for (std::size_t i = 1; i < kSamples / 2; ++i) {
      const float hz = static_cast<float>(i) * sample_rate / kSamples;
      if (hz < low || hz >= high) continue;
      const auto band = std::min<std::size_t>(kBands - 1,
          static_cast<std::size_t>(kBands * std::log(hz / low) / range));
      const float magnitude = 2.0f * std::abs(data[i]) / window_sum;
      levels[band] = std::max(levels[band], magnitude);
      populated[band] = true;
    }
    // Narrow low-frequency log bands can fall strictly between integer FFT
    // bins (e.g. band 1 at 48 kHz, band 2 at 44.1 kHz). Interpolate those
    // bands from the nearest non-DC bins so no bar stays permanently dead.
    const float max_bin = static_cast<float>(kSamples / 2 - 1);
    for (std::size_t b = 0; b < kBands; ++b) {
      if (populated[b]) continue;
      const float center_hz = low * std::exp(range * (b + 0.5f) / kBands);
      const float bin = std::max(
          1.0f, std::min(max_bin, center_hz * kSamples / sample_rate));
      const std::size_t i0 = static_cast<std::size_t>(bin);
      const std::size_t i1 = std::min<std::size_t>(i0 + 1, kSamples / 2 - 1);
      const float frac = bin - static_cast<float>(i0);
      const float m0 = 2.0f * std::abs(data[i0]) / window_sum;
      const float m1 = 2.0f * std::abs(data[i1]) / window_sum;
      levels[b] = m0 + (m1 - m0) * frac;
    }
    // Map -60..0 dBFS to 0..1. Silence produces exactly zero.
    for (float& level : levels) {
      const float db = 20 * std::log10(std::max(level, 0.001f));
      level = std::max(0.0f, std::min(1.0f, (db + 60) / 60));
    }
    return levels;
  }
};

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif
