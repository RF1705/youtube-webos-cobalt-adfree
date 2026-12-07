#include "starboard/webos/arm/background_audio_visualizer.h"

#include <GLES2/gl2.h>
#include "third_party/opus/include/opus.h"

#include <algorithm>
#include <array>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cmath>
#include <utility>
#include <deque>
#include <mutex>
#include <thread>
#include <vector>

#include "starboard/common/log.h"
#include "starboard/shared/libfdkaac/libfdkaac_library_loader.h"
#include "starboard/webos/arm/background_audio_spectrum.h"

namespace starboard {
namespace shared {
namespace webos {
namespace {

using Clock = std::chrono::steady_clock;
using Spectrum = BackgroundAudioSpectrum;
constexpr size_t kMaxPackets = 512;
constexpr size_t kMaxBytes = 2 * 1024 * 1024;
constexpr size_t kMaxPacket = 32 * 1024;
constexpr int64_t kLeadUs = 80000;
constexpr int64_t kMaxLateUs = 250000;
std::atomic<bool> active{false};
std::atomic<bool> source{false};
std::atomic<bool> redraw{false};
std::atomic<uint32_t> revision{1};

struct Packet {
  bool opus;
  unsigned channels;
  std::array<uint8_t, 2> asc{};
  std::vector<uint8_t> bytes;
  int64_t pts;
};

class Decoder {
 public:
  ~Decoder() { Reset(); }
  void Reset() {
    if (opus_) opus_decoder_destroy(opus_);
    if (aac_) libfdkaac::aacDecoder_Close(aac_);
    opus_ = nullptr;
    aac_ = nullptr;
    used_ = 0;
    sample_rate_ = 0;
    previous_pts_ = -1;
  }

  bool Decode(Packet& packet, Spectrum::Levels* levels) {
    // Drop discontinuities rather than combining unrelated PCM windows.
    if (previous_pts_ >= 0 &&
        (packet.pts <= previous_pts_ || packet.pts - previous_pts_ > 150000))
      Reset();
    if ((opus_ || aac_) &&
        (packet.channels != channels_ || packet.opus != (opus_ != nullptr) ||
         (!packet.opus && packet.asc != asc_))) Reset();
    if (!opus_ && !aac_ && !Open(packet)) return false;
    previous_pts_ = packet.pts;
    if (packet.opus) {
      // The shared Starfish Opus backend admits mapping family 0 only.
      const int frames = opus_decode_float(opus_, packet.bytes.data(),
          static_cast<opus_int32>(packet.bytes.size()), opus_pcm_.data(), 5760, 0);
      if (frames <= 0) { Reset(); return false; }
      return Append(opus_pcm_.data(), frames, channels_, 48000, 1.0f, levels);
    }
    UCHAR* data = packet.bytes.data();
    const UINT size = static_cast<UINT>(packet.bytes.size());
    UINT valid = size;
    if (libfdkaac::aacDecoder_Fill(aac_, &data, &size, &valid) != AAC_DEC_OK ||
        valid != 0) { Reset(); return false; }
    const auto result = libfdkaac::aacDecoder_DecodeFrame(
        aac_, aac_pcm_.data(), static_cast<INT>(aac_pcm_.size()), 0);
    if (result != AAC_DEC_OK) {
      if (result != AAC_DEC_NOT_ENOUGH_BITS) Reset();
      return false;
    }
    const auto* info = libfdkaac::aacDecoder_GetStreamInfo(aac_);
    if (!info || info->numChannels < 1 || info->numChannels > 8 ||
        info->frameSize <= 0 ||
        static_cast<size_t>(info->frameSize) * info->numChannels > aac_pcm_.size()) {
      Reset();
      return false;
    }
    return Append(aac_pcm_.data(), info->frameSize, info->numChannels,
                  info->sampleRate, 1.0f / 32768.0f, levels);
  }

 private:
  bool Open(const Packet& packet) {
    channels_ = packet.channels;
    asc_ = packet.asc;
    if (packet.opus) {
      if (channels_ < 1 || channels_ > 2) return false;
      int error = OPUS_OK;
      opus_ = opus_decoder_create(48000, channels_, &error);
      if (error != OPUS_OK || !opus_) { Reset(); return false; }
      return true;
    }
    if (!libfdkaac::LibfdkaacHandle::GetHandle()->IsLoaded()) return false;
    aac_ = libfdkaac::aacDecoder_Open(TT_MP4_RAW, 1);
    if (!aac_) return false;
    UCHAR* config = asc_.data();
    const UINT size = static_cast<UINT>(asc_.size());
    if (libfdkaac::aacDecoder_ConfigRaw(aac_, &config, &size) != AAC_DEC_OK) {
      Reset();
      return false;
    }
    return true;
  }

  template <typename T>
  bool Append(const T* pcm, int frames, unsigned channels, int rate,
              float scale, Spectrum::Levels* levels) {
    if (rate < 8000 || rate > 192000 || !channels) return false;
    if (rate != sample_rate_) { used_ = 0; sample_rate_ = rate; }
    bool ready = false;
    for (int i = 0; i < frames; ++i) {
      float sum = 0;
      for (unsigned c = 0; c < channels; ++c)
        sum += static_cast<float>(pcm[i * channels + c]) * scale;
      mono_[used_++] = sum / channels;
      if (used_ == mono_.size()) {
        *levels = Spectrum::Analyze(mono_.data(), mono_.size(), rate);
        used_ = 0;
        ready = true;
      }
    }
    return ready;
  }

  OpusDecoder* opus_ = nullptr;
  HANDLE_AACDECODER aac_ = nullptr;
  unsigned channels_ = 0;
  std::array<uint8_t, 2> asc_{};
  int sample_rate_ = 0;
  int64_t previous_pts_ = -1;
  size_t used_ = 0;
  std::array<float, 5760 * 2> opus_pcm_{};
  std::array<INT_PCM, 4096 * 8> aac_pcm_{};
  std::array<float, Spectrum::kSamples> mono_{};
};

// Worker never holds mutex_ while decoding. Playback uses try_lock and drops
// analysis packets under pressure instead of waiting behind the visualizer.
class Analysis {
 public:
  Analysis() : thread_([this] { Run(); }) {}
  ~Analysis() {
    {
      std::lock_guard<std::mutex> lock(mutex_);
      quit_ = true;
    }
    cv_.notify_one();
    thread_.join();
  }

  void Reset() {
    std::lock_guard<std::mutex> lock(mutex_);
    ++epoch_;
    queue_.clear();
    bytes_ = 0;
    playing_ = false;
    levels_.fill(0);
    updated_ = {};
    cv_.notify_one();
  }

  void UpdateClock(int64_t pts, bool playing) {
    std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock);
    if (!lock) return;
    clock_ = pts;
    playing_ = playing;
    if (!playing) { levels_.fill(0); updated_ = {}; }
    cv_.notify_one();
  }

  void Push(Packet&& packet) {
    std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock);
    if (!lock || !active.load()) return;
    if (!queue_.empty() && packet.pts <= queue_.back().pts) return;
    if (queue_.size() >= kMaxPackets || bytes_ + packet.bytes.size() > kMaxBytes)
      return;
    bytes_ += packet.bytes.size();
    queue_.push_back(std::move(packet));
    cv_.notify_one();
  }

  Spectrum::Levels Snapshot() {
    std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock);
    if (!lock || !playing_ || Clock::now() - updated_ >
                                 std::chrono::milliseconds(350)) return {};
    return levels_;
  }

 private:
  void Run() {
    Decoder decoder;
    uint64_t decoder_epoch = 0;
    std::unique_lock<std::mutex> lock(mutex_);
    while (!quit_) {
      cv_.wait(lock, [&] {
        return quit_ || decoder_epoch != epoch_ ||
               (active.load() && playing_ && !queue_.empty() &&
                queue_.front().pts <= clock_ + kLeadUs);
      });
      if (quit_) break;
      if (decoder_epoch != epoch_) {
        decoder_epoch = epoch_;
        lock.unlock();
        decoder.Reset();
        lock.lock();
        continue;
      }
      while (!queue_.empty() && queue_.front().pts < clock_ - kMaxLateUs) {
        bytes_ -= queue_.front().bytes.size();
        queue_.pop_front();
      }
      if (queue_.empty() || queue_.front().pts > clock_ + kLeadUs) continue;
      Packet packet = std::move(queue_.front());
      queue_.pop_front();
      bytes_ -= packet.bytes.size();
      lock.unlock();
      Spectrum::Levels levels{};
      const bool ready = decoder.Decode(packet, &levels);
      lock.lock();
      if (ready && decoder_epoch == epoch_ && active.load() && playing_) {
        levels_ = levels;
        updated_ = Clock::now();
      }
    }
  }

  std::mutex mutex_;
  std::condition_variable cv_;
  std::deque<Packet> queue_;
  size_t bytes_ = 0;
  uint64_t epoch_ = 1;
  int64_t clock_ = 0;
  bool playing_ = false;
  bool quit_ = false;
  Spectrum::Levels levels_{};
  Clock::time_point updated_{};
  // Keep this last: all state is constructed before the worker starts.
  std::thread thread_;
};

Analysis& GetAnalysis() {
  // Process-lifetime object; the thread sleeps while the mode is inactive.
  static Analysis analysis;
  return analysis;
}

}  // namespace

void BackgroundAudioSource(bool available) {
  source.store(available);
  if (!available) StopBackgroundAudioVisualizer();
}

bool BackgroundAudioActive() { return active.load(); }

bool ToggleBackgroundAudioVisualizer() {
  if (active.load()) {
    StopBackgroundAudioVisualizer();
    return false;
  }
  if (!source.load()) {
    SB_LOG(INFO) << "[background-audio] visualizer unavailable: no shared A/V session";
    return false;
  }
  GetAnalysis().Reset();
  revision.fetch_add(1);
  active.store(true);
  if (!source.load()) {
    StopBackgroundAudioVisualizer();
    return false;
  }
  redraw.store(true);
  SB_LOG(INFO) << "[background-audio] visualizer enabled";
  return true;
}

void StopBackgroundAudioVisualizer() {
  if (!active.exchange(false)) return;
  GetAnalysis().Reset();
  redraw.store(true);
  SB_LOG(INFO) << "[background-audio] visualizer disabled";
}

void BackgroundAudioReset() {
  if (active.load()) {
    GetAnalysis().Reset();
    revision.fetch_add(1);
  }
}

uint32_t BackgroundAudioRevision() {
  return active.load() ? revision.load() : 0;
}

void BackgroundAudioClock(int64_t pts_us, bool playing) {
  if (active.load()) GetAnalysis().UpdateClock(pts_us, playing);
}

void BackgroundAudioPacket(bool opus, unsigned channels,
                           const uint8_t* config, size_t config_size,
                           const uint8_t* data, size_t size, int64_t pts_us) {
  if (!active.load() || !data || !size || size > kMaxPacket ||
      channels < 1 || channels > 8 ||
      (!opus && (!config || config_size < 2))) return;
  Packet packet{};
  packet.opus = opus;
  packet.channels = channels;
  packet.pts = pts_us;
  if (!opus) std::copy(config, config + 2, packet.asc.begin());
  packet.bytes.assign(data, data + size);
  GetAnalysis().Push(std::move(packet));
}

bool NeedsFrame() {
  // Force a display refresh at most every 40 ms, plus a final normal UI frame
  // on exit. Only the single display rasterizer calls this.
  static Clock::time_point last{};
  const auto now = Clock::now();
  if (redraw.exchange(false) ||
      (active.load() && now - last >= std::chrono::milliseconds(40))) {
    last = now;
    return true;
  }
  return false;
}

bool Draw(int width, int height) {
  if (!active.load() || width <= 0 || height <= 0) return false;
  const auto levels = GetAnalysis().Snapshot();
  // Draw on the default display framebuffer immediately before EGL swap.
  // Opaque alpha covers the transparent native punch-out region on TVs
  // where Starfish is composited below the app. No native video is resized.
  GLint framebuffer = 0, scissor[4];
  GLfloat clear[4];
  GLboolean mask[4];
  const GLboolean scissor_enabled = glIsEnabled(GL_SCISSOR_TEST);
  glGetIntegerv(GL_FRAMEBUFFER_BINDING, &framebuffer);
  glGetIntegerv(GL_SCISSOR_BOX, scissor);
  glGetFloatv(GL_COLOR_CLEAR_VALUE, clear);
  glGetBooleanv(GL_COLOR_WRITEMASK, mask);
  glBindFramebuffer(GL_FRAMEBUFFER, 0);
  glColorMask(GL_TRUE, GL_TRUE, GL_TRUE, GL_TRUE);
  glDisable(GL_SCISSOR_TEST);
  glClearColor(0, 0, 0, 1);
  glClear(GL_COLOR_BUFFER_BIT);
  glEnable(GL_SCISSOR_TEST);

  // Slow pixel shift; no static text or bright fixed UI on OLED.
  const double seconds = std::chrono::duration<double>(
      Clock::now().time_since_epoch()).count();
  const int shift_x = static_cast<int>(width * 0.035 * std::sin(seconds / 37));
  const int shift_y = static_cast<int>(height * 0.035 * std::cos(seconds / 53));
  const int slot = std::max(1, width * 3 / 4 / static_cast<int>(levels.size()));
  const int left = width / 2 - slot * static_cast<int>(levels.size()) / 2 + shift_x;
  const int bottom = height * 3 / 10 + shift_y;
  for (size_t i = 0; i < levels.size(); ++i) {
    const int bar = static_cast<int>(levels[i] * height * 0.40f);
    if (bar <= 0) continue;
    const float t = static_cast<float>(i) / levels.size();
    glScissor(left + static_cast<int>(i) * slot, bottom,
              std::max(1, slot * 3 / 5), bar);
    glClearColor(0.06f + t * 0.08f, 0.28f, 0.35f + t * 0.08f, 1);
    glClear(GL_COLOR_BUFFER_BIT);
  }

  glClearColor(clear[0], clear[1], clear[2], clear[3]);
  glScissor(scissor[0], scissor[1], scissor[2], scissor[3]);
  if (!scissor_enabled) glDisable(GL_SCISSOR_TEST);
  glColorMask(mask[0], mask[1], mask[2], mask[3]);
  glBindFramebuffer(GL_FRAMEBUFFER, static_cast<GLuint>(framebuffer));
  return true;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard

extern "C" bool SbWebOSBackgroundAudioNeedsFrame() {
  return starboard::shared::webos::NeedsFrame();
}
extern "C" bool SbWebOSDrawBackgroundAudio(int width, int height) {
  return starboard::shared::webos::Draw(width, height);
}
