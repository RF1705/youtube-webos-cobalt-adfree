#ifndef STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_VISUALIZER_GEOMETRY_H_
#define STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_VISUALIZER_GEOMETRY_H_

#include "background_audio_spectrum.h"

#include <algorithm>
#include <cmath>

namespace starboard {
namespace shared {
namespace webos {

// Pure, allocation-free geometry for the extra modes. The callback draws
// clipped opaque rectangles; no shaders, texture uploads or extra GL state.
// These are spectrum-driven artistic shapes, not time-domain PCM waveforms.
class BackgroundAudioVisualizerGeometry {
 public:
  using Levels = BackgroundAudioSpectrum::Levels;
  enum : unsigned { kModeCount = 5, kWave = 3, kRadial = 4,
                    kMaxRects = 240 };

  struct Rect {
    int x, y, w, h;
    float r, g, b;
  };

  static float Level(float value) {
    return std::isfinite(value) ?
        std::max(0.0f, std::min(1.0f, value)) : 0.0f;
  }

  static unsigned Cycle(unsigned mode, int direction) {
    mode %= kModeCount;
    if (!direction) return mode;
    return (mode + (direction > 0 ? 1 : kModeCount - 1)) % kModeCount;
  }

  template <typename Emit>
  static void Draw(unsigned mode, const Levels& levels, int width, int height,
                   int shift_x, int shift_y, double seconds, Emit emit) {
    if (width <= 0 || height <= 0 || width > 32768 || height > 32768 ||
        (mode != kWave && mode != kRadial)) return;
    if (!std::isfinite(seconds)) seconds = 0;
    seconds = std::fmod(seconds, 600.0);
    shift_x = std::max(-width / 20, std::min(width / 20, shift_x));
    shift_y = std::max(-height / 20, std::min(height / 20, shift_y));
    const float pi = 3.14159265358979323846f;
    const float tau = 2 * pi;
    const float scale = static_cast<float>(std::min(width, height));
    const float cx = width * 0.5f + shift_x;
    const float cy = height * 0.5f + shift_y;
    auto box = [&](float x, float y, float w, float h,
                   float r, float g, float b) {
      // Clip explicitly rather than depending on driver scissor behavior.
      const int x0 = std::max(0, static_cast<int>(std::floor(x)));
      const int y0 = std::max(0, static_cast<int>(std::floor(y)));
      const int x1 = std::min(width, static_cast<int>(std::ceil(x + std::max(1.0f, w))));
      const int y1 = std::min(height, static_cast<int>(std::ceil(y + std::max(1.0f, h))));
      if (x1 > x0 && y1 > y0)
        emit(Rect{x0, y0, x1 - x0, y1 - y0, r, g, b});
    };

    if (mode == kWave) {
      // Three layers, 72 connected short columns each (216 rectangles).
      // Smoothly interpolate adjacent FFT bins and taper towards the edges.
      const int segments = 72;
      const float span = width * 0.76f;
      const float step = span / segments;
      const float left = cx - span * 0.5f;
      const float thickness = std::max(1.0f, scale * 0.003f);
      const float colors[3][3] = {
          {0.24f, 0.09f, 0.42f},
          {0.07f, 0.29f, 0.43f},
          {0.05f, 0.43f, 0.32f}};
      for (int layer = 0; layer < 3; ++layer) {
        float previous_y = cy + (layer - 1) * scale * 0.012f;
        for (int i = 1; i <= segments; ++i) {
          const float t = static_cast<float>(i) / segments;
          const float band = t * (levels.size() - 1);
          const unsigned a = static_cast<unsigned>(band);
          const unsigned b = std::min<unsigned>(a + 1, levels.size() - 1);
          const float mix = band - a;
          const float eased = mix * mix * (3 - 2 * mix);
          const float level = Level(levels[a]) * (1 - eased) + Level(levels[b]) * eased;
          const float envelope = std::sin(pi * t);
          const float shape = std::sin(tau * (2.5f * t) + layer * 0.52f +
                                       static_cast<float>(seconds * tau / 15.0));
          const float y = cy + (layer - 1) * scale * 0.012f +
              envelope * shape * level * scale * (0.25f - layer * 0.036f);
          const float light = 0.16f + 0.84f * level;
          box(left + (i - 1) * step, std::min(previous_y, y) - thickness * 0.5f,
              step + 1, std::abs(y - previous_y) + thickness,
              colors[layer][0] * light, colors[layer][1] * light,
              colors[layer][2] * light);
          previous_y = y;
        }
      }
      return;
    }

    // Radial dotted spectrum: 24 frequency rays, up to 8 marks each,
    // plus a 48-dot bass-responsive ring. Total <= 240 rectangles/frame.
    float bass = 0;
    for (unsigned i = 0; i < 6; ++i) bass += Level(levels[i]) / 6;
    const float rotation = static_cast<float>(seconds * tau / 60.0);
    const float inner = scale * (0.15f + 0.045f * bass);
    const float mark = std::max(1.0f, scale * 0.008f);
    const float ring_mark = std::max(1.0f, scale * 0.004f);
    const float ring_light = 0.12f + 0.48f * bass;
    for (int i = 0; i < 48; ++i) {
      const float a = rotation + tau * i / 48;
      const float radius = inner - scale * 0.024f;
      box(cx + radius * std::cos(a) - ring_mark / 2,
          cy + radius * std::sin(a) - ring_mark / 2,
          ring_mark, ring_mark, 0.16f * ring_light,
          0.28f * ring_light, 0.42f * ring_light);
    }
    for (unsigned i = 0; i < levels.size(); ++i) {
      const float level = Level(levels[i]);
      const float a = rotation + tau * i / levels.size();
      const float hue = 0.5f + 0.5f * std::cos(tau * i / levels.size());
      const float light = 0.16f + 0.84f * level;
      const int count = 1 + static_cast<int>(level * 7);
      const float radius_step = scale * 0.025f;
      for (int j = 0; j < count; ++j) {
        const float radius = inner + j * radius_step;
        const float fade = 1.0f - 0.30f * j / 7;
        box(cx + radius * std::cos(a) - mark / 2,
            cy + radius * std::sin(a) - mark / 2, mark, mark,
            (0.06f + 0.28f * hue) * light * fade,
            (0.40f - 0.24f * hue) * light * fade,
            0.43f * light * fade);
      }
    }
  }
};

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif
