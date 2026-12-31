#include "widevine_ce/cdm.h"
#include <csignal>
#include <cstdlib>
#include <cstring>
#include <string>
#include <unistd.h>

namespace widevine {
namespace {
class Fake final : public Cdm {
 public:
  explicit Fake(IEventListener* listener) : listener_(listener) {}
  Status setServiceCertificate(ServiceRole, const std::string&) override { return kSuccess; }
  Status getServiceCertificateRequest(std::string*) override { return kNotSupported; }
  Status parseAndLoadServiceCertificateResponse(ServiceRole, const std::string&, std::string*) override { return kNotSupported; }
  Status getRobustnessLevel(RobustnessLevel*) override { return kNotSupported; }
  Status getResourceRatingTier(uint32_t*) override { return kNotSupported; }
  Status getOemCryptoBuildInfo(std::string*) override { return kNotSupported; }
  bool isProvisioned() override { return provisioned_; }
  Status getProvisioningRequest(std::string* request) override {
    // As seen on a TV whose sandbox has no /dev/tee0.
    if (std::getenv("YTAF_MOCK_CRASH")) std::raise(SIGSEGV);
    if (std::getenv("YTAF_MOCK_HANG")) pause();
    if (std::getenv("YTAF_MOCK_NO_TEE")) return kUnexpectedError;
    *request = "mock-provisioning"; return kSuccess;
  }
  Status handleProvisioningResponse(const std::string& response) override {
    if (response != "mock-provisioned") return kTypeError;
    provisioned_ = true; return kSuccess;
  }
  Status removeProvisioning() override { return kNotSupported; }
  Status listStoredLicenses(std::vector<std::string>*) override { return kNotSupported; }
  Status listUsageRecords(std::vector<std::string>*) override { return kNotSupported; }
  Status deleteUsageRecord(const std::string&) override { return kNotSupported; }
  Status deleteAllUsageRecords() override { return kNotSupported; }
  Status getStatusForHdcpVersion(HdcpVersion, KeyStatus*) override { return kNotSupported; }
  Status createSession(SessionType type, std::string* sid) override {
    if (type != kTemporary || !provisioned_) return kInvalidState;
    *sid = "fake-cdm-session-" + std::to_string(++sessions_); return kSuccess;
  }
  Status generateRequest(const std::string& sid, InitDataType type, const std::string& init) override {
    // The adapter must pass on the matching type for each kind of init data.
    if (type != (init == "webm-key-id" ? kWebM : kCenc)) return kNotSupported;
    listener_->onMessage(sid, kLicenseRequest, "mock-license-request"); return kSuccess;
  }
  Status load(const std::string&) override { return kNotSupported; }
  Status update(const std::string& sid, const std::string& response) override {
    if (response != "mock-license") return kTypeError;
    licensed_ = true; listener_->onKeyStatusesChange(sid, true); return kSuccess;
  }
  Status loadEmbeddedKeys(const std::string&, InitDataType, const std::string&) override { return kNotSupported; }
  Status getExpiration(const std::string&, int64_t* exp) override {*exp = -1; return kSuccess;}
  Status getKeyStatuses(const std::string&, KeyStatusMap* statuses) override {
    statuses->clear(); if (licensed_) (*statuses)[std::string(16, 'k')] = kUsable; return kSuccess;
  }
  void reservedSlot25() override {}
  void reservedSlot26() override {}
  Status close(const std::string&) override { licensed_ = false; return kSuccess; }
  Status remove(const std::string&) override { return kNotSupported; }
  Status forceRemove(const std::string&) override { return kNotSupported; }
  void reservedSlot30() override {}
  void reservedSlot31() override {}
  void reservedSlot32() override {}
  Status decrypt(const std::string&, const DecryptionBatch& batch) override {
    if (!licensed_) return kNoKey;
    if (std::getenv("YTAF_MOCK_POLICY_REJECT")) return kKeyUsageBlockedByPolicy;
    if (batch.is_secure || batch.samples_length != 1 || batch.encryption_scheme != kAesCtr)
      return kNotSupported;
    const auto& s = batch.samples[0];
    if (s.output_length < s.data_length) return kRangeError;
    std::memcpy(s.output, s.data, s.data_length); return kSuccess;
  }
  void onTimerExpired(void*) override {}
 private:
  IEventListener* listener_;
  bool provisioned_ = false, licensed_ = false;
  int sessions_ = 0;
};
}
Cdm::Status Cdm::initialize(SecureOutputType out, const ClientInfo&, IStorage*, IClock*, ITimer*, LogLevel) {
  return out == kNoSecureOutput ? kSuccess : kNotSupported;
}
const char* Cdm::version() {
  const char* version = std::getenv("YTAF_MOCK_VERSION");
  return version ? version : "16.3.0";
}
#ifndef YTAF_MOCK_17
Cdm* Cdm::create(IEventListener* listener, IStorage*, bool) { return new Fake(listener); }
#endif
}
