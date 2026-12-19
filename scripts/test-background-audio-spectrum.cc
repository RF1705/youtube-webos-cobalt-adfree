#include "background_audio_spectrum.h"
#include "background_audio_visualizer_geometry.h"
#include "background_audio_visualizer_mesh.h"

#include <algorithm>
#include <array>
#include <cassert>
#include <cmath>
#include <limits>
#include <vector>

using starboard::shared::webos::BackgroundAudioSpectrum;
using Spectrum = BackgroundAudioSpectrum;
using Geometry = starboard::shared::webos::BackgroundAudioVisualizerGeometry;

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
  auto tone_at = [&](float hz, float amplitude, int sample_rate) {
    for (std::size_t i = 0; i < pcm.size(); ++i)
      pcm[i] = amplitude * std::sin(6.28318530718f * hz * i / sample_rate);
    return Spectrum::Analyze(pcm.data(), pcm.size(), sample_rate);
  };
  // Broadband signal (deterministic multi-tone sum across the log spectrum)
  // must excite every band with no dead bars at 48 kHz, 44.1 kHz, and 96 kHz.
  for (int rate : {48000, 44100, 96000}) {
    pcm.fill(0.0f);
    assert(Spectrum::Analyze(pcm.data(), pcm.size(), rate) == silence);
    const float high = std::min(16000.0f, rate * 0.5f);
    const float range = std::log(high / 40.0f);
    for (std::size_t b = 0; b < Spectrum::kBands; ++b) {
      const float hz = 40.0f * std::exp(range * (b + 0.5f) / Spectrum::kBands);
      for (std::size_t i = 0; i < pcm.size(); ++i) {
        pcm[i] += 0.03f * std::sin(6.28318530718f * hz * i / rate +
                                   static_cast<float>(b));
      }
    }
    const auto broadband = Spectrum::Analyze(pcm.data(), pcm.size(), rate);
    for (std::size_t b = 0; b < Spectrum::kBands; ++b) {
      assert(broadband[b] > 0.1f);
    }
  }
  const auto sub_48k = tone_at(58.0f, 0.7f, 48000);
  assert(sub_48k[1] > 0.5f);
  const auto sub_44k = tone_at(74.0f, 0.7f, 44100);
  assert(sub_44k[2] > 0.5f);

  auto bass = tone(187.5f, 0.7f);
  auto treble = tone(6000.0f, 0.7f);
  auto peak = [](const Spectrum::Levels& levels) {
    return std::max_element(levels.begin(), levels.end()) - levels.begin();
  };
  assert(peak(bass) >= 5 && peak(bass) <= 7);
  assert(peak(treble) >= 19 && peak(treble) <= 21);
  auto quiet = tone(6000.0f, 0.01f);
  assert(quiet[peak(treble)] < treble[peak(treble)]);
  assert(Geometry::kModeCount == 5);
  for (unsigned i = 0; i < Geometry::kModeCount; ++i) {
    assert(Geometry::Cycle(i, 1) == (i + 1) % 5);
    assert(Geometry::Cycle(i, -1) == (i + 4) % 5);
    assert(Geometry::Cycle(i, 0) == i);
  }
  auto geometry = [](unsigned mode, const Spectrum::Levels& input,
                     int width, int height, int sx, int sy, double seconds) {
    std::vector<Geometry::Rect> output;
    Geometry::Draw(mode, input, width, height, sx, sy, seconds,
        [&](const Geometry::Rect& rect) {
      assert(rect.x >= 0 && rect.y >= 0 && rect.w > 0 && rect.h > 0);
      assert(rect.x + rect.w <= width && rect.y + rect.h <= height);
      for (float channel : {rect.r, rect.g, rect.b})
        assert(std::isfinite(channel) && channel >= 0 && channel <= 0.5f);
      output.push_back(rect);
    });
    assert(output.size() <= Geometry::kMaxRects);
    return output;
  };
  Spectrum::Levels loud{};
  loud.fill(1);
  Spectrum::Levels invalid{};
  invalid.fill(std::numeric_limits<float>::quiet_NaN());
  for (unsigned mode : {Geometry::kWave, Geometry::kRadial}) {
    for (const auto& size : {std::array<int, 2>{1280, 720},
                            std::array<int, 2>{1920, 1080},
                            std::array<int, 2>{3840, 2160},
                            std::array<int, 2>{320, 240}}) {
      auto idle = geometry(mode, silence, size[0], size[1], 0, 0, 0);
      auto full = geometry(mode, loud, size[0], size[1], size[0]/20, -size[1]/20, 7);
      assert(!idle.empty() && !full.empty());
      assert(geometry(mode, invalid, size[0], size[1], 0, 0, 0).size() == idle.size());
      assert(!geometry(mode, bass, size[0], size[1], 0, 0, 1).empty());
      assert(!geometry(mode, treble, size[0], size[1], 0, 0, 1).empty());
      if (mode == Geometry::kRadial) {
        assert(full.size() > idle.size());
      } else {
        const auto tallest = [](const std::vector<Geometry::Rect>& rects) {
          int height = 0;
          for (auto& rect : rects) height = std::max(height, rect.h);
          return height;
        };
        assert(tallest(full) > tallest(idle));
      }
    }
    assert(geometry(mode, loud, 0, 1080, 0, 0, 0).empty());
    assert(!geometry(mode, loud, 1, 1, 0, 0, 0).empty() || mode == Geometry::kRadial);
  }
  using Mesh = starboard::shared::webos::BackgroundAudioVisualizerMesh;
  std::vector<Mesh::Vertex> mesh;
  for (unsigned mode = 0; mode < Geometry::kModeCount; ++mode) {
    for (const auto& size : {std::array<int, 2>{1280, 720},
                            std::array<int, 2>{1920, 1080},
                            std::array<int, 2>{3840, 2160},
                            std::array<int, 2>{320, 240}}) {
      Mesh::Build(mode, silence, size[0], size[1], 0, 0, 0, &mesh);
      assert(mesh.empty());
      Mesh::Build(mode, invalid, size[0], size[1], 0, 0, 0, &mesh);
      assert(mesh.empty());
      const int shift_35_x = static_cast<int>(size[0] * 0.035);
      const int shift_35_y = static_cast<int>(size[1] * 0.035);
      const std::array<std::array<int, 2>, 4> shifts = {{
          {{shift_35_x, shift_35_y}},
          {{-shift_35_x, -shift_35_y}},
          {{size[0] / 20, -size[1] / 20}},
          {{-size[0] / 20, size[1] / 20}},
      }};
      for (const auto& input : {loud, bass, treble}) {
        for (const auto& shift : shifts) {
          Mesh::Build(mode, input, size[0], size[1], shift[0], shift[1],
                      std::numeric_limits<double>::quiet_NaN(), &mesh);
          assert(!mesh.empty() && mesh.size() <= Mesh::kMaxVertices);
          for (const auto& v : mesh) {
            assert(std::isfinite(v.x) && std::isfinite(v.y));
            assert(std::abs(v.x) <= 1.0f && std::abs(v.y) <= 1.0f);
            assert(v.a >= 0 && v.a <= 1);
            assert(v.r >= 0 && v.r <= 0.5f && v.g >= 0 && v.g <= 0.5f &&
                   v.b >= 0 && v.b <= 0.5f);
            assert(mode == Geometry::kWave ? v.radius < 0 : v.radius >= 0);
          }
        }
      }
    }
    if (mode != Geometry::kRadial) {
      Mesh::Build(mode, loud, 1920, 1080, 0, 0, 0, &mesh);
      assert(!mesh.empty());
      float min_x = mesh.front().x;
      float max_x = mesh.front().x;
      for (const auto& v : mesh) {
        min_x = std::min(min_x, v.x);
        max_x = std::max(max_x, v.x);
      }
      assert(max_x - min_x > 1.60f);
    }
    Mesh::Build(mode, loud, 0, 1080, 0, 0, 0, &mesh);
    assert(mesh.empty());
  }
  pcm.fill(std::numeric_limits<float>::quiet_NaN());
  assert(Spectrum::Analyze(pcm.data(), pcm.size(), 48000) == silence);
}
