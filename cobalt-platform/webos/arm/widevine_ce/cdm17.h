// SPDX-License-Identifier: GPL-3.0-only
// The Widevine CE CDM 17.x of webOS 24 and later behind the 16.x interface of
// cdm.h (#276).
//
// 17.x puts the destructor first in every class, has a few new methods and no
// ClientInfo argument in initialize(). The slot of each CDM method is not hard
// coded: LG's own libwidevine-wrapper.so implements the same abstract class
// (CobaltCdm) and exports its vtable and method names, so the order is read on
// the TV. Without it, or if a method is missing there, 17.x is not used.
//
// VERIFIED on an LG G5 (17.1.2): the destructor position, the order of IStorage
// and IClock, initialize, create, getProvisioningStatus, getProvisioningRequest
// and createSession. EXPECTED: ITimer, IEventListener, the enum values and the
// DecryptionBatch layout, all as in 16.x.
#ifndef STARBOARD_WEBOS_ARM_WIDEVINE_CE_CDM17_H_
#define STARBOARD_WEBOS_ARM_WIDEVINE_CE_CDM17_H_

#include <dlfcn.h>
#include <link.h>

#include <cstdint>
#include <cstdio>
#include <map>
#include <memory>
#include <mutex>
#include <string>
#include <vector>

#include "cdm.h"

namespace ytaf_ce {
namespace cdm17 {

using Cdm = widevine::Cdm;

#ifndef YTAF_CE_TEST_WRAPPER
#define YTAF_CE_TEST_WRAPPER "/usr/lib/libwidevine-wrapper.so.1"
#endif

inline void Log(const char* event, int value) {
  std::fprintf(stderr, "[YTAF media] widevine-ce cdm17-%s %d\n", event, value);
  std::fflush(stderr);
}

// Slots after the known methods. If the CDM uses one, the interface has more
// methods than we know and the log says so.
#define YTAF_CDM17_SPARE_SLOTS(name) \
  virtual int Spare0() { Log("unknown-call-" name, 0); return 0; } \
  virtual int Spare1() { Log("unknown-call-" name, 1); return 0; } \
  virtual int Spare2() { Log("unknown-call-" name, 2); return 0; } \
  virtual int Spare3() { Log("unknown-call-" name, 3); return 0; }

// What the CDM calls. Each class passes the call on to its 16.x counterpart.
class Storage {
 public:
  explicit Storage(Cdm::IStorage* host) : host_(host) {}
  virtual ~Storage() {}
  virtual bool read(const std::string& name, std::string* data) { return host_->read(name, data); }
  virtual bool write(const std::string& name, const std::string& data) { return host_->write(name, data); }
  virtual bool exists(const std::string& name) { return host_->exists(name); }
  virtual bool remove(const std::string& name) { return host_->remove(name); }
  virtual int32_t size(const std::string& name) { return host_->size(name); }
  virtual bool list(std::vector<std::string>* names) { return host_->list(names); }
  YTAF_CDM17_SPARE_SLOTS("storage")
 private:
  Cdm::IStorage* const host_;
};

class Clock {
 public:
  explicit Clock(Cdm::IClock* host) : host_(host) {}
  virtual ~Clock() {}
  virtual int64_t now() { return host_->now(); }
  YTAF_CDM17_SPARE_SLOTS("clock")
 private:
  Cdm::IClock* const host_;
};

class TimerClient {  // Implemented by the CDM.
 public:
  virtual ~TimerClient() {}
  virtual void onTimerExpired(void* context) = 0;
};

class Timer {
 public:
  explicit Timer(Cdm::ITimer* host) : host_(host) {}
  virtual ~Timer() {}
  virtual void setTimeout(int64_t delay_ms, TimerClient* client, void* context) {
    if (client) host_->setTimeout(delay_ms, Find(client), context);
  }
  virtual void cancel(TimerClient* client) {
    if (client) host_->cancel(Find(client));
  }
  YTAF_CDM17_SPARE_SLOTS("timer")
 private:
  struct Client final : widevine::ITimerClient {
    explicit Client(TimerClient* target) : target_(target) {}
    void onTimerExpired(void* context) override { target_->onTimerExpired(context); }
    TimerClient* const target_;
  };
  // Kept until the process ends: a timer may be cancelled while it runs.
  Client* Find(TimerClient* client) {
    std::lock_guard<std::mutex> lock(mutex_);
    auto& entry = clients_[client];
    if (!entry) entry.reset(new Client(client));
    return entry.get();
  }
  Cdm::ITimer* const host_;
  std::mutex mutex_;
  std::map<TimerClient*, std::unique_ptr<Client>> clients_;
};

class Events {
 public:
  explicit Events(Cdm::IEventListener* host) : host_(host) {}
  virtual ~Events() {}
  virtual void onMessage(const std::string& session, Cdm::MessageType type, const std::string& message) {
    host_->onMessage(session, type, message);
  }
  virtual void onKeyStatusesChange(const std::string& session, bool usable) {
    host_->onKeyStatusesChange(session, usable);
  }
  virtual void onRemoveComplete(const std::string& session) { host_->onRemoveComplete(session); }
  virtual void onDeferredComplete(const std::string& session, Cdm::Status status) {
    host_->onDeferredComplete(session, status);
  }
  virtual void onDirectIndividualizationRequest(const std::string& session, const std::string& request) {
    host_->onDirectIndividualizationRequest(session, request);
  }
  YTAF_CDM17_SPARE_SLOTS("events")
 private:
  Cdm::IEventListener* const host_;
};
#undef YTAF_CDM17_SPARE_SLOTS

struct Slots {
  int destroy = -1, set_certificate = -1, provisioning_status = -1, provisioning_request = -1,
      provisioning_response = -1, create_session = -1, generate_request = -1, update = -1,
      key_statuses = -1, close = -1, decrypt = -1;

  // Reads the order from the vtable of LG's CobaltCdm.
  bool Load() {
    void* wrapper = dlopen(YTAF_CE_TEST_WRAPPER, RTLD_LAZY | RTLD_LOCAL);
    if (!wrapper) { Log("wrapper-unavailable", 0); return false; }
    auto** table = static_cast<void**>(dlsym(wrapper, "_ZTV9CobaltCdm"));
    Dl_info info{};
    const ElfW(Sym)* symbol = nullptr;
    if (!table || !dladdr1(table, &info, reinterpret_cast<void**>(
            const_cast<ElfW(Sym)**>(&symbol)), RTLD_DL_SYMENT) || !symbol) {
      Log("wrapper-vtable-missing", 0); return false;
    }
#define YTAF_STRING "NSt7__cxx1112basic_stringIcSt11char_traitsIcESaIcEEE"
    const struct { int* slot; const char* name; } methods[] = {
      {&destroy, "_ZN9CobaltCdmD0Ev"},
      {&set_certificate, "_ZN9CobaltCdm21setServiceCertificateEN8widevine3Cdm11ServiceRoleERK" YTAF_STRING},
      {&provisioning_status, "_ZN9CobaltCdm21getProvisioningStatusEv"},
      {&provisioning_request, "_ZN9CobaltCdm22getProvisioningRequestEP" YTAF_STRING},
      {&provisioning_response, "_ZN9CobaltCdm26handleProvisioningResponseERK" YTAF_STRING},
      {&create_session, "_ZN9CobaltCdm13createSessionEN8widevine3Cdm11SessionTypeEP" YTAF_STRING},
      {&generate_request, "_ZN9CobaltCdm15generateRequestERK" YTAF_STRING "N8widevine3Cdm12InitDataTypeES7_"},
      {&update, "_ZN9CobaltCdm6updateERK" YTAF_STRING "S7_"},
      {&key_statuses, "_ZN9CobaltCdm14getKeyStatusesERK" YTAF_STRING
          "PSt3mapIS5_N8widevine3Cdm9KeyStatusESt4lessIS5_ESaISt4pairIS6_SB_EEE"},
      {&close, "_ZN9CobaltCdm5closeERK" YTAF_STRING},
      {&decrypt, "_ZN9CobaltCdm7decryptERK" YTAF_STRING "RKN8widevine3Cdm15DecryptionBatchE"},
    };
#undef YTAF_STRING
    // Two words (offset to top, type info) come before the first method.
    const size_t words = symbol->st_size / sizeof(void*);
    for (const auto& method : methods) {
      const void* address = dlsym(wrapper, method.name);
      for (size_t i = 2; address && i < words && *method.slot < 0; ++i)
        if (table[i] == address) *method.slot = static_cast<int>(i - 2);
      if (*method.slot < 0) {
        std::fprintf(stderr, "[YTAF media] widevine-ce cdm17-method-missing %s\n", method.name);
        std::fflush(stderr);
        return false;
      }
    }
    // The order on the G5. The host classes above rely on it.
    if (destroy != 1) { Log("unexpected-destructor-slot", destroy); return false; }
    return true;
  }
};

// A 17.x instance that the adapter can use like a 16.x one.
class Instance final : public Cdm {
 public:
  using CreateFn = void* (*)(Events*, Storage*, bool);
  static Cdm* New(CreateFn create, const Slots& slots, Cdm::IEventListener* listener, Storage* storage) {
    std::unique_ptr<Events> events(new Events(listener));
    void* target = create(events.get(), storage, false);
    return target ? new Instance(target, slots, std::move(events)) : nullptr;
  }
  ~Instance() override { Call<void>(slots_.destroy); }

  Status setServiceCertificate(ServiceRole role, const std::string& certificate) override {
    return Call<Status>(slots_.set_certificate, role, &certificate);
  }
  // The meaning of the provisioning status values is not known for sure, but a
  // session can only be created with a certificate.
  bool isProvisioned() override {
    if (provisioned_) return true;
    Log("provisioning-status", Call<int>(slots_.provisioning_status));
    std::string session;
    const auto status = createSession(kTemporary, &session);
    if (status == kSuccess) close(session);
    provisioned_ = status == kSuccess;
    // Any other error is not about the certificate: let the caller run into it.
    return status != kNeedsDeviceCertificate;
  }
  Status getProvisioningRequest(std::string* request) override {
    return Call<Status>(slots_.provisioning_request, request);
  }
  Status handleProvisioningResponse(const std::string& response) override {
    return Call<Status>(slots_.provisioning_response, &response);
  }
  Status createSession(SessionType type, std::string* session) override {
    return Call<Status>(slots_.create_session, type, session);
  }
  Status generateRequest(const std::string& session, InitDataType type, const std::string& data) override {
    return Call<Status>(slots_.generate_request, &session, type, &data);
  }
  Status update(const std::string& session, const std::string& response) override {
    return Call<Status>(slots_.update, &session, &response);
  }
  Status getKeyStatuses(const std::string& session, KeyStatusMap* statuses) override {
    return Call<Status>(slots_.key_statuses, &session, statuses);
  }
  Status close(const std::string& session) override { return Call<Status>(slots_.close, &session); }
  Status decrypt(const std::string& session, const DecryptionBatch& batch) override {
    // Names the step in the log if the layout differs from 16.x after all.
    if (!decrypted_) Log("first-decrypt", batch.is_video);
    const auto status = Call<Status>(slots_.decrypt, &session, &batch);
    if (!decrypted_) Log("first-decrypt-status", status);
    decrypted_ = true;
    return status;
  }

  // Not used by the adapter.
  void onTimerExpired(void*) override {}
  Status getServiceCertificateRequest(std::string*) override { return kNotSupported; }
  Status parseAndLoadServiceCertificateResponse(ServiceRole, const std::string&, std::string*) override { return kNotSupported; }
  Status getRobustnessLevel(RobustnessLevel*) override { return kNotSupported; }
  Status getResourceRatingTier(uint32_t*) override { return kNotSupported; }
  Status getOemCryptoBuildInfo(std::string*) override { return kNotSupported; }
  Status removeProvisioning() override { return kNotSupported; }
  Status listStoredLicenses(std::vector<std::string>*) override { return kNotSupported; }
  Status listUsageRecords(std::vector<std::string>*) override { return kNotSupported; }
  Status deleteUsageRecord(const std::string&) override { return kNotSupported; }
  Status deleteAllUsageRecords() override { return kNotSupported; }
  Status getStatusForHdcpVersion(HdcpVersion, KeyStatus*) override { return kNotSupported; }
  Status load(const std::string&) override { return kNotSupported; }
  Status loadEmbeddedKeys(const std::string&, InitDataType, const std::string&) override { return kNotSupported; }
  Status getExpiration(const std::string&, int64_t*) override { return kNotSupported; }
  void reservedSlot25() override {}
  void reservedSlot26() override {}
  Status remove(const std::string&) override { return kNotSupported; }
  Status forceRemove(const std::string&) override { return kNotSupported; }
  void reservedSlot30() override {}
  void reservedSlot31() override {}
  void reservedSlot32() override {}

 private:
  Instance(void* target, const Slots& slots, std::unique_ptr<Events> events)
      : target_(target), slots_(slots), events_(std::move(events)) {}
  template <class Result, class... Arguments>
  Result Call(int slot, Arguments... arguments) {
    void* const method = (*static_cast<void***>(target_))[slot];
    return reinterpret_cast<Result (*)(void*, Arguments...)>(method)(target_, arguments...);
  }
  void* const target_;
  const Slots slots_;
  const std::unique_ptr<Events> events_;  // Must outlive the CDM instance.
  bool provisioned_ = false, decrypted_ = false;
};

// Entry points of a 17.x library.
struct Library {
  using Init = Cdm::Status (*)(Cdm::SecureOutputType, Storage*, Clock*, Timer*, Cdm::LogLevel);
  Init init = nullptr;
  Instance::CreateFn create = nullptr;
  Slots slots;
  Storage* storage = nullptr;

  bool Load(void* library) {
    init = reinterpret_cast<Init>(dlsym(library,
        "_ZN8widevine3Cdm10initializeENS0_16SecureOutputTypeEPNS0_8IStorageEPNS0_6IClockEPNS0_6ITimerENS0_8LogLevelE"));
    create = reinterpret_cast<Instance::CreateFn>(dlsym(library,
        "_ZN8widevine3Cdm6createEPNS0_14IEventListenerEPNS0_8IStorageEb"));
    if (!init || !create) { Log("missing-exports", 0); return false; }
    return slots.Load();
  }
  // The CDM keeps the host objects until the process ends; they are not freed.
  Cdm::Status Initialize(Cdm::IStorage* files, Cdm::IClock* clock, Cdm::ITimer* timer) {
    storage = new Storage(files);
    return init(Cdm::kNoSecureOutput, storage, new Clock(clock), new Timer(timer), Cdm::kErrors);
  }
  Cdm* New(Cdm::IEventListener* listener) { return Instance::New(create, slots, listener, storage); }
};

}  // namespace cdm17
}  // namespace ytaf_ce

#endif  // STARBOARD_WEBOS_ARM_WIDEVINE_CE_CDM17_H_
