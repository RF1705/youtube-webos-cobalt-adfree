#!/usr/bin/env python3
"""Host regression tests for webOS screensaver and Starfish A/V EOS transitions.

Compiles the real ApplicationSdl exported-window/screensaver methods alongside
the real Starfish A/V Owner lifecycle methods (Start, Step, Close, Seek, Pause,
Rate, Eos, Bounds) against deterministic SDL/ACB/Starfish stubs.
"""

import os
from pathlib import Path
import re
import subprocess
import tempfile

REPO_ROOT = Path(__file__).resolve().parent.parent
AV_SOURCE = (REPO_ROOT / 'cobalt-platform/webos/arm/starfish_av_components.cc').read_text()
SDL_SOURCE = (REPO_ROOT / 'cobalt-platform/webos/arm/application_sdl.cc').read_text()


def sanitize_cpp(text: str) -> str:
    """Blank comments and string/char literals while preserving character offsets."""
    def blank(match):
        return ''.join('\n' if ch == '\n' else ' ' for ch in match.group(0))

    pattern = r"""//[^\n]*|/\*.*?\*/|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'"""
    return re.sub(pattern, blank, text, flags=re.S)


AV_CLEAN = sanitize_cpp(AV_SOURCE)
SDL_CLEAN = sanitize_cpp(SDL_SOURCE)


def extract_method(source: str, clean: str, signature: str) -> str:
    start = source.index(signature)
    opening = clean.index('{', start)
    depth, end = 1, opening + 1
    while depth:
        depth += (clean[end] == '{') - (clean[end] == '}')
        end += 1
    return source[start:end]


def av_method(signature: str) -> str:
    return extract_method(AV_SOURCE, AV_CLEAN, signature)


def sdl_method(signature: str) -> str:
    return extract_method(SDL_SOURCE, SDL_CLEAN, signature)


SESSION_BLOCK = AV_SOURCE[
    AV_SOURCE.index('struct NativeSession {') : AV_SOURCE.index('\nclass Owner ')
]

SLACK_MATCH = re.search(
    r'constexpr SbTime kStarfishPositionSlackUs = (\d+);', AV_SOURCE
)
assert SLACK_MATCH, 'kStarfishPositionSlackUs not found in starfish_av_components.cc'

FIXTURE = r'''
#include <algorithm>
#include <atomic>
#include <cassert>
#include <chrono>
#include <cmath>
#include <condition_variable>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <functional>
#include <memory>
#include <mutex>
#include <sstream>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "starfish_av_session_state.h"
#include "starfish_color_metadata.h"
#include "starfish_optional_apis.h"
#include "starfish_rate_replay.h"
#include "starfish_rate_transition.h"
#include "starfish_video_configuration.h"

using namespace starboard::shared::webos;

using SbTime = int64_t;
using SbPlayer = void*;
using SbWindow = void*;
constexpr SbWindow kSbWindowInvalid = nullptr;
inline bool SbWindowIsValid(SbWindow w) { return w != kSbWindowInvalid; }
constexpr SbTime kSecond = 1000000;
constexpr SbTime kStarfishPositionSlackUs = POSITION_SLACK_US;

SbTime g_now_us = 1000000;
SbTime SbTimeGetMonotonicNow() { return g_now_us; }

// The optional visualizer is disabled in this native EOS/screensaver fixture.
bool BackgroundAudioActive() { return false; }
uint32_t BackgroundAudioRevision() { return 0; }
void BackgroundAudioReset() {}
void BackgroundAudioClock(int64_t, bool) {}

// Minimal SDL2 + webOS + ACB stubs modeling SDL_video.c suspend_screensaver.
using SDL_bool = int;
constexpr SDL_bool SDL_FALSE = 0;
constexpr SDL_bool SDL_TRUE = 1;
constexpr int SDL_WEBOS_EXPORED_WINDOW_TYPE_VIDEO = 0;
struct SDL_Rect { int x, y, w, h; };

struct SdlStubState {
  SDL_bool suspend_screensaver = SDL_FALSE;  // SDL_HINT_VIDEO_ALLOW_SCREENSAVER=1
  int disable_calls = 0;
  int enable_calls = 0;
  int created_windows = 0;
  int destroyed_windows = 0;
  bool force_foreign_missing = false;
  std::string last_error;
};

SdlStubState g_sdl;

void ResetSdlStub() { g_sdl = SdlStubState{}; }

SDL_bool SDL_IsScreenSaverEnabled() {
  return g_sdl.suspend_screensaver ? SDL_FALSE : SDL_TRUE;
}
void SDL_DisableScreenSaver() {
  ++g_sdl.disable_calls;
  if (!g_sdl.suspend_screensaver) g_sdl.suspend_screensaver = SDL_TRUE;
}
void SDL_EnableScreenSaver() {
  ++g_sdl.enable_calls;
  if (g_sdl.suspend_screensaver) g_sdl.suspend_screensaver = SDL_FALSE;
}
const char* SDL_GetError() { return g_sdl.last_error.c_str(); }
const char* SDL_webOSCreateExportedWindow(int) {
  if (g_sdl.force_foreign_missing) {
    g_sdl.last_error =
        "Failed creating exported window: wl_webos_foreign is not available";
    return nullptr;
  }
  ++g_sdl.created_windows;
  return "exported_window_1";
}
void SDL_webOSDestroyExportedWindow(const char*) { ++g_sdl.destroyed_windows; }

// Minimal ACB stubs for ApplicationSdl's webOS 4 fallback path.
enum AcbAPI_PlayerType { PLAYER_TYPE_MSE = 0 };
enum AcbAPI_SinkType { SINK_TYPE_MAIN = 0 };
enum AcbAPI_AppState { APPSTATE_FOREGROUND = 0 };
enum AcbAPI_PlayState {
  PLAYSTATE_UNLOADED = 0,
  PLAYSTATE_LOADED = 1,
  PLAYSTATE_PLAYING = 2,
  PLAYSTATE_PAUSED = 3,
};
using AcbCallbackFn = void (*)(long, long, long, long, long, const char*);

struct AcbStubState {
  long next_id = 10;
  int current_play_state = -1;
  std::vector<int> play_states;
  std::string media_id;
};
AcbStubState g_acb;
void ResetAcbStub() { g_acb = AcbStubState{}; }

struct AcbApi {
  long (*create)();
  bool (*initialize)(long, AcbAPI_PlayerType, const char*, AcbCallbackFn);
  int (*set_media_id)(long, const char*);
  int (*set_media_video_data)(long, const char*, long*);
  int (*set_sink_type)(long, AcbAPI_SinkType);
  int (*set_state)(long, AcbAPI_AppState, AcbAPI_PlayState, long*);
  int (*set_display_window)(long, long, long, long, long, bool, long*);
  void (*finalize)(long);
  void (*destroy)(long);
};

void AcbCallback(long, long, long, long, long, const char*) {}
const char* AppId() { return "youtube.leanback.v4"; }

const AcbApi* GetAcbApi() {
  static const AcbApi api = {
      []() -> long { return ++g_acb.next_id; },
      [](long, AcbAPI_PlayerType, const char*, AcbCallbackFn) { return true; },
      [](long, const char* id) { g_acb.media_id = id ? id : ""; return 1; },
      [](long, const char*, long*) { return 1; },
      [](long, AcbAPI_SinkType) { return 1; },
      [](long, AcbAPI_AppState, AcbAPI_PlayState play_state, long*) {
        g_acb.current_play_state = play_state;
        g_acb.play_states.push_back(play_state);
        return 1;
      },
      [](long, long, long, long, long, bool, long*) { return 1; },
      [](long) {},
      [](long) {},
  };
  return &api;
}

struct StubLogSink {
  template <typename T>
  StubLogSink& operator<<(const T&) { return *this; }
};
#define SB_LOG(level) StubLogSink()

enum {
  PF_EVENT_TYPE_FRAMEREADY = 1,
  PF_EVENT_TYPE_STR_VIDEO_INFO = 2,
  PF_EVENT_TYPE_STR_STATE_UPDATE__LOADCOMPLETED = 3,
  PF_EVENT_TYPE_STR_STATE_UPDATE__UNLOADCOMPLETED = 4,
  PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM = 5,
  PF_EVENT_TYPE_INT_ERROR = 6,
  PF_EVENT_TYPE_STR_ERROR = 7,
};

template <typename T>
using scoped_refptr = std::shared_ptr<T>;

namespace filter {
struct VideoFrame {};
}  // namespace filter

class Mutex {
 public:
  void Acquire() { m_.lock(); }
  void Release() { m_.unlock(); }
 private:
  std::mutex m_;
};
class ScopedLock {
 public:
  explicit ScopedLock(Mutex& m) : m_(m) { m_.Acquire(); }
  ~ScopedLock() { m_.Release(); }
 private:
  Mutex& m_;
};

class ApplicationSdl {
 public:
  static ApplicationSdl* Get() {
    static ApplicationSdl instance;
    return &instance;
  }
  void ResetForTest() {
    sdl_initialized_ = true;
    window_ = reinterpret_cast<SbWindow>(0x1);
    exported_window_id_.clear();
    acb_video_ = false;
    acb_id_ = 0;
    acb_loaded_ = false;
    acb_paused_ = true;
    acb_play_state_ = -1;
    acb_window_ = {0, 0, 0, 0};
    acb_applied_window_ = {0, 0, 0, 0};
    exported_geometry_valid_ = false;
    exported_video_clients_ = 0;
    video_screen_saver_inhibited_ = false;
    frame_bounds_calls_ = 0;
    last_bounds_ = {0, 0, 0, 0};
  }

  const std::string& GetExportedWindowId() const { return exported_window_id_; }
  int exported_video_clients() const { return exported_video_clients_; }
  bool video_screen_saver_inhibited() const { return video_screen_saver_inhibited_; }
  int frame_bounds_calls() const { return frame_bounds_calls_; }
  SDL_Rect last_bounds() const { return last_bounds_; }

  bool AcquireExportedVideoWindow();
  void ReleaseExportedVideoWindow();
  void SetVideoPaused(bool paused);
  void SetVideoResolution(int, int) {}
  void ConfigureFullscreenVideo() {}
  void SetStarfishMediaId(const char* media_id);
  void OnStarfishEvent(int type, const char* str_value);
  void HandleFrame(SbPlayer, const scoped_refptr<filter::VideoFrame>&,
                   int, int x, int y, int width, int height) {
    ++frame_bounds_calls_;
    last_bounds_ = {x, y, width, height};
  }

 private:
  bool CreateAcbLocked();
  void DestroyAcbLocked();
  void ApplyAcbWindowLocked();
  void ApplyAcbPlayStateLocked();

  bool sdl_initialized_ = true;
  SbWindow window_ = reinterpret_cast<SbWindow>(0x1);
  std::string exported_window_id_;
  bool acb_video_ = false;
  long acb_id_ = 0;
  bool acb_loaded_ = false;
  bool acb_paused_ = true;
  int acb_play_state_ = -1;
  SDL_Rect acb_window_{0, 0, 0, 0};
  SDL_Rect acb_applied_window_{0, 0, 0, 0};
  Mutex exported_geometry_mutex_;
  bool exported_geometry_valid_ = false;
  int exported_video_clients_ = 0;
  bool video_screen_saver_inhibited_ = false;
  int frame_bounds_calls_ = 0;
  SDL_Rect last_bounds_{0, 0, 0, 0};
};

SDL_ACQUIRE
SDL_RELEASE
SDL_SET_PAUSED
SDL_CREATE_ACB
SDL_DESTROY_ACB
SDL_APPLY_ACB_WINDOW
SDL_SET_MEDIA_ID
SDL_ON_STARFISH_EVENT
SDL_APPLY_ACB_PLAY_STATE

using Guard = std::lock_guard<std::mutex>;
std::atomic<int> lease{1};
std::atomic<int> aac_shared_failures{0};

enum SbMediaVideoCodec {
  kSbMediaVideoCodecH264,
  kSbMediaVideoCodecVp9,
  kSbMediaVideoCodecAv1,
  kSbMediaVideoCodecNone
};
using SbMediaTransferId = int;
constexpr int kSbMediaTransferIdSmpteSt2084 = 16;
constexpr int kSbMediaTransferIdAribStdB67 = 18;

struct SbMediaMasteringMetadata {
  float primary_r_chromaticity_x = 0.0f, primary_r_chromaticity_y = 0.0f;
  float primary_g_chromaticity_x = 0.0f, primary_g_chromaticity_y = 0.0f;
  float primary_b_chromaticity_x = 0.0f, primary_b_chromaticity_y = 0.0f;
  float white_point_chromaticity_x = 0.0f, white_point_chromaticity_y = 0.0f;
  float luminance_min = 0.0f, luminance_max = 0.0f;
};
struct SbMediaColorMetadata {
  unsigned int bits_per_channel = 0;
  SbMediaMasteringMetadata mastering_metadata{};
  unsigned int max_cll = 0, max_fall = 0;
  int primaries = 0, transfer = 0, matrix = 0, range = 0;
};
struct VideoInfo {
  int frame_width = 1920, frame_height = 1080;
  bool is_key_frame = false;
  SbMediaColorMetadata color_metadata{8, {}, 0, 0, 1, 1, 1, 1};
};
using SbMediaVideoSampleInfo = VideoInfo;
struct Buffer {
  VideoInfo info;
  int64_t ts = 0;
  const VideoInfo& video_sample_info() const { return info; }
  const void* data() const { return this; }
  int64_t timestamp() const { return ts; }
};
using State = StarfishAvSessionState<std::shared_ptr<Buffer>>;
using Stream = State::Stream;

HDR_TRANSFER
CODEC_NAME
VIDEO_SUPPORTED

std::string Base64(const uint8_t*, size_t) { return "test-opus-header"; }
bool RateReplayEnabled() { return true; }
template <typename... Args>
std::string FormatString(const char* format, Args... args) {
  char buffer[2048];
  std::snprintf(buffer, sizeof(buffer), format, args...);
  return buffer;
}
std::vector<std::string> g_traces;
void Trace(const char* format, ...) {
  char buffer[1024];
  va_list args;
  va_start(args, format);
  std::vsnprintf(buffer, sizeof(buffer), format, args);
  va_end(args);
  g_traces.emplace_back(buffer);
}
void TraceEssential(const char* format, ...) {
  char buffer[1024];
  va_list args;
  va_start(args, format);
  std::vsnprintf(buffer, sizeof(buffer), format, args);
  va_end(args);
  g_traces.emplace_back(buffer);
}
void TraceRate(const char*, ...) {}

bool HasTracePrefix(const char* prefix) {
  const size_t len = std::strlen(prefix);
  for (const auto& entry : g_traces) {
    if (entry.compare(0, len, prefix) == 0) return true;
  }
  return false;
}

struct StarfishMediaAPIs {
  enum class NativeState { kUnloaded, kLoaded, kPlaying, kPaused };
  using CallbackFn = void (*)(int, int64_t, const char*, void*);

  NativeState native_state = NativeState::kUnloaded;
  CallbackFn callback = nullptr;
  void* callback_ctx = nullptr;
  bool reject_rate = false;
  bool reject_pause = false;
  int reject_pauses_remaining = 0;
  bool auto_complete_unload = true;
  std::function<void()> on_pause_hook;
  int play_calls = 0;
  int pause_calls = 0;
  int unload_calls = 0;
  int eos_calls = 0;
  int rate_calls = 0;
  int background_calls = 0;
  std::vector<std::string> calls;

  static NativeState& LastDestroyedOrActiveState() {
    static NativeState state = NativeState::kUnloaded;
    return state;
  }
  static int& TotalUnloadCalls() {
    static int count = 0;
    return count;
  }
  static int& TotalPauseCalls() {
    static int count = 0;
    return count;
  }

  void notifyForeground() {}
  void notifyBackground() { ++background_calls; }
  const char* getMediaID() const { return "starfish-media-1"; }

  bool Load(const char*, CallbackFn cb, void* ctx) {
    callback = cb;
    callback_ctx = ctx;
    native_state = NativeState::kLoaded;
    LastDestroyedOrActiveState() = native_state;
    calls.push_back("load");
    return true;
  }
  std::string Feed(const char*) { return "Ok"; }
  bool Play() {
    ++play_calls;
    calls.push_back("play");
    native_state = NativeState::kPlaying;
    LastDestroyedOrActiveState() = native_state;
    return true;
  }
  bool Pause() {
    ++pause_calls;
    ++TotalPauseCalls();
    calls.push_back("pause");
    if (on_pause_hook) on_pause_hook();
    if (reject_pause) return false;
    if (reject_pauses_remaining > 0) {
      --reject_pauses_remaining;
      return false;
    }
    native_state = NativeState::kPaused;
    LastDestroyedOrActiveState() = native_state;
    return true;
  }
  bool SetPlayRate(const char*) {
    ++rate_calls;
    calls.push_back("rate");
    return !reject_rate;
  }
  bool setHdrInfo(const char*) { return true; }
  bool setVolume(const char*) { return true; }
  bool pushEOS() {
    ++eos_calls;
    calls.push_back("eos");
    return true;
  }
  bool Unload() {
    ++unload_calls;
    ++TotalUnloadCalls();
    calls.push_back("unload");
    native_state = NativeState::kUnloaded;
    LastDestroyedOrActiveState() = native_state;
    if (auto_complete_unload && callback) {
      callback(PF_EVENT_TYPE_STR_STATE_UPDATE__UNLOADCOMPLETED, 0, nullptr,
               callback_ctx);
    }
    return true;
  }
};

SESSION

struct Owner {
  SbPlayer player_ = reinterpret_cast<SbPlayer>(0x1);
  mutable std::mutex mutex_;
  SharedAudioSelection audio_ = [] {
    SharedAudioSelection audio;
    std::memcpy(audio.opus.header.data(), "OpusHead", 8);
    audio.opus.header[8] = 1;
    audio.opus.header[9] = 2;
    return audio;
  }();
  SbMediaVideoCodec video_codec_ = kSbMediaVideoCodecAv1;
  int mode_ = 3;
  State state_{{256, 1024 * 1024}, {kStarfishSeekHoldPackets, 32 * 1024 * 1024}};
  std::condition_variable wake_;
  StarfishVideoConfiguration queued_video_configuration_;
  StarfishSeekRetarget<State> retarget_;
  bool stopping_ = false, paused_ = true, playing_ = false;
  bool audio_eos_ = false, video_eos_ = false, first_audio_ = false, first_video_ = false;
  bool audio_origin_ = false, ready_ = false, preroll_sent_ = false, end_sent_ = false;
  bool snapped_ = false;
  uint64_t request_revision_ = 0;
  std::unique_ptr<RateReload> pending_reload_;
  bool window_prearmed_ = false;
  bool error_sent_ = false, have_frame_ = false, bounds_dirty_ = true;
  bool video_hdr_ = false;
  SbTime target_ = 0, current_ = 0, first_audio_pts_ = 0, first_video_pts_ = 0, frame_time_ = 0;
  SbTime input_wait_started_ = 0;
  int width_ = 1920, height_ = 1080, z_ = 0, x_ = 0, y_ = 0;
  int bounds_width_ = 1920, bounds_height_ = 1080;
  int window_width_ = 0, window_height_ = 0;
  unsigned video_bits_ = 8;
  double rate_ = 1, applied_rate_ = 1, volume_ = 1;
  std::string error_;
  std::string hdr_payload_;
  SbMediaColorMetadata initial_color_metadata_{};
  SbMediaColorMetadata active_color_metadata_{};

  void ReleasePrearmedWindowOnTeardown() {
    bool release_window;
    {
      Guard guard(mutex_);
      release_window = window_prearmed_;
      window_prearmed_ = false;
    }
    if (release_window) ApplicationSdl::Get()->ReleaseExportedVideoWindow();
  }

  bool Current(uint64_t generation) const {
    Guard guard(mutex_);
    return !stopping_ && error_.empty() && state_.generation() == generation;
  }
  void FailLocked(const std::string& error) {
    if (error_.empty()) error_ = error;
  }
  void Fail(const std::string& error) {
    Guard guard(mutex_);
    FailLocked(error);
  }
  void FailSession(const NativeSession& session, const std::string& error) {
    Guard guard(mutex_);
    if (state_.generation() == session.generation) FailLocked(error);
  }

  AV_CLOSE
  AV_SESSION_START
  AV_PREARM
  AV_ACQUIRE_SEEK
  AV_SYNC_FIRST
  AV_TRACE_RETARGET
  AV_START
  void TapVisualizerAudio(const State::Packet&) { assert(false); }
  AV_FEED
  AV_SNAPSHOT
  AV_UPDATE_RATE
  AV_STEP
  AV_EOS
  AV_SEEK
  AV_PAUSE
  AV_RATE
  AV_TIME
  AV_BOUNDS
  AV_TAKE_RELOAD
};

State::Packet MakePacket(int64_t pts_us, bool key = false) {
  auto b = std::make_shared<Buffer>();
  b->info.is_key_frame = key;
  b->ts = pts_us;
  return {b, 120, pts_us, key};
}

std::unique_ptr<NativeSession> CreateLoadedSession(Owner& owner,
                                                   int64_t target_us = 0) {
  owner.Seek(target_us);
  const uint64_t gen = owner.state_.generation();
  assert(owner.state_.Enqueue(
             gen, Stream::kAudio,
             {MakePacket(target_us), MakePacket(target_us + 100000),
              MakePacket(target_us + 500000)}) ==
         State::EnqueueResult::kAccepted);
  assert(owner.state_.Enqueue(
             gen, Stream::kVideo,
             {MakePacket(target_us, true), MakePacket(target_us + 100000),
              MakePacket(target_us + 500000)}) ==
         State::EnqueueResult::kAccepted);
  owner.first_audio_ = owner.first_video_ = true;
  owner.audio_origin_ = (target_us == 0);
  owner.first_audio_pts_ = target_us;
  owner.first_video_pts_ = target_us;
  owner.video_bits_ = 8;
  assert(owner.AcquireSeekStart(gen));
  auto session = owner.Start(gen);
  assert(session != nullptr);
  NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__LOADCOMPLETED, 0,
                          nullptr, session.get());
  return session;
}

void ResetAll() {
  g_now_us = 1000000;
  lease.store(1);
  aac_shared_failures.store(0);
  g_traces.clear();
  ResetSdlStub();
  ResetAcbStub();
  ApplicationSdl::Get()->ResetForTest();
  StarfishMediaAPIs::LastDestroyedOrActiveState() =
      StarfishMediaAPIs::NativeState::kUnloaded;
  StarfishMediaAPIs::TotalUnloadCalls() = 0;
  StarfishMediaAPIs::TotalPauseCalls() = 0;
}

// webOS only starts the TV screen saver when BOTH:
//   1. SDL's registered wakelock allows it (SDL_IsScreenSaverEnabled()), and
//   2. Starfish/uMediaServer is not holding an active PLAYING pipeline.
bool WebosScreenSaverCanActivate(const NativeSession* session) {
  const bool sdl_allows = SDL_IsScreenSaverEnabled() == SDL_TRUE;
  const bool starfish_playing =
      session
          ? (session->api
                 ? session->api->native_state ==
                       StarfishMediaAPIs::NativeState::kPlaying
                 : StarfishMediaAPIs::LastDestroyedOrActiveState() ==
                       StarfishMediaAPIs::NativeState::kPlaying)
          : false;
  return sdl_allows && !starfish_playing;
}

void TestActivePauseResumeEosAutoplayOff() {
  for (double active_rate : {1.0, 1.75}) {
    ResetAll();
    // Pre-playback / Home screen: screen saver starts allowed.
    assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
    assert(WebosScreenSaverCanActivate(nullptr));

    Owner owner;
    auto session = CreateLoadedSession(owner);
    // Start() acquired the exported window and immediately paused it before
    // Play(), so preroll while paused never blocks the screen saver.
    assert(ApplicationSdl::Get()->exported_video_clients() == 1);
    assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
    assert(session->api->native_state == StarfishMediaAPIs::NativeState::kLoaded);
    assert(WebosScreenSaverCanActivate(session.get()));

    // 1. Active playback: screen saver MUST be inhibited.
    owner.Pause(false);
    owner.Rate(active_rate);
    owner.Step(*session);
    g_now_us += 16667;
    NativeSession::Callback(PF_EVENT_TYPE_FRAMEREADY, 100000000, nullptr,
                            session.get());
    owner.Step(*session);
    assert(session->playing);
    assert(session->api->native_state == StarfishMediaAPIs::NativeState::kPlaying);
    assert(SDL_IsScreenSaverEnabled() == SDL_FALSE);
    assert(ApplicationSdl::Get()->video_screen_saver_inhibited());
    assert(!WebosScreenSaverCanActivate(session.get()));
    {
      bool playing = false, eos = true, underflow = true;
      double rate = 0;
      owner.Time(&playing, &eos, &underflow, &rate);
      assert(playing && !eos && std::fabs(rate - active_rate) < 0.0001);
    }

    // 2. Mid-video Pause: both SDL wakelock and Starfish native pipeline pause.
    owner.Pause(true);
    owner.Rate(0);
    g_now_us += 10000;
    owner.Step(*session);
    assert(!session->playing);
    assert(session->api->native_state == StarfishMediaAPIs::NativeState::kPaused);
    assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
    assert(WebosScreenSaverCanActivate(session.get()));

    // 3. Resume playback: screen saver is inhibited again.
    g_now_us += kSecond;
    owner.Rate(active_rate);
    owner.Pause(false);
    owner.Step(*session);
    assert(session->playing);
    assert(session->api->native_state == StarfishMediaAPIs::NativeState::kPlaying);
    assert(SDL_IsScreenSaverEnabled() == SDL_FALSE);
    assert(!WebosScreenSaverCanActivate(session.get()));

    // 4. Stream drains and finishes (EOS) with YouTube Autoplay OFF.
    // First, pushEOS is submitted while still actively playing.
    owner.Eos(Stream::kAudio);
    owner.Eos(Stream::kVideo);
    g_now_us += 10000;
    owner.Step(*session);
    assert(session->api->eos_calls == 1);
    assert(session->playing);
    assert(!WebosScreenSaverCanActivate(session.get()));

    // Starfish emits ENDOFSTREAM before Cobalt's HTMLMediaElement receives
    // OnEnded and calls Pause()/SetPlaybackRate(0).
    const int pause_calls_before_eos = session->api->pause_calls;
    const int play_calls_before_eos = session->api->play_calls;
    NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                            nullptr, session.get());
    g_now_us += 10000;
    owner.Step(*session);

    assert(owner.state_.ended());
    assert(owner.error_.empty());
    assert(!session->playing);
    assert(session->api->pause_calls == pause_calls_before_eos + 1);
    assert(session->api->play_calls == play_calls_before_eos);
    assert(session->api->native_state == StarfishMediaAPIs::NativeState::kPaused);
    assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
    assert(WebosScreenSaverCanActivate(session.get()));

    // Next, Cobalt's HTMLMediaElement::TimeChanged(true) sets rate=0 / paused
    // and YouTube leaves the "Up next" screen displayed for 30 minutes.
    owner.Rate(0);
    owner.Pause(true);
    const int bounds_before = ApplicationSdl::Get()->frame_bounds_calls();
    owner.Bounds(0, 0, 0, 1920, 1080);

    for (int i = 0; i < 60; ++i) {
      g_now_us += 30 * kSecond;
      owner.Step(*session);
      assert(owner.error_.empty());
      assert(!session->playing);
      assert(session->api->pause_calls == pause_calls_before_eos + 1);
      assert(session->api->play_calls == play_calls_before_eos);
      assert(WebosScreenSaverCanActivate(session.get()));
    }
    // Step() was not short-circuited after EOS, so post-EOS bounds applied too.
    assert(ApplicationSdl::Get()->frame_bounds_calls() == bounds_before + 1);
    {
      bool playing = true, eos = false, underflow = true;
      double rate = -1;
      owner.Time(&playing, &eos, &underflow, &rate);
      assert(!playing && eos && !underflow && rate == 0);
    }

    // 5. Player teardown (~Owner): unloads session and releases exported window.
    assert(owner.Close(session));
    owner.ReleasePrearmedWindowOnTeardown();
    assert(ApplicationSdl::Get()->exported_video_clients() == 0);
    assert(g_sdl.created_windows == 1 && g_sdl.destroyed_windows == 1);
    assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
  }
}

void TestEosWithoutClientPauseNeverReplaysOrStalls() {
  // Even if no Rate(0) or Pause(true) ever arrives after ENDOFSTREAM, the
  // ended session must pause natively once, never re-issue Play() after the
  // 250 ms retry interval, and never trigger the 20 s stall watchdog.
  ResetAll();
  Owner owner;
  auto session = CreateLoadedSession(owner);
  owner.Pause(false);
  owner.Rate(1.0);
  owner.Step(*session);
  assert(session->playing && !WebosScreenSaverCanActivate(session.get()));

  owner.Eos(Stream::kAudio);
  owner.Eos(Stream::kVideo);
  owner.Step(*session);
  NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                          nullptr, session.get());
  owner.Step(*session);
  assert(WebosScreenSaverCanActivate(session.get()));
  const int play_calls = session->api->play_calls;
  const int pause_calls = session->api->pause_calls;

  for (int i = 0; i < 10; ++i) {
    g_now_us += 5 * kSecond;
    owner.Step(*session);
    assert(owner.error_.empty());
    assert(!session->playing);
    assert(session->api->play_calls == play_calls);
    assert(session->api->pause_calls == pause_calls);
    assert(WebosScreenSaverCanActivate(session.get()));
  }

  assert(owner.Close(session));
  owner.ReleasePrearmedWindowOnTeardown();
}

void TestTransientPauseRejectionAtEosRetriesBounded() {
  // Mid-stream Pause rejection IS still a fatal decode error.
  {
    ResetAll();
    Owner mid;
    auto mid_session = CreateLoadedSession(mid);
    mid.Pause(false);
    mid.Rate(1.0);
    mid.Step(*mid_session);
    mid_session->api->reject_pause = true;
    mid.Pause(true);
    mid.Step(*mid_session);
    assert(mid.error_ == "shared Pause rejected");
    assert(mid.Close(mid_session));
    mid.ReleasePrearmedWindowOnTeardown();
  }

  // Transient Pause() rejections at valid EOS (1 failure -> succeeds on #2,
  // and 2 failures -> succeeds on #3): session.playing and owner.playing_ must
  // remain true until Pause() is actually accepted after the bounded 250 ms
  // retry interval, then clear and allow the webOS screen saver.
  for (int transient_failures : {1, 2}) {
    ResetAll();
    Owner owner;
    auto session = CreateLoadedSession(owner);
    owner.Pause(false);
    owner.Rate(1.0);
    owner.Step(*session);
    assert(session->playing && owner.playing_);

    owner.Eos(Stream::kAudio);
    owner.Eos(Stream::kVideo);
    owner.Step(*session);
    assert(session->api->eos_calls == 1);

    session->api->reject_pauses_remaining = transient_failures;
    NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                            nullptr, session.get());
    g_now_us += 10000;
    owner.Step(*session);

    // Attempt 1 failed: session.playing and owner.playing_ MUST stay true,
    // no fallback Unload yet, and screensaver stays inhibited while retrying.
    assert(owner.state_.ended());
    assert(owner.error_.empty());
    assert(session->eos_pause_attempts == 1);
    assert(session->api->pause_calls == 1);
    assert(session->playing && owner.playing_);
    assert(!session->native_unloaded && session->api != nullptr);
    assert(SDL_IsScreenSaverEnabled() == SDL_FALSE);
    assert(!WebosScreenSaverCanActivate(session.get()));
    assert(HasTracePrefix("eos-pause-retry "));

    // Even after Cobalt calls Rate(0)/Pause(true), ticks before the 250 ms
    // retry interval do not spam Pause() or falsely clear playing_.
    owner.Rate(0);
    owner.Pause(true);
    g_now_us += 100000;  // +100 ms (< 250 ms)
    owner.Step(*session);
    assert(session->api->pause_calls == 1);
    assert(session->playing && owner.playing_);
    assert(owner.error_.empty());

    if (transient_failures == 2) {
      // Advance past first 250 ms retry interval: attempt 2 also fails.
      g_now_us += 150000;  // +250 ms total
      owner.Step(*session);
      assert(session->eos_pause_attempts == 2);
      assert(session->api->pause_calls == 2);
      assert(session->playing && owner.playing_);
      assert(!session->native_unloaded && session->api != nullptr);
      assert(SDL_IsScreenSaverEnabled() == SDL_FALSE);
      assert(!WebosScreenSaverCanActivate(session.get()));
      assert(owner.error_.empty());
    }

    // Next 250 ms retry succeeds: playing state clears and screensaver unlocks.
    g_now_us += NativeSession::kEosPauseRetryIntervalUs;
    owner.Step(*session);
    const unsigned expected_attempts = static_cast<unsigned>(transient_failures + 1);
    assert(session->eos_pause_attempts == expected_attempts);
    assert(session->api->pause_calls == static_cast<int>(expected_attempts));
    assert(!session->playing && !owner.playing_);
    assert(!session->native_unloaded && session->api != nullptr);
    assert(session->api->native_state == StarfishMediaAPIs::NativeState::kPaused);
    assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
    assert(WebosScreenSaverCanActivate(session.get()));
    assert(HasTracePrefix("eos-paused "));
    assert(owner.error_.empty());

    // Subsequent idle ticks do not issue further Pause/Play/Unload calls.
    g_now_us += 60 * kSecond;
    owner.Step(*session);
    assert(session->api->pause_calls == static_cast<int>(expected_attempts));
    assert(StarfishMediaAPIs::TotalUnloadCalls() == 0);
    assert(WebosScreenSaverCanActivate(session.get()));

    assert(owner.Close(session));
    assert(StarfishMediaAPIs::TotalUnloadCalls() == 1);
    owner.ReleasePrearmedWindowOnTeardown();
    assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
  }
}

void TestPersistentPauseRejectionAtEosFallsBackToSafeUnload() {
  ResetAll();
  Owner owner;
  auto session = CreateLoadedSession(owner);
  owner.Pause(false);
  owner.Rate(1.0);
  owner.Step(*session);
  assert(session->playing && owner.playing_);

  owner.Eos(Stream::kAudio);
  owner.Eos(Stream::kVideo);
  owner.Step(*session);

  session->api->reject_pause = true;
  NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                          nullptr, session.get());

  // Attempt 1 (t = +0 ms): rejected -> still playing.
  g_now_us += 10000;
  owner.Step(*session);
  assert(session->eos_pause_attempts == 1);
  assert(session->playing && owner.playing_);
  assert(StarfishMediaAPIs::TotalUnloadCalls() == 0);
  assert(!WebosScreenSaverCanActivate(session.get()));

  // Attempt 2 (t = +250 ms): rejected -> still playing.
  owner.Rate(0);
  owner.Pause(true);
  g_now_us += NativeSession::kEosPauseRetryIntervalUs;
  owner.Step(*session);
  assert(session->eos_pause_attempts == 2);
  assert(session->playing && owner.playing_);
  assert(StarfishMediaAPIs::TotalUnloadCalls() == 0);
  assert(!WebosScreenSaverCanActivate(session.get()));

  // Attempt 3 (t = +500 ms): rejected -> retry budget exhausted, safe fallback
  // unloads the ended native session without setting owner.error_.
  g_now_us += NativeSession::kEosPauseRetryIntervalUs;
  owner.Step(*session);
  assert(session->eos_pause_attempts == NativeSession::kMaxEosPauseAttempts);
  assert(StarfishMediaAPIs::TotalPauseCalls() ==
         static_cast<int>(NativeSession::kMaxEosPauseAttempts));
  assert(StarfishMediaAPIs::TotalUnloadCalls() == 1);
  assert(session->native_unloaded);
  assert(!session->loaded.load());
  assert(session->api == nullptr);
  assert(!session->playing && !owner.playing_);
  assert(owner.state_.ended());
  assert(owner.error_.empty());
  assert(StarfishMediaAPIs::LastDestroyedOrActiveState() ==
         StarfishMediaAPIs::NativeState::kUnloaded);
  assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
  assert(WebosScreenSaverCanActivate(session.get()));
  assert(HasTracePrefix("eos-pause-fallback-unload "));

  // Idling on the "Up next" screen and updating video bounds after fallback
  // unload must stay error-free and never touch a null native API.
  const int bounds_before = ApplicationSdl::Get()->frame_bounds_calls();
  owner.Bounds(0, 0, 0, 1280, 720);
  for (int i = 0; i < 10; ++i) {
    g_now_us += 30 * kSecond;
    owner.Step(*session);
    assert(owner.error_.empty());
    assert(!session->playing && !owner.playing_);
    assert(WebosScreenSaverCanActivate(session.get()));
  }
  assert(ApplicationSdl::Get()->frame_bounds_calls() == bounds_before + 1);

  // Close() on an already-unloaded fallback session must NOT double-unload or
  // block on UNLOADCOMPLETED, and must hand the pre-armed window to Replay.
  assert(owner.Close(session));
  assert(StarfishMediaAPIs::TotalUnloadCalls() == 1);
  assert(owner.window_prearmed_);
  assert(ApplicationSdl::Get()->exported_video_clients() == 1);

  // Replay Seek(0) after fallback unload acquires the pre-armed window and
  // plays normally, inhibiting the screensaver again.
  auto replayed = CreateLoadedSession(owner, 0);
  assert(!owner.window_prearmed_);
  assert(ApplicationSdl::Get()->exported_video_clients() == 1);
  owner.Rate(1.0);
  owner.Pause(false);
  g_now_us += kSecond;
  owner.Step(*replayed);
  assert(replayed->playing && owner.playing_);
  assert(SDL_IsScreenSaverEnabled() == SDL_FALSE);
  assert(!WebosScreenSaverCanActivate(replayed.get()));

  // Final teardown unloads the replayed session and releases the window.
  assert(owner.Close(replayed));
  assert(StarfishMediaAPIs::TotalUnloadCalls() == 2);
  owner.ReleasePrearmedWindowOnTeardown();
  assert(ApplicationSdl::Get()->exported_video_clients() == 0);
  assert(g_sdl.created_windows == 1 && g_sdl.destroyed_windows == 1);
  assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
}

void TestStaleGenerationAroundEosDoesNotAffectActiveSession() {
  // 1. Late ENDOFSTREAM callback & Step() from a superseded generation after
  // Seek() / autoplay already moved Owner to a new active generation.
  {
    ResetAll();
    Owner owner;
    auto stale_session = CreateLoadedSession(owner, 0);
    owner.Pause(false);
    owner.Rate(1.0);
    owner.Step(*stale_session);
    owner.Eos(Stream::kAudio);
    owner.Eos(Stream::kVideo);
    owner.Step(*stale_session);
    assert(stale_session->api->eos_calls == 1);

    // Seek advances state_.generation() and starts a new active session.
    auto active_session = CreateLoadedSession(owner, 5 * kSecond);
    assert(active_session->generation > stale_session->generation);
    owner.Pause(false);
    owner.Rate(1.0);
    g_now_us += kSecond;
    owner.Step(*active_session);
    assert(active_session->playing && owner.playing_);
    assert(SDL_IsScreenSaverEnabled() == SDL_FALSE);
    assert(!WebosScreenSaverCanActivate(active_session.get()));

    // Late ENDOFSTREAM arrives on stale_session and Step(*stale_session) runs.
    const int stale_pauses = stale_session->api->pause_calls;
    NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                            nullptr, stale_session.get());
    owner.Step(*stale_session);

    // Active generation MUST stay playing with screensaver inhibited and !ended.
    assert(!owner.state_.ended());
    assert(owner.error_.empty());
    assert(active_session->playing && owner.playing_);
    assert(stale_session->api->pause_calls == stale_pauses);
    assert(SDL_IsScreenSaverEnabled() == SDL_FALSE);
    assert(!WebosScreenSaverCanActivate(active_session.get()));

    assert(owner.Close(stale_session));
    // Close(stale_session) handed its window ref; release that extra ref so
    // active_session remains the sole owner before teardown.
    owner.window_prearmed_ = false;
    ApplicationSdl::Get()->ReleaseExportedVideoWindow();
    assert(owner.Close(active_session));
    owner.ReleasePrearmedWindowOnTeardown();
    assert(ApplicationSdl::Get()->exported_video_clients() == 0);
  }

  // 2. Concurrent Seek() occurring mid-Pause() during valid EOS handling must
  // not overwrite playing_ or SetVideoPaused(true) for the new generation.
  {
    ResetAll();
    Owner owner;
    auto gen1 = CreateLoadedSession(owner, 0);
    owner.Pause(false);
    owner.Rate(1.0);
    owner.Step(*gen1);
    owner.Eos(Stream::kAudio);
    owner.Eos(Stream::kVideo);
    owner.Step(*gen1);

    gen1->api->on_pause_hook = [&]() {
      // Simulate player thread issuing Seek() + active play state concurrently
      // while api_thread_ is inside synchronous vendor Pause().
      owner.Seek(10 * kSecond);
      owner.playing_ = true;
      ApplicationSdl::Get()->SetVideoPaused(false);
    };

    NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                            nullptr, gen1.get());
    g_now_us += 10000;
    owner.Step(*gen1);

    assert(owner.state_.generation() != gen1->generation);
    assert(!owner.state_.ended());
    assert(owner.playing_);
    assert(SDL_IsScreenSaverEnabled() == SDL_FALSE);

    assert(owner.Close(gen1));
    owner.ReleasePrearmedWindowOnTeardown();
    assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
  }
}

void TestSeekReplayAndAutoplayReplacementAroundEos() {
  // 1. Seek/replay arriving while an EOS Pause() retry is still pending.
  {
    ResetAll();
    Owner owner;
    auto gen1 = CreateLoadedSession(owner, 0);
    owner.Pause(false);
    owner.Rate(1.0);
    owner.Step(*gen1);
    owner.Eos(Stream::kAudio);
    owner.Eos(Stream::kVideo);
    owner.Step(*gen1);

    gen1->api->reject_pauses_remaining = 2;
    NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                            nullptr, gen1.get());
    g_now_us += 10000;
    owner.Step(*gen1);
    // Retry is pending (attempt 1 failed, gen1->playing is still true).
    assert(gen1->eos_pause_attempts == 1 && gen1->playing);

    // User immediately seeks/replays before the 250 ms retry timer fires.
    assert(owner.Close(gen1));
    assert(owner.window_prearmed_);
    auto gen2 = CreateLoadedSession(owner, 2 * kSecond);
    assert(!owner.window_prearmed_);
    assert(ApplicationSdl::Get()->exported_video_clients() == 1);
    owner.Pause(false);
    owner.Rate(1.25);
    g_now_us += kSecond;
    owner.Step(*gen2);
    assert(gen2->playing && owner.playing_);
    assert(SDL_IsScreenSaverEnabled() == SDL_FALSE);
    assert(!WebosScreenSaverCanActivate(gen2.get()));

    // gen2 later reaches EOS normally -> screensaver unlocks.
    owner.Eos(Stream::kAudio);
    owner.Eos(Stream::kVideo);
    owner.Step(*gen2);
    NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                            nullptr, gen2.get());
    g_now_us += 10000;
    owner.Step(*gen2);
    assert(!gen2->playing && !owner.playing_);
    assert(WebosScreenSaverCanActivate(gen2.get()));

    assert(owner.Close(gen2));
    owner.ReleasePrearmedWindowOnTeardown();
    assert(ApplicationSdl::Get()->exported_video_clients() == 0);
  }

  // 2. Autoplay-style player replacement (teardown of ended Owner 1 while retry
  // is pending, followed immediately by new Owner 2 playing next video and then
  // finishing with Autoplay toggled off).
  {
    ResetAll();
    {
      Owner first_video;
      auto s1 = CreateLoadedSession(first_video, 0);
      first_video.Pause(false);
      first_video.Rate(1.0);
      first_video.Step(*s1);
      first_video.Eos(Stream::kAudio);
      first_video.Eos(Stream::kVideo);
      first_video.Step(*s1);
      s1->api->reject_pause = true;
      NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                              nullptr, s1.get());
      g_now_us += 10000;
      first_video.Step(*s1);
      assert(s1->playing && s1->eos_pause_attempts == 1);

      // Autoplay tears down first player right at EOS.
      assert(first_video.Close(s1));
      first_video.ReleasePrearmedWindowOnTeardown();
    }
    assert(ApplicationSdl::Get()->exported_video_clients() == 0);
    assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);

    // Next video starts in a fresh Owner.
    Owner second_video;
    auto s2 = CreateLoadedSession(second_video, 0);
    second_video.Pause(false);
    second_video.Rate(1.0);
    g_now_us += kSecond;
    second_video.Step(*s2);
    assert(s2->playing && second_video.playing_);
    assert(ApplicationSdl::Get()->exported_video_clients() == 1);
    assert(SDL_IsScreenSaverEnabled() == SDL_FALSE);
    assert(!WebosScreenSaverCanActivate(s2.get()));

    // Second video ends with Autoplay now off -> screensaver activates.
    second_video.Eos(Stream::kAudio);
    second_video.Eos(Stream::kVideo);
    second_video.Step(*s2);
    NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                            nullptr, s2.get());
    g_now_us += 10000;
    second_video.Step(*s2);
    assert(!s2->playing && !second_video.playing_);
    assert(WebosScreenSaverCanActivate(s2.get()));

    assert(second_video.Close(s2));
    second_video.ReleasePrearmedWindowOnTeardown();
    assert(ApplicationSdl::Get()->exported_video_clients() == 0);
    assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
  }
}

void TestDeferredRateTransitionOnDrainedTailClearsAtEos() {
  ResetAll();
  Owner owner;
  auto session = CreateLoadedSession(owner);
  owner.Pause(false);
  owner.Rate(1.0);
  owner.Step(*session);
  NativeSession::Callback(PF_EVENT_TYPE_FRAMEREADY, 300000000, nullptr,
                          session.get());
  session->frame_count.store(5);
  owner.Step(*session);

  owner.Eos(Stream::kAudio);
  owner.Eos(Stream::kVideo);
  owner.Step(*session);
  assert(session->api->eos_calls == 1);

  // Request a rate change that firmware rejects on the drained tail.
  session->api->reject_rate = true;
  owner.Rate(1.5);
  g_now_us += 10000;
  owner.Step(*session);
  assert(session->rate_transition.waiting());
  assert(owner.error_.empty());

  // Native EOS arrives: rate_transition resets cleanly, no 5 s failure fires,
  // and screensaver inhibition is released.
  NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                          nullptr, session.get());
  g_now_us += 10 * kSecond;
  owner.Step(*session);
  assert(!session->rate_transition.waiting());
  assert(owner.state_.ended() && owner.error_.empty());
  assert(WebosScreenSaverCanActivate(session.get()));

  assert(owner.Close(session));
  owner.ReleasePrearmedWindowOnTeardown();
}

void TestReplayAfterEosAndWebos4AcbPath() {
  ResetAll();
  g_sdl.force_foreign_missing = true;  // exercise webOS 4 ACB path too

  Owner owner;
  auto session = CreateLoadedSession(owner);
  assert(ApplicationSdl::Get()->exported_video_clients() == 1);
  assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);

  owner.Pause(false);
  owner.Rate(1.0);
  owner.Step(*session);
  assert(SDL_IsScreenSaverEnabled() == SDL_FALSE);
  assert(g_acb.current_play_state == PLAYSTATE_PLAYING);
  assert(!WebosScreenSaverCanActivate(session.get()));

  // Finish video -> EOS on "Up next" screen.
  owner.Eos(Stream::kAudio);
  owner.Eos(Stream::kVideo);
  owner.Step(*session);
  NativeSession::Callback(PF_EVENT_TYPE_STR_STATE_UPDATE__ENDOFSTREAM, 0,
                          nullptr, session.get());
  owner.Step(*session);
  owner.Rate(0);
  owner.Pause(true);
  owner.Step(*session);
  assert(WebosScreenSaverCanActivate(session.get()));
  assert(g_acb.current_play_state == PLAYSTATE_PAUSED);

  // User presses Replay -> Seek(0) replaces session via pre-armed window.
  assert(owner.Close(session));
  assert(owner.window_prearmed_);
  assert(ApplicationSdl::Get()->exported_video_clients() == 1);

  auto replayed = CreateLoadedSession(owner, 0);
  assert(!owner.window_prearmed_);
  assert(ApplicationSdl::Get()->exported_video_clients() == 1);
  owner.Rate(1.0);
  owner.Pause(false);
  g_now_us += kSecond;
  owner.Step(*replayed);
  assert(replayed->playing);
  assert(!WebosScreenSaverCanActivate(replayed.get()));
  assert(g_acb.current_play_state == PLAYSTATE_PLAYING);

  // Teardown releases ACB client and enables screensaver.
  assert(owner.Close(replayed));
  owner.ReleasePrearmedWindowOnTeardown();
  assert(ApplicationSdl::Get()->exported_video_clients() == 0);
  assert(g_acb.current_play_state == PLAYSTATE_UNLOADED);
  assert(SDL_IsScreenSaverEnabled() == SDL_TRUE);
}

int main() {
  TestActivePauseResumeEosAutoplayOff();
  TestEosWithoutClientPauseNeverReplaysOrStalls();
  TestTransientPauseRejectionAtEosRetriesBounded();
  TestPersistentPauseRejectionAtEosFallsBackToSafeUnload();
  TestStaleGenerationAroundEosDoesNotAffectActiveSession();
  TestSeekReplayAndAutoplayReplacementAroundEos();
  TestDeferredRateTransitionOnDrainedTailClearsAtEos();
  TestReplayAfterEosAndWebos4AcbPath();
  std::puts("Starfish EOS and webOS screensaver state regressions passed");
  return 0;
}
'''

REPLACEMENTS = {
    'SDL_ACQUIRE': sdl_method('bool ApplicationSdl::AcquireExportedVideoWindow()'),
    'SDL_RELEASE': sdl_method('void ApplicationSdl::ReleaseExportedVideoWindow()'),
    'SDL_SET_PAUSED': sdl_method('void ApplicationSdl::SetVideoPaused(bool paused)'),
    'SDL_CREATE_ACB': sdl_method('bool ApplicationSdl::CreateAcbLocked()'),
    'SDL_DESTROY_ACB': sdl_method('void ApplicationSdl::DestroyAcbLocked()'),
    'SDL_APPLY_ACB_WINDOW': sdl_method('void ApplicationSdl::ApplyAcbWindowLocked()'),
    'SDL_SET_MEDIA_ID': sdl_method('void ApplicationSdl::SetStarfishMediaId(const char* media_id)'),
    'SDL_ON_STARFISH_EVENT': sdl_method('void ApplicationSdl::OnStarfishEvent(int type, const char* str_value)'),
    'SDL_APPLY_ACB_PLAY_STATE': sdl_method('void ApplicationSdl::ApplyAcbPlayStateLocked()'),
    'HDR_TRANSFER': av_method('bool IsHdrTransfer('),
    'CODEC_NAME': av_method('const char* CodecName('),
    'VIDEO_SUPPORTED': av_method('bool IsVideoConfigurationSupported('),
    'SESSION': SESSION_BLOCK,
    'AV_CLOSE': av_method('  bool Close(std::unique_ptr<NativeSession>& session)'),
    'AV_SESSION_START': av_method('  SbTime SessionStart() const'),
    'AV_PREARM': av_method('  bool PrearmVideoWindow()'),
    'AV_ACQUIRE_SEEK': av_method('  bool AcquireSeekStart(uint64_t generation)'),
    'AV_SYNC_FIRST': av_method('  void SyncRetargetedFirstPackets()'),
    'AV_TRACE_RETARGET': av_method('  void TraceRetarget(uint64_t generation, bool snapped)'),
    'AV_START': av_method('  std::unique_ptr<NativeSession> Start('),
    'AV_FEED': av_method('  void Feed(NativeSession& session, Stream stream)'),
    'AV_SNAPSHOT': av_method('  void RateSnapshot(NativeSession& session, const char* reason)'),
    'AV_UPDATE_RATE': av_method('  bool UpdatePlaybackRate('),
    'AV_STEP': av_method('  void Step(NativeSession& session)'),
    'AV_EOS': av_method('  void Eos(Stream stream)'),
    'AV_SEEK': av_method('  void Seek(SbTime target)'),
    'AV_PAUSE': av_method('  void Pause(bool paused)'),
    'AV_RATE': av_method('  void Rate(double rate)'),
    'AV_TIME': av_method('  SbTime Time('),
    'AV_BOUNDS': av_method('  void Bounds('),
    'AV_TAKE_RELOAD': av_method('  std::unique_ptr<RateReload> TakeRateReload('),
}

code = FIXTURE.replace('POSITION_SLACK_US', SLACK_MATCH.group(1))
for marker, body in REPLACEMENTS.items():
    pattern = rf'(?m)^([ \t]*){re.escape(marker)}$'
    assert re.search(pattern, code), f'Missing placeholder {marker}'
    code = re.sub(pattern, lambda m, b=body: b, code, count=1)

with tempfile.TemporaryDirectory(prefix='ytaf-eos-screensaver-') as temp_dir:
    temp_path = Path(temp_dir)
    source_file = temp_path / 'test_eos_screensaver.cc'
    binary_file = temp_path / 'test_eos_screensaver'
    source_file.write_text(code)
    subprocess.run(
        [
            os.environ.get('CXX', 'c++'),
            '-std=c++14',
            '-Wall',
            '-Wextra',
            '-Werror',
            '-pthread',
            '-fsanitize=undefined',
            '-fno-sanitize-recover=all',
            '-I' + str(REPO_ROOT / 'cobalt-platform/webos/arm'),
            str(source_file),
            '-ldl',
            '-o',
            str(binary_file),
        ],
        check=True,
    )
    subprocess.run([str(binary_file)], check=True)
