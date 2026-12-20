#ifndef STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_VISUALIZER_MESH_H_
#define STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_VISUALIZER_MESH_H_

#include "background_audio_visualizer_geometry.h"

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <vector>

namespace starboard {
namespace shared {
namespace webos {

// CPU-only, bounded geometry. Coordinates remain in floating point until
// rasterization. Wave strips share vertices along their cross-section;
// the other modes use distance-field quads with a small local halo.
class BackgroundAudioVisualizerMesh {
 public:
  using Geometry = BackgroundAudioVisualizerGeometry;
  using Levels = Geometry::Levels;
  enum : unsigned { kMaxVertices = 4500, kWaveSegments = 144 };
  struct Vertex {
    float x, y;                 // clip-space position
    float u, v;                 // shape-local pixel coordinate
    float hx, hy, radius, glow; // negative radius: interpolated wave alpha
    float r, g, b, a;
  };

  static bool Silent(const Levels& levels) {
    for (float v : levels) {
      if (Geometry::Level(v) > 0.005f) return false;
    }
    return true;
  }

  static void Build(unsigned mode, const Levels& levels, int width, int height,
                    int shift_x, int shift_y, double seconds,
                    std::vector<Vertex>* out) {
    out->clear();
    if (mode >= Geometry::kModeCount || width <= 0 || height <= 0 ||
        width > 32768 || height > 32768 || Silent(levels)) return;
    if (out->capacity() < kMaxVertices) out->reserve(kMaxVertices);
    if (!std::isfinite(seconds)) seconds = 0;
    seconds = std::fmod(seconds, 600.0);
    shift_x = std::max(-width / 20, std::min(width / 20, shift_x));
    shift_y = std::max(-height / 20, std::min(height / 20, shift_y));
    BackgroundAudioVisualizerMesh mesh(width, height, out);
    const float scale = static_cast<float>(std::min(width, height));
    const float glow = std::max(2.0f, scale * 0.003f);
    float peak = 0;
    for (float v : levels) peak = std::max(peak, Geometry::Level(v));
    const float fade = std::min(1.0f, peak * 4.0f);
    if (mode == Geometry::kWave) {
      mesh.Wave(levels, shift_x, shift_y, seconds, scale, glow, fade);
    } else if (mode == Geometry::kRadial) {
      Geometry::Draw(mode, levels, width, height, shift_x, shift_y, seconds,
                     [&](const Geometry::Rect& rect) {
        const float radius = std::min(rect.w, rect.h) * 0.5f;
        mesh.Shape(rect.x + rect.w * 0.5f, rect.y + rect.h * 0.5f,
                   radius, radius, radius, glow, rect.r * fade,
                   rect.g * fade, rect.b * fade);
      });
    } else {
      const float slot = width * 0.88f / levels.size();
      const float row = height * 0.86f / levels.size();
      for (std::size_t i = 0; i < levels.size(); ++i) {
        const float level = Geometry::Level(levels[i]);
        if (level <= 0.005f) continue;
        const float t = static_cast<float>(i) / levels.size();
        const float light = (0.20f + 0.80f * level) * fade;
        const float x = width * 0.06f + shift_x + (i + 0.5f) * slot;
        const float y = height * 0.07f + shift_y + (i + 0.5f) * row;
        if (mode == 0) {
          const float bar = level * height * 0.70f;
          mesh.Shape(x, height * 0.14f + shift_y + bar * 0.5f,
                     slot * 0.30f, bar * 0.5f, slot * 0.16f, glow,
                     (0.06f + t * 0.08f) * light, 0.28f * light,
                     (0.35f + t * 0.08f) * light);
        } else if (mode == 1) {
          const float bar = level * height * 0.74f;
          mesh.Shape(x, height * 0.5f + shift_y,
                     slot * 0.30f, bar * 0.5f, slot * 0.16f, glow,
                     0.28f * light, (0.10f + t * 0.18f) * light, 0.36f * light);
        } else {
          mesh.Shape(width * 0.5f + shift_x, y,
                     level * width * 0.42f, row * 0.30f, row * 0.16f, glow,
                     (0.35f - t * 0.12f) * light, 0.22f * light, 0.07f * light);
        }
      }
    }
  }

 private:
  BackgroundAudioVisualizerMesh(int width, int height, std::vector<Vertex>* out)
      : width_(width), height_(height), out_(*out) {}

  Vertex Point(float x, float y, float u, float v, float hx, float hy,
               float radius, float glow, float r, float g, float b, float a) const {
    return {2 * x / width_ - 1, 2 * y / height_ - 1, u, v, hx, hy,
            radius, glow, r, g, b, a};
  }

  void Shape(float cx, float cy, float hx, float hy, float radius, float glow,
             float r, float g, float b) {
    if (hx <= 0 || hy <= 0) return;
    radius = std::min(radius, std::min(hx, hy));
    const float x = hx + glow + 1, y = hy + glow + 1;
    const auto point = [&](float u, float v) {
      return Point(cx + u, cy + v, u, v, hx, hy, radius, glow, r, g, b, 1);
    };
    const Vertex a = point(-x, -y), b0 = point(x, -y);
    const Vertex c = point(-x, y), d = point(x, y);
    out_.insert(out_.end(), {a, b0, c, c, b0, d});
  }

  void Wave(const Levels& levels, int sx, int sy, double seconds,
            float scale, float glow, float fade) {
    constexpr float pi = 3.14159265358979323846f;
    const float span = width_ * 0.88f;
    const float left = width_ * 0.5f + sx - span * 0.5f;
    const float half = std::max(1.3f, scale * 0.0015f);
    const float colors[3][3] = {
        {0.24f, 0.09f, 0.42f},
        {0.07f, 0.29f, 0.43f},
        {0.05f, 0.43f, 0.32f}};
    const float offsets[] = {-half - glow - 1, -half - 1, -half + 1,
                              half - 1, half + 1, half + glow + 1};
    const float alpha[] = {0, 0.10f, 1, 1, 0.10f, 0};
    std::array<float, kWaveSegments + 1> ys{}, lights{};
    for (int layer = 0; layer < 3; ++layer) {
      for (unsigned i = 0; i <= kWaveSegments; ++i) {
        const float t = static_cast<float>(i) / kWaveSegments;
        const float band = t * (levels.size() - 1);
        const unsigned a = static_cast<unsigned>(band);
        const unsigned b = std::min<unsigned>(a + 1, levels.size() - 1);
        const float mix = band - a;
        const float eased = mix * mix * (3 - 2 * mix);
        const float level = Geometry::Level(levels[a]) * (1 - eased) +
                            Geometry::Level(levels[b]) * eased;
        ys[i] = height_ * 0.5f + sy + (layer - 1) * scale * 0.012f +
                std::sin(pi * t) *
                std::sin(2 * pi * (2.5f * t) + layer * 0.52f +
                         static_cast<float>(seconds * 2 * pi / 15.0)) *
                level * scale * (0.34f - layer * 0.045f);
        lights[i] = (0.16f + 0.84f * level) * fade;
      }
      const float dx = span / kWaveSegments;
      const auto vertex = [&](unsigned i, unsigned edge) {
        const unsigned a = i ? i - 1 : i;
        const unsigned b = std::min<unsigned>(i + 1, kWaveSegments);
        const float tx = dx * (b - a), ty = ys[b] - ys[a];
        const float length = std::sqrt(tx * tx + ty * ty);
        return Point(left + dx * i - ty / length * offsets[edge],
                     ys[i] + tx / length * offsets[edge], 0, 0, 0, 0, -1, 0,
                     colors[layer][0] * lights[i], colors[layer][1] * lights[i],
                     colors[layer][2] * lights[i], alpha[edge]);
      };
      // Degenerate triangles join strips without new draw calls.
      for (unsigned edge = 0; edge < 5; ++edge) {
        if (!out_.empty()) {
          const Vertex last = out_.back();
          out_.push_back(last);
          out_.push_back(vertex(0, edge));
        }
        for (unsigned i = 0; i <= kWaveSegments; ++i) {
          out_.push_back(vertex(i, edge));
          out_.push_back(vertex(i, edge + 1));
        }
      }
    }
  }

  float width_, height_;
  std::vector<Vertex>& out_;
};

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif
