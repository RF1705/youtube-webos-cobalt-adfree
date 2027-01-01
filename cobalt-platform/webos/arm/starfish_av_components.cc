#include "starboard/webos/arm/starfish_av_components.h"

#include <starfish-media-pipeline/StarfishMediaAPIs.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdio>
#include <cstdarg>
#include <cstdlib>
#include <cstring>
#include <memory>
#include <mutex>
#include <sstream>
#include <thread>
#include <utility>

#include "starboard/common/string.h"
#include "starboard/shared/starboard/player/job_queue.h"
#include "starboard/shared/starboard/player/filter/video_frame_internal.h"
#include "starboard/webos/arm/application_sdl.h"
#include "starboard/webos/arm/background_audio_visualizer.h"
#include "starboard/webos/arm/iamf_support.h"
#include "starboard/webos/arm/shared_av_experiment.h"
#include "starboard/webos/arm/starfish_audio_timing.h"
#include "starboard/webos/arm/starfish_av_session_state.h"
#include "starboard/webos/arm/starfish_optional_apis.h"
#include "starboard/webos/arm/starfish_video_configuration.h"
#include "starboard/webos/arm/starfish_rate_replay.h"
#include "starboard/webos/arm/starfish_rate_transition.h"
#include "starboard/webos/arm/ytaf_audio_gain.h"

namespace starboard {
namespace shared {
namespace webos {
namespace {
namespace player = ::starboard::shared::starboard::player;
namespace filter = player::filter;
using State = StarfishAvSessionState<scoped_refptr<player::InputBuffer>>;
using Stream = State::Stream;
using Guard = std::lock_guard<std::mutex>;
constexpr SbTime kPoll = 10000;
constexpr SbTime kSecond = 1000000;
// Slack for FRAMEREADY cadence jitter in the AAC presentation clamp below.
constexpr SbTime kStarfishPositionSlackUs = 500000;
// 0 = available, 1 = owned, 2 = quarantined until process restart.
std::atomic<int> lease{0};
// AAC shared sessions that repeatedly fail natively stop trying: the legacy
// backend is today's proven path. Two attempts allow one transient failure
// (e.g. a mid-stream representation switch) without a retry loop.
std::atomic<int> aac_shared_failures{0};
// Separate circuit breaker: experimental Dolby must not disable AAC.
std::atomic<bool> dolby_shared_failed{false};
constexpr int kMaxAacSharedFailures = 2;
std::atomic<unsigned> trace_info_count{0};
std::atomic<unsigned> trace_essential_count{0};
bool TraceAllowed(bool essential) {
  auto& count = essential ? trace_essential_count : trace_info_count;
  const unsigned limit = essential ? 32 : 96;
  unsigned current = count.load();
  while (current < limit)
    if (count.compare_exchange_weak(current, current + 1)) return true;
  return false;
}

void TraceV(bool essential, const char* format, va_list args) {
  if (!TraceAllowed(essential)) return;
  char message[768];
  std::vsnprintf(message, sizeof(message), format, args);
  // At most 128 lines/process, with 32 reserved for selection, errors, unload
  // and EOS even after a long UHD session. Never called from firmware callbacks.
  std::fprintf(stderr, "[YTAF shared A/V monotonic_us=%lld] %s\n",
               static_cast<long long>(SbTimeGetMonotonicNow()), message);
  std::fflush(stderr);
}

void Trace(const char* format, ...) {
  va_list args;
  va_start(args, format);
  TraceV(false, format, args);
  va_end(args);
}

void TraceEssential(const char* format, ...) {
  va_list args;
  va_start(args, format);
  TraceV(true, format, args);
  va_end(args);
}

// Devel-only diagnostics; QA/Gold/Debug builds contain no rate-log output.
// Independent budget: normal playback must not consume rate diagnostics.
// At most 512 lines/process; the existing 16 MiB rotating log still applies.
void TraceRate(const char* format, ...) {
#if defined(STARBOARD_BUILD_TYPE_DEVEL)
  static std::atomic<unsigned> count{0};
  unsigned value = count.load();
  do {
    if (value >= 512) return;
  } while (!count.compare_exchange_weak(value, value + 1));
  char message[1024];
  va_list args;
  va_start(args, format);
  std::vsnprintf(message, sizeof(message), format, args);
  va_end(args);
  std::fprintf(stderr, "[YTAF rate monotonic_us=%lld] %s\n",
               static_cast<long long>(SbTimeGetMonotonicNow()), message);
  std::fflush(stderr);
#else
  (void)format;
#endif
}

bool RateReplayEnabled() {
  static const bool enabled = [] {
    const char* env = std::getenv("YTAF_RATE_REPLAY");
    if (env) return std::strcmp(env, "0") != 0;
    FILE* marker = std::fopen("/tmp/ytaf-rate-replay.enable", "r");
    if (!marker) return true;
    const int value = std::fgetc(marker);
    std::fclose(marker);
    return value != '0';
  }();
  return enabled;
}

bool DolbyPassthroughEnabled() {
  // Default on for eligible AC3/E-AC3 streams. Keep an explicit diagnostic
  // opt-out without requiring a marker file on the TV.
  const char* env = std::getenv("YTAF_DOLBY_PASSTHROUGH");
  return !env || std::strcmp(env, "0") != 0;
}

// The Cobalt bridge normally exposes ec-3 without JOC metadata. Never label
// ordinary E-AC-3 as Atmos. An explicit ec+3 codec identifier or an opt-in
// for a known Atmos test stream may request Starfish's immersive mode.
bool DolbyAtmosRequested(const char* mime) {
  const char* env = std::getenv("YTAF_DOLBY_ATMOS");
  if (env) return std::strcmp(env, "1") == 0;
  return mime && std::strstr(mime, "ec+3");
}

const char* CodecName(SbMediaVideoCodec codec) {
  switch (codec) {
    case kSbMediaVideoCodecH264: return "H264";
    case kSbMediaVideoCodecVp9: return "VP9";
    case kSbMediaVideoCodecAv1: return "AV1";
    default: return nullptr;
  }
}

bool IsHdrTransfer(SbMediaTransferId transfer) {
  return transfer == kSbMediaTransferIdSmpteSt2084 ||
         transfer == kSbMediaTransferIdAribStdB67;
}

bool IsVideoConfigurationSupported(SbMediaVideoCodec codec,
                                   const SbMediaVideoSampleInfo& info,
                                   int mode) {
  const bool uhd_codec = codec == kSbMediaVideoCodecVp9 ||
                         codec == kSbMediaVideoCodecAv1;
  if (codec != kSbMediaVideoCodecH264 && !(mode >= 2 && uhd_codec)) return false;
  const bool hdr = IsHdrTransfer(info.color_metadata.transfer);
  if ((hdr && mode < 3) || (hdr && info.color_metadata.bits_per_channel != 10 &&
                            info.color_metadata.bits_per_channel != 12)) return false;
  if (codec == kSbMediaVideoCodecH264 &&
      (hdr || info.color_metadata.bits_per_channel > 8)) return false;
  const int max_width = codec == kSbMediaVideoCodecH264 ? 1920 : 3840;
  const int max_height = codec == kSbMediaVideoCodecH264 ? 1080 : 2160;
  return info.frame_width > 0 && info.frame_height > 0 &&
         info.frame_width <= max_width && info.frame_height <= max_height;
}

bool IsFiniteAndPositive(float value) {
  return std::isfinite(value) && value > 0.0f;
}

int ScaleAndRound(float value, float scale) {
  return static_cast<int>(std::lround(value * scale));
}

void AppendJsonInteger(std::ostringstream* stream, bool* has_value,
                       const char* name, int value) {
  if (*has_value) *stream << ',';
  *stream << '\"' << name << "\":" << value;
  *has_value = true;
}

std::string BuildHdrInfoPayload(const SbMediaColorMetadata& metadata,
                                SbMediaVideoCodec codec,
                                bool* used_fallback) {
  *used_fallback = false;
  const char* hdr_type = metadata.transfer == kSbMediaTransferIdSmpteSt2084
                             ? "HDR10"
                         : metadata.transfer == kSbMediaTransferIdAribStdB67
                             ? "HLG"
                             : nullptr;
  if (!hdr_type) return std::string();

  const SbMediaMasteringMetadata& mastering = metadata.mastering_metadata;
  const bool has_primaries =
      IsFiniteAndPositive(mastering.primary_r_chromaticity_x) &&
      IsFiniteAndPositive(mastering.primary_r_chromaticity_y) &&
      IsFiniteAndPositive(mastering.primary_g_chromaticity_x) &&
      IsFiniteAndPositive(mastering.primary_g_chromaticity_y) &&
      IsFiniteAndPositive(mastering.primary_b_chromaticity_x) &&
      IsFiniteAndPositive(mastering.primary_b_chromaticity_y) &&
      IsFiniteAndPositive(mastering.white_point_chromaticity_x) &&
      IsFiniteAndPositive(mastering.white_point_chromaticity_y);
  const bool has_luminance = std::isfinite(mastering.luminance_min) &&
      mastering.luminance_min >= 0.0f &&
      IsFiniteAndPositive(mastering.luminance_max);
  const bool missing_static = !has_primaries && !has_luminance &&
                              metadata.max_cll == 0 && metadata.max_fall == 0;
  if (missing_static) {
    // VP9 carries PQ/HLG transfer characteristics out of band. Unlike AV1,
    // the elementary stream alone may not trigger the TV's HDR mode.
    // Keep the nonempty SEI guard for other codecs and SDR, and require
    // explicitly signaled HDR with a supported HDR bit depth.
    const char* fallback = std::getenv("YTAF_VP9_HDR_FALLBACK");
    if (codec != kSbMediaVideoCodecVp9 ||
        (metadata.bits_per_channel != 10 && metadata.bits_per_channel != 12) ||
        (fallback && std::strcmp(fallback, "0") == 0)) {
      return std::string();
    }
    *used_fallback = true;
  }

  std::ostringstream sei;
  bool has_sei_value = false;
  if (has_primaries) {
    AppendJsonInteger(&sei, &has_sei_value, "displayPrimariesX0",
                      ScaleAndRound(mastering.primary_g_chromaticity_x, 50000));
    AppendJsonInteger(&sei, &has_sei_value, "displayPrimariesY0",
                      ScaleAndRound(mastering.primary_g_chromaticity_y, 50000));
    AppendJsonInteger(&sei, &has_sei_value, "displayPrimariesX1",
                      ScaleAndRound(mastering.primary_b_chromaticity_x, 50000));
    AppendJsonInteger(&sei, &has_sei_value, "displayPrimariesY1",
                      ScaleAndRound(mastering.primary_b_chromaticity_y, 50000));
    AppendJsonInteger(&sei, &has_sei_value, "displayPrimariesX2",
                      ScaleAndRound(mastering.primary_r_chromaticity_x, 50000));
    AppendJsonInteger(&sei, &has_sei_value, "displayPrimariesY2",
                      ScaleAndRound(mastering.primary_r_chromaticity_y, 50000));
    AppendJsonInteger(&sei, &has_sei_value, "whitePointX",
                      ScaleAndRound(mastering.white_point_chromaticity_x, 50000));
    AppendJsonInteger(&sei, &has_sei_value, "whitePointY",
                      ScaleAndRound(mastering.white_point_chromaticity_y, 50000));
  }
  if (has_luminance) {
    AppendJsonInteger(&sei, &has_sei_value, "minDisplayMasteringLuminance",
                      ScaleAndRound(mastering.luminance_min, 10000));
    AppendJsonInteger(&sei, &has_sei_value, "maxDisplayMasteringLuminance",
                      ScaleAndRound(mastering.luminance_max, 10000));
  }
  if (metadata.max_cll > 0)
    AppendJsonInteger(&sei, &has_sei_value, "maxContentLightLevel",
                      static_cast<int>(metadata.max_cll));
  if (metadata.max_fall > 0)
    AppendJsonInteger(&sei, &has_sei_value, "maxPicAverageLightLevel",
                      static_cast<int>(metadata.max_fall));
  if (*used_fallback) {
    // CTA-861.3 uses zero to denote unknown content light levels. Do not
    // invent mastering primaries/luminance, and never send an empty sei.
    AppendJsonInteger(&sei, &has_sei_value, "maxContentLightLevel", 0);
    AppendJsonInteger(&sei, &has_sei_value, "maxPicAverageLightLevel", 0);
  }

  std::ostringstream payload;
  payload << "{\"hdrType\":\"" << hdr_type << "\",\"sei\":{" << sei.str()
          << "},\"vui\":{\"transferCharacteristics\":"
          << static_cast<int>(metadata.transfer) << ",\"colorPrimaries\":"
          << static_cast<int>(metadata.primaries) << ",\"matrixCoeffs\":"
          << static_cast<int>(metadata.matrix) << ",\"videoFullRangeFlag\":"
          << (metadata.range == kSbMediaRangeIdFull ? "true" : "false") << "}}";
  return payload.str();
}

std::string Base64(const uint8_t* data, size_t size) {
  const char* alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
  std::string out;
  for (size_t i = 0; i < size; i += 3) {
    const unsigned bits = (unsigned(data[i]) << 16) |
        (i + 1 < size ? unsigned(data[i + 1]) << 8 : 0) |
        (i + 2 < size ? data[i + 2] : 0);
    out += alphabet[(bits >> 18) & 63]; out += alphabet[(bits >> 12) & 63];
    out += i + 1 < size ? alphabet[(bits >> 6) & 63] : '=';
    out += i + 2 < size ? alphabet[bits & 63] : '=';
  }
  return out;
}

// The callback only touches this context, never an Owner, queue or SDL object.
// Keep it alive through API destruction, including a rejected Load. If Unload
// completion is absent, retain ONE context/API/window for process lifetime.
struct NativeSession {
  struct Backpressure {
    SbTime started = 0;
    SbTime last_trace = 0;
    unsigned total_retries = 0;
    unsigned bursts = 0;
    unsigned traced_retries = 0;
    unsigned traced_bursts = 0;
    unsigned buffer_full = 0;
    unsigned pending = 0;
    SbTime total_duration = 0;
    SbTime max_duration = 0;
    size_t max_queued_packets = 0;
    size_t max_queued_bytes = 0;
  };

  using Replay = StarfishRateReplay<State::Packet>;
  Replay audio_history{1024, 1024 * 1024, false};
  uint32_t visualizer_revision = 0;
  Replay video_history{2048, 16 * 1024 * 1024, true};
  std::deque<Replay::Entry> audio_replay, video_replay;
  bool replaying = false;
  StarfishRateTransition rate_transition;
  // A new stream-origin session prepares its rate while natively paused.
  // Clear only after both streams have supplied input for the first Play.
  bool initial_play_pending = false;
  unsigned packet_traces = 0;
  SbTime rate_changed_at = 0, next_rate_trace = 0;
  // Bounded post-seek frame-progress diagnostics.
  bool seek_progress = false;
  unsigned seek_traces = 0;
  SbTime next_seek_trace = 0;
  int64_t rate_frame = -1, audio_pts = -1, video_pts = -1, keyframe_pts = -1;
  SbTime next_position_trace = 0;
  // Presented-frame time while playing; gates the AAC downgrade reset.
  SbTime healthy_playback_us = 0, last_healthy_frame = -1;
  uint64_t audio_limit_hits = 0, video_limit_hits = 0;
  std::atomic<uint64_t> frame_count{0}, event_count{0};
  std::atomic<int> last_event{0};
  std::atomic<int64_t> last_event_value{0};

  enum : unsigned { kMaxEosPauseAttempts = 3 };
  static constexpr SbTime kEosPauseRetryIntervalUs = 250000;

  explicit NativeSession(uint64_t id) : generation(id) {}
  const uint64_t generation;
  std::atomic<bool> loaded{false}, unloaded{false}, failed{false}, ended{false};
  std::atomic<int64_t> frame_ns{-1};
  std::atomic<int> error_type{0};
  std::atomic<int64_t> error_value{0};
  std::unique_ptr<StarfishMediaAPIs> api;
  StarfishSharedSessionPlan plan;
  bool window = false, audio_fed = false, video_fed = false;
  bool playing = false, was_loaded = false;
  unsigned eos_pause_attempts = 0;
  SbTime last_eos_pause_attempt = 0;
  bool native_unload_attempted = false;
  bool native_unloaded = false;
  bool unload_accepted = false;
  double rate = 1, volume = -1;
  // Reapply non-Dolby gain on lifecycle events and explicit requests, even
  // when the last successfully requested mixer value was identical.
  std::atomic<bool> volume_dirty{true};
  bool resolution_volume_pending = false;
  uint64_t volume_revision = 0, gain_revision = 0;
  // Some firmware initializes the audio mixer only after Play/first frame,
  // discarding a volume accepted during Load. Reassert once after startup.
  SbTime volume_reapply_at = 0;
  uint64_t volume_reapply_frame = 0;
  SbTime created = SbTimeGetMonotonicNow(), last_play_attempt = 0;
  SbTime last_progress = created, last_frame = -1;
  // Real-time projection anchor for Cobalt's media time: |position_anchor_us|
  // is the presented position at |position_anchor_time|, advanced by the
  // applied rate. FRAMEREADY that outruns the projection is decode-ahead.
  SbTime position_anchor_us = 0, position_anchor_time = 0;
  double applied_anchor_rate = 1;
  bool position_anchor_paused = true;
  StarfishVideoConfiguration video_configuration;
  Backpressure audio_backpressure, video_backpressure;
  std::string applied_hdr_payload;
  bool hdr_auto_logged = false;

  static void Callback(int type, int64_t value, const char* text, void* context) {
    auto* self = static_cast<NativeSession*>(context);
    if (type != PF_EVENT_TYPE_FRAMEREADY) {
      ApplicationSdl::Get()->OnStarfishEvent(type, text);
    }
    if (type != PF_EVENT_TYPE_FRAMEREADY) {
      self->last_event.store(type);
      self->last_event_value.store(value);
      self->event_count.fetch_add(1);
    }
    switch (type) {
      case PF_EVENT_TYPE_FRAMEREADY:
        self->frame_ns.store(value); self->frame_count.fetch_add(1); break;
      case PF_EVENT_TYPE_STR_STATE_UPDATE__LOADCOMPLETED:
        self->volume_dirty.store(true);
        self->loaded.store(true);
        break;
      case PF_EVENT_TYPE_STR_STATE_UPDATE__UNLOADCOMPLETED: self->unloaded.store(true); break;
      case PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM: self->ended.store(true); break;
      case PF_EVENT_TYPE_INT_ERROR:
      case PF_EVENT_TYPE_STR_ERROR:
        self->error_type.store(type); self->error_value.store(value);
        self->failed.store(true); break;
      default: break;
    }
  }
};

// An immutable queued reload becomes worker-owned at TakeRateReload(). The
// revision is checked at that commitment point, before the old session unloads.
struct RateReload {
  uint64_t generation = 0, revision = 0;
  SbTime target = 0;
  std::deque<NativeSession::Replay::Entry> audio, video;
};

// Dolby uses raw syncframes and IAMF complete IA samples. Neither has an Opus
// pre-skip or an AAC ASC.
struct SharedAudioSelection {
  bool is_opus = true;
  bool is_dolby = false;
  bool is_iamf = false;
  SbMediaAudioCodec dolby_codec = kSbMediaAudioCodecNone;
  int dolby_channels = 0;
  int dolby_rate = 0;
  bool dolby_atmos = false;
  StarfishOpusConfig opus;
  StarfishAacConfig aac;

  const char* NativeCodec() const {
    if (is_iamf) return "IAMF";
    if (is_dolby)
      return dolby_codec == kSbMediaAudioCodecAc3 ? "AC3" : "AC3 PLUS";
    return is_opus ? "OPUS" : "AAC";
  }
  // Fed unchanged, without the AAC/Opus gain or the local visualizer.
  bool IsNativeBitstream() const { return is_dolby || is_iamf; }
  bool IsAac() const { return !is_opus && !IsNativeBitstream(); }
  bool HasAtmos() const {
    return is_dolby && dolby_codec == kSbMediaAudioCodecEac3 && dolby_atmos;
  }

  // Dolby syncframes and IA samples carry no Opus-style codec delay in their
  // timestamps. Keep one epoch for both streams, with no synthetic AAC config
  // and no sample discard.
  bool PlanNativeBitstream(int64_t first_audio, int64_t first_video,
                           int64_t target, bool rate_restart,
                           StarfishSharedSessionPlan* out) const {
    const int64_t limit = std::numeric_limits<int64_t>::max() / 1000;
    if (!out || first_audio < 0 || first_audio > target ||
        first_video < 0 || first_video > limit ||
        target < 0 || target > limit ||
        (rate_restart && (first_video > target ||
            target - first_video > kStarfishSeekSnapWindowUs))) return false;
    StarfishSharedSessionPlan plan;
    plan.is_opus = false;
    plan.target_native_us = target;
    *out = plan;
    return true;
  }

  bool Plan(int64_t first_audio, int64_t first_video, int64_t target,
            bool origin, StarfishSharedSessionPlan* out) const {
    if (IsNativeBitstream())
      return PlanNativeBitstream(first_audio, first_video, target, false, out);
    if (is_opus) return PlanStarfishOpusSession(opus, first_audio, first_video,
                                               target, origin, out);
    return PlanStarfishAacSession(aac, first_audio, first_video, target, out);
  }

  bool PlanRestart(int64_t first_audio, int64_t first_video, int64_t target,
                   StarfishSharedSessionPlan* out) const {
    if (IsNativeBitstream())
      return PlanNativeBitstream(first_audio, first_video, target, true, out);
    if (is_opus) return PlanStarfishRateRestart(opus, first_audio, first_video,
                                                target, out);
    return PlanStarfishRateRestart(aac, first_audio, first_video, target, out);
  }
};

class Owner : public player::JobQueue::JobOwner {
 public:
  Owner(const filter::PlayerComponents::Factory::CreationParameters& parameters,
        const SharedAudioSelection& audio, int mode)
      : player_(parameters.player()), audio_(audio),
        video_codec_(parameters.video_codec()), mode_(mode),
        // The video budget covers one held GOP during a seek retarget; normal
        // playback keeps the much smaller CanAccept() thresholds.
        state_({256, 1024 * 1024}, {kStarfishSeekHoldPackets, 32 * 1024 * 1024}) {
    BackgroundAudioSource(true);
    api_thread_ = std::thread([this] { Run(); });
    Schedule([this] { PollWorker(); }, kPoll);
  }
  ~Owner() {
    CancelPendingJobs();
    { Guard guard(mutex_); stopping_ = true; }
    wake_.notify_one();
    api_thread_.join();
    BackgroundAudioSource(false);
    bool release_window;
    {
      Guard guard(mutex_);
      release_window = window_prearmed_;
      window_prearmed_ = false;
    }
    if (release_window) ApplicationSdl::Get()->ReleaseExportedVideoWindow();
    if (lease.load() != 2) lease.store(0);
  }

  void Initialize(Stream stream, const filter::ErrorCB& error,
                  const filter::PrerolledCB& preroll, const filter::EndedCB& end) {
    Guard guard(mutex_);
    error_cb_ = error;
    (stream == Stream::kAudio ? audio_preroll_ : video_preroll_) = preroll;
    (stream == Stream::kAudio ? audio_end_ : video_end_) = end;
  }
  void Write(Stream stream, const player::InputBuffers& buffers) {
    Guard guard(mutex_);
    std::vector<State::Packet> packets;
    StarfishVideoConfiguration next_video_configuration =
        queued_video_configuration_;
    for (const auto& buffer : buffers) {
      if (!buffer || buffer->size() <= 0 || buffer->drm_info() ||
          buffer->sample_type() != (stream == Stream::kAudio ? kSbMediaTypeAudio : kSbMediaTypeVideo)) {
        FailLocked("invalid/encrypted shared A/V input"); return;
      }
      SbTime pts = buffer->timestamp();
      if (pts < 0 || pts > std::numeric_limits<int64_t>::max() / 1000) {
        FailLocked("unsupported raw packet timestamp"); return;
      }
      if (stream == Stream::kAudio) {
        const auto& info = buffer->audio_sample_info();
        if (audio_.is_opus) {
          StarfishOpusConfig config;
          StarfishAudioTiming timing;
          const auto& wire = buffer->webos_audio_timing();
          if (info.codec != kSbMediaAudioCodecOpus ||
              !StarfishOpusConfig::Parse(info.audio_specific_config,
                  info.audio_specific_config_size, info.number_of_channels,
                  info.samples_per_second, &config) ||
              config.header != audio_.opus.header ||
              !StarfishAudioTiming::Decode(wire.data(), wire.size(), &timing)) {
            FailLocked(FormatString("unsupported/missing Opus config or timing side data (size=%zu)", wire.size()));
            return;
          }
          if (!ResolveStarfishOpusPacketTime(audio_.opus, timing, pts, &pts)) {
            FailLocked(FormatString("unsupported Opus timing: pts=%lld delay=%lld head=%u front=%lld back=%lld duration=%lld preroll=%lld",
                static_cast<long long>(pts), static_cast<long long>(timing.codec_delay_samples),
                audio_.opus.pre_skip_samples(), static_cast<long long>(timing.discard_front_us),
                static_cast<long long>(timing.discard_back_us), static_cast<long long>(timing.duration_us),
                static_cast<long long>(timing.seek_preroll_us)));
            return;
          }
          if (timing.discard_back_us > 0) {
            Trace("accepting Opus end padding without native clipping: back_us=%lld duration_us=%lld",
                  static_cast<long long>(timing.discard_back_us),
                  static_cast<long long>(timing.duration_us));
          }
          // WebM block PTS and MSE timestampOffset remain in the container
          // timeline. Codec delay is separate; convert BOTH seek planning and
          // subsequent audio Feed timestamps, not just the first packet.
        } else if (audio_.is_dolby) {
          // MP4 demuxing exposes raw AC-3/E-AC-3 syncframes. Never send
          // PCM, IEC61937 wrappers, or a mid-session codec change to Starfish.
          const auto* data = reinterpret_cast<const uint8_t*>(buffer->data());
          if (info.codec != audio_.dolby_codec ||
              info.number_of_channels != audio_.dolby_channels ||
              info.samples_per_second != audio_.dolby_rate ||
              buffer->size() < 7 || !data || data[0] != 0x0b || data[1] != 0x77) {
            FailLocked("unsupported/changed Dolby syncframe or configuration");
            return;
          }
        } else if (audio_.is_iamf) {
          if (info.codec != kSbMediaAudioCodecIamf ||
              !IsIamfSampleWithDescriptors(buffer->data(),
                                           static_cast<size_t>(buffer->size()))) {
            FailLocked("unsupported/changed IAMF sample or configuration");
            return;
          }
        } else {
          StarfishAacConfig config;
          if (info.codec != kSbMediaAudioCodecAac ||
              !StarfishAacConfig::Parse(info.audio_specific_config,
                  info.audio_specific_config_size, &config) ||
              !config.Matches(audio_.aac)) {
            FailLocked(FormatString("unsupported/changed AAC config (size=%zu)",
                info.audio_specific_config_size));
            return;
          }
          // Raw AAC frames carry no container delay: PTS is presentation time.
        }
      } else {
        const auto& info = buffer->video_sample_info();
        if (info.codec != video_codec_ ||
            !IsVideoConfigurationSupported(video_codec_, info, mode_)) {
          FailLocked("unsupported shared A/V video configuration"); return;
        }
        const bool hdr = IsHdrTransfer(info.color_metadata.transfer);
        const auto configuration_result = next_video_configuration.Update(
            info.frame_width, info.frame_height, hdr,
            info.color_metadata.bits_per_channel, info.is_key_frame);
        if (configuration_result ==
            StarfishVideoConfiguration::UpdateResult::kColorChanged) {
          FailLocked("shared A/V color configuration change requires a new player");
          return;
        }
        if (configuration_result == StarfishVideoConfiguration::UpdateResult::
                                        kResolutionChangeNeedsKeyframe) {
          FailLocked("shared A/V resolution change requires a video keyframe");
          return;
        }
        if (hdr) {
          bool used_fallback = false;
          auto payload = BuildHdrInfoPayload(info.color_metadata, video_codec_,
                                             &used_fallback);
          if (used_fallback && payload != hdr_payload_) {
            TraceEssential("VP9 HDR fallback: bits=%u transfer=%d primaries=%d matrix=%d range=%d; static light levels unknown",
                           info.color_metadata.bits_per_channel,
                           static_cast<int>(info.color_metadata.transfer),
                           static_cast<int>(info.color_metadata.primaries),
                           static_cast<int>(info.color_metadata.matrix),
                           static_cast<int>(info.color_metadata.range));
          }
          hdr_payload_ = std::move(payload);
        }
        if (!first_video_ && packets.empty() && !info.is_key_frame) {
          FailLocked("shared A/V restart needs a video keyframe"); return;
        }
      }
      packets.push_back({buffer, static_cast<size_t>(buffer->size()), pts,
                         stream == Stream::kVideo &&
                             buffer->video_sample_info().is_key_frame});
    }
    const auto result = state_.Enqueue(state_.generation(), stream, packets);
    if (result != State::EnqueueResult::kAccepted) {
      FailLocked("shared A/V input batch exceeds queue budget or arrived after EOS"); return;
    }
    if (stream == Stream::kVideo)
      queued_video_configuration_ = next_video_configuration;
    if (stream == Stream::kAudio && !first_audio_) {
      first_audio_ = true; first_audio_pts_ = packets.front().pts_us;
      audio_origin_ = packets.front().buffer->timestamp() == 0;
      Trace("first-input generation=%llu stream=audio pts_us=%lld wait_us=%lld packets=%zu",
            static_cast<unsigned long long>(state_.generation()),
            static_cast<long long>(first_audio_pts_),
            static_cast<long long>(SbTimeGetMonotonicNow() - input_wait_started_),
            packets.size());
    }
    if (stream == Stream::kVideo && !first_video_) {
      first_video_ = true; first_video_pts_ = packets.front().pts_us;
      width_ = packets.front().buffer->video_sample_info().frame_width;
      height_ = packets.front().buffer->video_sample_info().frame_height;
      video_hdr_ = IsHdrTransfer(
          packets.front().buffer->video_sample_info().color_metadata.transfer);
      video_bits_ =
          packets.front().buffer->video_sample_info().color_metadata.bits_per_channel;
      Trace("first-input generation=%llu stream=video pts_us=%lld wait_us=%lld packets=%zu",
            static_cast<unsigned long long>(state_.generation()),
            static_cast<long long>(first_video_pts_),
            static_cast<long long>(SbTimeGetMonotonicNow() - input_wait_started_),
            packets.size());
    }
    wake_.notify_one();
  }
  bool CanAccept(Stream stream) const {
    Guard guard(mutex_);
    // Leave headroom for the next batch. Write validates exact bytes/counts.
    // While a seek retarget scans for the next keyframe it holds a whole GOP, so
    // the demuxer has to deliver that much before the keyframe can be chosen.
    // Both caps stay below the queue limits so the next batch always fits;
    // Enqueue() returning kFull is a fatal session error in Write().
    const bool holding = retarget_.active();
    const size_t packets = stream == Stream::kAudio ? (holding ? 192u : 128u)
                                                    : (holding ? 384u : 64u);
    const size_t bytes = stream == Stream::kAudio
                             ? (holding ? 768u * 1024 : 512u * 1024)
                             : (holding ? 24u * 1024 * 1024 : 4u * 1024 * 1024);
    return error_.empty() && !(stream == Stream::kAudio ? audio_eos_ : video_eos_) &&
        state_.queued_packets(stream) < packets &&
        state_.queued_bytes(stream) < bytes;
  }
  void Eos(Stream stream) {
    Guard guard(mutex_);
    state_.WriteEos(state_.generation(), stream);
    (stream == Stream::kAudio ? audio_eos_ : video_eos_) = true;
    if (!first_audio_ || !first_video_)
      FailLocked("shared A/V EOS before both initial packets");
    wake_.notify_one();
  }
  bool EosWritten(Stream stream) const {
    Guard guard(mutex_); return stream == Stream::kAudio ? audio_eos_ : video_eos_;
  }
  bool Ended() const { Guard guard(mutex_); return state_.ended(); }
  void Seek(SbTime target) {
    Guard guard(mutex_);
    if (target < 0 || target > std::numeric_limits<int64_t>::max() / 1000 ||
        !state_.Reset() || lease.load() == 2) {
      FailLocked("invalid shared A/V reset"); return;
    }
    TraceRate("seek generation=%llu target_us=%lld requested_rate=%.6g",
              static_cast<unsigned long long>(state_.generation()),
              static_cast<long long>(target), rate_);
    BackgroundAudioReset();
    target_ = current_ = target;
    applied_rate_ = 1;
    input_wait_started_ = SbTimeGetMonotonicNow();
    audio_eos_ = video_eos_ = first_audio_ = first_video_ = false;
    queued_video_configuration_.Reset();
    video_hdr_ = false; video_bits_ = 0; hdr_payload_.clear();
    ready_ = preroll_sent_ = end_sent_ = playing_ = have_frame_ = false;
    bounds_dirty_ = true;
    // Every seek is retargetable: the demuxer restarts at the keyframe at or
    // before the target, which the native session cannot start from when that
    // keyframe is seconds earlier.
    retarget_.Begin(target, SbTimeGetMonotonicNow());
    snapped_ = false;
    ++request_revision_;
    pending_reload_.reset();
    error_.clear(); error_sent_ = false;
    wake_.notify_one();
  }
  void Pause(bool paused) {
    Guard guard(mutex_);
    if (paused_ != paused) ++request_revision_;
    paused_ = paused;
    if (paused) BackgroundAudioClock(current_, false);
    wake_.notify_one();
  }
  void Rate(double rate) {
    Guard guard(mutex_);
    if (!std::isfinite(rate) || rate < 0 || rate > 2 || (rate > 0 && rate < 0.1))
      FailLocked("unsupported shared A/V rate (supported: 0 or 0.1–2x)");
    else {
      if (rate != rate_) {
        ++request_revision_;
        TraceRate("request generation=%llu old=%.6g new=%.6g current_us=%lld replay_enabled=%d",
                  static_cast<unsigned long long>(state_.generation()), rate_, rate,
                  static_cast<long long>(current_), RateReplayEnabled());
      }
      rate_ = rate;
      if (rate == 0) BackgroundAudioClock(current_, false);
    }
    wake_.notify_one();
  }
  void Volume(double volume) {
    Guard guard(mutex_);
    if (!std::isfinite(volume) || volume < 0 || volume > 1)
      FailLocked("invalid shared A/V volume");
    else {
      volume_ = volume;
      ++volume_revision_;
    }
    wake_.notify_one();
  }
  SbTime Time(bool* playing, bool* eos, bool* underflow, double* rate) {
    Guard guard(mutex_);
    *playing = playing_ && !paused_ && rate_ > 0 && error_.empty() && !state_.ended();
    *eos = state_.ended();
    *rate = paused_ || rate_ == 0 ? 0 : applied_rate_;
    *underflow = *playing && (!have_frame_ || SbTimeGetMonotonicNow() - frame_time_ > kSecond);
    return current_; // One native presentation position; no second audio clock.
  }
  void Bounds(int z, int x, int y, int width, int height) {
    Guard guard(mutex_);
    z_ = z; x_ = x; y_ = y; bounds_width_ = width; bounds_height_ = height;
    bounds_dirty_ = true; wake_.notify_one();
  }

 private:
  void FailLocked(const std::string& error) {
    if (error_.empty()) error_ = error;
  }
  void Fail(const std::string& error) { Guard guard(mutex_); FailLocked(error); }
  void FailSession(const NativeSession& session, const std::string& error) {
    Guard guard(mutex_);
    if (state_.generation() == session.generation) FailLocked(error);
  }
  bool Current(uint64_t generation) const {
    Guard guard(mutex_);
    return !stopping_ && error_.empty() && state_.generation() == generation;
  }
  void PollWorker() {
    filter::ErrorCB error;
    filter::PrerolledCB audio_preroll, video_preroll;
    filter::EndedCB audio_end, video_end;
    std::string message;
    uint64_t generation;
    {
      Guard guard(mutex_);
      generation = state_.generation();
      if (!error_.empty() && !error_sent_ && error_cb_) {
        error_sent_ = true; error = error_cb_; message = error_;
      } else if (error_.empty() && ready_ && !preroll_sent_ && audio_preroll_ && video_preroll_) {
        preroll_sent_ = true; audio_preroll = audio_preroll_; video_preroll = video_preroll_;
      } else if (error_.empty() && state_.ended() && !end_sent_ && audio_end_ && video_end_) {
        end_sent_ = true; audio_end = audio_end_; video_end = video_end_;
      }
    }
    Schedule([this] { PollWorker(); }, kPoll);
    if (error) {
      TraceEssential("error: %s", message.c_str());
      if (audio_.is_dolby) {
        dolby_shared_failed.store(true);
        TraceEssential("Dolby native backend disabled until Cobalt restart");
      } else if (audio_.is_iamf) {
        IamfPlaybackFailed().store(true);
        TraceEssential("IAMF disabled until Cobalt restart");
      } else if (audio_.IsAac()) {
        aac_shared_failures.fetch_add(1);
      }
      error(kSbPlayerErrorDecode, message); return;
    }
    if (audio_preroll) audio_preroll();
    if (video_preroll && Current(generation)) video_preroll();
    if (audio_end) audio_end();
    if (video_end && Current(generation)) video_end();
  }

  bool Close(std::unique_ptr<NativeSession>& session) {
    if (!session) return true;
    ApplicationSdl::Get()->SetVideoPaused(true);
    bool accepted = session->unload_accepted;
    if (!session->native_unloaded) {
      if (!session->native_unload_attempted && session->api) {
        session->native_unload_attempted = true;
        session->api->notifyBackground();
        accepted = session->api->Unload();
        session->unload_accepted = accepted;
      }
      const auto deadline = SbTimeGetMonotonicNow() + 3 * kSecond;
      while (!session->unloaded.load() && SbTimeGetMonotonicNow() < deadline)
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
      if (!session->unloaded.load()) {
        // No owner pointer in the callback. One retained context, not one leak
        // per seek. No more player components may start until Cobalt restarts.
        lease.store(2);
        window_prearmed_ = false;  // the quarantined session keeps the window
        session.release();
        Fail("Starfish Unload completion missing; native session quarantined until restart");
        return false;
      }
      session->native_unloaded = true;
      session->loaded.store(false);
      session->api.reset(); // callback context remains live during destruction
    }
    if (session->window) {
      // Replacing a session is a seek or a downward rate change. Handing the
      // exported window to the next session keeps the last frame on screen;
      // releasing it here destroys the surface and blanks the TV until the new
      // session presents its first frame.
      window_prearmed_ = true;
    }
    const SbTime now = SbTimeGetMonotonicNow();
    // A minute of presented frames proves the backend works on this device;
    // paused or buffering wall time must not reset the downgrade latch.
    if (audio_.IsAac() && session->healthy_playback_us > 60 * kSecond) {
      aac_shared_failures.store(0);
    }
    const NativeSession::Backpressure& audio = session->audio_backpressure;
    const NativeSession::Backpressure& video = session->video_backpressure;
    const SbTime audio_active =
        audio.started == 0 ? 0 : std::max<SbTime>(0, now - audio.started);
    const SbTime video_active =
        video.started == 0 ? 0 : std::max<SbTime>(0, now - video.started);
    TraceEssential("unloaded generation=%llu accepted=%d audio={retries=%u bursts=%u pressure_us=%lld max_us=%lld full=%u pending=%u} video={retries=%u bursts=%u pressure_us=%lld max_us=%lld full=%u pending=%u max_queue=%zu/%zu}",
          static_cast<unsigned long long>(session->generation), accepted,
          audio.total_retries, audio.bursts,
          static_cast<long long>(audio.total_duration + audio_active),
          static_cast<long long>(std::max(audio.max_duration, audio_active)),
          audio.buffer_full, audio.pending, video.total_retries, video.bursts,
          static_cast<long long>(video.total_duration + video_active),
          static_cast<long long>(std::max(video.max_duration, video_active)),
          video.buffer_full, video.pending, video.max_queued_packets,
          video.max_queued_bytes);
    session.reset();
    return true;
  }

  // Segment start used by Load/ptsToDecode. A retargeted seek starts at the
  // snapped keyframe; otherwise the requested seek target is unchanged.
  SbTime SessionStart() const {  // mutex held
    return snapped_ ? retarget_.start_us() : target_;
  }

  // The exported video window, its fullscreen configuration and the foreground
  // hand-off cost hundreds of milliseconds on this firmware. Arm them while the
  // seek retarget scans the GOP so they overlap that wait instead of delaying
  // the first picture after the seek.
  bool PrearmVideoWindow() {  // worker thread, no mutex held
    int width, height;
    {
      Guard guard(mutex_);
      if (window_prearmed_) return true;
      if (!retarget_.active() || !first_video_ || stopping_ || !error_.empty())
        return false;
      width = width_;
      height = height_;
    }
    if (width <= 0 || height <= 0) return false;
    // The SDL and compositor calls must NOT hold the owner mutex: the player
    // thread would block in Write for the same interval this overlaps.
    ApplicationSdl* sdl = ApplicationSdl::Get();
    if (!sdl->AcquireExportedVideoWindow()) return false;
    sdl->SetVideoPaused(true);
    sdl->SetVideoResolution(width, height);
    sdl->ConfigureFullscreenVideo();
    Guard guard(mutex_);
    window_prearmed_ = true;
    window_width_ = width;
    window_height_ = height;
    return true;
  }

  // Releases the leading packets of a seek GOP that starts too early for the
  // native session and reports whether Start() may create the session yet.
  bool AcquireSeekStart(uint64_t generation) {  // worker thread
    Guard guard(mutex_);
    if (state_.generation() != generation) return false;
    if (!error_.empty() || stopping_) return false;
    if (!retarget_.active()) return true;
    const auto result =
        retarget_.Step(&state_, generation, SbTimeGetMonotonicNow());
    switch (result.action) {
      case StarfishSeekRetargetResult::Action::kStart:
        snapped_ = true;
        SyncRetargetedFirstPackets();
        TraceRetarget(generation, true);
        return true;
      case StarfishSeekRetargetResult::Action::kDirect:
        // The demuxer restarted within the window: record the outcome so every
        // seek has one line and "no snap needed" is not confused with silence.
        TraceRetarget(generation, false);
        return true;
      case StarfishSeekRetargetResult::Action::kGiveUp:
        TraceRetarget(generation, false);
        // Keep the exact target and decode the retained GOP at native 1x.
        // The requested rate is applied in place once the new session loads.
        // No packets were discarded by the unsuccessful retarget scan.
        return true;
      default:
        return false;
    }
  }

  // first_audio_pts_/first_video_pts_ describe the packets the session will
  // actually receive, so Load planning and the epoch use the snapped stream.
  void SyncRetargetedFirstPackets() {  // mutex held
    const auto audio = state_.Peek(Stream::kAudio, 1);
    if (!audio.empty()) { first_audio_pts_ = audio.front().pts_us; audio_origin_ = false; }
    const auto video = state_.Peek(Stream::kVideo, 1);
    if (!video.empty()) first_video_pts_ = video.front().pts_us;
    if (snapped_) current_ = SessionStart();
  }

  void TraceRetarget(uint64_t generation, bool snapped) {  // mutex held
    const auto& stats = retarget_.stats();
    Trace("seek-retarget generation=%llu snapped=%d target_us=%lld keyframe_us=%lld start_us=%lld skipped_video=%u skipped_audio=%u given_up=%d",
          static_cast<unsigned long long>(generation), snapped,
          static_cast<long long>(target_), static_cast<long long>(snapped ? stats.keyframe_us : 0),
          static_cast<long long>(snapped ? retarget_.start_us() : target_),
          stats.video_packets, stats.audio_packets, stats.given_up);
  }

  // A NativeSession is created from a keyframe-anchored start point: a seek
  // plans it from the snapped keyframe near the target, a reload for exactly 1x
  // restarts at the presented position from the retained GOP, and a player's
  // first start uses the demuxer's own first packets. The retained exported
  // window is handed over instead of released, so replacing a session does not
  // destroy the surface. Every other rate change stays in place: SetPlayRate
  // changes the speed without flushing input, keeping the session, its clock
  // and its window.
  std::unique_ptr<NativeSession> Start(uint64_t generation,
                                       std::unique_ptr<RateReload> reload = nullptr) {
    StarfishSharedSessionPlan plan;
    SbTime target, first_audio, first_video;
    int width, height;
    unsigned bits;
    bool hdr, snapped, prearmed, restart, origin;
    std::deque<NativeSession::Replay::Entry> restart_audio, restart_video;
    {
      Guard guard(mutex_);
      if (!first_audio_ || !first_video_ || !error_.empty() ||
          state_.generation() != generation) return nullptr;
      snapped = snapped_;
      origin = audio_origin_;
      // Ownership of a pre-armed window transfers to the session only once the
      // session exists; clearing the flag earlier would orphan it whenever the
      // plan below rejects the start.
      prearmed = window_prearmed_;
      restart = bool(reload);
      if (restart) {
        // Reload at the presented position from the retained GOP, discarding
        // exactly the audio before that position without shifting the clock.
        first_audio = reload->audio.front().packet.pts_us;
        first_video = reload->video.front().packet.pts_us;
        target = reload->target;
        const bool planned = audio_.PlanRestart(first_audio, first_video,
                                                target, &plan);
        if (!planned) {
          FailLocked("invalid shared A/V rate restart");
          return nullptr;
        }
      } else {
        target = SessionStart();
        first_audio = first_audio_pts_; first_video = first_video_pts_;
      }
      width = width_; height = height_; bits = video_bits_; hdr = video_hdr_;
      if (!restart) {
        const bool planned = audio_.Plan(first_audio, first_video, target,
                                         audio_origin_, &plan);
        if (!planned) {
          FailLocked("cannot plan shared session restart: timestamp/pre-roll outside supported range");
          return nullptr;
        }
      }
      BackgroundAudioReset();
      current_ = target;
      applied_rate_ = 1;
      playing_ = have_frame_ = false;
      // A committed reload already belongs to this worker. A concurrent Seek
      // can invalidate its generation, but cannot clear storage being moved.
      if (restart) {
        restart_audio = std::move(reload->audio);
        restart_video = std::move(reload->video);
      }
    }
    std::unique_ptr<NativeSession> session(new NativeSession(generation));
    session->plan = plan;
    session->position_anchor_us = current_;
    session->position_anchor_time = SbTimeGetMonotonicNow();
    session->applied_anchor_rate = 1;
    session->position_anchor_paused = false;
    session->initial_play_pending = RateReplayEnabled() && !restart && origin &&
                                 target == 0 && first_video == 0;
    session->seek_progress = snapped;
    session->rate = 1;  // a reloaded native session always starts at 1x
    if (restart) {
      session->audio_replay = std::move(restart_audio);
      session->video_replay = std::move(restart_video);
      session->replaying = true;
      // The reloaded session starts empty, so retained packets are replayed
      // into it and also seed the history for any later Normal reload.
      for (const auto& entry : session->audio_replay)
        session->audio_history.Accept(entry.packet, false, target);
      for (const auto& entry : session->video_replay)
        session->video_history.Accept(entry.packet, entry.keyframe, target);
      Guard guard(mutex_);
      if (state_.generation() == generation) state_.NativeFlushed();
      session->ended.store(false);
      Trace("rate-reloaded generation=%llu target_us=%lld audio=%lld video=%lld repeat_us=%lld",
            static_cast<unsigned long long>(generation),
            static_cast<long long>(target), static_cast<long long>(first_audio),
            static_cast<long long>(first_video),
            static_cast<long long>(target > first_video ? target - first_video : 0));
    }
    session->video_configuration.Update(width, height, hdr, bits, true);
    session->api.reset(new StarfishMediaAPIs());
    session->window = prearmed || ApplicationSdl::Get()->AcquireExportedVideoWindow();
    if (!session->window) {
      FailSession(*session, "cannot acquire shared A/V video window"); return nullptr;
    }
    if (prearmed) {
      // The session takes the reference the previous one handed back, so the
      // surface never disappears. Reconfigure only when the size changed, and
      // leave the paused state alone so the last frame stays visible.
      Guard guard(mutex_);
      window_prearmed_ = false;
      if (width != window_width_ || height != window_height_) {
        ApplicationSdl::Get()->SetVideoResolution(width, height);
        ApplicationSdl::Get()->ConfigureFullscreenVideo();
        window_width_ = width;
        window_height_ = height;
      }
    } else {
      ApplicationSdl::Get()->SetVideoPaused(true);
      ApplicationSdl::Get()->SetVideoResolution(width, height);
      ApplicationSdl::Get()->ConfigureFullscreenVideo();
      Guard guard(mutex_);
      window_width_ = width;
      window_height_ = height;
    }
    const std::string window = ApplicationSdl::Get()->GetExportedWindowId();
    const std::string window_field =
        window.empty() ? std::string() : "\"windowId\":\"" + window + "\",";
    const char* env_app_id = std::getenv("APPID");
    const char* app_id =
        (env_app_id && *env_app_id) ? env_app_id : "youtube.leanback.v4";
    const char* codec_name = CodecName(video_codec_);
    const int max_width = video_codec_ == kSbMediaVideoCodecH264 ? 1920 : 3840;
    const int max_height = video_codec_ == kSbMediaVideoCodecH264 ? 1080 : 2160;
    // Window ID is generated by SDL; APPID is set by webOS Application Manager.
    // Audio config: Opus feeds its patched OpusHead through opusInfo; AAC
    // feeds the AudioSpecificConfig through aacInfo (verified on webOS 6.5.3).
    // Optional members carry their own leading comma; the shared template
    // closes contents exactly once, including plain AC3/AC3 PLUS.
    std::string audio_codec_field;
    if (audio_.is_dolby) {
      // Kodi and Plyn use AC3 / AC3 PLUS with raw syncframes. Plyn's
      // shared A/V payload needs no synthetic stream header for Dolby.
      if (audio_.HasAtmos()) audio_codec_field = ",\"immersive\":\"ATMOS\"";
      TraceEssential("Dolby native Load codec=%s channels=%d rate=%d atmos=%d",
                     audio_.NativeCodec(), audio_.dolby_channels,
                     audio_.dolby_rate, audio_.HasAtmos());
    } else if (audio_.is_iamf) {
      // libpf reads iamfInfo like opusInfo, with the rate in kHz. Every sample
      // starts with its descriptors, so streamHeader is not needed. The decoder
      // takes the real layout from the descriptors; Chromium's MP4 parser, also
      // part of LG's web engine, always reports IAMF as 48 kHz stereo.
      audio_codec_field = ",\"iamfInfo\":{\"channels\":2,\"sampleRate\":48}";
    } else if (audio_.is_opus) {
      audio_codec_field = FormatString(
          ",\"opusInfo\":{\"channels\":%u,\"sampleRate\":48,\"streamHeader\":\"%s\"}",
          unsigned(plan.opus.header[9]),
          Base64(plan.opus.header.data(), plan.opus.header.size()).c_str());
    } else {
      audio_codec_field = FormatString(
          ",\"aacInfo\":{\"format\":\"AAC\",\"channels\":%u,\"frequency\":%u,"
          "\"profile\":%u,\"streamHeader\":\"%s\"}",
          plan.aac.channels, plan.aac.sample_rate, plan.aac.profile,
          Base64(plan.aac.asc.data(), plan.aac.asc.size()).c_str());
    }
    const std::string payload = FormatString(
        "{\"args\":[{\"mediaTransportType\":\"BUFFERSTREAM\",\"option\":{"
        "\"appId\":\"%s\",%s%s\"queryPosition\":false,"
        "\"externalStreamingInfo\":{\"contents\":{\"format\":\"RAW\",\"provider\":\"Chrome\","
        "\"codec\":{\"video\":\"%s\",\"audio\":\"%s\"},"
        // No videoFpsValue/videoFpsScale: a fixed 60/1 made webOS 11.2 drop
        // frames at every rate other than 1x; the stock starter sends none.
        "\"esInfo\":{\"pauseAtDecodeTime\":false,\"seperatedPTS\":true,\"ptsToDecode\":%lld,"
        "\"videoWidth\":%d,\"videoHeight\":%d}"
        "%s},"
        "\"restartStreaming\":false,\"totalStreamSize\":256,\"bufferingCtrInfo\":{"
        "\"srcBufferLevelAudio\":{\"minimum\":1024,\"maximum\":1048576},"
        "\"srcBufferLevelVideo\":{\"minimum\":1024,\"maximum\":8388608}}},"
        "\"adaptiveStreaming\":{\"audioOnly\":false,\"adaptiveResolution\":true,"
        "\"maxWidth\":%d,\"maxHeight\":%d,\"maxFrameRate\":60},"
        // Client-side trick play: SetPlayRate changes speed in place instead of
        // flushing compressed input, matching the stock pipeline configuration.
        "\"forcedPrerollOnPause\":true,\"seekMode\":\"keep-rate\","
        "\"transmission\":{\"trickType\":\"client-side\"}}}]}",
        app_id, window_field.c_str(),
        audio_.IsNativeBitstream() ? "\"needAudio\":true," : "", codec_name,
        audio_.NativeCodec(),
        static_cast<long long>(plan.target_native_us * 1000), width, height,
        audio_codec_field.c_str(),
        max_width, max_height);
    Trace("load generation=%llu codec=%s size=%dx%d bits=%u hdr=%d target_us=%lld audio_us=%lld video_us=%lld epoch_us=%lld discard_samples=%u",
          static_cast<unsigned long long>(generation), codec_name, width, height, bits, hdr,
          static_cast<long long>(target),
          static_cast<long long>(first_audio), static_cast<long long>(first_video),
          static_cast<long long>(plan.epoch_us), plan.discard_samples);
    session->api->notifyForeground();
    ApplicationSdl::Get()->SetStarfishMediaId(session->api->getMediaID());
    if (!session->api->Load(payload.c_str(), NativeSession::Callback, session.get()))
      FailSession(*session, "shared Starfish Load rejected");
    // Even rejected Load may have installed callbacks: caller always unloads.
    return session;
  }

  void TapVisualizerAudio(const State::Packet& packet) {
    // The local visualizer only decodes Opus/AAC; Dolby and IAMF stay compressed.
    if (audio_.IsNativeBitstream()) return;
    BackgroundAudioPacket(audio_.is_opus,
        audio_.is_opus ? audio_.opus.header[9] : audio_.aac.channels,
        audio_.aac.asc.data(), audio_.aac.asc.size(),
        packet.buffer->data(), packet.bytes, packet.pts_us);
  }

  void Feed(NativeSession& session, Stream stream) {
    if (session.native_unloaded || !session.api) return;
    if (stream == Stream::kAudio) {
      const uint32_t revision = BackgroundAudioRevision();
      if (revision && session.visualizer_revision != revision) {
        Guard guard(mutex_);
        if (state_.generation() != session.generation) return;
        session.visualizer_revision = revision;
        // Prime with already accepted compressed audio near presentation time.
        // This is a bounded copy, without changing replay or native feed state.
        session.audio_history.VisitAudio(current_, 512, [this, revision](const State::Packet& packet) {
          if (BackgroundAudioRevision() == revision) TapVisualizerAudio(packet);
        });
      }
    }
    for (unsigned i = 0; i < 8 && Current(session.generation); ++i) {
      State::FeedTicket ticket{};
      auto& replay = stream == Stream::kAudio ? session.audio_replay : session.video_replay;
      const bool replay_packet = session.replaying;
      {
        Guard guard(mutex_);
        if (replay_packet) {
          if (replay.empty()) return;
          ticket.generation = session.generation;
          ticket.stream = stream;
          ticket.packet = replay.front().packet;
        } else if (!state_.NextFeed(stream, &ticket)) return;
        // Keep the same bound during recovery. Log hits rather than hiding a
        // possible clock/feed deadlock by allowing unbounded lookahead.
        if (ticket.packet.pts_us > current_ + 5 * kSecond) {
          ++(stream == Stream::kAudio ? session.audio_limit_hits : session.video_limit_hits);
          return;
        }
      }
      if (ticket.generation != session.generation) return;
      if (stream == Stream::kVideo) {
        const auto& info = ticket.packet.buffer->video_sample_info();
        const int old_width = session.video_configuration.width();
        const int old_height = session.video_configuration.height();
        const auto configuration_result = session.video_configuration.Update(
            info.frame_width, info.frame_height,
            IsHdrTransfer(info.color_metadata.transfer),
            info.color_metadata.bits_per_channel, info.is_key_frame);
        if (configuration_result == StarfishVideoConfiguration::UpdateResult::
                                        kResolutionChanged) {
          if (!audio_.IsNativeBitstream()) session.resolution_volume_pending = true;
          ApplicationSdl::Get()->SetVideoResolution(info.frame_width,
                                                    info.frame_height);
          ApplicationSdl::Get()->ConfigureFullscreenVideo();
          Trace("resolution-change generation=%llu old=%dx%d new=%dx%d pts_us=%lld",
                static_cast<unsigned long long>(session.generation), old_width,
                old_height, info.frame_width, info.frame_height,
                static_cast<long long>(ticket.packet.pts_us));
        } else if (configuration_result !=
                   StarfishVideoConfiguration::UpdateResult::kUnchanged) {
          FailSession(session,
                      "queued shared A/V video configuration became invalid");
          return;
        }
      }
      int64_t pts_ns;
      if (!session.plan.ToNativeNanoseconds(ticket.packet.pts_us, &pts_ns)) {
        FailSession(session, "packet predates shared epoch or overflows native PTS"); return;
      }
      const auto payload = FormatString(
          "{\"bufferAddr\":\"%p\",\"bufferSize\":%zu,\"pts\":%lld,\"esData\":%d}",
          static_cast<const void*>(ticket.packet.buffer->data()), ticket.packet.bytes,
          static_cast<long long>(pts_ns), stream == Stream::kVideo ? 1 : 2);
      const std::string response = session.api->Feed(payload.c_str());
      const auto result = response.find("Ok") != std::string::npos ? State::FeedResult::kAccepted :
          response.find("BufferFull") != std::string::npos || response.find("Pending") != std::string::npos ?
          State::FeedResult::kRetry : State::FeedResult::kError;
      size_t queued_packets = 0;
      size_t queued_bytes = 0;
      {
        Guard guard(mutex_);
        if (state_.generation() != session.generation) return;
        if (replay_packet) {
          // Replayed packets have already left the application queue. Never
          // complete a normal feed ticket or pop a newly queued packet here.
          if (result == State::FeedResult::kAccepted) replay.pop_front();
        } else {
          if (!state_.CompleteFeed(ticket, result)) return;
          if (result == State::FeedResult::kAccepted) {
            auto& history = stream == Stream::kAudio ? session.audio_history : session.video_history;
            history.Accept(ticket.packet, stream == Stream::kVideo &&
                           ticket.packet.buffer->video_sample_info().is_key_frame, current_);
          }
        }
        if (result == State::FeedResult::kAccepted && stream == Stream::kAudio &&
            BackgroundAudioActive() &&
            BackgroundAudioRevision() == session.visualizer_revision) {
          // Best-effort copy only after Starfish accepts the packet. Never
          // decode on this thread, and never affect native Feed accounting.
          TapVisualizerAudio(ticket.packet);
        }
        if (result == State::FeedResult::kError) FailLocked("shared Starfish Feed rejected");
        queued_packets = state_.queued_packets(stream);
        queued_bytes = state_.queued_bytes(stream);
      }
      NativeSession::Backpressure& pressure =
          stream == Stream::kAudio ? session.audio_backpressure
                                   : session.video_backpressure;
      const SbTime now = SbTimeGetMonotonicNow();
      if (result == State::FeedResult::kAccepted) {
        // A resolution change can reset the mixer. Wait until Starfish has
        // accepted the new video packet (including BufferFull retries).
        if (stream == Stream::kVideo && session.resolution_volume_pending) {
          session.resolution_volume_pending = false;
          session.volume_dirty.store(true);
          session.volume_reapply_frame = session.frame_count.load();
          session.volume_reapply_at = now + 250000;
        }
        (stream == Stream::kAudio ? session.audio_pts : session.video_pts) = ticket.packet.pts_us;
        const bool key = stream == Stream::kVideo && ticket.packet.buffer->video_sample_info().is_key_frame;
        if (key) session.keyframe_pts = ticket.packet.pts_us;
        if (session.rate_changed_at && session.packet_traces < 24) {
          ++session.packet_traces;
          TraceRate("feed generation=%llu stream=%s pts_us=%lld key=%d replay=%d queued=%zu/%zu",
                    static_cast<unsigned long long>(session.generation),
                    stream == Stream::kAudio ? "audio" : "video",
                    static_cast<long long>(ticket.packet.pts_us), key, replay_packet,
                    queued_packets, queued_bytes);
        }
        (stream == Stream::kAudio ? session.audio_fed : session.video_fed) = true;
        if (pressure.started != 0) {
          const SbTime duration = std::max<SbTime>(0, now - pressure.started);
          pressure.total_duration += duration;
          pressure.max_duration = std::max(pressure.max_duration, duration);
          pressure.started = 0;
        }
      } else if (result == State::FeedResult::kRetry) {
        const bool buffer_full =
            response.find("BufferFull") != std::string::npos;
        ++pressure.total_retries;
        buffer_full ? ++pressure.buffer_full : ++pressure.pending;
        pressure.max_queued_packets =
            std::max(pressure.max_queued_packets, queued_packets);
        pressure.max_queued_bytes =
            std::max(pressure.max_queued_bytes, queued_bytes);
        if (pressure.started == 0) {
          pressure.started = now;
          ++pressure.bursts;
        }
        // The limiter deliberately persists across recovered bursts. At UHD,
        // logging the start and end of every short BufferFull interval can use
        // the entire process trace budget before a seek, transition or EOS.
        if (pressure.last_trace == 0) pressure.last_trace = now;
        if (now - pressure.last_trace >= 60 * kSecond) {
          const SbTime active = std::max<SbTime>(0, now - pressure.started);
          pressure.last_trace = now;
          Trace("feed-backpressure-summary generation=%llu stream=%s window_retries=%u total_retries=%u window_bursts=%u total_bursts=%u active_us=%lld pressure_us=%lld max_us=%lld queued=%zu/%zu peak=%zu/%zu full=%u pending=%u",
                static_cast<unsigned long long>(session.generation),
                stream == Stream::kAudio ? "audio" : "video",
                pressure.total_retries - pressure.traced_retries,
                pressure.total_retries,
                pressure.bursts - pressure.traced_bursts, pressure.bursts,
                static_cast<long long>(active),
                static_cast<long long>(pressure.total_duration + active),
                static_cast<long long>(std::max(pressure.max_duration, active)),
                queued_packets, queued_bytes, pressure.max_queued_packets,
                pressure.max_queued_bytes, pressure.buffer_full,
                pressure.pending);
          pressure.traced_retries = pressure.total_retries;
          pressure.traced_bursts = pressure.bursts;
        }
        return;
      }
    }
  }

  void RateSnapshot(NativeSession& session, const char* reason) {
    Guard guard(mutex_);
    State::FeedTicket audio{}, video{};
    const bool have_audio = state_.NextFeed(Stream::kAudio, &audio);
    const bool have_video = state_.NextFeed(Stream::kVideo, &video);
    TraceRate("%s generation=%llu requested=%.6g applied=%.6g current_us=%lld frames=%llu frame_ns=%lld last_audio=%lld last_video=%lld last_key=%lld next_audio=%lld next_video=%lld next_key=%d queue_a=%zu/%zu queue_v=%zu/%zu limit_a=%llu limit_v=%llu replay_a=%zu replay_v=%zu replay_next_a=%lld replay_next_v=%lld retries_a=%u retries_v=%u events=%llu last_event=%d event_value=%lld",
      reason, static_cast<unsigned long long>(session.generation), rate_, session.rate,
      static_cast<long long>(current_), static_cast<unsigned long long>(session.frame_count.load()),
      static_cast<long long>(session.frame_ns.load()), static_cast<long long>(session.audio_pts),
      static_cast<long long>(session.video_pts), static_cast<long long>(session.keyframe_pts),
      static_cast<long long>(have_audio ? audio.packet.pts_us : -1),
      static_cast<long long>(have_video ? video.packet.pts_us : -1),
      have_video && video.packet.buffer->video_sample_info().is_key_frame,
      state_.queued_packets(Stream::kAudio), state_.queued_bytes(Stream::kAudio),
      state_.queued_packets(Stream::kVideo), state_.queued_bytes(Stream::kVideo),
      static_cast<unsigned long long>(session.audio_limit_hits),
      static_cast<unsigned long long>(session.video_limit_hits),
      session.audio_replay.size(), session.video_replay.size(),
      static_cast<long long>(session.audio_replay.empty() ? -1 : session.audio_replay.front().packet.pts_us),
      static_cast<long long>(session.video_replay.empty() ? -1 : session.video_replay.front().packet.pts_us),
      session.audio_backpressure.total_retries, session.video_backpressure.total_retries,
      static_cast<unsigned long long>(session.event_count.load()), session.last_event.load(),
      static_cast<long long>(session.last_event_value.load()));
  }

  // Claim once, immediately before Unload. A newer request or seek invalidates
  // queued work. After commitment, later requests are handled by the replacement
  // session: synchronous vendor calls cannot be cancelled midway through Unload.
  std::unique_ptr<RateReload> TakeRateReload(uint64_t generation) {
    Guard guard(mutex_);
    auto reload = std::move(pending_reload_);
    if (!reload || reload->generation != generation ||
        generation != state_.generation() || reload->revision != request_revision_ ||
        std::fabs(rate_ - 1) >= 0.0001 || paused_ || stopping_ || !error_.empty()) return nullptr;
    return reload;
  }

  // False ends this worker step before Play/EOS: stale work, error, or reload.
  bool UpdatePlaybackRate(NativeSession& session, bool loaded, bool paused,
                          double rate, SbTime now) {
    using Transition = StarfishRateTransition;
    Transition::Input input;
    input.loaded = loaded; input.paused = paused;
    input.requested = rate; input.applied = session.rate;
    input.now_us = now; input.frame_ns = session.frame_ns.load();
    input.presented = session.frame_count.load() >= 2 &&
        input.frame_ns / 1000 >= session.plan.target_native_us + 200000;
    SbTime position = 0;
    bool audio_ok = false, video_ok = false;
    {
      Guard guard(mutex_);
      if (state_.generation() != session.generation ||
          rate_ != rate || paused != (paused_ || rate_ == 0)) return false;
      if (state_.ended() || session.ended.load()) {
        input.paused = true;
        session.rate_transition.Decide(input);
        return true;
      }
      input.revision = request_revision_;
      position = current_;
      input.input_drained = audio_eos_ && video_eos_ && !session.replaying &&
          state_.queued_packets(Stream::kAudio) == 0 &&
          state_.queued_packets(Stream::kVideo) == 0;
      if (loaded && !paused && rate > 0 && std::fabs(rate - session.rate) > 0.0001) {
        audio_ok = session.audio_history.Covers(position);
        video_ok = session.video_history.Covers(position);
        const bool replay_ok = audio_ok && video_ok && RateReplayEnabled();
        StarfishSharedSessionPlan plan;
        input.restart_usable = replay_ok && std::fabs(rate - 1) < 0.0001 &&
            audio_.PlanRestart(session.audio_history.first_pts(),
                               session.video_history.first_pts(),
                               position, &plan);
      }
    }
    const bool was_waiting = session.rate_transition.waiting();
    // Stock pipeline behaviour: with client-side trick play SetPlayRate changes
    // the speed in place, without flushing compressed input. Apply it directly;
    // the replay/reload policy below stays as the fallback for a rejected call.
    if (loaded && !paused && rate > 0 && std::fabs(rate - session.rate) > 0.0001) {
      {
        Guard guard(mutex_);
        if (state_.generation() != session.generation ||
            rate_ != rate || paused != (paused_ || rate_ == 0)) return false;
        if (state_.ended() || session.ended.load()) {
          input.paused = true;
          session.rate_transition.Decide(input);
          return true;
        }
      }
      const auto payload = FormatString("{\"playRate\":%.4f,\"audioOutput\":true}", rate);
      if (session.api->SetPlayRate(payload.c_str())) {
        const double previous = session.rate;
        session.rate = rate;
        session.rate_changed_at = now;
        session.next_rate_trace = now;
        session.rate_frame = session.frame_ns.load();
        TraceRate("rate-inplace generation=%llu from=%.6g to=%.6g",
                  static_cast<unsigned long long>(session.generation), previous, rate);
        return true;
      }
      TraceRate("rate-inplace-rejected generation=%llu requested=%.6g",
                static_cast<unsigned long long>(session.generation), rate);
    }
    const auto action = session.rate_transition.Decide(input);
    if (action == Transition::Action::kKeep) return true;
    if (action == Transition::Action::kWait) {
      if (!was_waiting)
        TraceRate("rate-deferred generation=%llu requested=%.6g current_us=%lld audio_covered=%d video_covered=%d frames=%llu",
                  static_cast<unsigned long long>(session.generation), rate,
                  static_cast<long long>(position), audio_ok, video_ok,
                  static_cast<unsigned long long>(session.frame_count.load()));
      return true;
    }
    if (action == Transition::Action::kFailNoProgress) {
      Guard guard(mutex_);
      if (state_.generation() != session.generation || request_revision_ != input.revision ||
          rate_ != rate || paused_ || stopping_) return false;
      if (state_.ended() || session.ended.load()) return true;
      TraceEssential("rate-transition-unavailable generation=%llu requested=%.6g applied=%.6g audio_covered=%d video_covered=%d frames=%llu",
                     static_cast<unsigned long long>(session.generation), rate, session.rate,
                     audio_ok, video_ok,
                     static_cast<unsigned long long>(session.frame_count.load()));
      FailLocked("shared A/V rate transition made no presentation progress for 5 seconds; recreate player");
      return false;
    }

    // Every rejected non-Normal request keeps the applied rate and is retried
    // in place on the next worker step; replaying consumed input would be
    // wrong because a successful call no longer flushes the pipeline.
    if (action != Transition::Action::kReloadNormal) return true;
    RateSnapshot(session, "before-rate");
    std::deque<NativeSession::Replay::Entry> audio, video;
    {
      Guard guard(mutex_);
      if (state_.generation() != session.generation || request_revision_ != input.revision ||
          rate_ != rate || paused_ || stopping_ || !error_.empty()) return false;
      if (state_.ended() || session.ended.load()) return true;
      // Only a Normal reload needs owning snapshots; it starts a new pipeline.
      if (!session.audio_history.Snapshot(position, &audio) ||
          !session.video_history.Snapshot(position, &video)) return false;
      std::unique_ptr<RateReload> reload(new RateReload);
      reload->generation = session.generation;
      reload->revision = input.revision;
      reload->target = position;
      reload->audio = std::move(audio); reload->video = std::move(video);
      pending_reload_ = std::move(reload);
      TraceRate("rate-reload generation=%llu from=%.6g current_us=%lld audio=%zu video=%zu",
                static_cast<unsigned long long>(session.generation), session.rate,
                static_cast<long long>(position), pending_reload_->audio.size(),
                pending_reload_->video.size());
      return false;
    }
  }

  void Step(NativeSession& session) {
    if (session.failed.load()) {
      FailSession(session, FormatString("shared Starfish error type=%d value=%lld", session.error_type.load(),
                        static_cast<long long>(session.error_value.load()))); return;
    }
    bool paused, hdr_expected;
    double rate, volume;
    uint64_t volume_revision;
    std::string hdr_payload;
    {
      Guard guard(mutex_);
      paused = paused_ || rate_ == 0; rate = rate_; volume = volume_;
      volume_revision = volume_revision_;
      hdr_expected = video_hdr_; hdr_payload = hdr_payload_;
    }
    // Feed while initially paused too, so the worker can finish preroll without
    // an unsolicited Play. Never Play just to obtain LOADCOMPLETED/first frame.
    Feed(session, Stream::kAudio); Feed(session, Stream::kVideo);
    if (session.replaying && session.audio_replay.empty() && session.video_replay.empty()) {
      session.replaying = false;
      RateSnapshot(session, "replay-drained");
    }
    if (!Current(session.generation)) return;
    {
      Guard guard(mutex_);
      if (state_.generation() != session.generation) return;
      ready_ = session.audio_fed && session.video_fed;
    }
    const auto now = SbTimeGetMonotonicNow();
    const bool loaded =
        !session.native_unloaded && session.api && session.loaded.load();
    if (loaded && !session.was_loaded)
      Trace("load-completed generation=%llu", static_cast<unsigned long long>(session.generation));
    if (loaded && hdr_expected && hdr_payload.empty() && !session.hdr_auto_logged) {
      session.hdr_auto_logged = true;
      Trace("HDR metadata unavailable generation=%llu; using elementary-stream detection",
            static_cast<unsigned long long>(session.generation));
    } else if (loaded && !hdr_payload.empty() &&
               hdr_payload != session.applied_hdr_payload) {
      const auto status =
          TrySetStarfishHdrInfo(session.api.get(), hdr_payload.c_str());
      session.applied_hdr_payload = hdr_payload;
      if (status != StarfishSetHdrInfoStatus::kUnavailable) {
        Trace("HDR metadata generation=%llu accepted=%d",
              static_cast<unsigned long long>(session.generation),
              status == StarfishSetHdrInfoStatus::kAccepted);
      }
    }
    const uint64_t gain_revision = YtafNonDolbyGainRevision().load(std::memory_order_acquire);
    const double effective_volume = YtafEffectiveAudioVolume(volume, audio_.IsNativeBitstream());
    const auto apply_volume = [&]() {
      const auto payload = FormatString("{\"volume\":%d}", int(std::lround(effective_volume * 100)));
      if (!session.api->setVolume(payload.c_str())) {
        FailSession(session, "shared volume rejected");
        return false;
      }
      session.volume = effective_volume;
      session.volume_revision = volume_revision;
      session.gain_revision = gain_revision;
      return true;
    };
    const bool volume_requested = loaded && !audio_.IsNativeBitstream() &&
        (session.volume_dirty.exchange(false) ||
         session.volume_revision != volume_revision ||
         session.gain_revision != gain_revision);
    if (loaded && (volume_requested || effective_volume != session.volume) &&
        !apply_volume()) return;
    if (!UpdatePlaybackRate(session, loaded, paused, rate, now)) return;
    if (session.initial_play_pending && loaded && !paused && session.audio_fed &&
        session.video_fed && std::fabs(rate - session.rate) < 0.0001)
      session.initial_play_pending = false;
    const bool ended = session.ended.load();
    if (paused && !ended && session.playing) {
      if (!session.api->Pause()) { FailSession(session, "shared Pause rejected"); return; }
      session.playing = false;
      session.volume_reapply_at = 0;
      // Pause stops the decoder, but Play restores the previous trick speed
      // (verified: VDISP_SetSpeed 0 then 1750, lxadec 0 then 1000). Keep the
      // applied rate so a resume re-applies a changed request before Play
      // instead of playing the old speed while the app reports the new one.
      Trace("paused generation=%llu", static_cast<unsigned long long>(session.generation));
      ApplicationSdl::Get()->SetVideoPaused(true);
    } else if (!paused && !ended && !session.initial_play_pending &&
               session.audio_fed && session.video_fed &&
               ((!session.playing && now - session.last_play_attempt >= 250000) ||
                (loaded && !session.was_loaded))) {
      const bool first_attempt = session.last_play_attempt == 0;
      session.last_play_attempt = now;
      const uint64_t frames_before_play = session.frame_count.load();
      session.playing = session.api->Play();
      if (first_attempt || session.playing)
        Trace("play generation=%llu accepted=%d loaded=%d",
              static_cast<unsigned long long>(session.generation), session.playing, loaded);
      if (session.playing) {
        ApplicationSdl::Get()->SetVideoPaused(false);
        if (!audio_.IsNativeBitstream()) {
          // Reapply even if the cached value did not change: Play can reset
          // the firmware mixer. Wait for Load if Play was accepted earlier.
          if (loaded && !apply_volume()) return;
          session.volume_reapply_frame = frames_before_play;
          session.volume_reapply_at = now + 250000;
        }
      }
    }
    // A successful setVolume before Play may also be lost asynchronously
    // while the first frame initializes. Retry once on frame progress or
    // after 250 ms if no frame arrives; never continuously write the mixer.
    if (loaded && !ended && session.playing && session.volume_reapply_at &&
        (session.frame_count.load() > session.volume_reapply_frame ||
         now >= session.volume_reapply_at)) {
      if (!apply_volume()) return;
      session.volume_reapply_at = 0;
    }
    session.was_loaded = loaded;
    const int64_t frame_ns = session.frame_ns.load();
    const bool new_frame = frame_ns >= 0 && frame_ns != session.last_frame;
    if (new_frame) {
      if (session.rate_changed_at && session.rate_frame >= 0 && frame_ns > session.rate_frame) {
        RateSnapshot(session, "rate-frame-progress");
        session.rate_frame = -1;
      }
      if (session.last_frame < 0)
        Trace("first-frame generation=%llu native_ns=%lld presentation_us=%lld",
              static_cast<unsigned long long>(session.generation), static_cast<long long>(frame_ns),
              static_cast<long long>(frame_ns / 1000 - session.plan.epoch_us));
      // Credit only time between presented frames while playing: pause and
      // buffering gaps must not reset the AAC downgrade latch.
      if (audio_.IsAac() && !paused) {
        if (session.last_healthy_frame >= 0) {
          const SbTime gap = now - session.last_healthy_frame;
          if (gap <= kSecond) session.healthy_playback_us += gap;
        }
        session.last_healthy_frame = now;
      }
      session.last_progress = now; session.last_frame = frame_ns;
    }
    if (paused) session.last_progress = now;
    if (session.seek_progress && session.seek_traces < 4 &&
        now >= session.next_seek_trace) {
      ++session.seek_traces;
      session.next_seek_trace = now + kSecond;
      Trace("seek-progress generation=%llu frames=%llu presentation_us=%lld native_ns=%lld",
            static_cast<unsigned long long>(session.generation),
            static_cast<unsigned long long>(session.frame_count.load()),
            static_cast<long long>(session.frame_ns.load() < 0 ? -1 :
                                   session.frame_ns.load() / 1000 - session.plan.epoch_us),
            static_cast<long long>(session.frame_ns.load()));
    }
    if (session.rate_changed_at && now >= session.next_rate_trace &&
        now - session.rate_changed_at <= 21 * kSecond) {
      RateSnapshot(session, "rate-progress");
      session.next_rate_trace = now + kSecond;
    }
    // Devel-only drift diagnostics: one snapshot per 10 s of playback.
    if (!paused && !ended && now >= session.next_position_trace) {
      const bool first = session.next_position_trace == 0;
      session.next_position_trace = now + 10 * kSecond;
      if (!first) RateSnapshot(session, "position");
    }
    bool submit_eos = false;
    {
      Guard guard(mutex_);
      if (state_.generation() != session.generation) return;
      playing_ = session.playing;
      applied_rate_ = session.rate;
      // AAC-only: decode-ahead starvation was observed on AAC livestreams.
      // Opus keeps the timing from #89, so its seeking, buffering and rate
      // behavior is unchanged; anchors stay unused for Opus.
      if (!audio_.is_opus) {
        if (paused != session.position_anchor_paused) {
          // Pause freezes the presentation; resume re-anchors at the frozen
          // position so the projection restarts from there at the new rate.
          session.position_anchor_paused = paused;
          session.applied_anchor_rate = session.rate;
          session.position_anchor_us = current_;
          session.position_anchor_time = now;
        } else if (std::fabs(session.rate - session.applied_anchor_rate) > 0.0001) {
          session.applied_anchor_rate = session.rate;
          session.position_anchor_us = current_;
          session.position_anchor_time = now;
        }
      }
      if (new_frame) {
        const SbTime frame_position_us = frame_ns / 1000 - session.plan.epoch_us;
        if (audio_.is_opus) {
          // Opus keeps the pre-existing clock: every FRAMEREADY moves the
          // media time.
          current_ = std::max(current_, frame_position_us);
        } else if (!paused) {
          // AAC media time follows the projected presentation instead of
          // decode-ahead FRAMEREADY reports. Trusting those made the webapp
          // see the buffered end, stop appending and starve the session into
          // the stall watchdog. A paused pipeline does not advance.
          const SbTime expected_us = session.position_anchor_us +
              static_cast<SbTime>((now - session.position_anchor_time) *
                                  session.rate);
          const SbTime bound = expected_us + kStarfishPositionSlackUs;
          if (frame_position_us <= bound) {
            // Real presentation evidence: trust it and re-anchor on it.
            if (frame_position_us > current_) current_ = frame_position_us;
            session.position_anchor_us = std::max(current_, frame_position_us);
            session.position_anchor_time = now;
          } else if (bound > current_) {
            // Decode-ahead report: advance only to the projected bound.
            current_ = bound;
            session.position_anchor_us = bound;
            session.position_anchor_time = now;
          }
        }
        have_frame_ = true; frame_time_ = now;
      }
      BackgroundAudioClock(current_, session.playing && !paused &&
                           !state_.ended() && error_.empty());
      submit_eos = !session.replaying && state_.ReadyToSubmitEos();
    }
    if (submit_eos && session.api) {
      const bool accepted = session.api->pushEOS();
      TraceEssential("push-eos generation=%llu accepted=%d",
            static_cast<unsigned long long>(session.generation), accepted);
      Guard guard(mutex_);
      if (state_.generation() != session.generation) return;
      if (accepted) state_.EosSubmitted(session.generation);
      else FailLocked("shared pushEOS rejected");
    }
    if (session.ended.load()) {
      bool newly_ended = false;
      bool valid_eos = false;
      {
        Guard guard(mutex_);
        if (state_.generation() != session.generation || stopping_) return;
        if (!state_.ended()) {
          newly_ended = state_.NativeEnded(session.generation);
          if (!newly_ended)
            FailLocked("unexpected shared native EOS before input drain");
        }
        valid_eos = state_.ended();
      }
      if (newly_ended)
        TraceEssential("native-eos generation=%llu",
              static_cast<unsigned long long>(session.generation));
      if (valid_eos && session.playing && !session.native_unloaded && session.api) {
        // Starfish/uMediaServer keeps its fullscreen playback inhibit active
        // until Pause() or Unload() leaves the native PLAYING state. Keep
        // session.playing true across bounded retries; if Pause() is still
        // rejected, unload the ended native pipeline as a safe fallback.
        if (session.eos_pause_attempts == 0 ||
            now - session.last_eos_pause_attempt >=
                NativeSession::kEosPauseRetryIntervalUs) {
          if (!Current(session.generation)) return;
          ++session.eos_pause_attempts;
          session.last_eos_pause_attempt = now;
          if (session.api->Pause()) {
            session.playing = false;
            {
              Guard guard(mutex_);
              if (state_.generation() != session.generation || stopping_) return;
              playing_ = false;
            }
            Trace("eos-paused generation=%llu accepted=1 attempt=%u",
                  static_cast<unsigned long long>(session.generation),
                  session.eos_pause_attempts);
          } else if (session.eos_pause_attempts <
                     NativeSession::kMaxEosPauseAttempts) {
            Trace("eos-pause-retry generation=%llu attempt=%u/%u",
                  static_cast<unsigned long long>(session.generation),
                  session.eos_pause_attempts,
                  unsigned(NativeSession::kMaxEosPauseAttempts));
          } else {
            if (!Current(session.generation)) return;
            ApplicationSdl::Get()->SetVideoPaused(true);
            session.native_unload_attempted = true;
            session.api->notifyBackground();
            const bool accepted = session.api->Unload();
            session.unload_accepted = accepted;
            const auto deadline = SbTimeGetMonotonicNow() + 3 * kSecond;
            while (!session.unloaded.load() &&
                   SbTimeGetMonotonicNow() < deadline)
              std::this_thread::sleep_for(std::chrono::milliseconds(5));
            if (!session.unloaded.load()) {
              Trace("eos-pause-fallback-unload-timeout generation=%llu attempts=%u accepted=%d",
                    static_cast<unsigned long long>(session.generation),
                    session.eos_pause_attempts, accepted);
              FailSession(
                  session,
                  "Starfish Unload completion missing; native session quarantined until restart");
              return;
            }
            session.native_unloaded = true;
            session.loaded.store(false);
            session.was_loaded = false;
            session.playing = false;
            session.api.reset();
            {
              Guard guard(mutex_);
              if (state_.generation() != session.generation || stopping_) return;
              playing_ = false;
            }
            Trace("eos-pause-fallback-unload generation=%llu attempts=%u accepted=%d",
                  static_cast<unsigned long long>(session.generation),
                  session.eos_pause_attempts, accepted);
          }
        }
      }
      {
        Guard guard(mutex_);
        if (state_.generation() != session.generation || stopping_) return;
      }
      if (!valid_eos || !session.playing) {
        ApplicationSdl::Get()->SetVideoPaused(true);
      }
    } else if (!paused && now - session.last_progress > 20 * kSecond) {
      RateSnapshot(session, "stall");
      FailSession(session, "shared A/V presentation stalled for 20 seconds");
    }
    int z, x, y, width, height;
    {
      Guard guard(mutex_);
      if (!bounds_dirty_) return;
      bounds_dirty_ = false;
      z = z_; x = x_; y = y_; width = bounds_width_; height = bounds_height_;
    }
    if (width > 0 && height > 0)
      ApplicationSdl::Get()->HandleFrame(player_, scoped_refptr<filter::VideoFrame>(), z, x, y, width, height);
  }

  void Run() {
    std::unique_ptr<NativeSession> session;
    for (;;) {
      bool stop, failed; uint64_t generation;
      {
        Guard guard(mutex_);
        stop = stopping_; failed = !error_.empty(); generation = state_.generation();
      }
      auto reload = TakeRateReload(generation);
      if (session && (stop || failed || generation != session->generation ||
                      reload)) {
        if (!Close(session)) break;
      }
      if (stop) break;
      if (!failed && !session) {
        PrearmVideoWindow();
        if (AcquireSeekStart(generation)) session = Start(generation, std::move(reload));
      }
      if (session && Current(session->generation)) Step(*session);
      std::unique_lock<std::mutex> lock(mutex_);
      wake_.wait_for(lock, std::chrono::milliseconds(10));
    }
    // Close has either destroyed the API with live callback context or retained
    // it in quarantine. Synchronous vendor API calls themselves have no cancel
    // API; the 3-second deadline bounds callback waiting, NOT a hung API call.
  }

  const SbPlayer player_;
  const SharedAudioSelection audio_;
  const SbMediaVideoCodec video_codec_;
  const int mode_;
  mutable std::mutex mutex_;
  std::condition_variable wake_;
  State state_;
  StarfishVideoConfiguration queued_video_configuration_;
  std::thread api_thread_;
  bool stopping_ = false, paused_ = true, playing_ = false;
  bool audio_eos_ = false, video_eos_ = false, first_audio_ = false, first_video_ = false;
  bool audio_origin_ = false, ready_ = false, preroll_sent_ = false, end_sent_ = false;
  // Seek retarget state (see StarfishSeekRetarget).
  StarfishSeekRetarget<State> retarget_;
  bool snapped_ = false;
  // Protected by mutex_. Only the worker claims a validated reload.
  uint64_t request_revision_ = 0;
  std::unique_ptr<RateReload> pending_reload_;
  // The exported video window is owned by the Owner while a seek pre-arms it.
  bool window_prearmed_ = false;
  bool error_sent_ = false, have_frame_ = false, bounds_dirty_ = true;
  bool video_hdr_ = false;
  SbTime target_ = 0, current_ = 0, first_audio_pts_ = 0, first_video_pts_ = 0, frame_time_ = 0;
  SbTime input_wait_started_ = SbTimeGetMonotonicNow();
  int width_ = 0, height_ = 0, z_ = 0, x_ = 0, y_ = 0, bounds_width_ = 0, bounds_height_ = 0;
  // Resolution the retained exported window is currently configured with.
  int window_width_ = 0, window_height_ = 0;
  unsigned video_bits_ = 0;
  double rate_ = 1, applied_rate_ = 1, volume_ = 1;
  uint64_t volume_revision_ = 0;
  std::string error_;
  std::string hdr_payload_;
  filter::ErrorCB error_cb_;
  filter::PrerolledCB audio_preroll_, video_preroll_;
  filter::EndedCB audio_end_, video_end_;
};

class Audio : public filter::AudioRenderer {
 public:
  explicit Audio(Owner* owner) : owner_(owner) {}
  void Initialize(const ErrorCB& e, const PrerolledCB& p, const EndedCB& end) override {
    owner_->Initialize(Stream::kAudio, e, p, end);
  }
  void WriteSamples(const InputBuffers& buffers) override { owner_->Write(Stream::kAudio, buffers); }
  void WriteEndOfStream() override { owner_->Eos(Stream::kAudio); }
  void SetVolume(double volume) override { owner_->Volume(volume); }
  bool IsEndOfStreamWritten() const override { return owner_->EosWritten(Stream::kAudio); }
  bool IsEndOfStreamPlayed() const override { return owner_->Ended(); }
  bool CanAcceptMoreData() const override { return owner_->CanAccept(Stream::kAudio); }
 private: Owner* owner_;
};
class Video : public filter::VideoRenderer {
 public:
  explicit Video(Owner* owner) : owner_(owner) {}
  void Initialize(const filter::ErrorCB& e, const filter::PrerolledCB& p,
                  const filter::EndedCB& end) override { owner_->Initialize(Stream::kVideo, e, p, end); }
  int GetDroppedFrames() const override { return 0; }
  void WriteSamples(const player::InputBuffers& buffers) override { owner_->Write(Stream::kVideo, buffers); }
  void WriteEndOfStream() override { owner_->Eos(Stream::kVideo); }
  void Seek(SbTime) override {} // Worker calls MediaTimeProvider::Seek next: reset only once.
  bool IsEndOfStreamWritten() const override { return owner_->EosWritten(Stream::kVideo); }
  bool CanAcceptMoreData() const override { return owner_->CanAccept(Stream::kVideo); }
  void SetBounds(int z, int x, int y, int w, int h) override { owner_->Bounds(z, x, y, w, h); }
  SbDecodeTarget GetCurrentDecodeTarget() override { return kSbDecodeTargetInvalid; }
 private: Owner* owner_;
};
class Clock : public filter::MediaTimeProvider {
 public:
  explicit Clock(Owner* owner) : owner_(owner) {}
  void Play() override { owner_->Pause(false); }
  void Pause() override { owner_->Pause(true); }
  void Seek(SbTime target) override { owner_->Seek(target); }
  void SetPlaybackRate(double rate) override { owner_->Rate(rate); }
  SbTime GetCurrentMediaTime(bool* playing, bool* eos, bool* underflow, double* rate) override {
    return owner_->Time(playing, eos, underflow, rate);
  }
 private: Owner* owner_;
};
class Components : public filter::PlayerComponents {
 public:
  Components(const Factory::CreationParameters& parameters,
             const SharedAudioSelection& audio, int mode)
      : owner_(parameters, audio, mode), audio_(&owner_), video_(&owner_), clock_(&owner_) {}
  filter::AudioRenderer* GetAudioRenderer() override { return &audio_; }
  filter::VideoRenderer* GetVideoRenderer() override { return &video_; }
  filter::MediaTimeProvider* GetMediaTimeProvider() override { return &clock_; }
 private:
  Owner owner_; // outlives all adapters
  Audio audio_;
  Video video_;
  Clock clock_;
};

}  // namespace

bool TryCreateStarfishAvComponents(
    const filter::PlayerComponents::Factory::CreationParameters& parameters,
    scoped_ptr<filter::PlayerComponents>* components, std::string* error_message) {
  const int mode = SharedAvBackendMode();
  if (mode == 0) return false;
  // A still-owned or quarantined native session can retain both the exported
  // video window and the audio device. Do not start a competing legacy player
  // until the prior shared session has completed Unload (or Cobalt restarts).
  if (lease.load() == 2) {
    *error_message = "shared Starfish session quarantined; restart Cobalt";
    return true;
  }
  if (lease.load() == 1 && parameters.video_codec() != kSbMediaVideoCodecNone) {
    *error_message = "shared Starfish A/V session still active; refusing competing video player";
    return true;
  }
  const SbMediaVideoCodec video_codec = parameters.video_codec();
  // A DRM system does not rule out the shared path: the player worker lets the
  // CDM decrypt each sample before it reaches the renderers. A sample that is
  // still encrypted is rejected when it is enqueued.
  const bool opus_audio = parameters.audio_codec() == kSbMediaAudioCodecOpus;
  const bool aac_audio = parameters.audio_codec() == kSbMediaAudioCodecAac;
  const bool dolby_audio = (parameters.audio_codec() == kSbMediaAudioCodecAc3 ||
                            parameters.audio_codec() == kSbMediaAudioCodecEac3) &&
      DolbyPassthroughEnabled() && !dolby_shared_failed.load();
  const bool iamf_audio =
      parameters.audio_codec() == kSbMediaAudioCodecIamf && IamfPlaybackAvailable();
  // No other backend decodes IAMF. If the shared one declines the stream, stop
  // offering IAMF so that the next player gets another format.
  struct IamfFallbackGuard {
    bool armed;
    ~IamfFallbackGuard() { if (armed) IamfPlaybackFailed().store(true); }
  } iamf_guard{iamf_audio};
  if (
      !(opus_audio || aac_audio || dolby_audio || iamf_audio) ||
      (video_codec != kSbMediaVideoCodecH264 &&
       !(mode >= 2 && (video_codec == kSbMediaVideoCodecVp9 ||
                      video_codec == kSbMediaVideoCodecAv1))) ||
      parameters.output_mode() != kSbPlayerOutputModePunchOut) {
    Trace("existing backend (codec/output mode) audio=%d video=%d",
          parameters.audio_codec(), parameters.video_codec());
    return false;
  }
  const auto& audio = parameters.audio_sample_info();
  const auto& video = parameters.video_sample_info();
  SharedAudioSelection selection;
  if (dolby_audio) {
    // Conservative initial scope: YouTube MP4, 48 kHz stereo or 5.1.
    if (!audio.mime || !std::strstr(audio.mime, "mp4") ||
        audio.samples_per_second != 48000 ||
        (audio.number_of_channels != 2 && audio.number_of_channels != 6)) {
      TraceEssential("existing backend (unsupported Dolby config)");
      return false;
    }
    selection.is_opus = false;
    selection.is_dolby = true;
    selection.dolby_codec = parameters.audio_codec();
    selection.dolby_channels = audio.number_of_channels;
    selection.dolby_rate = audio.samples_per_second;
    selection.dolby_atmos = selection.dolby_codec == kSbMediaAudioCodecEac3 &&
        DolbyAtmosRequested(audio.mime);
  } else if (iamf_audio) {
    if (!audio.mime || !std::strstr(audio.mime, "mp4") ||
        audio.samples_per_second != 48000) {
      TraceEssential("existing backend (unsupported IAMF config)");
      return false;
    }
    selection.is_opus = false;
    selection.is_iamf = true;
  } else if (opus_audio) {
    if (!audio.mime || !std::strstr(audio.mime, "webm") ||
        !StarfishOpusConfig::Parse(audio.audio_specific_config,
            audio.audio_specific_config_size, audio.number_of_channels,
            audio.samples_per_second, &selection.opus)) {
      Trace("existing backend (unsupported config)");
      return false;
    }
  } else {
    if (aac_shared_failures.load() >= kMaxAacSharedFailures) {
      Trace("existing backend (AAC shared disabled after native failures) audio=%d video=%d",
            parameters.audio_codec(), video_codec);
      return false;
    }
    // MSE AAC arrives as audio/mp4 or audio/aac; the demuxer-supplied
    // AudioSpecificConfig decides, the MIME only guards against exotic types.
    if (!audio.mime ||
        (!std::strstr(audio.mime, "mp4") && !std::strstr(audio.mime, "aac")) ||
        !StarfishAacConfig::Parse(audio.audio_specific_config,
            audio.audio_specific_config_size, &selection.aac)) {
      Trace("existing backend (unsupported AAC config)");
      return false;
    }
    selection.is_opus = false;
  }
  if (!IsVideoConfigurationSupported(video_codec, video, mode)) {
    Trace("existing backend (unsupported config)");
    return false;
  }
  iamf_guard.armed = false;
  int available = 0;
  if (!lease.compare_exchange_strong(available, 1)) {
    *error_message = "shared Starfish A/V session already owned; refusing competing native session";
    return true;
  }
  TraceEssential("selected shared %s+%s backend mode=%d size=%dx%d bits=%u transfer=%d",
        CodecName(video_codec), selection.IsNativeBitstream() ? selection.NativeCodec() :
            (selection.is_opus ? "Opus" : "AAC"), mode,
        video.frame_width, video.frame_height,
        video.color_metadata.bits_per_channel, video.color_metadata.transfer);
  components->reset(new Components(parameters, selection, mode));
  return true;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard
