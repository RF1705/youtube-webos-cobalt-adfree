#include <sys/stat.h>
#include <unistd.h>

#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <iostream>
#include <limits>
#include <memory>
#include <string>
#include <vector>

#include "starfish_av_session_state.h"
#include "starfish_color_metadata.h"
#include "starfish_rate_transition.h"
#include "starfish_audio_timing.h"
#include "shared_av_experiment.h"
#include "starfish_video_configuration.h"

// The SDK syntax check instantiates every queue method with Cobalt's real
// reference-counted packet type, as well as the host ownership fixture below.
#if defined(YTAF_TEST_COBALT_INPUT_BUFFER)
#include "starboard/shared/starboard/player/input_buffer_internal.h"
template class starboard::shared::webos::StarfishAvSessionState<
    starboard::scoped_refptr<starboard::shared::starboard::player::InputBuffer>>;
#endif

using starboard::shared::webos::PlanStarfishOpusSession;
using starboard::shared::webos::PlanStarfishRateRestart;
using starboard::shared::webos::PlanStarfishSeekSnap;
using starboard::shared::webos::StarfishAvSessionState;
using starboard::shared::webos::StarfishSeekRetarget;
using starboard::shared::webos::StarfishSeekRetargetResult;
using starboard::shared::webos::StarfishSeekSnapCandidate;
using starboard::shared::webos::StarfishSeekSnapDecision;
using starboard::shared::webos::StarfishOpusConfig;
using starboard::shared::webos::StarfishSharedSessionPlan;
using starboard::shared::webos::StarfishAacConfig;
using starboard::shared::webos::PlanStarfishAacSession;
using starboard::shared::webos::StarfishVideoConfiguration;

namespace {

void TestRateTransitionPolicy() {
  using Policy = starboard::shared::webos::StarfishRateTransition;
  using Action = Policy::Action;
  Policy policy;
  Policy::Input in;
  in.loaded = true; in.requested = 1.75; in.now_us = 100;
  assert(policy.Decide(in) == Action::kWait);
  in.now_us += 4000000;
  assert(policy.Decide(in) == Action::kWait);
  ++in.revision; // ABA request: same numeric rate, fresh no-progress deadline
  assert(policy.Decide(in) == Action::kWait);
  assert(policy.since_us() == in.now_us);
  in.now_us += 5000000;
  assert(policy.Decide(in) == Action::kFailNoProgress);
  in.input_drained = in.presented = true;
  assert(policy.Decide(in) == Action::kWait);
  in.paused = true;
  assert(policy.Decide(in) == Action::kKeep && !policy.waiting());
  in.paused = false; in.input_drained = false;
  in.presented = false;
  // A rejected non-Normal request never replays: it stays pending and the
  // worker retries the in-place call on the next step.
  assert(policy.Decide(in) == Action::kWait);
  in.applied = 1.75; in.requested = 1;
  assert(policy.Decide(in) == Action::kWait); // Normal needs a valid reload plan
  in.restart_usable = true;
  assert(policy.Decide(in) == Action::kReloadNormal);
  in.requested = in.applied;
  assert(policy.Decide(in) == Action::kKeep);
}

void TestExperimentMode() {
  using starboard::shared::webos::ParseSharedAvBackendMode;
  using starboard::shared::webos::PersistentSharedAvMarkerPath;
  using starboard::shared::webos::ReadConfiguredSharedAvBackendMode;
  using starboard::shared::webos::ReadSharedAvMarker;
  using starboard::shared::webos::SharedAvBackendMode;
  assert(ParseSharedAvBackendMode(nullptr) == 3);
  assert(ParseSharedAvBackendMode("0") == 0);
  assert(ParseSharedAvBackendMode("1") == 1);
  assert(ParseSharedAvBackendMode("2") == 2);
  assert(ParseSharedAvBackendMode("3") == 3);
  assert(ParseSharedAvBackendMode("") == 0);
  assert(ParseSharedAvBackendMode("invalid") == 0);
  assert(::setenv("YTAF_SHARED_AV", "0", 1) == 0);
  assert(ReadConfiguredSharedAvBackendMode() == 0);
  assert(::setenv("YTAF_SHARED_AV", "1", 1) == 0);
  assert(ReadConfiguredSharedAvBackendMode() == 1);
  assert(::setenv("YTAF_SHARED_AV", "2", 1) == 0);
  assert(ReadConfiguredSharedAvBackendMode() == 2);
  assert(::setenv("YTAF_SHARED_AV", "3", 1) == 0);
  assert(ReadConfiguredSharedAvBackendMode() == 3);
  assert(SharedAvBackendMode() == 3);
  assert(::setenv("YTAF_SHARED_AV", "0", 1) == 0);
  assert(SharedAvBackendMode() == 3);  // mode is process-latched
  assert(::setenv("YTAF_SHARED_AV", "invalid", 1) == 0);
  assert(ReadConfiguredSharedAvBackendMode() == 0);
  assert(::unsetenv("YTAF_SHARED_AV") == 0);

  // Exercise volatile and persistent marker resolution in an isolated directory
  // so host /tmp or $HOME files cannot interfere.
  char dir_template[] = "/tmp/ytaf-shared-av-test-XXXXXX";
  char* temp_dir = ::mkdtemp(dir_template);
  assert(temp_dir != nullptr);
  const std::string base(temp_dir);
  const std::string volatile_path = base + "/volatile.enable";
  const std::string cache_dir = base + "/.cache";
  const std::string persistent_path = cache_dir + "/ytaf-shared-av.enable";
  assert(::mkdir(cache_dir.c_str(), 0700) == 0);

  auto write_marker = [](const std::string& path, const char* content) {
    FILE* file = std::fopen(path.c_str(), "w");
    assert(file != nullptr);
    if (content && *content) {
      assert(std::fputs(content, file) >= 0);
    }
    assert(std::fclose(file) == 0);
  };

  // Verify PersistentSharedAvMarkerPath resolves under $HOME/.cache.
  const char* orig_home = std::getenv("HOME");
  const std::string saved_home = orig_home ? orig_home : "";
  assert(::setenv("HOME", base.c_str(), 1) == 0);
  assert(PersistentSharedAvMarkerPath() == persistent_path);

  const char* source = nullptr;
  // Neither marker exists -> default mode 3.
  assert(ReadConfiguredSharedAvBackendMode(volatile_path.c_str(),
                                           persistent_path.c_str(),
                                           &source) == 3);
  assert(std::strcmp(source, "default") == 0);

  // Only persistent marker exists -> survives cold boot (/tmp wiped).
  write_marker(persistent_path, "0\n");
  assert(ReadConfiguredSharedAvBackendMode(volatile_path.c_str(),
                                           persistent_path.c_str(),
                                           &source) == 0);
  assert(std::strcmp(source, persistent_path.c_str()) == 0);

  // Volatile /tmp marker overrides persistent marker.
  write_marker(volatile_path, "2\n");
  assert(ReadConfiguredSharedAvBackendMode(volatile_path.c_str(),
                                           persistent_path.c_str(),
                                           &source) == 2);
  assert(std::strcmp(source, volatile_path.c_str()) == 0);

  // Environment variable overrides both volatile and persistent markers.
  assert(::setenv("YTAF_SHARED_AV", "1", 1) == 0);
  assert(ReadConfiguredSharedAvBackendMode(volatile_path.c_str(),
                                           persistent_path.c_str(),
                                           &source) == 1);
  assert(std::strcmp(source, "YTAF_SHARED_AV") == 0);
  assert(::unsetenv("YTAF_SHARED_AV") == 0);

  // Empty or unrecognized marker fails closed to legacy mode 0.
  write_marker(volatile_path, "");
  int parsed = 3;
  assert(ReadSharedAvMarker(volatile_path.c_str(), &parsed));
  assert(parsed == 0);
  write_marker(volatile_path, "x\n");
  assert(ReadConfiguredSharedAvBackendMode(volatile_path.c_str(),
                                           persistent_path.c_str(),
                                           &source) == 0);
  assert(std::strcmp(source, volatile_path.c_str()) == 0);

  // Removing volatile marker falls back to persistent marker again.
  assert(std::remove(volatile_path.c_str()) == 0);
  write_marker(persistent_path, "1\n");
  assert(ReadConfiguredSharedAvBackendMode(volatile_path.c_str(),
                                           persistent_path.c_str(),
                                           &source) == 1);
  assert(std::strcmp(source, persistent_path.c_str()) == 0);

  // Cleanup temporary files and restore HOME.
  assert(std::remove(persistent_path.c_str()) == 0);
  assert(::rmdir(cache_dir.c_str()) == 0);
  assert(::rmdir(base.c_str()) == 0);
  if (orig_home) {
    assert(::setenv("HOME", saved_home.c_str(), 1) == 0);
  } else {
    assert(::unsetenv("HOME") == 0);
  }
}

StarfishOpusConfig Config(unsigned pre_skip = 312, unsigned channels = 2) {
  // Nonzero gain and a 44.1 kHz input hint must survive restart planning.
  const uint8_t data[] = {'O', 'p', 'u', 's', 'H', 'e', 'a', 'd', 1,
      static_cast<uint8_t>(channels), static_cast<uint8_t>(pre_skip & 255),
      static_cast<uint8_t>(pre_skip >> 8), 0x44, 0xac, 0, 0, 0x80, 0, 0};
  StarfishOpusConfig config;
  assert(StarfishOpusConfig::Parse(data, sizeof(data), channels, 48000, &config));
  return config;
}

void TestConfiguration() {
  const auto config = Config(960, 1);
  assert(config.pre_skip_samples() == 960);
  StarfishOpusConfig result;
  assert(!StarfishOpusConfig::Parse(nullptr, 19, 1, 48000, &result));
  assert(!StarfishOpusConfig::Parse(config.header.data(), 18, 1, 48000, &result));
  assert(!StarfishOpusConfig::Parse(config.header.data(), 20, 1, 48000, &result));
  assert(!StarfishOpusConfig::Parse(config.header.data(), 19, 2, 48000, &result));
  assert(!StarfishOpusConfig::Parse(config.header.data(), 19, 1, 44100, &result));
  assert(!StarfishOpusConfig::Parse(config.header.data(), 19, 1, 48000, nullptr));
  for (const auto index : {0, 8, 9, 18}) {
    auto broken = config.header;
    broken[index] = 255;
    assert(!StarfishOpusConfig::Parse(broken.data(), 19, 1, 48000, &result));
  }
}

void TestTiming() {
  const auto original = Config();
  StarfishSharedSessionPlan plan;
  assert(PlanStarfishOpusSession(original, -6500, 0, 0, true, &plan));
  assert(plan.epoch_us == 6500 && plan.target_native_us == 6500);
  assert(plan.discard_samples == 312);
  int64_t audio_ns, video_ns;
  assert(plan.ToNativeNanoseconds(-6500, &audio_ns) && audio_ns == 0);
  assert(plan.ToNativeNanoseconds(0, &video_ns) && video_ns == 6500000);
  assert(!plan.ToNativeNanoseconds(-6501, &audio_ns));
  assert(!plan.ToNativeNanoseconds(0, nullptr));

  // A preceding video keyframe can set the epoch, not just negative audio PTS.
  assert(PlanStarfishOpusSession(original, -6500, -1000000, 0, true, &plan));
  assert(plan.epoch_us == 1000000 && plan.target_native_us == 1000000);
  assert(plan.ToNativeNanoseconds(-6500, &audio_ns) && audio_ns == 993500000);
  assert(plan.ToNativeNanoseconds(-1000000, &video_ns) && video_ns == 0);

  // Do not import the probe's 312-sample codec delay into different streams.
  assert(PlanStarfishOpusSession(Config(960, 1), -20000, 0, 0, true, &plan));
  assert(plan.discard_samples == 960 && plan.epoch_us == 20000);
  assert(PlanStarfishOpusSession(Config(317), -6604, 0, 0, true, &plan));
  assert(plan.discard_samples == 317);  // rounded microsecond timestamp
  assert(!PlanStarfishOpusSession(original, 0, 0, 0, true, &plan));

  // Non-fixture seek timestamps and different packet boundaries; no fixed
  // 20 ms duration or integer-second target. Preserve every other header byte.
  const int64_t target = 123456789;
  for (const int64_t pre_roll : {80000, 80123, 86500, 120000}) {
    assert(PlanStarfishOpusSession(original, target - pre_roll,
                                  target - 1000000, target, false, &plan));
    assert(plan.discard_samples == (pre_roll * 48 + 500) / 1000);
    assert(plan.epoch_us == 0 && plan.target_native_us == target);
    for (size_t i = 0; i < original.header.size(); ++i)
      if (i != 10 && i != 11) assert(plan.opus.header[i] == original.header[i]);
    assert(plan.ToNativeNanoseconds(target - pre_roll, &audio_ns));
    assert(plan.ToNativeNanoseconds(target - 1000000, &video_ns));
    assert(audio_ns - video_ns == (1000000 - pre_roll) * 1000);
  }
  // Backward seek near the stream origin may have less than 80 ms available.
  assert(PlanStarfishOpusSession(original, -6500, 0, 20000, true, &plan));
  assert(plan.discard_samples == 1272);
  assert(PlanStarfishOpusSession(original, 10000, 0, 20000, false, &plan));
  assert(plan.target_native_us == 20000 && plan.discard_samples == 480);
  assert(PlanStarfishOpusSession(original, 0, 0, 79999, false, &plan));
  assert(plan.target_native_us == 79999);
  assert(!PlanStarfishOpusSession(original, 1, 0, 0, true, &plan));
  assert(!PlanStarfishOpusSession(original, -10000, 0, -1, true, &plan));
  assert(PlanStarfishOpusSession(original, 0, 0, 1365312, false, &plan));
  assert(plan.discard_samples == 65535);
  assert(!PlanStarfishOpusSession(original, 0, 0, 1365333, false, &plan));
  assert(!PlanStarfishOpusSession(original, 0, 0, 2000000, false, &plan));
  const auto max = std::numeric_limits<int64_t>::max();
  const auto min = std::numeric_limits<int64_t>::min();
  assert(!PlanStarfishOpusSession(original, min, 0, 0, true, &plan));
  assert(!PlanStarfishOpusSession(original, 0, max, 80000, false, &plan));
  assert(!PlanStarfishOpusSession(original, max / 1000 - 80000, -1,
                                max / 1000, false, &plan));
  assert(!plan.ToNativeNanoseconds(max, &audio_ns));
  assert(!plan.ToNativeNanoseconds(min, &audio_ns));
  assert(!PlanStarfishOpusSession(original, -6500, 0, 0, true, nullptr));
  auto malformed = original;
  malformed.header[18] = 1;
  assert(!PlanStarfishOpusSession(malformed, -6500, 0, 0, true, &plan));
}

void TestAacConfigAndPlan() {
  StarfishAacConfig config;
  // AAC-LC, 48 kHz, stereo: the compact AudioSpecificConfig form.
  const uint8_t lc_stereo_48k[2] = {0x11, 0x90};
  assert(StarfishAacConfig::Parse(lc_stereo_48k, sizeof(lc_stereo_48k), &config));
  assert(config.profile == 2 && config.sample_rate == 48000 &&
         config.channels == 2);
  assert(config.Matches(config));
  StarfishAacConfig same;
  assert(StarfishAacConfig::Parse(lc_stereo_48k, sizeof(lc_stereo_48k), &same));
  assert(config.Matches(same));

  // Cobalt carries the ASC in a 16-byte buffer padded with zeros (observed
  // on live playback: AAC-LC 44.1 kHz stereo).
  const uint8_t padded_lc_44k[16] = {0x12, 0x10};
  assert(StarfishAacConfig::Parse(padded_lc_44k, sizeof(padded_lc_44k), &config));
  assert(config.profile == 2 && config.sample_rate == 44100 &&
         config.channels == 2 && config.asc[0] == 0x12 && config.asc[1] == 0x10);
  StarfishAacConfig compact;
  const uint8_t lc_44k[2] = {0x12, 0x10};
  assert(StarfishAacConfig::Parse(lc_44k, sizeof(lc_44k), &compact));
  assert(config.Matches(compact));  // padding must not change the config

  StarfishAacConfig different;
  // AAC-LC 44.1 kHz mono: channel configuration 1, unlike the stereo config
  // above.
  const uint8_t lc_mono[2] = {0x12, 0x08};
  assert(StarfishAacConfig::Parse(lc_mono, sizeof(lc_mono), &different));
  assert(different.profile == 2 && different.sample_rate == 44100 &&
         different.channels == 1);
  assert(!config.Matches(different));

  assert(!StarfishAacConfig::Parse(nullptr, 2, &config));
  assert(!StarfishAacConfig::Parse(lc_44k, 0, &config));
  assert(!StarfishAacConfig::Parse(lc_44k, 17, &config));
  // Non-zero padding is a real extended ASC, not Cobalt's zero padding.
  const uint8_t extended[3] = {0x11, 0x90, 1};
  assert(!StarfishAacConfig::Parse(extended, sizeof(extended), &config));
  const uint8_t escape[2] = {0xF8, 0x00};  // object type 31 needs extension
  assert(!StarfishAacConfig::Parse(escape, sizeof(escape), &config));
  const uint8_t explicit_rate[2] = {0x0F, 0x00};  // rate index 15
  assert(!StarfishAacConfig::Parse(explicit_rate, sizeof(explicit_rate), &config));
  const uint8_t he_aac[2] = {0x28, 0x60};  // AOT 5 (HE): keep on the legacy path
  assert(!StarfishAacConfig::Parse(he_aac, sizeof(he_aac), &config));
  const uint8_t no_channels[2] = {0x10, 0x00};  // channel config 0
  assert(!StarfishAacConfig::Parse(no_channels, sizeof(no_channels), &config));
  assert(!StarfishAacConfig::Parse(lc_44k, sizeof(lc_44k), nullptr));

  StarfishSharedSessionPlan plan;
  assert(PlanStarfishAacSession(config, 0, 0, 0, &plan));
  assert(!plan.is_opus && plan.discard_samples == 0);
  assert(plan.epoch_us == 0 && plan.target_native_us == 0);
  assert(plan.aac.profile == 2 && plan.aac.sample_rate == 44100);
  int64_t audio_ns, video_ns;
  assert(plan.ToNativeNanoseconds(0, &audio_ns) && audio_ns == 0);

  // A preceding video keyframe sets the epoch exactly like the Opus plan.
  assert(PlanStarfishAacSession(config, 0, -500000, 0, &plan));
  assert(plan.epoch_us == 500000 && plan.target_native_us == 500000);
  assert(plan.ToNativeNanoseconds(0, &audio_ns) && audio_ns == 500000000);
  assert(plan.ToNativeNanoseconds(-500000, &video_ns) && video_ns == 0);

  // Seek targets and non-zero starts keep the epoch math, discard stays zero.
  assert(PlanStarfishAacSession(config, 100000, 100000, 200000, &plan));
  assert(plan.discard_samples == 0 && plan.target_native_us == 200000);
  assert(plan.ToNativeNanoseconds(100000, &audio_ns) && audio_ns == 100000000);
  assert(plan.ToNativeNanoseconds(200000, &audio_ns) && audio_ns == 200000000);

  assert(!PlanStarfishAacSession(config, 50000, 0, 20000, &plan));  // audio after target
  assert(!PlanStarfishAacSession(config, -10000, 0, -1, &plan));
  assert(!PlanStarfishAacSession(config, 0, 0, 0, nullptr));
  StarfishAacConfig broken;
  broken.profile = 0;
  assert(!PlanStarfishAacSession(broken, 0, 0, 0, &plan));
  const auto max = std::numeric_limits<int64_t>::max();
  const auto min = std::numeric_limits<int64_t>::min();
  assert(!PlanStarfishAacSession(config, min, 0, 0, &plan));
  assert(!PlanStarfishAacSession(config, 0, max, 80000, &plan));
  assert(!plan.ToNativeNanoseconds(max, &audio_ns));

  // Rate restart overloads: same window rules, AAC variant plans without discard.
  assert(PlanStarfishRateRestart(config, 100000, 150000, 200000, &plan));
  assert(!plan.is_opus && plan.discard_samples == 0);
  assert(!PlanStarfishRateRestart(config, 100000, 100000, 1000000 + 200000, &plan));
}

void TestCobaltAudioTiming() {
  using starboard::shared::webos::StarfishAudioTiming;
  using starboard::shared::webos::ResolveStarfishOpusPacketTime;
  StarfishAudioTiming timing{312, 80000, 0, 0, 20000}, decoded;
  const auto wire = timing.Encode();
  assert(wire[8] == 0x38 && wire[9] == 1); // fixed little-endian, not struct ABI
  assert(StarfishAudioTiming::Decode(wire.data(), wire.size(), &decoded));
  assert(decoded.codec_delay_samples == 312 && decoded.seek_preroll_us == 80000);
  assert(decoded.duration_us == 20000 && decoded.Encode() == wire);
  assert(!StarfishAudioTiming::Decode(nullptr, wire.size(), &decoded));
  assert(!StarfishAudioTiming::Decode(wire.data(), wire.size() - 1, &decoded));
  assert(!StarfishAudioTiming::Decode(wire.data(), wire.size(), nullptr));
  auto invalid = wire;
  invalid[7] = '2';
  assert(!StarfishAudioTiming::Decode(invalid.data(), invalid.size(), &decoded));
  timing.discard_front_us = -1;
  invalid = timing.Encode();
  assert(!StarfishAudioTiming::Decode(invalid.data(), invalid.size(), &decoded));
  timing.discard_front_us = 0;
  int64_t pts;
  assert(ResolveStarfishOpusPacketTime(Config(), timing, 0, &pts) && pts == -6500);
  assert(ResolveStarfishOpusPacketTime(Config(), timing, 10000000, &pts) && pts == 9993500);
  assert(!ResolveStarfishOpusPacketTime(Config(), timing, -1, &pts));
  assert(!ResolveStarfishOpusPacketTime(Config(), timing, std::numeric_limits<int64_t>::max(), &pts));
  assert(!ResolveStarfishOpusPacketTime(Config(), timing, 0, nullptr));
  timing.codec_delay_samples = 317;
  assert(!ResolveStarfishOpusPacketTime(Config(), timing, 0, &pts)); // mismatched container delay
  assert(ResolveStarfishOpusPacketTime(Config(317), timing, 0, &pts) && pts == -6604);
  timing.codec_delay_samples = 312;
  timing.discard_front_us = 1000;
  assert(!ResolveStarfishOpusPacketTime(Config(), timing, 0, &pts));
  timing.discard_front_us = 0; timing.discard_back_us = 1000;
  assert(ResolveStarfishOpusPacketTime(Config(), timing, 0, &pts) && pts == -6500);
  timing.discard_back_us = 20001;
  assert(!ResolveStarfishOpusPacketTime(Config(), timing, 0, &pts));
  timing.discard_back_us = 0; timing.duration_us = 0;
  assert(!ResolveStarfishOpusPacketTime(Config(), timing, 0, &pts));
  timing.duration_us = 120001;
  assert(!ResolveStarfishOpusPacketTime(Config(), timing, 0, &pts));
  timing.duration_us = 60000;
  assert(ResolveStarfishOpusPacketTime(Config(), timing, 60000, &pts) && pts == 53500);
  timing.seek_preroll_us = 80001;
  assert(!ResolveStarfishOpusPacketTime(Config(), timing, 0, &pts));
}

void TestVideoConfigurationTransitions() {
  using Result = StarfishVideoConfiguration::UpdateResult;
  StarfishVideoConfiguration configuration;
  assert(!configuration.initialized());
  assert(configuration.Update(2560, 1440, true, 10, true) ==
         Result::kInitial);
  assert(configuration.initialized() && configuration.width() == 2560 &&
         configuration.height() == 1440 && configuration.hdr() &&
         configuration.bits() == 10);
  assert(configuration.Update(2560, 1440, true, 10, false) ==
         Result::kUnchanged);

  // Adaptive resolution changes are safe only at a compressed keyframe.
  assert(configuration.Update(3840, 2160, true, 10, false) ==
         Result::kResolutionChangeNeedsKeyframe);
  assert(configuration.width() == 2560 && configuration.height() == 1440);
  assert(configuration.Update(3840, 2160, true, 10, true) ==
         Result::kResolutionChanged);
  assert(configuration.width() == 3840 && configuration.height() == 2160);

  // Do not silently carry a live native session across SDR/HDR or bit-depth
  // changes until those transitions are independently validated on the TV.
  assert(configuration.Update(1920, 1080, false, 10, true) ==
         Result::kColorChanged);
  assert(configuration.Update(1920, 1080, true, 8, true) ==
         Result::kColorChanged);
  assert(configuration.width() == 3840 && configuration.height() == 2160 &&
         configuration.hdr() && configuration.bits() == 10);

  configuration.Reset();
  assert(!configuration.initialized());
  assert(configuration.Update(1920, 1080, false, 8, false) ==
         Result::kInitial);
}

using State = StarfishAvSessionState<std::shared_ptr<int>>;
using Stream = State::Stream;
using Enqueue = State::EnqueueResult;
using Feed = State::FeedResult;
const auto audio = Stream::kAudio;
const auto video = Stream::kVideo;
State::Packet Packet(size_t bytes, int64_t pts = 0) {
  return {std::make_shared<int>(42), bytes, pts};
}

void TestQueues() {
  State state({3, 12}, {2, 20});
  const auto generation = state.generation();
  assert(!state.ReadyToSubmitEos());
  assert(!state.NativeEnded(generation));
  assert(state.Enqueue(generation, audio, {}) == Enqueue::kInvalid);
  assert(state.Enqueue(generation, audio, {Packet(0)}) == Enqueue::kInvalid);
  assert(state.Enqueue(generation, audio, {{nullptr, 1, 0}}) == Enqueue::kInvalid);
  assert(state.Enqueue(generation, audio, {Packet(13)}) == Enqueue::kInvalid);
  assert(state.Enqueue(generation, audio, {Packet(7), Packet(6)}) == Enqueue::kInvalid);
  assert(state.queued_bytes(audio) == 0);
  assert(state.Enqueue(generation, audio, {Packet(1), Packet(1), Packet(1),
                                         Packet(1)}) == Enqueue::kInvalid);
  assert(state.Enqueue(generation, audio, {Packet(5, -6500)}) == Enqueue::kAccepted);
  assert(state.Enqueue(generation, audio, {Packet(4), Packet(4)}) == Enqueue::kFull);
  assert(state.queued_packets(audio) == 1);  // no partial batch admission
  assert(state.Enqueue(generation, audio, {Packet(3), Packet(4)}) == Enqueue::kAccepted);
  assert(state.queued_bytes(audio) == 12 && state.queued_packets(audio) == 3);
  assert(state.Enqueue(generation, audio, {Packet(1)}) == Enqueue::kFull);
  assert(state.Enqueue(generation, video, {Packet(20)}) == Enqueue::kAccepted);

  State::FeedTicket a{}, v{}, retry{};
  assert(state.NextFeed(video, &v));
  assert(state.CompleteFeed(v, Feed::kRetry));
  assert(state.NextFeed(video, &retry));
  assert(v.packet.buffer == retry.packet.buffer && v.sequence == retry.sequence);
  assert(state.queued_bytes(video) == 20);
  assert(state.NextFeed(audio, &a) && a.packet.pts_us == -6500);
  assert(state.CompleteFeed(a, Feed::kAccepted)); // video retry doesn't block audio
  assert(!state.CompleteFeed(a, Feed::kAccepted)); // duplicate completion
  assert(state.queued_bytes(audio) == 7);

  assert(state.WriteEos(generation, audio));
  assert(state.Enqueue(generation, audio, {Packet(1)}) == Enqueue::kClosed);
  assert(state.WriteEos(generation, video));
  assert(!state.ReadyToSubmitEos()); // queued data must reach native Feed first
  assert(state.CompleteFeed(v, Feed::kAccepted));
  while (state.NextFeed(audio, &a)) assert(state.CompleteFeed(a, Feed::kAccepted));
  assert(state.ReadyToSubmitEos());
  assert(!state.NativeEnded(generation)); // input drain is not presentation EOS
  assert(state.EosSubmitted(generation));
  assert(!state.ReadyToSubmitEos() && !state.EosSubmitted(generation));
  assert(state.NativeEnded(generation) && state.ended());
  assert(!state.NativeEnded(generation));
}

void TestGenerationsAndOwnership() {
  State state({4, 100}, {4, 100});
  State::FeedTicket old{};
  auto packet = Packet(10);
  std::weak_ptr<int> storage = packet.buffer;
  assert(state.Enqueue(state.generation(), audio, {packet}) == Enqueue::kAccepted);
  packet.buffer.reset();
  assert(state.NextFeed(audio, &old));
  const auto old_generation = state.generation();
  assert(state.Reset());
  assert(!storage.expired()); // pending native Feed still owns its input
  assert(state.queued_bytes(audio) == 0 && state.queued_packets(video) == 0);
  assert(state.Enqueue(state.generation(), audio, {Packet(9)}) == Enqueue::kAccepted);
  assert(!state.CompleteFeed(old, Feed::kAccepted));
  assert(!state.CompleteFeed(old, Feed::kError) && !state.failed());
  assert(state.queued_bytes(audio) == 9);
  assert(state.Enqueue(old_generation, video, {Packet(1)}) == Enqueue::kStale);
  assert(!state.WriteEos(old_generation, audio));
  assert(!state.EosSubmitted(old_generation));
  assert(!state.NativeEnded(old_generation));
  old.packet.buffer.reset();
  assert(storage.expired());

  State::FeedTicket current{};
  assert(state.NextFeed(audio, &current));
  assert(state.CompleteFeed(current, Feed::kError));
  assert(state.failed() && !state.NextFeed(audio, &current));
  assert(!state.WriteEos(state.generation(), audio));
  assert(state.Enqueue(state.generation(), video, {Packet(1)}) == Enqueue::kClosed);
  assert(!state.NativeEnded(state.generation()));
  assert(state.Reset() && !state.failed() && !state.ended());
  assert(state.Enqueue(state.generation(), video, {Packet(1)}) == Enqueue::kAccepted);

  State disabled({0, 0}, {1, 0});
  assert(disabled.Enqueue(disabled.generation(), audio, {Packet(1)}) == Enqueue::kInvalid);
  assert(disabled.Enqueue(disabled.generation(), video, {Packet(1)}) == Enqueue::kInvalid);
  State huge({2, std::numeric_limits<size_t>::max()}, {1, 1});
  assert(huge.Enqueue(huge.generation(), audio,
      {Packet(std::numeric_limits<size_t>::max()), Packet(1)}) == Enqueue::kInvalid);
}


State::Packet KeyPacket(int64_t pts, size_t bytes = 100) {
  State::Packet packet = Packet(bytes, pts);
  packet.is_key_frame = true;
  return packet;
}

// Observed on the TV: at 1.75x a seek to 412.176992 s restarted on the video
// keyframe at 406.406 s (5.77 s earlier). The native session presented that one
// frame, never advanced, and Cobalt then reported a 20 s stall. The next
// keyframe of the same stream is at 412.2118 s.
constexpr int64_t kFarTargetUs = 412176992;
constexpr int64_t kFarKeyframeUs = 406406000;
constexpr int64_t kNextKeyframeUs = 412211800;
constexpr int64_t kFrameUs = 33333;

void TestSeekSnapPolicy() {
  using Action = StarfishSeekSnapDecision::Action;
  const int64_t window = 1000000, ahead = 900000;
  std::vector<StarfishSeekSnapCandidate> far{{kFarKeyframeUs, true}};
  for (int i = 1; i < 60; ++i)
    far.push_back({kFarKeyframeUs + i * kFrameUs, false});
  far.push_back({kNextKeyframeUs, true});

  auto decision = PlanStarfishSeekSnap(far, kFarTargetUs, window, ahead);
  assert(decision.action == Action::kStartAtKeyframe);
  assert(decision.keyframe_us == kNextKeyframeUs && decision.discard_count == 60);

  // A keyframe already near the target keeps the existing start point.
  const std::vector<StarfishSeekSnapCandidate> near{{412211800, true},
                                                    {412245166, false}};
  decision = PlanStarfishSeekSnap(near, 412455008, window, ahead);
  assert(decision.action == Action::kFeedFromFront);
  // Just after the target is inside the window as well.
  const std::vector<StarfishSeekSnapCandidate> after{{412489333, true}};
  decision = PlanStarfishSeekSnap(after, 412455008, window, ahead);
  assert(decision.action == Action::kFeedFromFront);
  // A keyframe slightly before the target is inside the window.
  const std::vector<StarfishSeekSnapCandidate> before{{kFarKeyframeUs, true},
                                                     {412000000, true}};
  decision = PlanStarfishSeekSnap(before, kFarTargetUs, window, ahead);
  assert(decision.action == Action::kStartAtKeyframe &&
         decision.keyframe_us == 412000000);

  // Still inside the too-early GOP: keep scanning, release nothing yet.
  std::vector<StarfishSeekSnapCandidate> partial{{kFarKeyframeUs, true}};
  for (int i = 1; i < 10; ++i) partial.push_back({kFarKeyframeUs + i * kFrameUs, false});
  decision = PlanStarfishSeekSnap(partial, kFarTargetUs, window, ahead);
  assert(decision.action == Action::kKeepScanning);

  // A keyframe past the forward bound is not a start candidate.
  const std::vector<StarfishSeekSnapCandidate> too_far{{kFarKeyframeUs, true},
                                                       {kFarTargetUs + 6 * 1000000, true}};
  decision = PlanStarfishSeekSnap(too_far, kFarTargetUs, window, ahead);
  assert(decision.action == Action::kOutsideWindow);

  decision = PlanStarfishSeekSnap({}, kFarTargetUs, window, ahead);
  assert(decision.action == Action::kWait);
}

void TestPeekAndDiscard() {
  State state({4, 1000}, {4, 1000});
  const auto generation = state.generation();
  assert(state.Peek(video, 4).empty());
  assert(state.Enqueue(generation, video,
      {KeyPacket(1000), Packet(100, 2000), Packet(100, 3000)}) == Enqueue::kAccepted);
  auto pending = state.Peek(video, 8);
  assert(pending.size() == 3);
  assert(pending[0].is_key_frame && !pending[1].is_key_frame);
  assert(pending[0].pts_us == 1000 && pending[2].pts_us == 3000);
  assert(state.Peek(video, 2).size() == 2);

  // Releasing a middle packet keeps feed order and byte accounting intact.
  assert(state.Discard(generation, video, pending[1].sequence));
  assert(!state.Discard(generation, video, pending[1].sequence));
  assert(state.queued_packets(video) == 2 && state.queued_bytes(video) == 200);
  State::FeedTicket ticket{};
  assert(state.NextFeed(video, &ticket) && ticket.packet.pts_us == 1000);
  assert(state.CompleteFeed(ticket, Feed::kAccepted));
  assert(state.NextFeed(video, &ticket) && ticket.packet.pts_us == 3000);
  assert(!state.Discard(generation + 7, video, ticket.sequence));
  assert(state.Discard(generation, video, ticket.sequence));
  assert(state.queued_packets(video) == 0 && state.queued_bytes(video) == 0);
  assert(state.Reset());
  assert(!state.Discard(state.generation(), video, ticket.sequence));
}

void TestSeekRetarget() {
  using Action = StarfishSeekRetargetResult::Action;
  const size_t kHold = starboard::shared::webos::kStarfishSeekHoldPackets;
  State state({256, 1 << 20}, {kHold, 32 << 20});
  StarfishSeekRetarget<State> retarget;
  retarget.Begin(kFarTargetUs, 0);
  const auto generation = state.generation();

  // No input yet: wait, and the deadline must not start before the first GOP.
  assert(retarget.Step(&state, generation, 10000000).action == Action::kWait);
  assert(!retarget.stats().given_up);

  // The demuxer delivers audio at the seek target and video from the earlier
  // keyframe, interleaved, as the TV trace shows. Audio only extends a few
  // hundred milliseconds beyond the target; video must walk 5.8 s of GOP.
  int64_t audio_pts = 412074500;
  int64_t video_pts = kFarKeyframeUs;
  bool started = false;
  for (int i = 0; i < 400 && !started; ++i) {
    if (audio_pts < kFarTargetUs + 300000) {
      assert(state.Enqueue(generation, audio,
          {Packet(100, audio_pts)}) == Enqueue::kAccepted);
      audio_pts += 20000;
    }
    // The GOP boundary is not on this stream's 33.33 ms frame grid.
    const bool key = video_pts == kFarKeyframeUs || video_pts >= kNextKeyframeUs;
    const int64_t pts = key && video_pts != kFarKeyframeUs ? kNextKeyframeUs : video_pts;
    assert(state.Enqueue(generation, video,
        {key ? KeyPacket(pts, 100) : Packet(100, pts)}) == Enqueue::kAccepted);
    video_pts += kFrameUs;
    // A buffered GOP arrives within the deadline; keep the clock monotonic.
    const auto result = retarget.Step(&state, generation, 10000000 + i * 1000);
    if (result.action == Action::kWait) {
      // Nothing is released while scanning, so an abandoned retarget cannot
      // leave a hole in the stream the demuxer delivered.
      assert(state.queued_packets(video) == static_cast<size_t>(i) + 1);
    }
    if (result.action == Action::kStart) {
      assert(result.keyframe_us == kNextKeyframeUs);
      started = true;
    } else {
      assert(result.action == Action::kWait);
    }
  }
  assert(started);
  assert(retarget.stats().video_packets > 100);
  assert(retarget.stats().keyframe_us == kNextKeyframeUs);
  // The session starts 100 ms after the snapped keyframe, still within the
  // published seek tolerance of the requested target.
  assert(retarget.start_us() == kNextKeyframeUs + 100000);
  assert(retarget.start_us() - kFarTargetUs <= 1000000);
  const auto front = state.Peek(video, 1);
  assert(!front.empty() && front.front().is_key_frame &&
         front.front().pts_us == kNextKeyframeUs);
  const auto audio_front = state.Peek(audio, 1);
  assert(!audio_front.empty());
  assert(audio_front.front().pts_us >= kNextKeyframeUs - 100000);
  // The snapped start, audio and video times plan a valid Opus restart: the
  // pre-skip plan discards the 197.3 ms between retained audio and the start.
  const long long gap_us = retarget.start_us() - audio_front.front().pts_us;
  const unsigned gap_samples =
      static_cast<unsigned>((gap_us * 48 + 500) / 1000);
  StarfishSharedSessionPlan plan;
  assert(PlanStarfishOpusSession(Config(), audio_front.front().pts_us,
                                kNextKeyframeUs, retarget.start_us(), false,
                                &plan));
  assert(plan.discard_samples == gap_samples && gap_samples > 4000);

  // A demuxer restart close to the target needs no retarget at all.
  StarfishSeekRetarget<State> direct;
  direct.Begin(412455008, 0);
  State near({256, 1 << 20}, {kHold, 32 << 20});
  assert(near.Enqueue(near.generation(), audio, {Packet(100, 412354500)}) ==
         Enqueue::kAccepted);
  assert(near.Enqueue(near.generation(), video, {KeyPacket(412211800)}) ==
         Enqueue::kAccepted);
  assert(direct.Step(&near, near.generation(), 1000).action == Action::kDirect);
  assert(near.queued_packets(video) == 1 && near.queued_packets(audio) == 1);

  // With no later keyframe yet, expiry preserves packets for native 1x
  // preroll. The later rate change still requires forward presentation.
  StarfishSeekRetarget<State> stuck;
  stuck.Begin(kFarTargetUs, 0);
  State long_gop({256, 1 << 20}, {kHold, 32 << 20});
  assert(long_gop.Enqueue(long_gop.generation(), video, {KeyPacket(kFarKeyframeUs)}) ==
         Enqueue::kAccepted);
  for (int i = 1; i < 60; ++i)
    assert(long_gop.Enqueue(long_gop.generation(), video,
        {Packet(100, kFarKeyframeUs + i * kFrameUs)}) == Enqueue::kAccepted);
  auto result = stuck.Step(&long_gop, long_gop.generation(), 1000);
  assert(result.action == Action::kWait);
  assert(long_gop.queued_packets(video) == 60);  // held, nothing released
  result = stuck.Step(&long_gop, long_gop.generation(), 2000999);
  assert(result.action == Action::kWait && stuck.active());
  result = stuck.Step(&long_gop, long_gop.generation(), 2001000);
  assert(result.action == Action::kGiveUp && stuck.stats().given_up);
  assert(!stuck.active());
  assert(long_gop.queued_packets(video) == 60);
}

void TestSeekRetargetBoundsAndReset() {
  using Action = StarfishSeekRetargetResult::Action;
  constexpr int64_t target = 10000000;
  // Cover both a distant first packet and a tempting five-second-ahead next
  // keyframe. Neither can bypass the tolerance through the direct-start path.
  for (bool distant_front : {false, true}) {
    State state({256, 1 << 20}, {512, 32 << 20});
    StarfishSeekRetarget<State> retarget;
    retarget.Begin(target, 0);
    assert(state.Enqueue(state.generation(), audio, {Packet(100, target-100000)}) == Enqueue::kAccepted);
    if (!distant_front)
      assert(state.Enqueue(state.generation(), video, {KeyPacket(target-5000000)}) == Enqueue::kAccepted);
    assert(state.Enqueue(state.generation(), video, {KeyPacket(target+5000000)}) == Enqueue::kAccepted);
    const auto count = state.queued_packets(video);
    assert(retarget.Step(&state, state.generation(), 1).action == Action::kGiveUp);
    assert(!retarget.active());
    assert(state.queued_packets(video) == count && state.queued_packets(audio) == 1);
  }
  // Account for the 100 ms native-start guard: +900 ms is the latest usable
  // keyframe, so the actual snapped position is never more than +1 second.
  for (int64_t offset : {900000, 900001}) {
    State state({256, 1 << 20}, {512, 32 << 20});
    StarfishSeekRetarget<State> retarget;
    retarget.Begin(target, 0);
    assert(state.Enqueue(state.generation(), video,
        {KeyPacket(target-5000000), KeyPacket(target+offset)}) == Enqueue::kAccepted);
    assert(state.Enqueue(state.generation(), audio, {Packet(100, target+offset-100000)}) == Enqueue::kAccepted);
    const auto result = retarget.Step(&state, state.generation(), 1);
    if (offset == 900000) {
      assert(result.action == Action::kStart && retarget.start_us() == target+1000000);
    } else {
      assert(result.action == Action::kGiveUp && state.queued_packets(video) == 2);
    }
  }
  // Late audio cannot move an otherwise valid keyframe beyond the tolerance.
  State state({256, 1 << 20}, {512, 32 << 20});
  StarfishSeekRetarget<State> retarget;
  retarget.Begin(target, 0);
  assert(state.Enqueue(state.generation(), video,
      {KeyPacket(target-5000000), KeyPacket(target+800000)}) == Enqueue::kAccepted);
  assert(state.Enqueue(state.generation(), audio, {Packet(100, target+950000)}) == Enqueue::kAccepted);
  assert(retarget.Step(&state, state.generation(), 1).action == Action::kWait);
  assert(state.queued_packets(video) == 2 && state.queued_packets(audio) == 1);
  const auto old_generation = state.generation();
  assert(state.Reset());
  retarget.Begin(target+1000000, 100);
  assert(state.Enqueue(state.generation(), video, {KeyPacket(target+900000)}) == Enqueue::kAccepted);
  // A delayed old-generation attempt cannot commit or disable the new seek.
  assert(retarget.Step(&state, old_generation, 101).action == Action::kWait);
  assert(retarget.active() && state.queued_packets(video) == 1);
  assert(retarget.Step(&state, state.generation(), 102).action == Action::kDirect);
}

void TestShortPrerollPlan() {
  StarfishSharedSessionPlan plan;
  // Exact user-reported timestamps: the MSE audio range begins too late for
  // the full configured preroll. Discard 1616 samples, preserving the target.
  assert(PlanStarfishOpusSession(Config(),2759994500,2757708333,
                                 2760028160,false,&plan));
  assert(plan.target_native_us==2760028160 && plan.discard_samples==1616);
  for (int64_t gap : {0,1,10000,33660,50000,79999,80000,100000}) {
    const int64_t target=1000000;
    assert(PlanStarfishOpusSession(Config(),target-gap,0,target,false,&plan));
    assert(plan.target_native_us==target);
    assert(plan.discard_samples==(gap*48+500)/1000);
  }
  // Never accept audio after the target or alter stream-origin codec delay.
  assert(!PlanStarfishOpusSession(Config(),1000001,0,1000000,false,&plan));
  assert(!PlanStarfishOpusSession(Config(),0,0,0,true,&plan));
}
void TestKnownDistantNextKeyframe() {
  State state({4,1000},{4,1000});
  const auto gen=state.generation();
  state.Enqueue(gen,video,{KeyPacket(2752083333),KeyPacket(2757708333)});
  StarfishSeekRetarget<State> retarget;
  retarget.Begin(2756000000,0);
  // Wait for audio to avoid starting while its actual first packet is unknown.
  assert(retarget.Step(&state,gen,100).action==StarfishSeekRetargetResult::Action::kWait);
  state.Enqueue(gen,audio,{Packet(100,2755894500)});
  assert(retarget.Step(&state,gen,101).action==StarfishSeekRetargetResult::Action::kGiveUp);
  assert(state.queued_packets(video)==2 && state.queued_packets(audio)==1);
  assert(retarget.stats().video_packets==0 && retarget.stats().audio_packets==0);
}

void TestRateRestartPlan() {
  StarfishSharedSessionPlan plan;
  plan.target_native_us = -1;
  // Audio near the current position cannot support rewinding to an old GOP.
  assert(!PlanStarfishRateRestart(Config(), 3900000, 0, 4000000, &plan));
  assert(plan.target_native_us == -1);
  assert(PlanStarfishRateRestart(Config(), 3900000, 4000000, 4000000, &plan));
  assert(plan.target_native_us == 4000000 && plan.discard_samples == 4800);
  // Preserve the exact position even when less preroll is available.
  assert(PlanStarfishRateRestart(Config(), 3950000, 4000000, 4000000, &plan));
  assert(plan.target_native_us == 4000000 && plan.discard_samples == 2400);
  assert(!PlanStarfishRateRestart(Config(), 3900000, 4100000, 4000000, &plan));
  assert(!PlanStarfishRateRestart(Config(), std::numeric_limits<int64_t>::max(),
                                 0, 4000000, &plan));
}

void TestColorMetadataFallback() {
  using starboard::shared::webos::HasColorMetadata;
  using starboard::shared::webos::ResolveColorMetadata;

  struct FakeMastering {
    float primary_r_chromaticity_x = 0.0f;
    float primary_r_chromaticity_y = 0.0f;
    float primary_g_chromaticity_x = 0.0f;
    float primary_g_chromaticity_y = 0.0f;
    float primary_b_chromaticity_x = 0.0f;
    float primary_b_chromaticity_y = 0.0f;
    float white_point_chromaticity_x = 0.0f;
    float white_point_chromaticity_y = 0.0f;
    float luminance_min = 0.0f;
    float luminance_max = 0.0f;
  };
  struct FakeColorMetadata {
    unsigned int bits_per_channel = 0;
    FakeMastering mastering_metadata{};
    unsigned int max_cll = 0;
    unsigned int max_fall = 0;
    int primaries = 0;
    int transfer = 0;
    int matrix = 0;
    int range = 0;
  };

  // Starboard media.h enum values (SB 13 and SB 14).
  constexpr int kPrimaryBt709 = 1;
  constexpr int kPrimaryUnspecified = 2;
  constexpr int kPrimaryBt2020 = 9;
  constexpr int kPrimaryUnknown = 1000;
  constexpr int kTransferBt709 = 1;
  constexpr int kTransferUnspecified = 2;
  constexpr int kTransferSmpteSt2084 = 16;
  constexpr int kTransferAribStdB67 = 18;
  constexpr int kTransferUnknown = 1000;
  constexpr int kMatrixBt709 = 1;
  constexpr int kMatrixUnspecified = 2;
  constexpr int kMatrixBt2020Ncl = 9;
  constexpr int kMatrixInvalid = 255;
  constexpr int kRangeLimited = 1;

  FakeColorMetadata hdr10{};
  hdr10.bits_per_channel = 10;
  hdr10.primaries = kPrimaryBt2020;
  hdr10.transfer = kTransferSmpteSt2084;
  hdr10.matrix = kMatrixBt2020Ncl;
  hdr10.range = kRangeLimited;
  hdr10.mastering_metadata = {0.708f, 0.292f, 0.170f, 0.797f, 0.131f,
                              0.046f, 0.3127f, 0.3290f, 0.005f, 1000.0f};
  hdr10.max_cll = 1100;
  hdr10.max_fall = 180;
  assert(HasColorMetadata(hdr10));

  // 1. Zero-initialized sample (Cobalt 25 / Starboard 14 InputBuffer) falls
  // back completely to creation-time HDR10 metadata.
  const FakeColorMetadata zeroed{};
  assert(!HasColorMetadata(zeroed));
  const auto from_zero = ResolveColorMetadata(zeroed, hdr10);
  assert(from_zero.bits_per_channel == 10);
  assert(from_zero.transfer == kTransferSmpteSt2084);
  assert(from_zero.primaries == kPrimaryBt2020);
  assert(from_zero.matrix == kMatrixBt2020Ncl);
  assert(from_zero.max_cll == 1100 && from_zero.max_fall == 180);
  assert(from_zero.mastering_metadata.luminance_max == 1000.0f);

  // 2. Explicitly Unspecified/Unknown/Invalid values are also treated as empty.
  FakeColorMetadata unspecified{};
  unspecified.primaries = kPrimaryUnspecified;
  unspecified.transfer = kTransferUnspecified;
  unspecified.matrix = kMatrixUnspecified;
  assert(!HasColorMetadata(unspecified));
  assert(ResolveColorMetadata(unspecified, hdr10).transfer ==
         kTransferSmpteSt2084);

  FakeColorMetadata unknown{};
  unknown.primaries = kPrimaryUnknown;
  unknown.transfer = kTransferUnknown;
  unknown.matrix = kMatrixInvalid;
  assert(!HasColorMetadata(unknown));
  assert(ResolveColorMetadata(unknown, hdr10).bits_per_channel == 10);

  // 3. Empty sample with empty fallback stays empty without inventing HDR.
  const auto both_empty = ResolveColorMetadata(unspecified, zeroed);
  assert(!HasColorMetadata(both_empty));
  assert(both_empty.transfer == kTransferUnspecified);

  // 4. Partial HDR10 sample (same PQ transfer, missing mastering/MaxCLL/MaxFALL
  // or missing bit depth) preserves static HDR fields from fallback.
  FakeColorMetadata partial_hdr10{};
  partial_hdr10.bits_per_channel = 10;
  partial_hdr10.transfer = kTransferSmpteSt2084;
  partial_hdr10.primaries = kPrimaryBt2020;
  partial_hdr10.matrix = kMatrixBt2020Ncl;
  assert(HasColorMetadata(partial_hdr10));
  const auto merged = ResolveColorMetadata(partial_hdr10, hdr10);
  assert(merged.bits_per_channel == 10 &&
         merged.transfer == kTransferSmpteSt2084);
  assert(merged.range == kRangeLimited);
  assert(merged.max_cll == 1100 && merged.max_fall == 180);
  assert(merged.mastering_metadata.primary_r_chromaticity_x == 0.708f);
  assert(merged.mastering_metadata.luminance_max == 1000.0f);

  FakeColorMetadata transfer_only_hdr10{};
  transfer_only_hdr10.transfer = kTransferSmpteSt2084;
  const auto filled = ResolveColorMetadata(transfer_only_hdr10, hdr10);
  assert(filled.bits_per_channel == 10 && filled.primaries == kPrimaryBt2020 &&
         filled.matrix == kMatrixBt2020Ncl && filled.max_cll == 1100);

  // Sample-supplied static HDR metadata is never overwritten by fallback.
  FakeColorMetadata updated_hdr10 = partial_hdr10;
  updated_hdr10.max_cll = 4000;
  updated_hdr10.max_fall = 400;
  updated_hdr10.mastering_metadata.luminance_min = 0.001f;
  updated_hdr10.mastering_metadata.luminance_max = 4000.0f;
  const auto kept = ResolveColorMetadata(updated_hdr10, hdr10);
  assert(kept.max_cll == 4000 && kept.max_fall == 400);
  assert(kept.mastering_metadata.luminance_max == 4000.0f);
  assert(kept.mastering_metadata.primary_r_chromaticity_x == 0.708f);

  // 5. Genuine HDR -> SDR, SDR -> HDR, PQ -> HLG, and 10-bit -> 12-bit
  // switches are preserved so StarfishVideoConfiguration detects kColorChanged.
  FakeColorMetadata sdr{};
  sdr.bits_per_channel = 8;
  sdr.primaries = kPrimaryBt709;
  sdr.transfer = kTransferBt709;
  sdr.matrix = kMatrixBt709;
  const auto hdr_to_sdr = ResolveColorMetadata(sdr, hdr10);
  assert(hdr_to_sdr.bits_per_channel == 8 &&
         hdr_to_sdr.transfer == kTransferBt709 && hdr_to_sdr.max_cll == 0);

  const auto sdr_to_hdr = ResolveColorMetadata(hdr10, sdr);
  assert(sdr_to_hdr.bits_per_channel == 10 &&
         sdr_to_hdr.transfer == kTransferSmpteSt2084);

  FakeColorMetadata hlg{};
  hlg.bits_per_channel = 10;
  hlg.primaries = kPrimaryBt2020;
  hlg.transfer = kTransferAribStdB67;
  hlg.matrix = kMatrixBt2020Ncl;
  const auto pq_to_hlg = ResolveColorMetadata(hlg, hdr10);
  assert(pq_to_hlg.transfer == kTransferAribStdB67 && pq_to_hlg.max_cll == 0 &&
         pq_to_hlg.mastering_metadata.luminance_max == 0.0f);

  FakeColorMetadata hdr12 = partial_hdr10;
  hdr12.bits_per_channel = 12;
  const auto ten_to_twelve = ResolveColorMetadata(hdr12, hdr10);
  assert(ten_to_twelve.bits_per_channel == 12);

  // 6. Seek preserves creation-time fallback when post-seek samples are empty.
  const FakeColorMetadata initial = hdr10;
  FakeColorMetadata active = initial;
  active = ResolveColorMetadata(updated_hdr10, active);
  assert(active.max_cll == 4000);
  // Seek resets active back to initial.
  active = initial;
  const auto post_seek = ResolveColorMetadata(zeroed, active);
  assert(post_seek.bits_per_channel == 10 &&
         post_seek.transfer == kTransferSmpteSt2084 &&
         post_seek.max_cll == 1100);
}

}  // namespace

int main() {
  TestRateTransitionPolicy();
  TestExperimentMode();
  TestConfiguration();
  TestTiming();
  TestAacConfigAndPlan();
  TestCobaltAudioTiming();
  TestVideoConfigurationTransitions();
  TestColorMetadataFallback();
  TestQueues();
  TestGenerationsAndOwnership();
  TestSeekSnapPolicy();
  TestPeekAndDiscard();
  TestSeekRetarget();
  TestSeekRetargetBoundsAndReset();
  TestRateRestartPlan();
  TestShortPrerollPlan();
  TestKnownDistantNextKeyframe();
  std::cout << "Shared Starfish A/V timing and session-state tests passed\n";
}
