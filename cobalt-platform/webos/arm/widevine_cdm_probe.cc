#include "widevine_cdm_probe.h"

// LG's public interface has a different vtable from desktop Chromium CDM10.
// Do not use the upstream desktop CDM10 interface for this library.
#define USE_NEVA_MEDIA
#include "media/cdm/neva/webos/content_decryption_module_webos.h"
#undef USE_NEVA_MEDIA

#include <dlfcn.h>

#include <algorithm>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <mutex>
#include <new>
#include <vector>

namespace starboard {
namespace shared {
namespace webos {
namespace {

using Clock = std::chrono::steady_clock;
using Cdm = cdm::ContentDecryptionModule_10;

void Report(FILE* log, const char* stage) {
  std::fprintf(log, "[YTAF media] widevine-init %s\n", stage);
  std::fflush(log);
}

class Module {
 public:
  explicit Module(const char* path) : handle_(dlopen(path, RTLD_NOW | RTLD_LOCAL)) {}
  ~Module() {
    if (initialized_) deinitialize_();
    if (handle_) dlclose(handle_);
  }
  Module(const Module&) = delete;
  Module& operator=(const Module&) = delete;

  bool Load(FILE* log) {
    if (!handle_) {
      Report(log, "dlopen-failed");
      // dlerror contains loader diagnostics (e.g. a missing dependency).
      const char* error = dlerror();
      if (error) {
        std::fprintf(log, "[YTAF media] widevine-init loader-error=%.512s\n", error);
        std::fflush(log);
      }
      return false;
    }
    Report(log, "dlopen-ok");
    // Match LG's documented entry point, or its versioned CDM10 spelling.
    // Never use the desktop Chromium module-version-4 entry point.
    auto initialize = Symbol<void (*)()>("InitializeCdmModule_10");
    if (initialize) {
      Report(log, "entrypoint=InitializeCdmModule_10");
    } else {
      initialize = Symbol<void (*)()>("InitializeCdmModule");
      if (initialize) Report(log, "entrypoint=InitializeCdmModule");
    }
    deinitialize_ = Symbol<decltype(&DeinitializeCdmModule)>("DeinitializeCdmModule");
    create_ = Symbol<decltype(&CreateCdmInstance)>("CreateCdmInstance");
    auto version = Symbol<decltype(&GetCdmVersion)>("GetCdmVersion");
    if (!initialize || !deinitialize_ || !create_ || !version) {
      Report(log, "required-export-missing");
      if (!initialize) Report(log, "missing-module-initializer");
      if (!deinitialize_) Report(log, "missing-DeinitializeCdmModule");
      if (!create_) Report(log, "missing-CreateCdmInstance");
      if (!version) Report(log, "missing-GetCdmVersion");
      return false;
    }

    initialize();
    initialized_ = true;
    Report(log, "module-initialized");
    // Only print a conventional version string, never arbitrary vendor data.
    const char* v = version();
    if (v) {
      size_t n = strnlen(v, 64);
      if (n && n < 64 && strspn(v, "0123456789.") == n)
        std::fprintf(log, "[YTAF media] widevine-init version=%s\n", v);
    }
    std::fflush(log);
    return true;
  }

  Cdm* Create(GetCdmHostFunc host, void* context) {
    constexpr char kKeySystem[] = "com.widevine.alpha";
    return static_cast<Cdm*>(create_(Cdm::kVersion, kKeySystem,
                                     sizeof(kKeySystem) - 1, host, context));
  }

 private:
  template <typename T>
  T Symbol(const char* name) {
    return reinterpret_cast<T>(dlsym(handle_, name));
  }

  void* handle_;
  bool initialized_ = false;
  void (*deinitialize_)() = nullptr;
  decltype(&CreateCdmInstance) create_ = nullptr;
};

class HostBuffer final : public cdm::Buffer {
 public:
  static HostBuffer* Create(uint32_t capacity) {
    // This is an initialization-only host, not a clear-sample decode path.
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

// All calls into the CDM happen on the owning test thread. Host callbacks
// enqueue work instead of calling back into a CDM while it is on the stack.
class InitHost final : public cdm::Host_10 {
 public:
  static void* GetHost(int version, void* context) {
    return version == cdm::Host_10::kVersion
               ? static_cast<cdm::Host_10*>(static_cast<InitHost*>(context))
               : nullptr;
  }

  bool Wait(Cdm* instance, FILE* log, int timeout_ms) {
    const auto deadline = Clock::now() +
                          std::chrono::milliseconds(std::max(0, timeout_ms));
    std::unique_lock<std::mutex> lock(mutex_);
    for (;;) {
      if (failed_ || initialized_ < 0) {
        Report(log, "initialization-rejected");
        return false;
      }
      auto now = Clock::now();
      if (now >= deadline) {
        Report(log, "initialization-timeout");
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
          Report(log, "platform-challenge-unavailable");
          instance->OnPlatformChallengeResponse(cdm::PlatformChallengeResponse{});
        }
        if (output) {
          Report(log, "output-protection-unavailable");
          instance->OnQueryOutputProtectionStatus(cdm::kQueryFailed, 0, 0);
        }
        for (auto v : storage) {
          Report(log, "storage-id-unavailable");
          instance->OnStorageId(v, nullptr, 0);
        }
        lock.lock();
        continue;
      }
      if (initialized_ > 0) {
        Report(log, "initialization-accepted (not playback support)");
        return true;
      }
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
          instance->TimerExpired(context);
          lock.lock();
          continue;
        }
        next = std::min(next, timer->due);
      }
      changed_.wait_until(lock, next);
    }
  }

  cdm::Buffer* Allocate(uint32_t capacity) override { return HostBuffer::Create(capacity); }
  void SetTimer(int64_t delay_ms, void* context) override {
    std::lock_guard<std::mutex> lock(mutex_);
    // The test will exit after a few seconds. Bound outstanding work.
    if (timers_.size() >= 256) failed_ = true;
    else timers_.push_back({Clock::now() + std::chrono::milliseconds(
                                std::max<int64_t>(0, std::min<int64_t>(delay_ms, 60000))),
                            context});
    changed_.notify_all();
  }
  cdm::Time GetCurrentWallTime() override {
    return std::chrono::duration<double>(
        std::chrono::system_clock::now().time_since_epoch()).count();
  }
  void OnInitialized(bool success) override {
    std::lock_guard<std::mutex> lock(mutex_);
    initialized_ = success ? 1 : -1;
    changed_.notify_all();
  }
  // No session/promise operations are issued in this test. Any unexpected
  // callback fails the test instead of silently consuming messages or keys.
  void OnResolveKeyStatusPromise(uint32_t, cdm::KeyStatus) override { Fail(); }
  void OnResolveNewSessionPromise(uint32_t, const char*, uint32_t) override { Fail(); }
  void OnResolvePromise(uint32_t) override { Fail(); }
  void OnRejectPromise(uint32_t, cdm::Exception, uint32_t, const char*, uint32_t) override { Fail(); }
  void OnSessionMessage(const char*, uint32_t, cdm::MessageType, const char*, uint32_t) override { Fail(); }
  void OnSessionKeysChange(const char*, uint32_t, bool, const cdm::KeyInformation*, uint32_t) override { Fail(); }
  void OnExpirationChange(const char*, uint32_t, cdm::Time) override { Fail(); }
  void OnSessionClosed(const char*, uint32_t) override { Fail(); }
  void SendPlatformChallenge(const char*, uint32_t, const char*, uint32_t) override {
    std::lock_guard<std::mutex> lock(mutex_);
    challenge_ = true;
    changed_.notify_all();
  }
  void EnableOutputProtection(uint32_t) override {
    // No protected output has been configured by this host.
    QueryOutputProtectionStatus();
  }
  void QueryOutputProtectionStatus() override {
    std::lock_guard<std::mutex> lock(mutex_);
    output_query_ = true;
    changed_.notify_all();
  }
  void OnDeferredInitializationDone(cdm::StreamType, cdm::Status) override { Fail(); }
  cdm::FileIO* CreateFileIO(cdm::FileIOClient*) override { return nullptr; }
  void RequestStorageId(uint32_t version) override {
    std::lock_guard<std::mutex> lock(mutex_);
    if (storage_ids_.size() >= 16) failed_ = true;
    else storage_ids_.push_back(version);
    changed_.notify_all();
  }

 private:
  void Fail() {
    std::lock_guard<std::mutex> lock(mutex_);
    failed_ = true;
    changed_.notify_all();
  }
  struct Timer {
    Clock::time_point due;
    void* context;
  };
  std::mutex mutex_;
  std::condition_variable changed_;
  std::vector<Timer> timers_;
  std::vector<uint32_t> storage_ids_;
  int initialized_ = 0;
  bool failed_ = false;
  bool challenge_ = false;
  bool output_query_ = false;
};

}  // namespace

int RunWidevineCdmInitTest(FILE* log, const char* library, int timeout_ms) {
  Report(log, "begin (hardware-secure requested)");
  // Keep the host alive through Destroy and the module deinitializer.
  InitHost host;
  Module module(library);
  if (!module.Load(log)) return 1;
  Cdm* instance = module.Create(&InitHost::GetHost, &host);
  if (!instance) {
    Report(log, "create-instance-rejected");
    return 2;
  }
  Report(log, "create-instance-ok");
  instance->Initialize(false, false, true);
  Report(log, "initialize-returned");
  bool ok = host.Wait(instance, log, timeout_ms);
  instance->Destroy();
  Report(log, "instance-destroyed");
  return ok ? 0 : 3;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard
