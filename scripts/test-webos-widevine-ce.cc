#include "starboard/media.h"
#include "widevine_ce/private_directory.h"
#include "widevine_ce/probe_process.h"
#include "widevine_ce/tee_node.h"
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
int tee_node_calls = 0;
}
// The real one talks to the TV's system bus.
bool tee_node_settled = true;
bool ytaf_ce::TeeNodeSettled() { ++tee_node_calls; return tee_node_settled; }

namespace {
void PrivateDirectory() {
  char base[] = "/tmp/ytaf-ce-XXXXXX";
  assert(mkdtemp(base));
  const std::string dir = std::string(base) + "/cdm";
  const std::string link = std::string(base) + "/link";
  struct stat st{};
  // First start, then the 0777 webOS leaves after an install or a restart.
  for (int start = 0; start < 2; ++start) {
    const int fd = ytaf_ce::OpenPrivateDirectory(dir);
    assert(fd >= 0 && fstat(fd, &st) == 0 && (st.st_mode & 0777) == 0700);
    close(fd);
    assert(chmod(dir.c_str(), 0777) == 0);
  }
  assert(symlink(dir.c_str(), link.c_str()) == 0);
  const char* failed = "";
  assert(ytaf_ce::OpenPrivateDirectory(link, &failed) == -1 && !std::strcmp(failed, "open"));
  assert(unlink(link.c_str()) == 0 && rmdir(dir.c_str()) == 0 && rmdir(base) == 0);
}

void TeeNodeWaits() {
  using ytaf_ce::TeeNodeWaitMs;
  assert(TeeNodeWaitMs(0) == 0 && TeeNodeWaitMs(4999) == 0);
  assert(TeeNodeWaitMs(5000) == 10000 && TeeNodeWaitMs(12000) == 3000);
  assert(TeeNodeWaitMs(15000) == 0 && TeeNodeWaitMs(3600000) == 0);
}

void TeeNodeCommands() {
  using ytaf_ce::TeeNodeCommand;
  for (const char* bad : {"", "..", "a..b", ".a", "a/b", "a b", "a;b", "a$b", "a'b", "a\"b", "A"})
    assert(TeeNodeCommand(bad).empty());
  const std::string command = TeeNodeCommand("youtube.leanback.v4-pjtr");
  assert(command.find("d=/var/palm/jail/youtube.leanback.v4-pjtr/dev; ") == 0);
  assert(command.find_first_of("\"\\\n") == std::string::npos);
}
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

constexpr char kWidevine[] = "com.widevine.alpha";
SbDrmSystem Create(State* s) {
  return SbDrmCreateSystem(kWidevine, s, Request, Updated, Keys, Cert, Closed);
}
#ifndef YTAF_TEST_NO_CDM
void Open(SbDrmSystem d, State* s) {
  d->GenerateSessionUpdateRequest(1, "cenc", "init", 4);
  s->Wait(1);
  d->UpdateSession(2, "mock-provisioned", 16, s->id.data(), s->id.size());
  s->Wait(3);
  d->UpdateSession(4, "mock-license", 12, s->id.data(), s->id.size());
  s->Wait(5);
}
void DecryptOne(SbDrmSystem d) {
  SbDrmSubSampleMapping mapping{0, 4};
  SbDrmSampleInfo info{};
  info.encryption_scheme = kSbDrmEncryptionSchemeAesCtr;
  info.identifier_size = 16;
  std::memset(info.identifier, 'k', 16);
  info.initialization_vector_size = 8;
  info.subsample_count = 1;
  info.subsample_mapping = &mapping;
  SbDrmSystemPrivate::InputBuffer sample(&info);
  setenv("YTAF_MOCK_POLICY_REJECT", "1", 1);
  assert(d->Decrypt(&sample) == SbDrmSystemPrivate::kFailure && sample.drm_info());
  unsetenv("YTAF_MOCK_POLICY_REJECT");
  assert(d->Decrypt(&sample) == SbDrmSystemPrivate::kSuccess && !sample.drm_info());
}
// A 17.x TV may need two certificates before the first license request.
void TwoCertificates() {
  setenv("YTAF_MOCK_TWO_CERTIFICATES", "1", 1);
  struct Rounds { std::mutex m; std::condition_variable cv; int certificates = 0, licenses = 0; std::string id; } rounds;
  auto* d = SbDrmCreateSystem(kWidevine, &rounds,
      [](SbDrmSystem, void* c, int, SbDrmStatus status, SbDrmSessionRequestType type, const char*,
         const void* id, int len, const void*, int, const char*) {
        auto* r = static_cast<Rounds*>(c);
        assert(status == kSbDrmStatusSuccess);
        std::lock_guard<std::mutex> l(r->m);
        const std::string session(static_cast<const char*>(id), len);
        assert(r->id.empty() || r->id == session);
        r->id = session;
        ++(type == kSbDrmSessionRequestTypeIndividualizationRequest ? r->certificates : r->licenses);
        r->cv.notify_all();
      },
      [](SbDrmSystem, void*, int, SbDrmStatus status, const char*, const void*, int) {
        assert(status == kSbDrmStatusSuccess);
      }, Keys, Cert, Closed);
  assert(d);
  d->GenerateSessionUpdateRequest(1, "cenc", "init", 4);
  for (int round = 1; round <= 2; ++round) {
    std::unique_lock<std::mutex> l(rounds.m);
    assert(rounds.cv.wait_for(l, std::chrono::seconds(3), [&] { return rounds.certificates == round; }));
    assert(rounds.licenses == 0);
    const std::string id = rounds.id;
    l.unlock();
    d->UpdateSession(round + 1, "mock-provisioned", 16, id.data(), id.size());
  }
  std::unique_lock<std::mutex> l(rounds.m);
  assert(rounds.cv.wait_for(l, std::chrono::seconds(3), [&] { return rounds.licenses == 1; }));
  l.unlock();
  delete d;
  unsetenv("YTAF_MOCK_TWO_CERTIFICATES");
}
// Two requests before the certificate arrives: one individualization request,
// then a license request for each session.
struct Queue {
  std::mutex m; std::condition_variable cv;
  int individualization = 0, licenses = 0; std::string id;
};
void QueueRequest(SbDrmSystem, void* c, int, SbDrmStatus status, SbDrmSessionRequestType type,
                  const char*, const void* id, int len, const void*, int, const char*) {
  auto* q = static_cast<Queue*>(c);
  assert(status == kSbDrmStatusSuccess);
  std::lock_guard<std::mutex> l(q->m);
  if (type == kSbDrmSessionRequestTypeIndividualizationRequest) {
    ++q->individualization; q->id.assign(static_cast<const char*>(id), len);
  } else {
    ++q->licenses;
  }
  q->cv.notify_all();
}
void QueueUpdated(SbDrmSystem, void*, int, SbDrmStatus status, const char*, const void*, int) {
  assert(status == kSbDrmStatusSuccess);
}
void QueuedRequests() {
  Queue q;
  auto* d = SbDrmCreateSystem(kWidevine, &q, QueueRequest, QueueUpdated, Keys, Cert, Closed);
  assert(d);
  d->GenerateSessionUpdateRequest(1, "cenc", "init", 4);
  d->GenerateSessionUpdateRequest(2, "webm", "webm-key-id", 11);
  std::string id;
  {
    std::unique_lock<std::mutex> l(q.m);
    assert(q.cv.wait_for(l, std::chrono::seconds(3), [&] { return q.individualization == 1; }));
    id = q.id;
  }
  d->UpdateSession(3, "mock-provisioned", 16, id.data(), id.size());
  {
    std::unique_lock<std::mutex> l(q.m);
    assert(q.cv.wait_for(l, std::chrono::seconds(3), [&] { return q.licenses == 2; }));
    assert(q.individualization == 1);
  }
  delete d;
}
#endif  // YTAF_TEST_NO_CDM
}  // namespace

int main(int argc, char** argv) {
  if (ytaf_ce::IsProbeProcess(argc, argv)) _exit(ytaf_ce::RunProbeProcess());
  TeeNodeCommands();
  TeeNodeWaits();
  PrivateDirectory();
#ifdef YTAF_TEST_NO_CDM
  // Also covers a present CDM that cannot reach the secure hardware.
  State none;
  assert(!SbMediaIsSupported(kSbMediaVideoCodecH264, kSbMediaAudioCodecAac, kWidevine));
  assert(Create(&none) == kSbDrmSystemInvalid);
  assert(tee_node_calls == (std::getenv("YTAF_MOCK_NO_TEE") || std::getenv("YTAF_MOCK_CRASH") ||
                           std::getenv("YTAF_MOCK_HANG") ? 2 : 0));
#else
  // While the node is still being created nothing is offered, but a later
  // query must succeed without restarting the app.
  tee_node_settled = false;
  State early;
  assert(!SbMediaIsSupported(kSbMediaVideoCodecH264, kSbMediaAudioCodecAac, kWidevine));
  assert(Create(&early) == kSbDrmSystemInvalid);
  tee_node_settled = true;
  // Always active: no environment variable or launch parameter involved.
  assert(SbMediaIsSupported(kSbMediaVideoCodecH264, kSbMediaAudioCodecAac, kWidevine));
  assert(SbMediaIsSupported(kSbMediaVideoCodecVp9, kSbMediaAudioCodecAac, kWidevine));
  assert(SbMediaIsSupported(kSbMediaVideoCodecVp9, kSbMediaAudioCodecOpus, kWidevine));
  assert(!SbMediaIsSupported(kSbMediaVideoCodecAv1, kSbMediaAudioCodecAac, kWidevine));
  assert(!SbMediaIsSupported(kSbMediaVideoCodecH264, kSbMediaAudioCodecAac, "com.microsoft.playready"));
  assert(!SbMediaIsSupported(kSbMediaVideoCodecH264, kSbMediaAudioCodecAac, nullptr));
  State first, second;
  assert(SbDrmCreateSystem("com.microsoft.playready", &first, Request, Updated, Keys, Cert, Closed) == kSbDrmSystemInvalid);
  auto* a = Create(&first);
  Open(a, &first);
  // YouTube creates a second MediaKeys while the first is still alive.
  auto* b = Create(&second);
  assert(a && b && a != b);
  Open(b, &second);
  DecryptOne(a);
  DecryptOne(b);
  a->CloseSession(first.id.data(), first.id.size());
  first.Wait(6);
  delete a;
  DecryptOne(b);
  delete b;
  QueuedRequests();
  const char* version = std::getenv("YTAF_MOCK_VERSION");
  if (version && !std::strncmp(version, "17.", 3)) TwoCertificates();
  assert(tee_node_calls > 1);
#endif
}
