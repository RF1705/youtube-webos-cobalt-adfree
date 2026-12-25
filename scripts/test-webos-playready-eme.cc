#include "widevine_cdm/secure_session.h"
#include "starfish_packet.h"
#include "starfish_av_session_state.h"
#include "starboard/drm.h"
#include "starboard/media.h"
#include "starboard/shared/starboard/drm/drm_system_internal.h"
#include <cassert>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>
#include <thread>
namespace starboard { namespace shared { namespace webos {
bool IsWidevineSvpSession(SbDrmSystem);
} } }
extern "C" bool SbMediaIsSupported(SbMediaVideoCodec, SbMediaAudioCodec, const char*);

namespace {
struct State {
  std::mutex mutex;
  std::condition_variable changed;
  std::string sid;
  int phase = 0;
  bool reject = false;
  void Notify(int p) {
    std::lock_guard<std::mutex> l(mutex);
    phase = p;
    changed.notify_all();
  }
  void Wait(int p) {
    std::unique_lock<std::mutex> l(mutex);
    assert(changed.wait_for(l, std::chrono::seconds(2), [&] { return phase >= p; }));
  }
};
void Request(SbDrmSystem, void* c, int ticket, SbDrmStatus status,
    SbDrmSessionRequestType type, const char*, const void* id, int id_size,
    const void* data, int size, const char*) {
  auto* s = static_cast<State*>(c);
  assert(ticket == 17);
  if (s->reject) {
    assert(status == kSbDrmStatusTypeError && !id && !data);
  } else {
    assert(status == kSbDrmStatusSuccess && type == kSbDrmSessionRequestTypeLicenseRequest);
    assert(size == 18 && std::memcmp(data, "private-test-value", size) == 0);
    s->sid.assign(static_cast<const char*>(id), id_size);
  }
  s->Notify(1);
}
void Keys(SbDrmSystem, void* c, const void*, int, int count,
          const SbDrmKeyId*, const SbDrmKeyStatus* statuses) {
  if (count) {
    assert(count == 1 && statuses[0] == kSbDrmKeyStatusUsable);
    static_cast<State*>(c)->Notify(2);
  }
}
void Updated(SbDrmSystem, void* c, int ticket, SbDrmStatus status,
             const char*, const void*, int) {
  assert(ticket == 18 && status == kSbDrmStatusSuccess);
  static_cast<State*>(c)->Notify(3);
}
void Certificate(SbDrmSystem, void* c, int ticket, SbDrmStatus status, const char*) {
  assert(ticket == 19 && status == kSbDrmStatusSuccess);
  static_cast<State*>(c)->Notify(4);
}
void Closed(SbDrmSystem, void* c, const void*, int) { static_cast<State*>(c)->Notify(5); }
}
int main() {
  setenv("YTAF_DRM_MOCK_KEY_SYSTEM", "com.microsoft.playready", 1);
  unsetenv("YTAF_PLAYREADY_EME_TEST");
  assert(!SbMediaIsSupported(kSbMediaVideoCodecH264, kSbMediaAudioCodecAac, "com.microsoft.playready"));
  assert(!SbDrmCreateSystem("com.microsoft.playready", nullptr, Request, Updated, Keys, Certificate, Closed));
  setenv("YTAF_PLAYREADY_EME_TEST", "1", 1);
  assert(SbMediaIsSupported(kSbMediaVideoCodecH264, kSbMediaAudioCodecAac, "com.microsoft.playready"));
  assert(!SbMediaIsSupported(kSbMediaVideoCodecVp9, kSbMediaAudioCodecAac, "com.microsoft.playready"));
  assert(!SbMediaIsSupported(kSbMediaVideoCodecH264, kSbMediaAudioCodecAac, "com.widevine.alpha"));
  for (bool reject : {false, true}) {
    State state;
    state.reject = reject;
    setenv("YTAF_WV_MOCK", reject ? "eme-rejected" : "eme", 1);
    auto* drm = SbDrmCreateSystem("com.microsoft.playready", &state, Request,
                                  Updated, Keys, Certificate, Closed);
    assert(drm);
    // Single experimental CDM instance; no concurrent module reinitialization.
    assert(!SbDrmCreateSystem("com.microsoft.playready", &state, Request, Updated, Keys, Certificate, Closed));
    drm->GenerateSessionUpdateRequest(17, "cenc", "real-init", 9);
    state.Wait(1);
    if (!reject) {
      assert(state.sid.size() == 4 && state.sid[1] == '\0');
      drm->UpdateSession(18, "mock-response!", 14, state.sid.data(), state.sid.size());
      state.Wait(3);
      drm->UpdateServerCertificate(19, "cert", 4);
      state.Wait(4);
      assert(drm->Decrypt(nullptr) == SbDrmSystemPrivate::kFailure);
      drm->CloseSession(state.sid.data(), state.sid.size());
      state.Wait(5);
    }
    delete drm;
  }

  struct Block final : cdm::Buffer, cdm::DecryptedBlock {
    uint32_t size = 0;
    void Destroy() override { std::abort(); }
    uint32_t Capacity() const override { return 64; }
    uint8_t* Data() override { std::abort(); }
    void SetSize(uint32_t value) override { size = value; }
    uint32_t Size() const override { return size; }
    void SetDecryptedBuffer(cdm::Buffer*) override { std::abort(); }
    cdm::Buffer* DecryptedBuffer() override { return this; }
    void SetTimestamp(int64_t) override {}
    int64_t Timestamp() const override { return 19000; }
  } block;
  setenv("YTAF_DRM_MOCK_KEY_SYSTEM", "com.widevine.alpha", 1);
  setenv("YTAF_WV_MOCK", "eme", 1);
  State state;
  setenv("YTAF_WIDEVINE_SVP40", "1", 1);
  assert(SbMediaIsSupported(kSbMediaVideoCodecVp9, kSbMediaAudioCodecNone, "com.widevine.alpha"));
  for (auto codec : {kSbMediaVideoCodecNone, kSbMediaVideoCodecH264, kSbMediaVideoCodecVp9}) {
    assert(SbMediaIsSupported(codec, kSbMediaAudioCodecAac, "com.widevine.alpha"));
    assert(!SbMediaIsSupported(codec, kSbMediaAudioCodecOpus, "com.widevine.alpha"));
  }
  auto* secure = static_cast<ytaf::svp::SecureSession*>(SbDrmCreateSystem(
      "com.widevine.alpha", &state, Request, Updated, Keys, Certificate, Closed));
  assert(secure);
  using starboard::shared::webos::IsWidevineSvpSession;
  auto create = [](State& owner) {
    return SbDrmCreateSystem("com.widevine.alpha", &owner, Request, Updated,
                             Keys, Certificate, Closed);
  };
  assert(IsWidevineSvpSession(secure));
  State other;
  for (const char* reason : {"create-rejected", "rejected"}) {
    setenv("YTAF_WV_MOCK", reason, 1);
    assert(!create(other));
    assert(IsWidevineSvpSession(secure));
  }
  setenv("YTAF_WV_MOCK", "eme", 1);
  auto* second = create(other);
  assert(second && second != secure && IsWidevineSvpSession(second));
  assert(IsWidevineSvpSession(secure));
  uint8_t bytes[16] = {1, 2, 3};
  cdm::InputBuffer_2 sample{};
  sample.timestamp = 19000;
  sample.data = sample.iv = sample.key_id = bytes;
  sample.data_size = sample.iv_size = sample.key_id_size = 16;
  sample.encryption_scheme = cdm::EncryptionScheme::kCenc;
  cdm::SubsampleEntry sub{1, 15};
  sample.subsamples = &sub;
  sample.num_subsamples = 1;
  auto submit = [&] { return secure->SubmitProtectedSample(cdm::kStreamTypeVideo, sample, block); };
  assert(submit() == SbDrmSystemPrivate::kRetry);
  secure->GenerateSessionUpdateRequest(17, "cenc", "real-init", 9);
  state.Wait(1);
  secure->UpdateSession(18, "mock-response!", 14, state.sid.data(), state.sid.size());
  state.Wait(3);
  secure->UpdateServerCertificate(19, "cert", 4);
  state.Wait(4);
  // Identical session IDs and promise numbers must stay local to each host.
  second->GenerateSessionUpdateRequest(17, "cenc", "real-init", 9);
  other.Wait(1);
  assert(other.sid == state.sid);
  sub.clear_bytes = UINT32_MAX;
  assert(submit() == SbDrmSystemPrivate::kFailure);
  sub.clear_bytes = 1;
  setenv("YTAF_MOCK_NO_KEY", "1", 1);
  assert(submit() == SbDrmSystemPrivate::kRetry && !block.size);
  unsetenv("YTAF_MOCK_NO_KEY");
  assert(submit() == SbDrmSystemPrivate::kSuccess && block.size == 8);
  SbDrmSampleInfo info{};
  info.encryption_scheme = kSbDrmEncryptionSchemeAesCtr;
  info.initialization_vector_size = info.identifier_size = 16;
  std::memcpy(info.identifier, bytes, 16);
  SbDrmSubSampleMapping mapping{1, 3};
  info.subsample_count = 1;
  info.subsample_mapping = &mapping;
  SbDrmSystemPrivate::InputBuffer input(&info);
  assert(secure->Decrypt(&input) == SbDrmSystemPrivate::kSuccess);
  assert(input.webos_svp().size() == 8 && input.drm_info() == &info && input.size() == 4);
  setenv("YTAF_MOCK_NO_KEY", "1", 1);
  assert(secure->Decrypt(&input) == SbDrmSystemPrivate::kSuccess);
  unsetenv("YTAF_MOCK_NO_KEY");
  SbDrmSampleInfo audio_info = info;
  audio_info.initialization_vector[0] = 7;
  SbDrmSystemPrivate::InputBuffer audio(&audio_info, kSbMediaTypeAudio);
  assert(!ytaf::SelectPacket(audio, true).data);
  setenv("YTAF_MOCK_NO_KEY", "1", 1);
  assert(secure->Decrypt(&audio) == SbDrmSystemPrivate::kRetry);
  unsetenv("YTAF_MOCK_NO_KEY");
  setenv("YTAF_MOCK_AUDIO_REJECT", "1", 1);
  assert(secure->Decrypt(&audio) == SbDrmSystemPrivate::kFailure);
  assert(audio.webos_svp().empty() && audio.drm_info());
  unsetenv("YTAF_MOCK_AUDIO_REJECT");
  assert(secure->Decrypt(&audio) == SbDrmSystemPrivate::kSuccess);
  auto packet = ytaf::SelectPacket(audio, true);
  assert(packet.data == audio.webos_svp().data() && packet.size == 12);
  assert(packet.data != audio.data() && audio.size() == 4 && audio.drm_info());
  assert(!ytaf::SelectPacket(audio, false).data);
  assert(ytaf::SelectPacket(input, true).size == 8);
  using Queue = starboard::shared::webos::StarfishAvSessionState<SbDrmSystemPrivate::InputBuffer*>;
  using Config = starboard::shared::webos::StarfishAacConfig;
  const uint8_t asc[] = {0x11, 0x90};
  Config config;
  assert(Config::Parse(asc, sizeof(asc), &config));
  assert(config.sample_rate == 48000 && config.channels == 2 && config.profile == 2);
  Queue queue({2, 128}, {2, 128});
  const auto a = Queue::Stream::kAudio;
  const auto v = Queue::Stream::kVideo;
  assert(queue.Enqueue(queue.generation(), a, {{&audio, packet.size, audio.timestamp()}})
         == Queue::EnqueueResult::kAccepted);
  assert(queue.Enqueue(queue.generation(), v, {{&input, input.webos_svp().size(), input.timestamp()}})
         == Queue::EnqueueResult::kAccepted);
  Queue::FeedTicket ticket{};
  assert(queue.NextFeed(a, &ticket) && ticket.packet.bytes == 12);
  assert(queue.CompleteFeed(ticket, Queue::FeedResult::kRetry));
  assert(queue.NextFeed(v, &ticket) && ticket.packet.bytes == 8);
  assert(queue.CompleteFeed(ticket, Queue::FeedResult::kAccepted));
  assert(queue.NextFeed(a, &ticket));
  assert(ytaf::SelectPacket(*ticket.packet.buffer, true).data == packet.data);
  assert(queue.CompleteFeed(ticket, Queue::FeedResult::kAccepted));
  assert(!queue.NextFeed(a, &ticket));
  SbDrmSystemPrivate::InputBuffer clear(nullptr, kSbMediaTypeAudio);
  assert(ytaf::SelectPacket(clear, true).data == clear.data());
  assert(ytaf::SelectPacket(clear, false).size == 4);
  block.size = 0;
  secure->CloseSession(state.sid.data(), state.sid.size());
  state.Wait(5);
  assert(submit() == SbDrmSystemPrivate::kRetry && !block.size);
  delete secure;
  assert(IsWidevineSvpSession(second));
  second->UpdateSession(18, "mock-response!", 14, other.sid.data(), other.sid.size());
  other.Wait(3);
  second->UpdateServerCertificate(19, "cert", 4);
  other.Wait(4);
  second->CloseSession(other.sid.data(), other.sid.size());
  other.Wait(5);
  delete second;
  // Simultaneous construction and reverse-order teardown with queued timers.
  for (int i = 0; i < 10; ++i) {
    State a, b;
    SbDrmSystem first = nullptr;
    std::thread thread([&] { first = create(a); });
    auto* next = create(b);
    thread.join();
    assert(IsWidevineSvpSession(first) && IsWidevineSvpSession(next));
    delete next;
    assert(IsWidevineSvpSession(first));
    delete first;
  }
}
