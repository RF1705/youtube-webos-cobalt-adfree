// A 17.x CDM with the class layout seen on an LG G5: destructors first and other
// slots than in 16.x. Its CobaltCdm also stands in for LG's wrapper library. The
// behaviour is that of the 16.x mock.
#define YTAF_MOCK_17
#include "test-webos-widevine-ce-mock.cc"
#include <cstdint>
#include <memory>

using widevine::Cdm;
using String = std::string;

struct Storage {
  virtual ~Storage() {}
  virtual bool read(const String&, String*) = 0;
  virtual bool write(const String&, const String&) = 0;
  virtual bool exists(const String&) = 0;
  virtual bool remove(const String&) = 0;
  virtual int32_t size(const String&) = 0;
  virtual bool list(std::vector<String>*) = 0;
};
struct Clock { virtual ~Clock() {} virtual int64_t now() = 0; };
struct TimerClient { virtual ~TimerClient() {} virtual void onTimerExpired(void*) = 0; };
struct Timer {
  virtual ~Timer() {}
  virtual void setTimeout(int64_t, TimerClient*, void*) = 0;
  virtual void cancel(TimerClient*) = 0;
};
struct Events {
  virtual ~Events() {}
  virtual void onMessage(const String&, Cdm::MessageType, const String&) = 0;
  virtual void onKeyStatusesChange(const String&, bool) = 0;
};
struct Listener final : Cdm::IEventListener {
  explicit Listener(Events* events) : events_(events) {}
  void onMessage(const String& s, Cdm::MessageType t, const String& m) override { events_->onMessage(s, t, m); }
  void onKeyStatusesChange(const String& s, bool u) override { events_->onKeyStatusesChange(s, u); }
  void onRemoveComplete(const String&) override {}
  void onDeferredComplete(const String&, Cdm::Status) override {}
  void onDirectIndividualizationRequest(const String&, const String&) override {}
  Events* const events_;
};
Storage* g_storage; Clock* g_clock; Timer* g_timer;

struct Interface : TimerClient {
  virtual Cdm::Status setServiceCertificate(Cdm::ServiceRole, const String&) = 0;
  virtual void unused4() {}
  virtual int getProvisioningStatus() = 0;
  virtual Cdm::Status getProvisioningRequest(String*) = 0;
  virtual Cdm::Status handleProvisioningResponse(const String&) = 0;
  virtual void unused8() {}
  virtual Cdm::Status createSession(Cdm::SessionType, String*) = 0;
  virtual Cdm::Status generateRequest(const String&, Cdm::InitDataType, const String&) = 0;
  virtual Cdm::Status update(const String&, const String&) = 0;
  virtual Cdm::Status getKeyStatuses(const String&, Cdm::KeyStatusMap*) = 0;
  virtual Cdm::Status close(const String&) = 0;
  virtual Cdm::Status decrypt(const Cdm::DecryptionBatch&) = 0;
  virtual Cdm::Status decrypt(const String&, const Cdm::DecryptionBatch&) = 0;
};
class CobaltCdm : public Interface {
 public:
  explicit CobaltCdm(Events* events);
  ~CobaltCdm() override;
  void onTimerExpired(void*) override;
  Cdm::Status setServiceCertificate(Cdm::ServiceRole, const String&) override;
  int getProvisioningStatus() override;
  Cdm::Status getProvisioningRequest(String*) override;
  Cdm::Status handleProvisioningResponse(const String&) override;
  Cdm::Status createSession(Cdm::SessionType, String*) override;
  Cdm::Status generateRequest(const String&, Cdm::InitDataType, const String&) override;
  Cdm::Status update(const String&, const String&) override;
  Cdm::Status getKeyStatuses(const String&, Cdm::KeyStatusMap*) override;
  Cdm::Status close(const String&) override;
  Cdm::Status decrypt(const Cdm::DecryptionBatch&) override;
  Cdm::Status decrypt(const String&, const Cdm::DecryptionBatch&) override;
 private:
  Listener listener_;
  widevine::Fake fake_;
  int rounds_ = std::getenv("YTAF_MOCK_TWO_CERTIFICATES") ? 2 : 1;
  bool timer_fired_ = false;
};
CobaltCdm::CobaltCdm(Events* events) : listener_(events), fake_(&listener_) {
  g_timer->setTimeout(0, this, this);
}
CobaltCdm::~CobaltCdm() { g_timer->cancel(this); }
void CobaltCdm::onTimerExpired(void* context) { timer_fired_ = context == this; }
Cdm::Status CobaltCdm::setServiceCertificate(Cdm::ServiceRole r, const String& c) { return fake_.setServiceCertificate(r, c); }
int CobaltCdm::getProvisioningStatus() { return rounds_ ? 2 : 1; }
Cdm::Status CobaltCdm::getProvisioningRequest(String* r) { return fake_.getProvisioningRequest(r); }
Cdm::Status CobaltCdm::handleProvisioningResponse(const String& r) {
  const auto status = fake_.handleProvisioningResponse(r);
  if (status == Cdm::kSuccess) --rounds_;
  return status;
}
Cdm::Status CobaltCdm::createSession(Cdm::SessionType t, String* s) {
  return rounds_ > 0 ? Cdm::kNeedsDeviceCertificate : fake_.createSession(t, s);
}
Cdm::Status CobaltCdm::generateRequest(const String& s, Cdm::InitDataType t, const String& d) {
  return timer_fired_ ? fake_.generateRequest(s, t, d) : Cdm::kUnexpectedError;
}
Cdm::Status CobaltCdm::update(const String& s, const String& r) { return fake_.update(s, r); }
Cdm::Status CobaltCdm::getKeyStatuses(const String& s, Cdm::KeyStatusMap* k) { return fake_.getKeyStatuses(s, k); }
Cdm::Status CobaltCdm::close(const String& s) { return fake_.close(s); }
Cdm::Status CobaltCdm::decrypt(const Cdm::DecryptionBatch&) { return Cdm::kUnexpectedError; }
Cdm::Status CobaltCdm::decrypt(const String& s, const Cdm::DecryptionBatch& b) { return fake_.decrypt(s, b); }

#define CDM(name) __asm__("_ZN8widevine3Cdm" name)
Cdm::Status Initialize(Cdm::SecureOutputType, Storage*, Clock*, Timer*, Cdm::LogLevel) CDM(
    "10initializeENS0_16SecureOutputTypeEPNS0_8IStorageEPNS0_6IClockEPNS0_6ITimerENS0_8LogLevelE");
Cdm::Status Initialize(Cdm::SecureOutputType output, Storage* storage, Clock* clock, Timer* timer, Cdm::LogLevel) {
  g_storage = storage; g_clock = clock; g_timer = timer;
  return output == Cdm::kNoSecureOutput ? Cdm::kSuccess : Cdm::kNotSupported;
}
void* Create17(Events* events, Storage* storage) {
  String data; std::vector<String> names;
  if (storage != g_storage || g_clock->now() <= 0 || !storage->write("test", "value") ||
      !storage->exists("test") || storage->size("test") != 5 || !storage->read("test", &data) ||
      data != "value" || !storage->list(&names) || names.size() != 1 || !storage->remove("test") ||
      storage->exists("test")) return nullptr;
  return static_cast<Interface*>(new CobaltCdm(events));
}
// create() has the same exported name as in 16.x.
widevine::Cdm* widevine::Cdm::create(IEventListener* events, IStorage* storage, bool) {
  return static_cast<widevine::Cdm*>(Create17(reinterpret_cast<Events*>(events),
                                              reinterpret_cast<Storage*>(storage)));
}
