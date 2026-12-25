// Shared LG CDM10 EME sessions. SVP output requires a dedicated renderer.
#include "starboard/drm.h"
#include "widevine_ce/backend.h"
#include "starboard/media.h"
#include "starboard/shared/starboard/drm/drm_system_internal.h"

#define USE_NEVA_MEDIA
#include "media/cdm/neva/webos/content_decryption_module_webos.h"
#undef USE_NEVA_MEDIA
#include "widevine_cdm/secure_session.h"
#include <future>
#include <memory>

#include <dlfcn.h>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <map>
#include <mutex>
#include <new>
#include <set>
#include <string>
#include <thread>
#include <vector>

namespace {
using Cdm = cdm::ContentDecryptionModule_10;
using Clock = std::chrono::steady_clock;
constexpr char kKeySystem[] = "com.microsoft.playready";
constexpr size_t kMaxData = 4 * 1024 * 1024;
constexpr size_t kMaxSessionId = 4096;
std::atomic<bool> playready_in_use{false};
std::atomic<unsigned> next_instance{0};
std::mutex registry_mutex;
std::set<SbDrmSystem> active_svp;
bool SvpEnabled(const char* key_system) {
  const char* flag = std::getenv("YTAF_WIDEVINE_SVP40");
  return flag && std::strcmp(flag, "1") == 0 && key_system &&
         std::strcmp(key_system, "com.widevine.alpha") == 0;
}

// A fresh output descriptor per encrypted audio or video sample. Only the SVP
// renderer receives the system CDM's opaque packet.
class SvpBlock final : public cdm::DecryptedBlock {
 public:
  explicit SvpBlock(cdm::Buffer* buffer) : buffer_(buffer) {}
  ~SvpBlock() { if (buffer_) buffer_->Destroy(); }
  SvpBlock(const SvpBlock&) = delete;
  SvpBlock& operator=(const SvpBlock&) = delete;
  void SetDecryptedBuffer(cdm::Buffer* buffer) override {
    if (buffer_ && buffer_ != buffer) buffer_->Destroy();
    buffer_ = buffer;
  }
  cdm::Buffer* DecryptedBuffer() override { return buffer_; }
  void SetTimestamp(int64_t value) override { timestamp_ = value; }
  int64_t Timestamp() const override { return timestamp_; }
 private:
  cdm::Buffer* buffer_;
  int64_t timestamp_ = 0;
};

bool Enabled(const char* key_system) {
  const char* flag = std::getenv("YTAF_PLAYREADY_EME_TEST");
  return flag && std::strcmp(flag, "1") == 0 && key_system &&
         std::strcmp(key_system, kKeySystem) == 0;
}
std::string Bytes(const void* ptr, size_t size, size_t limit) {
  if (!ptr || !size || size > limit) return {};
  return std::string(static_cast<const char*>(ptr), size);
}
SbDrmStatus Status(cdm::Exception x) {
  switch (x) {
    case cdm::kExceptionTypeError: return kSbDrmStatusTypeError;
    case cdm::kExceptionNotSupportedError: return kSbDrmStatusNotSupportedError;
    case cdm::kExceptionInvalidStateError: return kSbDrmStatusInvalidStateError;
    case cdm::kExceptionQuotaExceededError: return kSbDrmStatusQuotaExceededError;
    default: return kSbDrmStatusUnknownError;
  }
}
SbDrmSessionRequestType MessageType(cdm::MessageType t) {
  switch (t) {
    case cdm::kLicenseRenewal: return kSbDrmSessionRequestTypeLicenseRenewal;
    case cdm::kLicenseRelease: return kSbDrmSessionRequestTypeLicenseRelease;
    case cdm::kIndividualizationRequest: return kSbDrmSessionRequestTypeIndividualizationRequest;
    default: return kSbDrmSessionRequestTypeLicenseRequest;
  }
}
SbDrmKeyStatus KeyStatus(cdm::KeyStatus s) {
  switch (s) {
    case cdm::kUsable: return kSbDrmKeyStatusUsable;
    case cdm::kExpired: return kSbDrmKeyStatusExpired;
    case cdm::kReleased: return kSbDrmKeyStatusReleased;
    case cdm::kOutputRestricted: return kSbDrmKeyStatusRestricted;
    case cdm::kOutputDownscaled: return kSbDrmKeyStatusDownscaled;
    case cdm::kStatusPending: return kSbDrmKeyStatusPending;
    default: return kSbDrmKeyStatusError;
  }
}

// Memory for CDM control messages; no decrypt method will be called.
class Buffer final : public cdm::Buffer {
 public:
  static Buffer* Make(uint32_t cap) {
    if (cap > 16 * 1024 * 1024) return nullptr;
    auto* p = new (std::nothrow) Buffer;
    if (!p) return nullptr;
    p->data_ = new (std::nothrow) uint8_t[cap]();
    if (!p->data_) { delete p; return nullptr; }
    p->cap_ = cap;
    return p;
  }
  void Destroy() override { delete this; }
  uint32_t Capacity() const override { return cap_; }
  uint8_t* Data() override { return data_; }
  void SetSize(uint32_t size) override { size_ = size <= cap_ ? size : 0; }
  uint32_t Size() const override { return size_; }
 private:
  ~Buffer() override { delete[] data_; }
  uint8_t* data_ = nullptr;
  uint32_t cap_ = 0, size_ = 0;
};

// Serialize library lifetime and instance creation/destruction. Each CDM
// retains its own Host, worker, timers, promises and session/key maps.
class Module {
 public:
  explicit Module(const char* path) : path_(path) {}
  Cdm* Create(const char* system, GetCdmHostFunc host, void* context) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (!lib_ && !Open()) return nullptr;
    auto* cdm = static_cast<Cdm*>(create_(Cdm::kVersion, system,
                                        std::strlen(system), host, context));
    if (cdm) ++instances_;
    else if (!instances_) Close();
    return cdm;
  }
  void Destroy(Cdm* cdm) {
    std::lock_guard<std::mutex> lock(mutex_);
    cdm->Destroy();
    if (--instances_ == 0) Close();
  }
 private:
  bool Open() {
    lib_ = dlopen(path_, RTLD_NOW | RTLD_LOCAL);
    if (!lib_) {
      std::fprintf(stderr, "[YTAF media] lg-cdm-eme dlopen-failed\n");
      return false;
    }
    auto init = reinterpret_cast<void (*)()>(dlsym(lib_, "InitializeCdmModule_10"));
    if (!init) init = reinterpret_cast<void (*)()>(dlsym(lib_, "InitializeCdmModule"));
    deinit_ = reinterpret_cast<decltype(deinit_)>(dlsym(lib_, "DeinitializeCdmModule"));
    create_ = reinterpret_cast<decltype(create_)>(dlsym(lib_, "CreateCdmInstance"));
    if (!init || !deinit_ || !create_ || !dlsym(lib_, "GetCdmVersion")) {
      std::fprintf(stderr, "[YTAF media] lg-cdm-eme required-export-missing\n");
      dlclose(lib_);
      lib_ = nullptr;
      return false;
    }
    init();
    return true;
  }
  void Close() {
    deinit_();
    dlclose(lib_);
    lib_ = nullptr;
    deinit_ = nullptr;
    create_ = nullptr;
  }
  const char* const path_;
  std::mutex mutex_;
  void* lib_ = nullptr;
  unsigned instances_ = 0;
  decltype(&DeinitializeCdmModule) deinit_ = nullptr;
  decltype(&CreateCdmInstance) create_ = nullptr;
};

#ifndef YTAF_PLAYREADY_TEST_LIBRARY
#define YTAF_PLAYREADY_TEST_LIBRARY "/usr/lib/libplayreadycdm.so"
#endif
#ifndef YTAF_WV_TEST_LIBRARY
#define YTAF_WV_TEST_LIBRARY "/usr/lib/libwvcdm_shared.so"
#endif
Module& ModuleFor(bool widevine) {
  static Module widevine_module(YTAF_WV_TEST_LIBRARY);
  static Module playready_module(YTAF_PLAYREADY_TEST_LIBRARY);
  return widevine ? widevine_module : playready_module;
}

class LgSession final : public ytaf::svp::SecureSession, public cdm::Host_10 {
 public:
  LgSession(bool widevine, void* ctx, SbDrmSessionUpdateRequestFunc request,
            SbDrmSessionUpdatedFunc updated, SbDrmSessionKeyStatusesChangedFunc keys,
            SbDrmServerCertificateUpdatedFunc cert, SbDrmSessionClosedFunc closed)
      : widevine_(widevine), context_(ctx), request_(request), updated_(updated), keys_(keys),
        cert_(cert), closed_(closed) {}
  ~LgSession() override {
    Log("stopping");
    if (widevine_) {
      std::lock_guard<std::mutex> lock(registry_mutex);
      active_svp.erase(this);
    }
    {
      std::lock_guard<std::mutex> lock(mutex_);
      stop_ = true;
      queue_.clear();
      changed_.notify_all();
    }
    if (worker_.joinable()) worker_.join();
    if (!widevine_) playready_in_use.store(false);
  }

  bool Start() {
    worker_ = std::thread([this] { Run(); });
    std::unique_lock<std::mutex> lock(mutex_);
    if (!changed_.wait_for(lock, std::chrono::seconds(5),
                           [this] { return initialized_ != 0; })) {
      Log("initialization-timeout");
      return false;
    }
    return initialized_ == 1;
  }
  void GenerateSessionUpdateRequest(int ticket, const char* type,
                                    const void* data, int size) override {
    const auto init = size > 0 ? Bytes(data, size, kMaxData) : std::string();
    const bool cenc = type && std::strcmp(type, "cenc") == 0;
    Post([this, ticket, init, cenc] {
      if (!cenc || init.empty()) {
        RequestError(ticket, kSbDrmStatusNotSupportedError);
        return;
      }
      const uint32_t promise = Next({Kind::kCreate, ticket, {}});
      Log("generate-request (real application init data)");
      cdm_->CreateSessionAndGenerateRequest(promise, cdm::kTemporary, cdm::kCenc,
          reinterpret_cast<const uint8_t*>(init.data()), init.size());
    });
  }
  void UpdateSession(int ticket, const void* key, int size,
                     const void* id, int id_size) override {
    const auto data = size > 0 ? Bytes(key, size, kMaxData) : std::string();
    const auto sid = id_size > 0 ? Bytes(id, id_size, kMaxSessionId) : std::string();
    Post([this, ticket, sid, data] {
      if (!sessions_.count(sid) || data.empty()) {
        updated_(this, context_, ticket, kSbDrmStatusInvalidStateError, nullptr,
                 sid.data(), sid.size());
        return;
      }
      Log("update-session (application license response)");
      const uint32_t promise = Next({Kind::kUpdate, ticket, sid});
      cdm_->UpdateSession(promise, sid.data(), sid.size(),
                          reinterpret_cast<const uint8_t*>(data.data()), data.size());
    });
  }
  void CloseSession(const void* id, int size) override {
    const auto sid = size > 0 ? Bytes(id, size, kMaxSessionId) : std::string();
    Post([this, sid] {
      if (!sessions_.count(sid) || !closing_.insert(sid).second) return;
      cdm_->CloseSession(Next({Kind::kClose, 0, sid}), sid.data(), sid.size());
    });
  }
  DecryptStatus SubmitProtectedSample(cdm::StreamType stream,
                                      const cdm::InputBuffer_2& sample,
                                      cdm::DecryptedBlock& output) override {
    if (!widevine_ || worker_.get_id() == std::this_thread::get_id() ||
        !sample.key_id || sample.key_id_size != 16) return kFailure;
    // A discarded task must wake its caller, even when Post races Stop.
    // The worker never touches borrowed input/output after completing it.
    struct Completion {
      std::promise<DecryptStatus> promise;
      bool finished = false;
      void Finish(DecryptStatus value) {
        finished = true;
        promise.set_value(value);
      }
      ~Completion() { if (!finished) promise.set_value(kFailure); }
    };
    auto result = std::make_shared<Completion>();
    auto done = result->promise.get_future();
    Post([this, stream, &sample, &output, result] {
      const std::string kid(reinterpret_cast<const char*>(sample.key_id), 16);
      for (const auto& entry : key_states_) {
        if (closing_.count(entry.first)) continue;
        auto found = entry.second.find(kid);
        if (found == entry.second.end() || found->second == kSbDrmKeyStatusPending) continue;
        if (found->second != kSbDrmKeyStatusUsable) {
          result->Finish(kFailure);
          return;
        }
        const bool audio = stream == cdm::kStreamTypeAudio;
        bool& submitted = audio ? submitted_audio_ : submitted_video_;
        if (!submitted) Log(audio ? "first-audio-submit" : "first-video-submit");
        const auto status = ytaf::svp::SubmitSample(*cdm_, sample, output, stream);
        if (!submitted) {
          std::fprintf(stderr, "[YTAF media] lg-cdm-eme first-%s-return status=%d instance=%u\n",
                       audio ? "audio" : "video", static_cast<int>(status), instance_);
          std::fflush(stderr);
          submitted = true;
        }
        result->Finish(status == cdm::kSuccess ? kSuccess :
                         status == cdm::kNoKey ? kRetry : kFailure);
        return;
      }
      result->Finish(kRetry);
    });
    result.reset();
    return done.get();
  }

  DecryptStatus Decrypt(InputBuffer* input) override {
    if (!widevine_ || !input ||
        (input->sample_type() != kSbMediaTypeVideo && input->sample_type() != kSbMediaTypeAudio) ||
        !input->data() || input->size() <= 0 || input->size() > 16 * 1024 * 1024 - 64)
      return kFailure;
    const auto* info = input->drm_info();
    if (!info || info->encryption_scheme != kSbDrmEncryptionSchemeAesCtr ||
        info->encryption_pattern.crypt_byte_block || info->encryption_pattern.skip_byte_block ||
        info->identifier_size != 16 || (info->initialization_vector_size != 8 &&
        info->initialization_vector_size != 16) || !info->subsample_mapping ||
        info->subsample_count <= 0 || info->subsample_count > 65536) return kFailure;
    auto& packet = input->webos_svp();
    if (!packet.empty()) return kSuccess;
    std::vector<cdm::SubsampleEntry> parts;
    parts.reserve(info->subsample_count);
    for (int i = 0; i < info->subsample_count; ++i) {
      const auto& m = info->subsample_mapping[i];
      if (m.clear_byte_count < 0 || m.encrypted_byte_count < 0) return kFailure;
      parts.push_back({static_cast<uint32_t>(m.clear_byte_count),
                       static_cast<uint32_t>(m.encrypted_byte_count)});
    }
    cdm::InputBuffer_2 sample{};
    sample.data = input->data();
    sample.data_size = input->size();
    sample.timestamp = input->timestamp();
    sample.key_id = info->identifier;
    sample.key_id_size = info->identifier_size;
    sample.encryption_scheme = cdm::EncryptionScheme::kCenc;
    sample.iv = info->initialization_vector;
    sample.iv_size = info->initialization_vector_size;
    sample.num_subsamples = parts.size();
    sample.subsamples = parts.data();
    SvpBlock output(Buffer::Make(sample.data_size + 64));
    if (!output.DecryptedBuffer()) return kFailure;
    const bool audio = input->sample_type() == kSbMediaTypeAudio;
    const auto status = SubmitProtectedSample(
        audio ? cdm::kStreamTypeAudio : cdm::kStreamTypeVideo, sample, output);
    if (status != kSuccess) return status;
    auto* result = output.DecryptedBuffer();
    if (!result->Data() || result->Size() > sample.data_size + 64) return kFailure;
    packet.assign(result->Data(), result->Data() + result->Size());
    if (audio) {
      if (!audio_logged_.exchange(true)) Log("first protected AAC packet ready");
    } else if (!decrypt_logged_.exchange(true)) Log("first protected video packet ready");
    return kSuccess;
  }
  bool IsServerCertificateUpdatable() override { return true; }
  void UpdateServerCertificate(int ticket, const void* data, int size) override {
    const auto cert = size > 0 ? Bytes(data, size, kMaxData) : std::string();
    Post([this, ticket, cert] {
      if (cert.empty()) {
        cert_(this, context_, ticket, kSbDrmStatusTypeError, nullptr);
        return;
      }
      cdm_->SetServerCertificate(Next({Kind::kCertificate, ticket, {}}),
          reinterpret_cast<const uint8_t*>(cert.data()), cert.size());
    });
  }
  const void* GetMetrics(int* size) override { if (size) *size = 0; return nullptr; }

  cdm::Buffer* Allocate(uint32_t cap) override { return Buffer::Make(cap); }
  void SetTimer(int64_t delay, void* context) override {
    if (delay < 0) delay = 0;
    if (delay > 86400000) delay = 86400000;  // bounded arithmetic
    Post([this, context] { cdm_->TimerExpired(context); }, delay);
  }
  cdm::Time GetCurrentWallTime() override {
    return std::chrono::duration<double>(std::chrono::system_clock::now().time_since_epoch()).count();
  }
  void OnInitialized(bool success) override {
    Log(success ? "initialization-accepted" : "initialization-rejected");
    SetInitialized(success ? 1 : -1);
  }
  void OnResolveKeyStatusPromise(uint32_t, cdm::KeyStatus) override {}
  void OnResolveNewSessionPromise(uint32_t promise, const char* id, uint32_t size) override {
    const auto sid = Bytes(id, size, kMaxSessionId);
    Post([this, promise, sid] {
      auto it = pending_.find(promise);
      if (it == pending_.end() || it->second.kind != Kind::kCreate) return;
      const int ticket = it->second.ticket;
      pending_.erase(it);
      if (sid.empty() || !sessions_.insert(sid).second) {
        RequestError(ticket, kSbDrmStatusUnknownError);
        return;
      }
      initial_tickets_[sid] = ticket;
      Post([this, sid] {
        auto waiting = initial_tickets_.find(sid);
        if (waiting == initial_tickets_.end()) return;
        RequestError(waiting->second, kSbDrmStatusUnknownError);
        initial_tickets_.erase(waiting);
        Log("session-message-timeout");
      }, 15000);
      auto early = early_messages_.find(sid);
      if (early != early_messages_.end()) {
        auto msg = std::move(early->second);
        early_messages_.erase(early);
        Deliver(sid, msg.first, msg.second);
      }
    });
  }
  void OnResolvePromise(uint32_t promise) override {
    Post([this, promise] { Finish(promise, kSbDrmStatusSuccess); });
  }
  void OnRejectPromise(uint32_t promise, cdm::Exception error, uint32_t code,
                       const char*, uint32_t) override {
    std::fprintf(stderr, "[YTAF media] lg-cdm-eme promise-rejected exception=%u system-code=0x%08x instance=%u\n",
                 static_cast<unsigned>(error), static_cast<unsigned>(code), instance_);
    std::fflush(stderr);
    Post([this, promise, error] { Finish(promise, Status(error)); });
  }
  void OnSessionMessage(const char* id, uint32_t size, cdm::MessageType type,
                        const char* data, uint32_t count) override {
    const auto sid = Bytes(id, size, kMaxSessionId);
    const auto message = Bytes(data, count, kMaxData);
    Post([this, sid, message, type] {
      if (sid.empty() || type > cdm::kIndividualizationRequest) return;
      if (sessions_.count(sid)) Deliver(sid, type, message);
      else if (early_messages_.size() < 8)
        early_messages_.emplace(sid, std::make_pair(type, message));
    });
  }
  void OnSessionKeysChange(const char* id, uint32_t size, bool,
                          const cdm::KeyInformation* keys, uint32_t count) override {
    const auto sid = Bytes(id, size, kMaxSessionId);
    if (sid.empty() || count > 256 || (count && !keys)) return;
    std::vector<SbDrmKeyId> ids(count);
    std::vector<SbDrmKeyStatus> statuses(count);
    for (uint32_t i = 0; i < count; ++i) {
      if (!keys[i].key_id || !keys[i].key_id_size ||
          keys[i].key_id_size > sizeof(ids[i].identifier)) return;
      ids[i].identifier_size = keys[i].key_id_size;
      std::memcpy(ids[i].identifier, keys[i].key_id, keys[i].key_id_size);
      statuses[i] = KeyStatus(keys[i].status);
    }
    Post([this, sid, ids, statuses] {
      if (!sessions_.count(sid)) return;
      if (widevine_) {
        auto& current = key_states_[sid];
        current.clear();
        for (size_t i = 0; i < ids.size(); ++i)
          current[Bytes(ids[i].identifier, ids[i].identifier_size, 16)] = statuses[i];
      }
      Log("key-statuses-changed (no key material logged)");
      keys_(this, context_, sid.data(), sid.size(), ids.size(), ids.data(), statuses.data());
    });
  }
  void OnExpirationChange(const char*, uint32_t, cdm::Time) override {}
  void OnSessionClosed(const char* id, uint32_t size) override {
    const auto sid = Bytes(id, size, kMaxSessionId);
    Post([this, sid] {
      if (!sessions_.erase(sid)) return;
      key_states_.erase(sid);
      closing_.erase(sid);
      auto ticket = initial_tickets_.find(sid);
      if (ticket != initial_tickets_.end()) {
        RequestError(ticket->second, kSbDrmStatusInvalidStateError);
        initial_tickets_.erase(ticket);
      }
      closed_(this, context_, sid.data(), sid.size());
    });
  }
  void SendPlatformChallenge(const char*, uint32_t, const char*, uint32_t) override {
    Post([this] { cdm_->OnPlatformChallengeResponse(cdm::PlatformChallengeResponse{}); });
  }
  void EnableOutputProtection(uint32_t) override { QueryOutputProtectionStatus(); }
  void QueryOutputProtectionStatus() override {
    // No protected output has been configured. Never claim HDCP or attestation.
    Post([this] { cdm_->OnQueryOutputProtectionStatus(cdm::kQueryFailed, 0, 0); });
  }
  void OnDeferredInitializationDone(cdm::StreamType, cdm::Status) override {}
  cdm::FileIO* CreateFileIO(cdm::FileIOClient*) override { return nullptr; }
  void RequestStorageId(uint32_t version) override {
    Post([this, version] { cdm_->OnStorageId(version, nullptr, 0); });
  }

 private:
  enum class Kind { kCreate, kUpdate, kCertificate, kClose };
  struct Promise { Kind kind; int ticket; std::string sid; };
  uint32_t Next(Promise p) {
    do { ++last_promise_; } while (!last_promise_ || pending_.count(last_promise_));
    const uint32_t promise = last_promise_;
    pending_.emplace(promise, std::move(p));
    Post([this, promise] {
      if (!pending_.count(promise)) return;
      Log("promise-timeout");
      Finish(promise, kSbDrmStatusUnknownError);
    }, 15000);
    return promise;
  }
  void RequestError(int ticket, SbDrmStatus status) {
    request_(this, context_, ticket, status, kSbDrmSessionRequestTypeLicenseRequest,
             nullptr, nullptr, 0, nullptr, 0, nullptr);
  }
  void Finish(uint32_t promise, SbDrmStatus status) {
    auto it = pending_.find(promise);
    if (it == pending_.end()) return;
    Promise p = std::move(it->second);
    pending_.erase(it);
    switch (p.kind) {
      case Kind::kCreate:
        RequestError(p.ticket, status == kSbDrmStatusSuccess ? kSbDrmStatusUnknownError : status);
        break;
      case Kind::kUpdate:
        Log(status == kSbDrmStatusSuccess ? "license-update-accepted" : "license-update-rejected");
        updated_(this, context_, p.ticket, status, nullptr, p.sid.data(), p.sid.size());
        break;
      case Kind::kCertificate:
        cert_(this, context_, p.ticket, status, nullptr);
        break;
      case Kind::kClose:
        // Starboard has no close-rejection callback. Do not claim closure.
        if (status != kSbDrmStatusSuccess) { closing_.erase(p.sid); Log("session-close-rejected"); }
        break;
    }
  }
  void Deliver(const std::string& sid, cdm::MessageType type, const std::string& data) {
    int ticket = kSbDrmTicketInvalid;
    auto it = initial_tickets_.find(sid);
    if (it != initial_tickets_.end()) {
      ticket = it->second;
      initial_tickets_.erase(it);
    }
    std::fprintf(stderr, "[YTAF media] lg-cdm-eme session-message type=%u bytes=%zu instance=%u\n",
                 static_cast<unsigned>(type), data.size(), instance_);
    std::fflush(stderr);
    if (data.empty() && ticket != kSbDrmTicketInvalid) {
      RequestError(ticket, kSbDrmStatusUnknownError);
      return;
    }
    request_(this, context_, ticket, data.empty() ? kSbDrmStatusUnknownError : kSbDrmStatusSuccess,
             MessageType(type), nullptr, sid.data(), sid.size(), data.data(), data.size(), nullptr);
  }

  void Post(std::function<void()> task, int64_t delay = 0) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (stop_) return;
    queue_.emplace(Clock::now() + std::chrono::milliseconds(delay), std::move(task));
    changed_.notify_all();
  }
  void SetInitialized(int state) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (!initialized_) initialized_ = state;
    changed_.notify_all();
  }
  static void* GetHost(int version, void* context) {
    return version == cdm::Host_10::kVersion ?
        static_cast<cdm::Host_10*>(static_cast<LgSession*>(context)) : nullptr;
  }
  void Run() {
    auto& module = ModuleFor(widevine_);
    Log("creating");
    cdm_ = module.Create(widevine_ ? "com.widevine.alpha" : kKeySystem, &GetHost, this);
    if (cdm_) {
      cdm_->Initialize(false, false, true);
      std::unique_lock<std::mutex> lock(mutex_);
      while (!stop_) {
        if (queue_.empty()) { changed_.wait(lock); continue; }
        auto it = queue_.begin();
        const auto due = it->first;
        if (due > Clock::now()) { changed_.wait_until(lock, due); continue; }
        auto task = std::move(it->second);
        queue_.erase(it);
        lock.unlock();
        task();
        lock.lock();
      }
      lock.unlock();
      Log("destroying-instance");
      module.Destroy(cdm_);
      cdm_ = nullptr;
    } else { Log("create-instance-rejected"); SetInitialized(-1); }
    Log("worker-stopped");
  }

  void Log(const char* stage) const {
    std::fprintf(stderr, "[YTAF media] lg-cdm-eme %s instance=%u\n", stage, instance_);
    std::fflush(stderr);
  }
  const unsigned instance_ = ++next_instance;
  const bool widevine_;
  void* const context_;
  const SbDrmSessionUpdateRequestFunc request_;
  const SbDrmSessionUpdatedFunc updated_;
  const SbDrmSessionKeyStatusesChangedFunc keys_;
  const SbDrmServerCertificateUpdatedFunc cert_;
  const SbDrmSessionClosedFunc closed_;
  std::mutex mutex_;
  std::condition_variable changed_;
  std::multimap<Clock::time_point, std::function<void()>> queue_;
  bool stop_ = false;
  int initialized_ = 0;
  std::thread worker_;
  Cdm* cdm_ = nullptr;
  uint32_t last_promise_ = 0;
  std::map<uint32_t, Promise> pending_;
  std::map<std::string, std::map<std::string, SbDrmKeyStatus>> key_states_;
  std::set<std::string> sessions_, closing_;
  std::map<std::string, int> initial_tickets_;
  std::map<std::string, std::pair<cdm::MessageType, std::string>> early_messages_;
  bool submitted_audio_ = false, submitted_video_ = false;  // worker only
  std::atomic<bool> audio_logged_{false};
  std::atomic<bool> decrypt_logged_{false};
};
}  // namespace

// Only in the explicitly enabled development mode: this negotiates the
// application EME session, not a claim of working protected playback.
extern "C" SB_EXPORT bool SbMediaIsSupported(SbMediaVideoCodec video, SbMediaAudioCodec audio,
                        const char* key_system) {
  if (SvpEnabled(key_system))
    return (video == kSbMediaVideoCodecNone || video == kSbMediaVideoCodecH264 ||
            video == kSbMediaVideoCodecVp9) &&
           (audio == kSbMediaAudioCodecNone || audio == kSbMediaAudioCodecAac);
  return ytaf_ce::Supports(video, audio, key_system) || (Enabled(key_system) &&
         (video == kSbMediaVideoCodecNone || video == kSbMediaVideoCodecH264) &&
         (audio == kSbMediaAudioCodecNone || audio == kSbMediaAudioCodecAac));
}

SbDrmSystem SbDrmCreateSystem(const char* key_system, void* context,
    SbDrmSessionUpdateRequestFunc request, SbDrmSessionUpdatedFunc updated,
    SbDrmSessionKeyStatusesChangedFunc keys, SbDrmServerCertificateUpdatedFunc cert,
    SbDrmSessionClosedFunc closed) {
  if (SvpEnabled(key_system))
    return ytaf::svp::CreateWidevineSession(context, request, updated, keys, cert, closed);
  if (ytaf_ce::Supports(kSbMediaVideoCodecNone, kSbMediaAudioCodecNone, key_system))
    return ytaf_ce::Create(key_system, context, request, updated, keys, cert, closed);
  if (!Enabled(key_system) || !request || !updated || !keys || !cert || !closed ||
      playready_in_use.exchange(true)) return kSbDrmSystemInvalid;
  auto* drm = new (std::nothrow) LgSession(false, context, request, updated, keys, cert, closed);
  if (!drm) { playready_in_use.store(false); return kSbDrmSystemInvalid; }
  if (!drm->Start()) { delete drm; return kSbDrmSystemInvalid; }
  return drm;
}


ytaf::svp::SecureSession* ytaf::svp::CreateWidevineSession(void* context,
    SbDrmSessionUpdateRequestFunc request, SbDrmSessionUpdatedFunc updated,
    SbDrmSessionKeyStatusesChangedFunc keys, SbDrmServerCertificateUpdatedFunc cert,
    SbDrmSessionClosedFunc closed) {
  if (!request || !updated || !keys || !cert || !closed)
    return nullptr;
  auto* drm = new (std::nothrow) LgSession(true, context, request, updated, keys, cert, closed);
  if (!drm) return nullptr;
  if (!drm->Start()) { delete drm; return nullptr; }
  std::lock_guard<std::mutex> lock(registry_mutex);
  active_svp.insert(drm);
  return drm;
}


namespace starboard {
namespace shared {
namespace webos {
bool IsWidevineSvpSession(SbDrmSystem drm) {
  std::lock_guard<std::mutex> lock(registry_mutex);
  return drm && active_svp.count(drm) != 0;
}
}  // namespace webos
}  // namespace shared
}  // namespace starboard
