#include "starboard/webos/arm/background_audio_visualizer.h"

#include <GLES2/gl2.h>
#include <dlfcn.h>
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
#include "starboard/webos/arm/background_audio_visualizer_geometry.h"
#include "starboard/webos/arm/background_audio_visualizer_gl.h"
#include "starboard/webos/arm/background_audio_visualizer_state.h"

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
// AAC has a projected native clock with 500 ms presentation slack.
constexpr int64_t kAacMaxLateUs = 1000000;
constexpr int64_t kAacLeadUs = 200000;
using Geometry = BackgroundAudioVisualizerGeometry;
constexpr unsigned kModeCount = Geometry::kModeCount;
std::atomic<unsigned> visualizer_mode{0};
std::once_flag mode_loaded;
std::atomic<bool> active{false};
std::atomic<bool> black_screen{false};
std::atomic<bool> source{false};
std::atomic<bool> redraw{false};
std::atomic<uint32_t> revision{1};

const std::string& VisualizerModePath() {
  static const std::string path =
      BackgroundAudioVisualizerPrefs::ResolveStoragePath();
  return path;
}

void EnsureModeLoaded() {
  std::call_once(mode_loaded, [] {
    const unsigned saved =
        BackgroundAudioVisualizerPrefs::LoadMode(VisualizerModePath(), kModeCount);
    visualizer_mode.store(saved);
  });
}

struct Packet {
  bool opus;
  unsigned channels;
  std::array<uint8_t, 2> asc{};
  std::vector<uint8_t> bytes;
  int64_t pts;
};

// Validate a complete single AAC-LC ADTS access unit, including its length
// and config. Do not classify arbitrary raw AAC by the syncword alone.
bool IsAdts(const std::vector<uint8_t>& bytes,
            const std::array<uint8_t, 2>& asc) {
  if (bytes.size() < 7 || bytes[0] != 0xff ||
      (bytes[1] & 0xf6) != 0xf0 || (bytes[6] & 3) != 0) return false;
  const unsigned length = ((bytes[3] & 3) << 11) |
                          (bytes[4] << 3) | (bytes[5] >> 5);
  const unsigned header = (bytes[1] & 1) ? 7 : 9;
  const unsigned object = (bytes[2] >> 6) + 1;
  const unsigned rate = (bytes[2] >> 2) & 15;
  const unsigned channels = ((bytes[2] & 1) << 2) | (bytes[3] >> 6);
  return length == bytes.size() && length > header &&
      object == static_cast<unsigned>(asc[0] >> 3) &&
      rate == static_cast<unsigned>(((asc[0] & 7) << 1) | (asc[1] >> 7)) &&
      channels == static_cast<unsigned>((asc[1] >> 3) & 15);
}

bool WrapAdts(const std::vector<uint8_t>& raw,
              const std::array<uint8_t, 2>& asc,
              std::vector<uint8_t>* framed) {
  const unsigned object = asc[0] >> 3;
  const unsigned rate = ((asc[0] & 7) << 1) | (asc[1] >> 7);
  const unsigned channels = (asc[1] >> 3) & 15;
  // ADTS's channel field is 3 bits and its frame length 13 bits.
  if (!framed || raw.empty() || raw.size() > 8191 - 7 ||
      object != 2 || rate >= 13 || !channels || channels > 7 ||
      (asc[1] & 7) != 0) return false;
  const unsigned length = static_cast<unsigned>(raw.size()) + 7;
  framed->resize(length);
  auto* p = framed->data();
  p[0] = 0xff;
  p[1] = 0xf1;  // MPEG-4, layer 0, no CRC.
  p[2] = static_cast<uint8_t>(((object - 1) << 6) | (rate << 2) | (channels >> 2));
  p[3] = static_cast<uint8_t>(((channels & 3) << 6) | (length >> 11));
  p[4] = static_cast<uint8_t>(length >> 3);
  p[5] = static_cast<uint8_t>(((length & 7) << 5) | 0x1f);
  p[6] = 0xfc;  // VBR fullness 0x7ff, one raw_data_block.
  std::copy(raw.begin(), raw.end(), framed->begin() + 7);
  return true;
}

class Decoder {
 public:
  ~Decoder() { Reset(); }
  void Reset() {
    CloseCodecs();
    aac_adts_ = false;
    aac_failures_ = 0;
    aac_retry_at_ = {};
    channels_ = 0;
    asc_ = {};
    have_config_ = false;
    previous_pts_ = -1;
  }

  uint64_t decoded() const { return decoded_; }
  uint64_t errors() const { return errors_; }
  bool Decode(Packet& packet, Spectrum::Levels* levels) {
    // Drop discontinuities rather than combining unrelated PCM windows.
    if (have_config_ &&
        (packet.channels != channels_ || packet.opus != is_opus_ ||
         (!packet.opus && packet.asc != asc_))) Reset();
    if (previous_pts_ >= 0 &&
        (packet.pts <= previous_pts_ || packet.pts - previous_pts_ > 150000)) {
      // Preserve a proven ADTS selection across ordinary gaps in the tap.
      CloseCodecs();
      aac_failures_ = 0;
    }
    if (!have_config_) {
      channels_ = packet.channels;
      asc_ = packet.asc;
      is_opus_ = packet.opus;
      have_config_ = true;
    }
    previous_pts_ = packet.pts;
    if (!packet.opus) return DecodeAac(packet, levels);
    if (!opus_ && !OpenOpus()) return false;
    // The shared Starfish Opus backend admits mapping family 0 only.
    const int frames = opus_decode_float(opus_, packet.bytes.data(),
        static_cast<opus_int32>(packet.bytes.size()), opus_pcm_.data(), 5760, 0);
    if (frames <= 0) { Error("opus_decode", frames); Reset(); return false; }
    ++decoded_;
    return Append(opus_pcm_.data(), frames, channels_, 48000, 1.0f, levels);
  }

 private:
  void CloseCodecs() {
    if (opus_) opus_decoder_destroy(opus_);
    opus_ = nullptr;
    CloseAac();
  }

  void CloseAac() {
    if (aac_) libfdkaac::aacDecoder_Close(aac_);
    aac_ = nullptr;
    aac_pcm_logged_ = false;
    used_ = 0;
    sample_rate_ = 0;
  }

  bool DecodeAac(Packet& packet, Spectrum::Levels* levels) {
    const bool native_adts = IsAdts(packet.bytes, packet.asc);
    if (native_adts && !aac_adts_) {
      CloseAac();
      aac_adts_ = true;
      aac_failures_ = 0;
      aac_retry_at_ = {};
      SB_LOG(INFO) << "[background-audio] AAC transport detected=adts";
    }
    if (Clock::now() < aac_retry_at_) return false;
    // Try the existing RAW decoder first for raw access units; switch once
    // after three consecutive hard errors. Retain the selected transport.
    for (unsigned attempt = 0; attempt < 2; ++attempt) {
      if (!aac_ && !OpenAac()) {
        if (AacFailure()) continue;
        return false;
      }
      auto* input = &packet.bytes;
      if (aac_adts_ && !native_adts) {
        if (!WrapAdts(packet.bytes, packet.asc, &adts_buffer_)) {
          Error("aac_adts_wrap", -1);
          return false;
        }
        input = &adts_buffer_;
      }
      UCHAR* data = input->data();
      const UINT size = static_cast<UINT>(input->size());
      UINT valid = size;
      const auto fill = libfdkaac::aacDecoder_Fill(aac_, &data, &size, &valid);
      if (fill != AAC_DEC_OK || valid != 0) {
        Error("aac_fill", fill != AAC_DEC_OK ? static_cast<int>(fill) : -1);
        // A partially submitted packet is not safe to append again.
        CloseAac();
        if (AacFailure()) continue;
        return false;
      }
      const auto result = libfdkaac::aacDecoder_DecodeFrame(
          aac_, aac_pcm_.data(), static_cast<INT>(aac_pcm_.size()), 0);
      if (result == AAC_DEC_NOT_ENOUGH_BITS) return false;
      if (result != AAC_DEC_OK) {
        Error("aac_decode", result);
        if (AacFailure()) continue;
        return false;
      }
      const auto* info = libfdkaac::aacDecoder_GetStreamInfo(aac_);
      if (!info || info->numChannels < 1 || info->numChannels > 8 ||
          info->sampleRate < 8000 || info->sampleRate > 192000 ||
          info->frameSize <= 0 ||
          static_cast<size_t>(info->frameSize) * info->numChannels > aac_pcm_.size()) {
        Error("aac_stream_info", -1);
        if (AacFailure()) continue;
        return false;
      }
      if (aac_failures_ || !aac_pcm_logged_) {
        SB_LOG(INFO) << "[background-audio] AAC PCM transport="
                     << (aac_adts_ ? "adts" : "raw") << " rate=" << info->sampleRate
                     << " channels=" << info->numChannels << " frames=" << info->frameSize;
        aac_pcm_logged_ = true;
      }
      aac_failures_ = 0;
      ++decoded_;
      return Append(aac_pcm_.data(), info->frameSize, info->numChannels,
                    info->sampleRate, 1.0f / 32768.0f, levels);
    }
    return false;
  }

  // Reset only after a bounded run of hard errors. The ADTS fallback is
  // sticky for this stream, and repeated ADTS failure backs off for 1 s.
  bool AacFailure() {
    used_ = 0;
    if (++aac_failures_ < 3) return false;
    CloseAac();
    aac_failures_ = 0;
    if (!aac_adts_) {
      aac_adts_ = true;
      SB_LOG(INFO) << "[background-audio] AAC transport fallback=adts";
      return true;
    }
    aac_retry_at_ = Clock::now() + std::chrono::seconds(1);
    SB_LOG(WARNING) << "[background-audio] AAC ADTS retry delayed";
    return false;
  }

  void Error(const char* stage, int code) {
    ++errors_;
    const auto now = Clock::now();
    if (last_error_ == Clock::time_point{} || now - last_error_ >= std::chrono::seconds(5)) {
      last_error_ = now;
      SB_LOG(WARNING) << "[background-audio] decoder error stage=" << stage
                      << " code=" << code << " total=" << errors_
                      << " transport=" << (aac_adts_ ? "adts" : "raw");
    }
  }
  bool OpenOpus() {
    if (channels_ < 1 || channels_ > 2) return false;
    int error = OPUS_OK;
    opus_ = opus_decoder_create(48000, channels_, &error);
    if (error != OPUS_OK || !opus_) { Reset(); return false; }
    return true;
  }

  bool OpenAac() {
    if (!libfdkaac::LibfdkaacHandle::GetHandle()->IsLoaded()) {
      Error("aac_library", -1); return false;
    }
    if (!aac_library_logged_) {
      Dl_info info{};
      const bool found = dladdr(reinterpret_cast<const void*>(
          libfdkaac::aacDecoder_DecodeFrame), &info) != 0;
      SB_LOG(INFO) << "[background-audio] AAC library="
                   << (found && info.dli_fname ? info.dli_fname : "unknown");
      aac_library_logged_ = true;
    }
    aac_ = libfdkaac::aacDecoder_Open(aac_adts_ ? TT_MP4_ADTS : TT_MP4_RAW, 1);
    if (!aac_) { Error("aac_open", -1); return false; }
    if (!aac_adts_) {
      auto config_bytes = asc_;
      UCHAR* config = config_bytes.data();
      const UINT size = static_cast<UINT>(config_bytes.size());
      const auto configured = libfdkaac::aacDecoder_ConfigRaw(aac_, &config, &size);
      if (configured != AAC_DEC_OK) {
        Error("aac_config", configured);
        CloseAac();
        return false;
      }
    }
    SB_LOG(INFO) << "[background-audio] AAC decoder opened transport="
                 << (aac_adts_ ? "adts" : "raw")
                 << " asc=" << static_cast<unsigned>(asc_[0]) << ","
                 << static_cast<unsigned>(asc_[1]) << " channels=" << channels_;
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

  uint64_t decoded_ = 0, errors_ = 0;
  Clock::time_point last_error_{};
  OpusDecoder* opus_ = nullptr;
  HANDLE_AACDECODER aac_ = nullptr;
  bool have_config_ = false, is_opus_ = false;
  bool aac_adts_ = false, aac_library_logged_ = false, aac_pcm_logged_ = false;
  unsigned aac_failures_ = 0;
  Clock::time_point aac_retry_at_{};
  std::vector<uint8_t> adts_buffer_;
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
    playing_state_.store(false, std::memory_order_relaxed);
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
    playing_state_.store(playing, std::memory_order_relaxed);
    std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock);
    if (!lock) return;
    clock_ = pts;
    playing_ = playing;
    if (!playing) { levels_.fill(0); updated_ = {}; }
    cv_.notify_one();
  }

  bool Playing() const {
    return playing_state_.load(std::memory_order_relaxed);
  }

  void Push(Packet&& packet) {
    std::unique_lock<std::mutex> lock(mutex_, std::try_to_lock);
    ++received_;
    if (!lock || !active.load()) { ++dropped_; return; }
    if (!queue_.empty() && packet.pts <= queue_.back().pts) { ++dropped_; return; }
    if (queue_.size() >= kMaxPackets || bytes_ + packet.bytes.size() > kMaxBytes) {
      ++dropped_; return;
    }
    bytes_ += packet.bytes.size();
    queue_.push_back(std::move(packet));
    ++enqueued_;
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
    auto next_log = Clock::now();
    std::unique_lock<std::mutex> lock(mutex_);
    while (!quit_) {
      cv_.wait_for(lock, std::chrono::seconds(1), [&] {
        return quit_ || decoder_epoch != epoch_ ||
               (active.load() && playing_ && !queue_.empty() &&
                queue_.front().pts <= clock_ + Lead(queue_.front()));
      });
      if (quit_) break;
      if (decoder_epoch != epoch_) {
        decoder_epoch = epoch_;
        lock.unlock();
        decoder.Reset();
        lock.lock();
        continue;
      }
      if (!active.load()) continue;
      const auto now = Clock::now();
      if (now >= next_log) {
        next_log = now + std::chrono::seconds(5);
        const auto queued = queue_.size();
        const auto delta = queued ? queue_.front().pts - clock_ : 0;
        const auto playing = playing_;
        const auto codec = queued ? (queue_.front().opus ? "opus" : "aac") : "empty";
        lock.unlock();
        SB_LOG(INFO) << "[background-audio] analysis codec=" << codec
                     << " playing=" << playing << " queued=" << queued
                     << " head_delta_us=" << delta << " received=" << received_.load()
                     << " enqueued=" << enqueued_.load() << " dropped=" << dropped_.load()
                     << " late=" << late_ << " decoded=" << decoder.decoded()
                     << " errors=" << decoder.errors() << " spectra=" << spectra_;
        lock.lock();
        if (quit_ || decoder_epoch != epoch_ || !active.load()) continue;
      }
      if (!playing_) continue;
      while (!queue_.empty() && queue_.front().pts < clock_ - Late(queue_.front())) {
        bytes_ -= queue_.front().bytes.size();
        queue_.pop_front();
        ++late_;
      }
      if (queue_.empty() || queue_.front().pts > clock_ + Lead(queue_.front())) continue;
      Packet packet = std::move(queue_.front());
      queue_.pop_front();
      bytes_ -= packet.bytes.size();
      lock.unlock();
      Spectrum::Levels levels{};
      const bool ready = decoder.Decode(packet, &levels);
      lock.lock();
      if (ready && decoder_epoch == epoch_ && active.load() && playing_) {
        ++spectra_;
        levels_ = levels;
        updated_ = Clock::now();
      }
    }
  }

  static int64_t Lead(const Packet& p) { return p.opus ? kLeadUs : kAacLeadUs; }
  static int64_t Late(const Packet& p) { return p.opus ? kMaxLateUs : kAacMaxLateUs; }
  std::atomic<uint64_t> received_{0}, enqueued_{0}, dropped_{0};
  std::atomic<bool> playing_state_{false};
  uint64_t late_ = 0, spectra_ = 0;  // worker thread only, cumulative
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

bool BackgroundAudioSourceAvailable() { return source.load(); }

bool BackgroundAudioActive() { return active.load(); }

bool BackgroundAudioBlackScreenActive() { return black_screen.load(); }

bool BackgroundAudioOverlayActive() {
  return active.load() || black_screen.load();
}

void CycleBackgroundAudioVisualizer(int direction) {
  if (!active.load() || black_screen.load() || !direction) return;
  EnsureModeLoaded();
  const unsigned mode = Geometry::Cycle(visualizer_mode.load(), direction);
  visualizer_mode.store(mode);
  BackgroundAudioVisualizerPrefs::SaveMode(VisualizerModePath(), mode,
                                           kModeCount);
  redraw.store(true);
  const char* const names[] = {"vertical", "mirrored", "horizontal", "wave", "radial"};
  SB_LOG(INFO) << "[background-audio] visualizer mode=" << mode << " (" << names[mode] << ")";
}

bool StartBackgroundAudioVisualizer() {
  if (active.load() || black_screen.load()) return false;
  if (!source.load()) {
    SB_LOG(INFO) << "[background-audio] visualizer unavailable: no shared A/V session";
    return false;
  }
  EnsureModeLoaded();
  GetAnalysis().Reset();
  revision.fetch_add(1);
  active.store(true);
  if (!source.load()) {
    StopBackgroundAudioVisualizer();
    return false;
  }
  redraw.store(true);
  SB_LOG(INFO) << "[background-audio] visualizer enabled mode="
               << visualizer_mode.load();
  return true;
}

bool ToggleBackgroundAudioVisualizer() {
  if (black_screen.load()) StopBackgroundAudioBlackScreen();
  if (active.load()) {
    StopBackgroundAudioVisualizer();
    return false;
  }
  return StartBackgroundAudioVisualizer();
}

void StopBackgroundAudioVisualizer() {
  if (!active.exchange(false)) return;
  GetAnalysis().Reset();
  redraw.store(true);
  SB_LOG(INFO) << "[background-audio] visualizer disabled";
}

void StartBackgroundAudioBlackScreen() {
  StopBackgroundAudioVisualizer();
  if (black_screen.exchange(true)) return;
  redraw.store(true);
  SB_LOG(INFO) << "[background-audio] pure-black fallback enabled";
}

void StopBackgroundAudioBlackScreen() {
  if (!black_screen.exchange(false)) return;
  redraw.store(true);
  SB_LOG(INFO) << "[background-audio] pure-black fallback disabled";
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
  // Target approximately 30 fps for the visualizer, low 1 Hz idle cadence for
  // the pure-black fallback, plus an immediate frame on enter/exit.
  // Only the single display rasterizer calls this.
  static Clock::time_point last{};
  const auto now = Clock::now();
  if (redraw.exchange(false) ||
      (active.load() && now - last >= std::chrono::milliseconds(33)) ||
      (black_screen.load() && now - last >= std::chrono::milliseconds(1000))) {
    last = now;
    return true;
  }
  return false;
}

bool Draw(int width, int height) {
  const bool visualizer = active.load();
  const bool black = !visualizer && black_screen.load();
  if ((!visualizer && !black) || width <= 0 || height <= 0) return false;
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

  if (visualizer) {
    glEnable(GL_SCISSOR_TEST);
    const auto now_time = Clock::now();
    const uint32_t now_ms = static_cast<uint32_t>(
        std::chrono::duration_cast<std::chrono::milliseconds>(
            now_time.time_since_epoch()).count());
    const auto levels = GetAnalysis().Snapshot();
    const bool playing = GetAnalysis().Playing();
    static BackgroundAudioLevelSmoother smoother;
    using Mesh = BackgroundAudioVisualizerMesh;
    const auto& smooth = smoother.Step(now_ms, revision.load(), playing, levels);
    const auto mode = visualizer_mode.load();

    // Slow pixel shift; no static text or bright fixed UI on OLED.
    const double seconds = std::chrono::duration<double>(
        now_time.time_since_epoch()).count();
    const int shift_x = static_cast<int>(width * 0.035 * std::sin(seconds / 37));
    const int shift_y = static_cast<int>(height * 0.035 * std::cos(seconds / 53));
    static BackgroundAudioVisualizerGl renderer;
    static int last_renderer = -1;
    const bool audible = !Mesh::Silent(smooth);
    bool gpu_drawn = false;
    if (audible) {
      gpu_drawn = renderer.Draw(mode, smooth, width, height, shift_x, shift_y, seconds);
      const int backend = gpu_drawn ? 1 : 0;
      if (last_renderer != backend) {
        SB_LOG(INFO) << "[background-audio] visualizer renderer="
                     << (gpu_drawn ? "gles2-smooth" : "scissor-fallback")
                     << " surface=" << width << "x" << height;
        last_renderer = backend;
      }
      if (!gpu_drawn) {
        // A failed shader pass may have drawn partially. Clear before fallback.
        glDisable(GL_SCISSOR_TEST);
        glClearColor(0, 0, 0, 1);
        glClear(GL_COLOR_BUFFER_BIT);
        glEnable(GL_SCISSOR_TEST);
      }
    }
    if (!audible || gpu_drawn) {
      // The full framebuffer was already cleared to opaque black.
    } else if (mode == Geometry::kWave || mode == Geometry::kRadial) {
      Geometry::Draw(mode, smooth, width, height, shift_x, shift_y, seconds,
                     [](const Geometry::Rect& rect) {
        glClearColor(rect.r, rect.g, rect.b, 1);
        glScissor(rect.x, rect.y, rect.w, rect.h);
        glClear(GL_COLOR_BUFFER_BIT);
      });
    } else {
      const float slot = width * 0.88f / levels.size();
      const float row = height * 0.86f / levels.size();
      const int bottom = static_cast<int>(height * 0.14f) + shift_y;
      const auto rect = [width, height](int x, int y, int w, int h) {
        const int x0 = std::max(0, x);
        const int y0 = std::max(0, y);
        const int x1 = std::min(width, x + std::max(1, w));
        const int y1 = std::min(height, y + std::max(1, h));
        if (x1 > x0 && y1 > y0) {
          glScissor(x0, y0, x1 - x0, y1 - y0);
          glClear(GL_COLOR_BUFFER_BIT);
        }
      };
      for (size_t i = 0; i < levels.size(); ++i) {
        const float t = static_cast<float>(i) / levels.size();
        if (smooth[i] <= 0.005f) continue;
        const float brightness = 0.20f + 0.80f * smooth[i];
        const int x = static_cast<int>(width * 0.06f + shift_x + (i + 0.20f) * slot);
        const int w = std::max(1, static_cast<int>(slot * 0.60f));
        if (mode == 0) {
          const int bar = std::max(1, static_cast<int>(smooth[i] * height * 0.70f));
          glClearColor((0.06f + t * 0.08f) * brightness, 0.28f * brightness,
                       (0.35f + t * 0.08f) * brightness, 1);
          rect(x, bottom, w, bar);
        } else if (mode == 1) {
          const int bar = std::max(1, static_cast<int>(smooth[i] * height * 0.74f));
          glClearColor(0.28f * brightness, (0.10f + t * 0.18f) * brightness,
                       0.36f * brightness, 1);
          rect(x, height / 2 + shift_y - bar / 2, w, bar);
        } else {
          const int extent = std::max(1, static_cast<int>(smooth[i] * width * 0.84f));
          const int y = static_cast<int>(height * 0.07f + shift_y + (i + 0.20f) * row);
          const int h = std::max(1, static_cast<int>(row * 0.60f));
          glClearColor((0.35f - t * 0.12f) * brightness, 0.22f * brightness,
                       0.07f * brightness, 1);
          rect(width / 2 + shift_x - extent / 2, y, extent, h);
        }
      }
    }
  }

  glClearColor(clear[0], clear[1], clear[2], clear[3]);
  glScissor(scissor[0], scissor[1], scissor[2], scissor[3]);
  if (scissor_enabled) glEnable(GL_SCISSOR_TEST);
  else glDisable(GL_SCISSOR_TEST);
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
