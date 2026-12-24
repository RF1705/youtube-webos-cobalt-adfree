#include "widevine_ce/backend.h"
#include "starboard/shared/starboard/drm/drm_system_internal.h"
#include <cassert>
#include <chrono>
#include <condition_variable>
#include <cstdlib>
#include <cstring>
#include <mutex>
#include <string>

namespace {
struct State {
  std::mutex m; std::condition_variable cv; int phase = 0;
  std::string id;
  void Mark(int p) { std::lock_guard<std::mutex> l(m); phase = std::max(p, phase); cv.notify_all(); }
  void Wait(int p) { std::unique_lock<std::mutex> l(m); assert(cv.wait_for(l, std::chrono::seconds(3), [&]{return phase >= p;})); }
};
void Request(SbDrmSystem,void* c,int ticket,SbDrmStatus status,SbDrmSessionRequestType type,const char*,const void* id,int len,const void* bytes,int size,const char*) {
  auto* s = static_cast<State*>(c); assert(status == kSbDrmStatusSuccess);
  std::string message(static_cast<const char*>(bytes),size);
  if (type == kSbDrmSessionRequestTypeIndividualizationRequest) {
    assert(ticket == 1 && message == "mock-provisioning"); s->id.assign(static_cast<const char*>(id),len); s->Mark(1);
  } else {
    assert(type == kSbDrmSessionRequestTypeLicenseRequest && ticket == kSbDrmTicketInvalid && message == "mock-license-request");
    assert(s->id == std::string(static_cast<const char*>(id),len)); s->Mark(3);
  }
}
void Updated(SbDrmSystem,void* c,int ticket,SbDrmStatus status,const char*,const void*,int) {
  assert(status == kSbDrmStatusSuccess); static_cast<State*>(c)->Mark(ticket == 2 ? 2 : 4);
}
void Keys(SbDrmSystem,void* c,const void*,int,int n,const SbDrmKeyId*,const SbDrmKeyStatus* statuses) {
  assert(n == 1 && statuses[0] == kSbDrmKeyStatusUsable); static_cast<State*>(c)->Mark(5);
}
void Cert(SbDrmSystem,void*,int,SbDrmStatus,const char*) {}
void Closed(SbDrmSystem,void* c,const void*,int) {static_cast<State*>(c)->Mark(6);}
}
int main() {
  using namespace ytaf_ce;
  unsetenv("YTAF_WIDEVINE_CE_EME");
  assert(!Supports(kSbMediaVideoCodecH264,kSbMediaAudioCodecAac,"com.widevine.alpha"));
  setenv("YTAF_WIDEVINE_CE_EME","1",1);
  assert(Supports(kSbMediaVideoCodecH264,kSbMediaAudioCodecAac,"com.widevine.alpha"));
  assert(!Supports(kSbMediaVideoCodecVp9,kSbMediaAudioCodecAac,"com.widevine.alpha"));
  State s;
  auto* d = Create("com.widevine.alpha",&s,Request,Updated,Keys,Cert,Closed); assert(d);
  d->GenerateSessionUpdateRequest(1,"cenc","init",4); s.Wait(1);
  d->UpdateSession(2,"mock-provisioned",16,s.id.data(),s.id.size()); s.Wait(3);
  d->UpdateSession(4,"mock-license",12,s.id.data(),s.id.size()); s.Wait(5);
  SbDrmSubSampleMapping mapping{0,4}; SbDrmSampleInfo info{};
  info.encryption_scheme = kSbDrmEncryptionSchemeAesCtr; info.identifier_size = 16;
  std::memset(info.identifier,'k',16); info.initialization_vector_size=8;
  info.subsample_count=1; info.subsample_mapping=&mapping;
  SbDrmSystemPrivate::InputBuffer sample(&info);
  setenv("YTAF_MOCK_POLICY_REJECT","1",1);
  assert(d->Decrypt(&sample)==SbDrmSystemPrivate::kFailure && sample.drm_info());
  unsetenv("YTAF_MOCK_POLICY_REJECT");
  assert(d->Decrypt(&sample)==SbDrmSystemPrivate::kSuccess && !sample.drm_info());
  d->CloseSession(s.id.data(),s.id.size()); s.Wait(6);
  delete d;
}
