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
}
