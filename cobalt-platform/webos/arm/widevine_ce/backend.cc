// SPDX-License-Identifier: GPL-3.0-only
// Widevine through the device's CE CDM with software output, the only DRM
// backend. Same CDM setup as upstream Cobalt's drm_system_widevine.cc and
// sostk/webos-wpe-browser. Hardware-secure output is unavailable; a CDM policy
// rejection is reported, never bypassed.
#include "cdm.h"
#include "cdm17.h"
#include "private_directory.h"
#include "probe_process.h"
#include "probe_report.h"
#include "tee_node.h"
#include "starboard/drm.h"
#include "starboard/export.h"
#include "starboard/media.h"
#include "starboard/shared/starboard/drm/drm_system_internal.h"
#include "starboard/system.h"
#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <dlfcn.h>
#include <cerrno>
#include <dirent.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>
#include <functional>
#include <future>
#include <map>
#include <memory>
#include <mutex>
#include <new>
#include <set>
#include <string>
#include <thread>
#include <utility>
#include <vector>

namespace ytaf_ce {
namespace {
using Cdm = widevine::Cdm;
using Mono = std::chrono::steady_clock;
constexpr size_t MaxMessage = 4 * 1024 * 1024;
constexpr size_t MaxSample = 16 * 1024 * 1024;
#ifndef YTAF_CE_PROBE_TIMEOUT_MS
#define YTAF_CE_PROBE_TIMEOUT_MS 10000
#endif
constexpr char System[] = "com.widevine.alpha";
void Log(const char* event, int code = 0) {
  std::fprintf(stderr, "[YTAF media] widevine-ce %s status=%d\n", event, code);
  std::fflush(stderr);
}
bool IsWidevine(const char* name) { return name && !std::strcmp(name, System); }

// The device library and its entry points, loaded once and never unloaded.
struct Library {
  using Init = Cdm::Status (*)(Cdm::SecureOutputType, const Cdm::ClientInfo&,
      Cdm::IStorage*, Cdm::IClock*, Cdm::ITimer*, Cdm::LogLevel);
  using CreateFn = Cdm* (*)(Cdm::IEventListener*, Cdm::IStorage*, bool);
  Init init = nullptr;
  CreateFn create = nullptr;
  const char* version = nullptr;
  bool usable = false;
  cdm17::Library* v17 = nullptr;  // Set for 17.1.x, which has its own interface.
  Library() {
#ifdef YTAF_CE_TEST_LIBRARY
    const char* path = YTAF_CE_TEST_LIBRARY;
#else
    const char* path = "/usr/lib/libwidevine_ce_cdm_shared.so";
#endif
    void* lib = dlopen(path, RTLD_NOW | RTLD_LOCAL);
    if (!lib) { Log("library-unavailable"); return; }
    init = reinterpret_cast<Init>(dlsym(lib,
        "_ZN8widevine3Cdm10initializeENS0_16SecureOutputTypeERKNS0_10ClientInfoEPNS0_8IStorageEPNS0_6IClockEPNS0_6ITimerENS0_8LogLevelE"));
    create = reinterpret_cast<CreateFn>(dlsym(lib, "_ZN8widevine3Cdm6createEPNS0_14IEventListenerEPNS0_8IStorageEb"));
    auto get_version = reinterpret_cast<const char* (*)()>(dlsym(lib, "_ZN8widevine3Cdm7versionEv"));
    version = get_version ? get_version() : nullptr;
    std::fprintf(stderr, "[YTAF media] widevine-ce version %s\n", version ? version : "unknown");
    std::fflush(stderr);
    // webOS 24 to 26 (#276).
    if (version && !std::strncmp(version, "17.1.", 5)) {
      auto* library = new cdm17::Library;
      if (!library->Load(lib)) { Log("unsupported-ce-abi"); return; }
      v17 = library; usable = true; return;
    }
    if (!init || !create || !get_version) { Log("missing-ce-exports"); return; }
    // cdm.h describes the 16.x vtable: 16.3 on webOS 6 (tested) and 16.4 on
    // webOS 22/23 (untested). 14 and 15 differ and would crash.
    if (!version || (std::strncmp(version, "16.3.", 5) != 0 &&
                     std::strncmp(version, "16.4.", 5) != 0)) { Log("unsupported-ce-abi"); return; }
    usable = true;
  }
};
const Library& DeviceLibrary() { static const Library* library = new Library; return *library; }
std::string Bytes(const void* ptr, int size, size_t limit = MaxMessage) {
  return ptr && size > 0 && static_cast<size_t>(size) <= limit
      ? std::string(static_cast<const char*>(ptr), size) : std::string();
}
SbDrmStatus Status(Cdm::Status s) {
  switch (s) {
    case Cdm::kSuccess: return kSbDrmStatusSuccess;
    case Cdm::kTypeError: return kSbDrmStatusTypeError;
    case Cdm::kNotSupported: return kSbDrmStatusNotSupportedError;
    case Cdm::kInvalidState: case Cdm::kSessionNotFound: return kSbDrmStatusInvalidStateError;
    case Cdm::kQuotaExceeded: return kSbDrmStatusQuotaExceededError;
    default: return kSbDrmStatusUnknownError;
  }
}
SbDrmKeyStatus KeyStatus(Cdm::KeyStatus s) {
  switch (s) {
    case Cdm::kUsable: return kSbDrmKeyStatusUsable;
    case Cdm::kExpired: return kSbDrmKeyStatusExpired;
    case Cdm::kOutputRestricted: return kSbDrmKeyStatusRestricted;
    case Cdm::kStatusPending: return kSbDrmKeyStatusPending;
    case Cdm::kReleased: return kSbDrmKeyStatusReleased;
    default: return kSbDrmKeyStatusError;
  }
}
SbDrmSessionRequestType MessageType(Cdm::MessageType t) {
  switch (t) {
    case Cdm::kLicenseRenewal: return kSbDrmSessionRequestTypeLicenseRenewal;
    case Cdm::kLicenseRelease: return kSbDrmSessionRequestTypeLicenseRelease;
    case Cdm::kIndividualizationRequest: return kSbDrmSessionRequestTypeIndividualizationRequest;
    default: return kSbDrmSessionRequestTypeLicenseRequest;
  }
}
// App-owned storage in a separate private Starboard storage subdirectory.
// Never reads or copies another application's provisioning files. No
// separate network client and no device credential output.
class Host final : public Cdm::IStorage, public Cdm::IClock, public Cdm::ITimer {
 public:
  Host() : worker_([this] { Run(); }) {}
  void Post(std::function<void()> job, int64_t delay = 0) {
    std::lock_guard<std::mutex> lock(mutex_);
    jobs_.emplace(Mono::now() + std::chrono::milliseconds(std::max<int64_t>(0, delay)), std::move(job));
    changed_.notify_one();
  }
  template<class F> auto Call(F f) -> decltype(f()) {
    if (std::this_thread::get_id() == worker_.get_id()) return f();
    auto task = std::make_shared<std::packaged_task<decltype(f())()>>(std::move(f));
    auto future = task->get_future();
    Post([task] { (*task)(); });
    return future.get();
  }
  int64_t now() override {
    return std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::system_clock::now().time_since_epoch()).count();
  }
  bool read(const std::string& n, std::string* data) override {
    std::lock_guard<std::mutex> l(storage_mutex_);
    if (!data || !SafeName(n)) return false;
#ifdef YTAF_CE_TEST_LIBRARY
    auto it = storage_.find(n);
    if (it == storage_.end()) return false;
    *data = it->second; return true;
#else
    int fd = openat(directory_, n.c_str(), O_RDONLY | O_CLOEXEC | O_NOFOLLOW);
    if (fd < 0) return false;
    struct stat st{};
    bool ok = fstat(fd, &st) == 0 && S_ISREG(st.st_mode) && st.st_uid == geteuid() &&
        st.st_size >= 0 && static_cast<uint64_t>(st.st_size) <= MaxMessage;
    std::string value;
    if (ok) {
      value.resize(st.st_size);
      size_t off = 0;
      while (off < value.size()) {
        auto count = ::read(fd, &value[off], value.size() - off);
        if (count < 0 && errno == EINTR) continue;
        if (count <= 0) { ok = false; break; }
        off += count;
      }
    }
    ::close(fd);
    if (ok) *data = std::move(value);
    return ok;
#endif
  }
  bool write(const std::string& n, const std::string& data) override {
    std::lock_guard<std::mutex> l(storage_mutex_);
    if (!SafeName(n) || data.size() > MaxMessage) return false;
#ifdef YTAF_CE_TEST_LIBRARY
    if (!storage_.count(n) && storage_.size() >= 32) return false;
    storage_[n] = data; return true;
#else
    std::string temp = ".write-" + std::to_string(getpid()) + "-" + std::to_string(++sequence_);
    int fd = openat(directory_, temp.c_str(), O_WRONLY | O_CREAT | O_EXCL | O_CLOEXEC | O_NOFOLLOW, 0600);
    if (fd < 0) return false;
    bool ok = true; size_t off = 0;
    while (off < data.size()) {
      auto count = ::write(fd, data.data() + off, data.size() - off);
      if (count < 0 && errno == EINTR) continue;
      if (count <= 0) { ok = false; break; }
      off += count;
    }
    if (ok) ok = fsync(fd) == 0;
    if (::close(fd) != 0) ok = false;
    if (ok) ok = renameat(directory_, temp.c_str(), directory_, n.c_str()) == 0;
    if (!ok) unlinkat(directory_, temp.c_str(), 0);
    return ok;
#endif
  }
  bool exists(const std::string& n) override { return size(n) >= 0; }
  bool remove(const std::string& n) override {
    std::lock_guard<std::mutex> l(storage_mutex_);
    if (!SafeName(n)) return false;
#ifdef YTAF_CE_TEST_LIBRARY
    return storage_.erase(n) != 0;
#else
    return unlinkat(directory_, n.c_str(), 0) == 0;
#endif
  }
  int32_t size(const std::string& n) override {
    std::lock_guard<std::mutex> l(storage_mutex_);
    if (!SafeName(n)) return -1;
#ifdef YTAF_CE_TEST_LIBRARY
    auto it = storage_.find(n); return it == storage_.end() ? -1 : it->second.size();
#else
    struct stat st{};
    return fstatat(directory_, n.c_str(), &st, AT_SYMLINK_NOFOLLOW) == 0 &&
        S_ISREG(st.st_mode) && st.st_uid == geteuid() && st.st_size >= 0 &&
        static_cast<uint64_t>(st.st_size) <= MaxMessage ? static_cast<int32_t>(st.st_size) : -1;
#endif
  }
  bool list(std::vector<std::string>* names) override {
    if (!names) return false;
    std::lock_guard<std::mutex> l(storage_mutex_);
    names->clear();
#ifdef YTAF_CE_TEST_LIBRARY
    for (const auto& i : storage_) names->push_back(i.first);
#else
    int fd = openat(directory_, ".", O_RDONLY | O_CLOEXEC | O_DIRECTORY);
    if (fd < 0) return false;
    DIR* dir = fdopendir(fd);
    if (!dir) { ::close(fd); return false; }
    while (auto* entry = readdir(dir)) {
      struct stat st{};
      if (SafeName(entry->d_name) &&
          fstatat(directory_, entry->d_name, &st, AT_SYMLINK_NOFOLLOW) == 0 &&
          S_ISREG(st.st_mode) && st.st_uid == geteuid()) names->push_back(entry->d_name);
    }
    closedir(dir);
#endif
    return true;
  }
  void setTimeout(int64_t delay, IClient* client, void* context) override {
    if (!client || delay < 0 || delay > 86400000 * 30LL) return;
    std::shared_ptr<std::atomic<bool>> token(new std::atomic<bool>(true));
    {
      std::lock_guard<std::mutex> l(timer_mutex_);
      auto& timers = timers_[client];
      timers.erase(std::remove_if(timers.begin(), timers.end(),
          [](const std::shared_ptr<std::atomic<bool>>& t){ return !t->load(); }), timers.end());
      timers.push_back(token);
    }
    Post([token, client, context] {
      if (token->exchange(false)) client->onTimerExpired(context);
    }, delay);
  }
  void cancel(IClient* client) override {
    std::lock_guard<std::mutex> l(timer_mutex_);
    auto it = timers_.find(client);
    if (it != timers_.end()) {
      for (auto& t : it->second) t->store(false);
      timers_.erase(it);
    }
  }
  bool Initialize() {
    if (attempted_) return initialized_;
    attempted_ = true;
    if (!DeviceLibrary().usable) return false;
    Cdm::ClientInfo info;
    char model[256] = {}, brand[256] = {};
    if (!SbSystemGetProperty(kSbSystemPropertyModelName, model, sizeof(model)) ||
        !SbSystemGetProperty(kSbSystemPropertyBrandName, brand, sizeof(brand)) ||
        !model[0] || !brand[0]) { Log("device-properties-unavailable"); return false; }
    info.product_name = "Cobalt webOS"; info.company_name = brand;
    info.model_name = model; info.arch_name = "arm"; info.build_info = DeviceLibrary().version;
    if (!ConfigureStorage()) { Log("private-storage-unavailable"); return false; }
    auto* const v17 = DeviceLibrary().v17;
    const auto status = v17 ? v17->Initialize(this, this, this) :
        DeviceLibrary().init(Cdm::kNoSecureOutput, info, this, this, this, Cdm::kErrors);
    Log("initialize", status); initialized_ = status == Cdm::kSuccess; return initialized_;
  }
  Cdm* New(Cdm::IEventListener* listener) {
    if (!initialized_) return nullptr;
    auto* const v17 = DeviceLibrary().v17;
    return v17 ? v17->New(listener) : DeviceLibrary().create(listener, this, false);
  }
 private:
  static bool SafeName(const std::string& n) {
    if (n.empty() || n.size() > 200 || n.front() == '.') return false;
    return std::all_of(n.begin(), n.end(), [](char c) {
      return (c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') ||
             (c >= '0' && c <= '9') || c == '.' || c == '_' || c == '-';
    });
  }
  bool ConfigureStorage() {
#ifdef YTAF_CE_TEST_LIBRARY
    return true;
#else
    char dir[4096] = {};
    if (!SbSystemGetPath(kSbSystemPathStorageDirectory, dir, sizeof(dir)) || !dir[0]) {
      Log("storage-path-unavailable"); return false;
    }
    const char* failed = "";
    directory_ = OpenPrivateDirectory(std::string(dir) +
        (DeviceLibrary().v17 ? "/ytaf-widevine-ce-v17" : "/ytaf-widevine-ce-v16"), &failed);
    if (directory_ < 0) {
      const int error = errno;
      std::fprintf(stderr, "[YTAF media] widevine-ce storage-failed step=%s errno=%d uid=%u\n",
                   failed, error, static_cast<unsigned>(geteuid()));
      std::fflush(stderr);
    }
    return directory_ >= 0;
#endif
  }
  void Run() {
    std::unique_lock<std::mutex> l(mutex_);
    for (;;) {
      if (jobs_.empty()) { changed_.wait(l); continue; }
      auto it = jobs_.begin();
      if (it->first > Mono::now()) { changed_.wait_until(l, it->first); continue; }
      auto job = std::move(it->second); jobs_.erase(it);
      l.unlock(); job(); l.lock();
    }
  }
  std::mutex mutex_, storage_mutex_, timer_mutex_;
  std::condition_variable changed_;
  std::multimap<Mono::time_point, std::function<void()>> jobs_;
#ifdef YTAF_CE_TEST_LIBRARY
  std::map<std::string, std::string> storage_;
#else
  int directory_ = -1; uint64_t sequence_ = 0;
#endif
  std::map<IClient*, std::vector<std::shared_ptr<std::atomic<bool>>>> timers_;
  // CE initialize holds global host pointers; the host lives until process
  // exit because a vendor callback may still be queued.
  bool attempted_ = false, initialized_ = false;
  std::thread worker_;
};
Host& Runtime() { static Host* host = new Host; return *host; }

struct NoEvents final : public Cdm::IEventListener {
  void onMessage(const std::string&, Cdm::MessageType, const std::string&) override {}
  void onKeyStatusesChange(const std::string&, bool) override {}
  void onRemoveComplete(const std::string&) override {}
  void onDeferredComplete(const std::string&, Cdm::Status) override {}
  void onDirectIndividualizationRequest(const std::string&, const std::string&) override {}
};

// Whether the CDM reaches the TV's secure hardware. Loading and initializing
// succeed without it; only provisioning and sessions fail. YouTube would then
// retry forever on a black screen, so Widevine must not be offered at all.
// Runs in the probe process only. Each step is logged before the next one, so
// the log shows where a vendor library crashed.
bool Probe() {
  if (!Runtime().Initialize()) return false;
  static NoEvents* events = new NoEvents;
  Cdm* cdm = Runtime().New(events);
  if (!cdm) { Log("probe-no-instance"); return false; }
  Log("probe-instance");
  std::string out;
  Cdm::Status status;
  const bool provisioned = cdm->isProvisioned();
  Log("probe-provisioned", provisioned);
  if (provisioned) {
    status = cdm->createSession(Cdm::kTemporary, &out);
    Log("probe-session", status);
    if (status == Cdm::kSuccess) cdm->close(out);
  } else {
    status = cdm->getProvisioningRequest(&out);
    Log("probe-request", status);
  }
  Runtime().cancel(cdm);
  delete cdm;
  Log("probe", status);
  return status == Cdm::kSuccess && !out.empty();
}
bool Ready() {
  // Do not touch the CDM before the node is settled; the probe runs once. This
  // process uses the CDM only when a protected video really creates a session.
  if (!DeviceLibrary().usable || !TeeNodeSettled()) return false;
  static const bool ready = ProbeInSeparateProcess(YTAF_CE_PROBE_TIMEOUT_MS);
  return ready;
}

class Adapter final : public SbDrmSystemPrivate, public Cdm::IEventListener {
  struct Session {
    std::string public_id;
    int ticket = kSbDrmTicketInvalid;
    Cdm::KeyStatusMap keys;
  };
  struct InitData {
    Cdm::InitDataType type = Cdm::kCenc;
    std::string data;
    InitData() = default;
    InitData(Cdm::InitDataType t, std::string d) : type(t), data(std::move(d)) {}
  };
 public:
  Adapter(void* c, SbDrmSessionUpdateRequestFunc request, SbDrmSessionUpdatedFunc updated,
          SbDrmSessionKeyStatusesChangedFunc keys, SbDrmServerCertificateUpdatedFunc cert,
          SbDrmSessionClosedFunc closed)
      : context_(c), request_(request), updated_(updated), keys_(keys), cert_(cert), closed_(closed) {}
  bool Start() {
    return Runtime().Call([this] {
      if (!Runtime().Initialize()) return false;
      cdm_ = Runtime().New(this);
      Log(cdm_ ? "create-instance-ok" : "create-instance-rejected");
      return cdm_ != nullptr;
    });
  }
  ~Adapter() override {
    live_->store(false);
    Runtime().Call([this] {
      if (cdm_) {
        for (const auto& it : sessions_) cdm_->close(it.first);
        Runtime().cancel(cdm_);
        delete cdm_; cdm_ = nullptr;
      }
    });
  }
  void GenerateSessionUpdateRequest(int ticket, const char* type, const void* data, int size) override {
    const auto init = Bytes(data, size);
    const bool webm = type && !std::strcmp(type, "webm");
    const bool known = webm || (type && !std::strcmp(type, "cenc"));
    const InitData request{webm ? Cdm::kWebM : Cdm::kCenc, init};
    Post([this, ticket, request, known] {
      if (!known || request.data.empty()) { Error(ticket, Cdm::kNotSupported); return; }
      if (!cdm_->isProvisioned()) {
        // As in upstream Cobalt, the application answers the individualization
        // request through EME. No hardcoded endpoint, credentials, or transfer
        // of a certificate from another app.
        if (!provision_id_.empty()) {
          if (pending_.size() >= 32) { Error(ticket, Cdm::kQuotaExceeded); return; }
          pending_.push_back({ticket, request});  // Continues once provisioned.
          return;
        }
        std::string challenge;
        auto status = cdm_->getProvisioningRequest(&challenge);
        Log("device-provisioning-request", status);
        if (status != Cdm::kSuccess || challenge.empty() || challenge.size() > MaxMessage) {
          Error(ticket, status == Cdm::kSuccess ? Cdm::kInvalidState : status); return;
        }
        provision_id_ = "ytaf-ce-individualization-" + std::to_string(++next_id_);
        provision_init_ = request;
        request_(this, context_, ticket, kSbDrmStatusSuccess,
            kSbDrmSessionRequestTypeIndividualizationRequest, nullptr,
            provision_id_.data(), provision_id_.size(), challenge.data(), challenge.size(), nullptr);
        return;
      }
      Begin(ticket, request, {});
    });
  }
  void UpdateSession(int ticket, const void* data, int size, const void* id, int id_size) override {
    auto response = Bytes(data, size); auto sid = Bytes(id, id_size, 4096);
    Post([this, ticket, sid, response] {
      if (!provision_id_.empty() && sid == provision_id_) {
        auto status = response.empty() ? Cdm::kTypeError : cdm_->handleProvisioningResponse(response);
        Log("device-provisioning-response", status);
        if (status == Cdm::kSuccess && !cdm_->isProvisioned()) {
          // Newer TVs may first need a certificate for the device and then one
          // for the application. The same session then asks once more.
          std::string challenge;
          if (!second_request_ && cdm_->getProvisioningRequest(&challenge) == Cdm::kSuccess &&
              !challenge.empty() && challenge.size() <= MaxMessage) {
            second_request_ = true;
            Log("device-provisioning-second-request");
            updated_(this, context_, ticket, kSbDrmStatusSuccess, nullptr, sid.data(), sid.size());
            request_(this, context_, kSbDrmTicketInvalid, kSbDrmStatusSuccess,
                kSbDrmSessionRequestTypeIndividualizationRequest, nullptr,
                sid.data(), sid.size(), challenge.data(), challenge.size(), nullptr);
            return;
          }
          status = Cdm::kInvalidState;
        }
        updated_(this, context_, ticket, Status(status), nullptr, sid.data(), sid.size());
        auto init = std::move(provision_init_);
        provision_id_.clear();
        if (status == Cdm::kSuccess) Begin(kSbDrmTicketInvalid, init, sid);
        FinishPending(status);
        return;
      }
      auto it = FindPublic(sid);
      auto status = it == sessions_.end() || response.empty() ? Cdm::kInvalidState : cdm_->update(it->first, response);
      Log("update-session", status);
      updated_(this, context_, ticket, Status(status), nullptr, sid.data(), sid.size());
      if (status == Cdm::kSuccess) KeyChanges(it->first);
    });
  }
  void CloseSession(const void* id, int size) override {
    auto sid = Bytes(id, size, 4096);
    Post([this, sid] {
      if (!provision_id_.empty() && sid == provision_id_) {
        provision_id_.clear(); provision_init_ = {};
        FinishPending(Cdm::kInvalidState);
        closed_(this, context_, sid.data(), sid.size()); return;
      }
      auto it = FindPublic(sid); if (it == sessions_.end()) return;
      auto status = cdm_->close(it->first); Log("close-session", status);
      if (status == Cdm::kSuccess) { sessions_.erase(it); closed_(this, context_, sid.data(), sid.size()); }
    });
  }
  bool IsServerCertificateUpdatable() override { return true; }
  void UpdateServerCertificate(int ticket, const void* data, int size) override {
    auto certificate = Bytes(data, size);
    Post([this, ticket, certificate] {
      auto status = certificate.empty() ? Cdm::kTypeError :
          cdm_->setServiceCertificate(Cdm::kLicensingService, certificate);
      Log("server-certificate", status); cert_(this, context_, ticket, Status(status), nullptr);
    });
  }
  const void* GetMetrics(int* size) override { if (size) *size = 0; return nullptr; }
  DecryptStatus Decrypt(InputBuffer* buffer) override {
    if (!buffer || !buffer->drm_info() || !buffer->data() || buffer->size() <= 0 ||
        static_cast<size_t>(buffer->size()) > MaxSample) return kFailure;
    return Runtime().Call([this, buffer] {
      const auto* info = buffer->drm_info();
      if (info->encryption_scheme != kSbDrmEncryptionSchemeAesCtr ||
          info->encryption_pattern.crypt_byte_block || info->encryption_pattern.skip_byte_block ||
          info->identifier_size != 16 || (info->initialization_vector_size != 8 &&
          info->initialization_vector_size != 16) || info->subsample_count <= 0 ||
          info->subsample_count > 65536 || !info->subsample_mapping) return kFailure;
      const std::string kid(reinterpret_cast<const char*>(info->identifier), 16);
      std::string sid; bool restricted = false;
      for (const auto& session : sessions_) {
        auto key = session.second.keys.find(kid);
        if (key == session.second.keys.end()) continue;
        if (key->second == Cdm::kUsable) { sid = session.first; break; }
        if (key->second == Cdm::kOutputRestricted || key->second == Cdm::kExpired ||
            key->second == Cdm::kReleased || key->second == Cdm::kInternalError) restricted = true;
      }
      if (sid.empty()) return restricted ? kFailure : kRetry;
      std::vector<Cdm::Subsample> maps;
      size_t total = 0;
      for (int i = 0; i < info->subsample_count; ++i) {
        const auto& m = info->subsample_mapping[i];
        if (m.clear_byte_count < 0 || m.encrypted_byte_count < 0) return kFailure;
        const size_t remaining = static_cast<size_t>(buffer->size()) - total;
        if (static_cast<size_t>(m.clear_byte_count) > remaining ||
            static_cast<size_t>(m.encrypted_byte_count) > remaining - m.clear_byte_count) return kFailure;
        total += static_cast<size_t>(m.clear_byte_count) + m.encrypted_byte_count;
        maps.push_back({static_cast<uint32_t>(m.clear_byte_count), static_cast<uint32_t>(m.encrypted_byte_count)});
      }
      if (total != static_cast<size_t>(buffer->size())) return kFailure;
      uint8_t iv[16] = {}; std::memcpy(iv, info->initialization_vector, info->initialization_vector_size);
      std::vector<uint8_t> output(buffer->size());
      Cdm::Sample sample{iv, 16, buffer->data(), static_cast<uint32_t>(buffer->size()), maps.data(),
          static_cast<uint32_t>(maps.size()), output.data(), 0, static_cast<uint32_t>(output.size())};
      Cdm::DecryptionBatch batch{&sample, 1, info->identifier, 16, 0, 0, false, Cdm::kAesCtr,
          buffer->sample_type() == kSbMediaTypeVideo};
      auto status = cdm_->decrypt(sid, batch);
      if (status == Cdm::kNoKey) return kRetry;
      if (status != Cdm::kSuccess) {
        Log("sample-rejected-by-cdm", status); return kFailure;
      }
      // Only CDM-authorized software output goes directly to the existing
      // decoder; nothing is written to disk, exposed in JS or logged.
      if (!first_sample_) { first_sample_ = true; Log("first-licensed-sample"); }
      buffer->SetDecryptedContent(std::move(output)); return kSuccess;
    });
  }
  void onMessage(const std::string& sid, Cdm::MessageType type, const std::string& message) override {
    Post([this, sid, type, message] {
      auto it = sessions_.find(sid);
      if (it == sessions_.end() || message.empty() || message.size() > MaxMessage) return;
      int ticket = it->second.ticket; it->second.ticket = kSbDrmTicketInvalid;
      Log("session-message", type);
      request_(this, context_, ticket, kSbDrmStatusSuccess, MessageType(type), nullptr,
          it->second.public_id.data(), it->second.public_id.size(), message.data(), message.size(), nullptr);
    });
  }
  void onKeyStatusesChange(const std::string& sid, bool) override { Post([this, sid] { KeyChanges(sid); }); }
  void onRemoveComplete(const std::string&) override {}
  void onDeferredComplete(const std::string&, Cdm::Status status) override { Log("deferred-result", status); }
  void onDirectIndividualizationRequest(const std::string& sid, const std::string& request) override {
    onMessage(sid, Cdm::kIndividualizationRequest, request);
  }
 private:
  void Post(std::function<void()> f, int64_t delay = 0) {
    auto live = live_; Runtime().Post([live, f] { if (live->load()) f(); }, delay);
  }
  void Error(int ticket, Cdm::Status s, const std::string& public_id = {}) {
    request_(this, context_, ticket, Status(s), kSbDrmSessionRequestTypeLicenseRequest,
        nullptr, public_id.empty() ? nullptr : public_id.data(), public_id.size(), nullptr, 0, nullptr);
  }
  void FinishPending(Cdm::Status status) {
    auto pending = std::move(pending_);
    pending_.clear();
    for (const auto& request : pending) {
      if (status == Cdm::kSuccess) Begin(request.first, request.second, {});
      else Error(request.first, status);
    }
  }
  std::map<std::string, Session>::iterator FindPublic(const std::string& id) {
    return std::find_if(sessions_.begin(), sessions_.end(),
        [&id](const std::pair<const std::string, Session>& e) { return e.second.public_id == id; });
  }
  void Begin(int ticket, const InitData& init, const std::string& public_id) {
    if (sessions_.size() >= 32) { Error(ticket, Cdm::kQuotaExceeded, public_id); return; }
    std::string sid;
    auto status = cdm_->createSession(Cdm::kTemporary, &sid);
    Log("create-session", status);
    if (status != Cdm::kSuccess || sid.empty() || sid.size() > 4096 || sessions_.count(sid)) {
      Error(ticket, status == Cdm::kSuccess ? Cdm::kInvalidState : status, public_id); return;
    }
    const auto alias = public_id.empty() ? sid : public_id;
    sessions_.emplace(sid, Session{alias, ticket, {}});
    status = cdm_->generateRequest(sid, init.type, init.data);
    Log("generate-request", status);
    if (status != Cdm::kSuccess) { cdm_->close(sid); sessions_.erase(sid); Error(ticket, status, public_id); return; }
    if (ticket != kSbDrmTicketInvalid) Post([this, sid, ticket] {
      auto it = sessions_.find(sid);
      if (it != sessions_.end() && it->second.ticket == ticket) {
        cdm_->close(sid); sessions_.erase(it); Error(ticket, Cdm::kInvalidState);
      }
    }, 10000);
  }
  void KeyChanges(const std::string& sid) {
    auto it = sessions_.find(sid); if (it == sessions_.end()) return;
    Cdm::KeyStatusMap result; auto status = cdm_->getKeyStatuses(sid, &result);
    if (status != Cdm::kSuccess) { Log("key-status-rejected", status); return; }
    if (result == it->second.keys) return;
    it->second.keys = result;
    std::vector<SbDrmKeyId> ids; std::vector<SbDrmKeyStatus> values;
    for (const auto& key : result) {
      if (key.first.empty() || key.first.size() > 16) continue;
      SbDrmKeyId id{}; id.identifier_size = key.first.size();
      std::memcpy(id.identifier, key.first.data(), key.first.size());
      ids.push_back(id); values.push_back(KeyStatus(key.second));
    }
    Log("key-statuses", ids.size());
    keys_(this, context_, it->second.public_id.data(), it->second.public_id.size(), ids.size(), ids.data(), values.data());
  }
  void* const context_; const SbDrmSessionUpdateRequestFunc request_;
  const SbDrmSessionUpdatedFunc updated_; const SbDrmSessionKeyStatusesChangedFunc keys_;
  const SbDrmServerCertificateUpdatedFunc cert_; const SbDrmSessionClosedFunc closed_;
  std::shared_ptr<std::atomic<bool>> live_ = std::make_shared<std::atomic<bool>>(true);
  Cdm* cdm_ = nullptr;
  std::map<std::string, Session> sessions_;
  std::string provision_id_;
  InitData provision_init_;
  std::vector<std::pair<int, InitData>> pending_;
  uint64_t next_id_ = 0;
  bool first_sample_ = false;
  bool second_request_ = false;
};
}  // namespace
int RunProbeProcess() {
  InstallProbeCrashReport();
  LogDeviceAccess();
  return DeviceLibrary().usable && Runtime().Call(Probe) ? 0 : 1;
}
}  // namespace ytaf_ce

// H.264 and VP9 with AAC or Opus, CENC (AES-CTR) only. Without a compatible
// and working device CDM nothing is advertised, so the application can fall
// back as before.
extern "C" SB_EXPORT bool SbMediaIsSupported(SbMediaVideoCodec video,
    SbMediaAudioCodec audio, const char* key_system) {
  return ytaf_ce::IsWidevine(key_system) &&
      (video == kSbMediaVideoCodecNone || video == kSbMediaVideoCodecH264 ||
       video == kSbMediaVideoCodecVp9) &&
      (audio == kSbMediaAudioCodecNone || audio == kSbMediaAudioCodecAac ||
       audio == kSbMediaAudioCodecOpus) &&
      ytaf_ce::Ready();
}

SbDrmSystem SbDrmCreateSystem(const char* key_system, void* context,
    SbDrmSessionUpdateRequestFunc request, SbDrmSessionUpdatedFunc updated,
    SbDrmSessionKeyStatusesChangedFunc keys, SbDrmServerCertificateUpdatedFunc cert,
    SbDrmSessionClosedFunc closed) {
  if (!ytaf_ce::IsWidevine(key_system) || !request || !updated || !keys || !cert || !closed ||
      !ytaf_ce::Ready())
    return kSbDrmSystemInvalid;
  // Players may overlap: each system owns its CDM instance and sessions.
  auto* adapter = new (std::nothrow) ytaf_ce::Adapter(context, request, updated, keys, cert, closed);
  if (!adapter) return kSbDrmSystemInvalid;
  if (!adapter->Start()) { delete adapter; return kSbDrmSystemInvalid; }
  return adapter;
}
