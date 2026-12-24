#include "widevine_cdm_probe.h"

// LG's public interface has a different vtable from desktop Chromium CDM10.
// Do not use the upstream desktop CDM10 interface for this library.
#define USE_NEVA_MEDIA
#include "media/cdm/neva/webos/content_decryption_module_webos.h"
#undef USE_NEVA_MEDIA

#include <dlfcn.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <mutex>
#include <new>
#include <string>
#include <vector>

namespace starboard {
namespace shared {
namespace webos {
namespace {

using Clock = std::chrono::steady_clock;
using Cdm = cdm::ContentDecryptionModule_10;

void Report(FILE* log, const char* tag, const char* stage) {
  std::fprintf(log, "[YTAF media] %s %s\n", tag, stage);
  std::fflush(log);
}

class Module {
 public:
  Module(const char* path, const char* tag)
      : tag_(tag), handle_(dlopen(path, RTLD_NOW | RTLD_LOCAL)) {}
  ~Module() {
    if (initialized_) deinitialize_();
    if (handle_) dlclose(handle_);
  }
  Module(const Module&) = delete;
  Module& operator=(const Module&) = delete;

  bool Load(FILE* log) {
    if (!handle_) {
      Report(log, tag_, "dlopen-failed");
      // dlerror contains loader diagnostics (e.g. a missing dependency).
      const char* error = dlerror();
      if (error) {
        std::fprintf(log, "[YTAF media] %s loader-error=%.512s\n", tag_, error);
        std::fflush(log);
      }
      return false;
    }
    Report(log, tag_, "dlopen-ok");
    // Match LG's documented entry point, or its versioned CDM10 spelling.
    // Never use the desktop Chromium module-version-4 entry point.
    auto initialize = Symbol<void (*)()>("InitializeCdmModule_10");
    if (initialize) {
      Report(log, tag_, "entrypoint=InitializeCdmModule_10");
    } else {
      initialize = Symbol<void (*)()>("InitializeCdmModule");
      if (initialize) Report(log, tag_, "entrypoint=InitializeCdmModule");
    }
    deinitialize_ = Symbol<decltype(&DeinitializeCdmModule)>("DeinitializeCdmModule");
    create_ = Symbol<decltype(&CreateCdmInstance)>("CreateCdmInstance");
    auto version = Symbol<decltype(&GetCdmVersion)>("GetCdmVersion");
    if (!initialize || !deinitialize_ || !create_ || !version) {
      Report(log, tag_, "required-export-missing");
      if (!initialize) Report(log, tag_, "missing-module-initializer");
      if (!deinitialize_) Report(log, tag_, "missing-DeinitializeCdmModule");
      if (!create_) Report(log, tag_, "missing-CreateCdmInstance");
      if (!version) Report(log, tag_, "missing-GetCdmVersion");
      return false;
    }

    initialize();
    initialized_ = true;
    Report(log, tag_, "module-initialized");
    // Only print a conventional version string, never arbitrary vendor data.
    const char* v = version();
    if (v) {
      size_t n = strnlen(v, 128);
      if (n && n < 128 &&
          strspn(v, "0123456789.ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-") == n) {
        std::fprintf(log, "[YTAF media] %s version=%s\n", tag_, v);
      } else {
        Report(log, tag_, "version-unavailable-or-nonstandard");
      }
    } else {
      Report(log, tag_, "version-unavailable");
    }
    std::fflush(log);
    return true;
  }

  Cdm* Create(const char* key_system, GetCdmHostFunc host, void* context) {
    return static_cast<Cdm*>(create_(Cdm::kVersion, key_system,
        static_cast<uint32_t>(std::strlen(key_system)), host, context));
  }

 private:
  template <typename T>
  T Symbol(const char* name) {
    return reinterpret_cast<T>(dlsym(handle_, name));
  }

  const char* const tag_;
  void* handle_;
  bool initialized_ = false;
  void (*deinitialize_)() = nullptr;
  decltype(&CreateCdmInstance) create_ = nullptr;
};

class HostBuffer final : public cdm::Buffer {
 public:
  static HostBuffer* Create(uint32_t capacity) {
    // This host handles CDM control messages, not clear-sample decoding.
    if (capacity > 16 * 1024 * 1024) return nullptr;
    auto* b = new (std::nothrow) HostBuffer;
    if (!b) return nullptr;
    b->data_ = new (std::nothrow) uint8_t[capacity]();
    if (!b->data_) {
      delete b;
      return nullptr;
    }
    b->capacity_ = capacity;
    return b;
  }
  void Destroy() override { delete this; }
  uint32_t Capacity() const override { return capacity_; }
  uint8_t* Data() override { return data_; }
  void SetSize(uint32_t size) override { size_ = size <= capacity_ ? size : 0; }
  uint32_t Size() const override { return size_; }

 private:
  ~HostBuffer() override { delete[] data_; }
  uint8_t* data_ = nullptr;
  uint32_t capacity_ = 0;
  uint32_t size_ = 0;
};

// Synthetic, non-content-specific CENC initialization data. The PlayReady
// Object contains a UTF-16LE WRMHEADER and an arbitrary test KID. No license
// exists or is requested by this program; the URL cannot name a real server.
// https://learn.microsoft.com/en-us/playready/specifications/playready-header-specification
std::vector<uint8_t> PlayReadyTestInitData() {
  const char header[] =
      "<WRMHEADER xmlns=\"http://schemas.microsoft.com/DRM/2007/03/PlayReadyHeader\""
      " version=\"4.1.0.0\"><DATA><PROTECTINFO>"
      "<KID ALGID=\"AESCTR\" VALUE=\"AQIDBAUGBwgJCgsMDQ4PEA==\"></KID>"
      "</PROTECTINFO><LA_URL>https://example.invalid/license</LA_URL>"
      "</DATA></WRMHEADER>";
  const uint32_t xml_size = 2 * (sizeof(header) - 1);
  const uint32_t object_size = 10 + xml_size;
  std::vector<uint8_t> data;
  auto be32 = [&](uint32_t n) {
    for (int shift = 24; shift >= 0; shift -= 8)
      data.push_back(static_cast<uint8_t>(n >> shift));
  };
  auto le = [&](uint32_t n, unsigned bytes) {
    for (unsigned i = 0; i < bytes; ++i)
      data.push_back(static_cast<uint8_t>(n >> (8 * i)));
  };
  be32(32 + object_size);
  data.insert(data.end(), {'p', 's', 's', 'h'});
  be32(0);  // PSSH version 0, flags 0.
  const uint8_t system_id[] = {0x9a, 0x04, 0xf0, 0x79, 0x98, 0x40, 0x42, 0x86,
                               0xab, 0x92, 0xe6, 0x5b, 0xe0, 0x88, 0x5f, 0x95};
  data.insert(data.end(), std::begin(system_id), std::end(system_id));
  be32(object_size);
  le(object_size, 4);
  le(1, 2);  // One record.
  le(1, 2);  // PlayReady Header record.
  le(xml_size, 2);
  for (size_t i = 0; i < sizeof(header) - 1; ++i) le(header[i], 2);
  return data;
}

// One temporary, explicitly ticketed session exchange. This keeps the opaque
// CDM message and binary session ID, and validates asynchronous callbacks
// independently of the order in which the vendor delivers them. It is not a
// decryption or playback path. All access is under the host mutex.
struct TemporarySession {
  enum class Phase { kIdle, kCreating, kClosing };
  static constexpr uint32_t kCreatePromise = 1;
  static constexpr uint32_t kClosePromise = 2;
  Phase phase = Phase::kIdle;
  std::string id;
  std::string message_id;
  std::vector<uint8_t> message;
  cdm::MessageType message_type = cdm::kLicenseRequest;
  bool close_resolved = false;
  bool closed = false;

  bool Matches(const char* candidate, uint32_t size) const {
    return candidate && !id.empty() && id.size() == size &&
           std::memcmp(id.data(), candidate, size) == 0;
  }
  bool ResolveCreate(uint32_t promise, const char* candidate, uint32_t size) {
    if (phase != Phase::kCreating || promise != kCreatePromise ||
        !id.empty() || !candidate || !size || size > 4096) return false;
    id.assign(candidate, size);
    return message_id.empty() || id == message_id;
  }
  bool ReceiveMessage(const char* candidate, uint32_t size,
                      cdm::MessageType type, const char* bytes, uint32_t count) {
    if (phase != Phase::kCreating || !message.empty() || !candidate || !size ||
        size > 4096 || !bytes || !count || count > 4 * 1024 * 1024 ||
        (type != cdm::kLicenseRequest && type != cdm::kIndividualizationRequest))
      return false;
    message_id.assign(candidate, size);
    if (!id.empty() && id != message_id) return false;
    message_type = type;
    message.assign(bytes, bytes + count);
    return true;
  }
  bool RequestReady() const {
    return !id.empty() && id == message_id && !message.empty();
  }
};

// All calls into the CDM happen on the owning test thread. Host callbacks
// enqueue work instead of calling back into a CDM while it is on the stack.
class InitHost final : public cdm::Host_10 {
 public:
  InitHost(FILE* log, const char* tag) : log_(log), tag_(tag) {}
  static void* GetHost(int version, void* context) {
    auto* host = static_cast<InitHost*>(context);
    if (!host) return nullptr;
    if (host->ShouldTrace()) {
      std::fprintf(host->log_, "[YTAF media] %s callback=GetHost version=%d\n",
                   host->tag_, version);
      std::fflush(host->log_);
    }
    return version == cdm::Host_10::kVersion
               ? static_cast<cdm::Host_10*>(host)
               : nullptr;
  }

  enum class WaitFor { kInitialization, kRequest, kClose };

  // Drive the same host/timer loop during initialization and session operations.
  bool Wait(Cdm* instance, FILE* log, int timeout_ms,
            WaitFor phase = WaitFor::kInitialization) {
    const auto deadline = Clock::now() +
                          std::chrono::milliseconds(std::max(0, timeout_ms));
    std::unique_lock<std::mutex> lock(mutex_);
    for (;;) {
      if (failed_) {
        Report(log, tag_, phase == WaitFor::kInitialization
                              ? "initialization-rejected (unexpected host callback or queue overflow)"
                              : "session-rejected (unexpected host callback or promise rejection)");
        return false;
      }
      if (initialized_ < 0) {
        Report(log, tag_, "initialization-rejected (CDM OnInitialized=false)");
        return false;
      }
      auto now = Clock::now();
      if (now >= deadline) {
        Report(log, tag_, phase == WaitFor::kInitialization ? "initialization-timeout"
                             : phase == WaitFor::kRequest ? "session-request-timeout"
                                                         : "session-close-timeout");
        return false;
      }
      if (challenge_ || output_query_ || !storage_ids_.empty()) {
        bool challenge = challenge_;
        bool output = output_query_;
        std::vector<uint32_t> storage;
        storage.swap(storage_ids_);
        challenge_ = output_query_ = false;
        lock.unlock();
        // These capabilities have not yet been integrated. Report their
        // actual unavailability. Never fabricate attestation, HDCP or IDs.
        if (challenge) {
          Report(log, tag_, "platform-challenge-unavailable");
          instance->OnPlatformChallengeResponse(cdm::PlatformChallengeResponse{});
        }
        if (output) {
          Report(log, tag_, "output-protection-unavailable");
          instance->OnQueryOutputProtectionStatus(cdm::kQueryFailed, 0, 0);
        }
        for (auto v : storage) {
          Report(log, tag_, "storage-id-unavailable");
          instance->OnStorageId(v, nullptr, 0);
        }
        lock.lock();
        continue;
      }
      if (phase == WaitFor::kInitialization && initialized_ > 0) {
        Report(log, tag_, "initialization-accepted (not playback support)");
        return true;
      }
      if (phase == WaitFor::kRequest && session_.RequestReady()) return true;
      if (phase == WaitFor::kClose && session_.close_resolved && session_.closed)
        return true;
      auto timer = std::min_element(timers_.begin(), timers_.end(),
                                    [](const Timer& a, const Timer& b) {
                                      return a.due < b.due;
                                    });
      auto next = deadline;
      if (timer != timers_.end()) {
        if (timer->due <= now) {
          void* context = timer->context;
          timers_.erase(timer);
          lock.unlock();
          Trace("TimerExpired");
          instance->TimerExpired(context);
          lock.lock();
          continue;
        }
        next = std::min(next, timer->due);
      }
      changed_.wait_until(lock, next);
    }
  }

  int GenerateAndCloseTestSession(Cdm* instance, int timeout_ms) {
    const auto init_data = PlayReadyTestInitData();
    {
      std::lock_guard<std::mutex> lock(mutex_);
      session_.phase = TemporarySession::Phase::kCreating;
    }
    Report(log_, tag_, "create-temporary-session (synthetic cenc init data)");
    instance->CreateSessionAndGenerateRequest(
        TemporarySession::kCreatePromise, cdm::kTemporary, cdm::kCenc,
        init_data.data(), static_cast<uint32_t>(init_data.size()));
    if (!Wait(instance, log_, timeout_ms, WaitFor::kRequest)) return 4;

    std::string session_id;
    bool license_request;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      session_id = session_.id;
      license_request = session_.message_type == cdm::kLicenseRequest;
      std::fprintf(log_, "[YTAF media] %s session-message type=%s bytes=%zu (not sent)\n",
                   tag_, license_request ? "license-request" : "individualization-request",
                   session_.message.size());
      std::fflush(log_);
      // The next integration stage can forward this opaque message to the
      // application's EME callback. This isolated test deliberately discards it.
      session_.message.clear();
      session_.phase = TemporarySession::Phase::kClosing;
    }
    instance->CloseSession(TemporarySession::kClosePromise, session_id.data(),
                           static_cast<uint32_t>(session_id.size()));
    if (!Wait(instance, log_, timeout_ms, WaitFor::kClose)) return 5;
    Report(log_, tag_, "session-close-confirmed");
    if (!license_request) {
      Report(log_, tag_, "individualization-required (no license challenge yet)");
      return 6;
    }
    Report(log_, tag_, "license-request-generated (no license or playback tested)");
    return 0;
  }

  cdm::Buffer* Allocate(uint32_t capacity) override {
    Trace("Allocate");
    auto* buffer = HostBuffer::Create(capacity);
    if (!buffer) Report(log_, tag_, "host-allocation-failed");
    return buffer;
  }
  void SetTimer(int64_t delay_ms, void* context) override {
    Trace("SetTimer");
    std::lock_guard<std::mutex> lock(mutex_);
    // The test will exit after a few seconds. Bound outstanding work.
    if (timers_.size() >= 256) failed_ = true;
    else timers_.push_back({Clock::now() + std::chrono::milliseconds(
                                std::max<int64_t>(0, std::min<int64_t>(delay_ms, 60000))),
                            context});
    changed_.notify_all();
  }
  cdm::Time GetCurrentWallTime() override {
    Trace("GetCurrentWallTime");
    return std::chrono::duration<double>(
        std::chrono::system_clock::now().time_since_epoch()).count();
  }
  void OnInitialized(bool success) override {
    Report(log_, tag_, success ? "callback=OnInitialized success=true"
                         : "callback=OnInitialized success=false");
    std::lock_guard<std::mutex> lock(mutex_);
    initialized_ = success ? 1 : -1;
    changed_.notify_all();
  }
  void OnResolveKeyStatusPromise(uint32_t, cdm::KeyStatus) override { Fail("OnResolveKeyStatusPromise"); }
  void OnResolveNewSessionPromise(uint32_t promise, const char* id, uint32_t size) override {
    Trace("OnResolveNewSessionPromise");
    std::lock_guard<std::mutex> lock(mutex_);
    if (!session_.ResolveCreate(promise, id, size)) failed_ = true;
    changed_.notify_all();
  }
  void OnResolvePromise(uint32_t promise) override {
    Trace("OnResolvePromise");
    std::lock_guard<std::mutex> lock(mutex_);
    if (session_.phase != TemporarySession::Phase::kClosing ||
        promise != TemporarySession::kClosePromise || session_.close_resolved)
      failed_ = true;
    else session_.close_resolved = true;
    changed_.notify_all();
  }
  void OnRejectPromise(uint32_t, cdm::Exception exception, uint32_t system_code,
                       const char*, uint32_t) override {
    // No raw vendor error strings, session IDs, or other private data.
    std::fprintf(log_, "[YTAF media] %s callback=OnRejectPromise exception=%u system-code=%u\n",
                 tag_, static_cast<unsigned>(exception), static_cast<unsigned>(system_code));
    std::fflush(log_);
    Fail("OnRejectPromise");
  }
  void OnSessionMessage(const char* id, uint32_t size, cdm::MessageType type,
                        const char* message, uint32_t count) override {
    Trace("OnSessionMessage");
    std::lock_guard<std::mutex> lock(mutex_);
    if (!session_.ReceiveMessage(id, size, type, message, count)) failed_ = true;
    changed_.notify_all();
  }
  void OnSessionKeysChange(const char* id, uint32_t size, bool usable,
                           const cdm::KeyInformation* keys, uint32_t count) override {
    Trace("OnSessionKeysChange");
    std::lock_guard<std::mutex> lock(mutex_);
    // This test must never install or use any key. Non-usable status changes
    // are legitimate when opening/closing an otherwise empty session.
    if (!session_.Matches(id, size) || usable || count > 256 || (count && !keys)) {
      failed_ = true;
    } else {
      for (uint32_t i = 0; i < count; ++i)
        if (keys[i].status == cdm::kUsable) failed_ = true;
    }
    changed_.notify_all();
  }
  void OnExpirationChange(const char* id, uint32_t size, cdm::Time) override {
    Trace("OnExpirationChange");
    std::lock_guard<std::mutex> lock(mutex_);
    if (!session_.Matches(id, size)) failed_ = true;
    changed_.notify_all();
  }
  void OnSessionClosed(const char* id, uint32_t size) override {
    Trace("OnSessionClosed");
    std::lock_guard<std::mutex> lock(mutex_);
    if (session_.phase != TemporarySession::Phase::kClosing ||
        session_.closed || !session_.Matches(id, size))
      failed_ = true;
    else session_.closed = true;
    changed_.notify_all();
  }
  void SendPlatformChallenge(const char*, uint32_t, const char*, uint32_t) override {
    Trace("SendPlatformChallenge");
    std::lock_guard<std::mutex> lock(mutex_);
    challenge_ = true;
    changed_.notify_all();
  }
  void EnableOutputProtection(uint32_t) override {
    Trace("EnableOutputProtection");
    // No protected output has been configured by this host.
    QueryOutputProtectionStatus();
  }
  void QueryOutputProtectionStatus() override {
    Trace("QueryOutputProtectionStatus");
    std::lock_guard<std::mutex> lock(mutex_);
    output_query_ = true;
    changed_.notify_all();
  }
  void OnDeferredInitializationDone(cdm::StreamType, cdm::Status) override { Fail("OnDeferredInitializationDone"); }
  cdm::FileIO* CreateFileIO(cdm::FileIOClient*) override {
    Trace("CreateFileIO");
    Report(log_, tag_, "file-io-unavailable (persistent state not requested)");
    return nullptr;
  }
  void RequestStorageId(uint32_t version) override {
    Trace("RequestStorageId");
    std::lock_guard<std::mutex> lock(mutex_);
    if (storage_ids_.size() >= 16) failed_ = true;
    else storage_ids_.push_back(version);
    changed_.notify_all();
  }

 private:
  bool ShouldTrace() {
    // Bound repetitive host callbacks from a vendor library. Critical
    // initialization and rejection outcomes are logged separately.
    return callback_count_.fetch_add(1, std::memory_order_relaxed) < 128;
  }
  void Trace(const char* callback) {
    if (ShouldTrace()) {
      std::fprintf(log_, "[YTAF media] %s callback=%s\n", tag_, callback);
      std::fflush(log_);
    }
  }
  void Fail(const char* callback) {
    Trace(callback);
    std::lock_guard<std::mutex> lock(mutex_);
    failed_ = true;
    changed_.notify_all();
  }
  struct Timer {
    Clock::time_point due;
    void* context;
  };
  FILE* const log_;
  const char* const tag_;
  std::atomic<unsigned> callback_count_{0};
  std::mutex mutex_;
  std::condition_variable changed_;
  std::vector<Timer> timers_;
  std::vector<uint32_t> storage_ids_;
  TemporarySession session_;
  int initialized_ = 0;
  bool failed_ = false;
  bool challenge_ = false;
  bool output_query_ = false;
};

// Both key systems use the LG CDM10 ABI only when the firmware module
// explicitly accepts that interface. Never substitute a desktop CDM.
int RunCdmInitTest(FILE* log, const char* library, const char* key_system,
                   const char* tag, int timeout_ms, bool use_hw_secure_codecs,
                   bool session_test = false) {
  Report(log, tag, use_hw_secure_codecs ? "begin (hardware-secure requested)"
                                        : "begin (CDM-only; hardware-secure not requested)");
  // CDM-only mode is never a fallback for protected playback.
  Report(log, tag, "configuration distinctive-identifier=false persistent-state=false");
  std::fprintf(log, "[YTAF media] %s process pid=%ld euid=%lu egid=%lu\n",
               tag, static_cast<long>(getpid()), static_cast<unsigned long>(geteuid()),
               static_cast<unsigned long>(getegid()));
  std::fflush(log);
  // Keep the host alive through Destroy and the module deinitializer.
  InitHost host(log, tag);
  Module module(library, tag);
  if (!module.Load(log)) return 1;
  Cdm* instance = module.Create(key_system, &InitHost::GetHost, &host);
  if (!instance) {
    Report(log, tag, "create-instance-rejected");
    return 2;
  }
  Report(log, tag, "create-instance-ok");
  instance->Initialize(false, false, use_hw_secure_codecs);
  Report(log, tag, "initialize-returned");
  const bool initialized = host.Wait(instance, log, timeout_ms);
  int result = initialized ? 0 : 3;
  if (initialized && session_test)
    result = host.GenerateAndCloseTestSession(instance, timeout_ms);
  instance->Destroy();
  Report(log, tag, "instance-destroyed");
  return result;
}

}  // namespace

int RunWidevineCdmInitTest(FILE* log, const char* library, int timeout_ms,
                           bool use_hw_secure_codecs) {
  return RunCdmInitTest(log, library, "com.widevine.alpha", "widevine-init",
                        timeout_ms, use_hw_secure_codecs);
}

int RunPlayReadyCdmInitTest(FILE* log, const char* library, int timeout_ms,
                            bool use_hw_secure_codecs) {
  return RunCdmInitTest(log, library, "com.microsoft.playready", "playready-init",
                        timeout_ms, use_hw_secure_codecs);
}

int RunPlayReadyCdmSessionTest(FILE* log, const char* library, int timeout_ms) {
  return RunCdmInitTest(log, library, "com.microsoft.playready", "playready-session",
                        timeout_ms, true, true);
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard
