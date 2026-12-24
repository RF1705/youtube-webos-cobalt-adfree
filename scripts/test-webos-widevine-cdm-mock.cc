#define USE_NEVA_MEDIA
#include "media/cdm/neva/webos/content_decryption_module_webos.h"
#include <cassert>
#include <cstdlib>
#include <cstring>

// The mock deliberately uses LG's own CDM10 class, not desktop CDM10.
// No keys, media, licensing or actual DRM are involved.
namespace {
bool module_initialized;
int instances;
const char* Mode() {
  const char* mode = std::getenv("YTAF_WV_MOCK");
  return mode ? mode : "";
}
bool Is(const char* mode) { return std::strcmp(Mode(), mode) == 0; }

class Mock final : public cdm::ContentDecryptionModule_10 {
 public:
  explicit Mock(cdm::Host_10* host) : host_(host) { ++instances; }
  void Initialize(bool distinctive, bool persistent, bool secure) override {
    assert(!distinctive && !persistent && secure == !Is("cdm-only"));
    assert(host_->GetCurrentWallTime() > 0);
    assert(host_->CreateFileIO(nullptr) == nullptr);
    auto* buffer = host_->Allocate(16);
    assert(buffer && buffer->Capacity() == 16);
    buffer->SetSize(5);
    assert(buffer->Size() == 5 && buffer->Data());
    buffer->Destroy();
    if (Is("rejected")) host_->OnInitialized(false);
    else if (Is("timeout")) return;
    else if (Is("unexpected")) host_->OnResolvePromise(1);
    else if (Is("immediate-output-reject")) {
      host_->QueryOutputProtectionStatus();
      host_->OnInitialized(false);
    }
    else if (Is("unexpected-rejection"))
      host_->OnRejectPromise(1, cdm::kExceptionTypeError, 42,
                             "private-test-value", 18);
    else if (Is("output")) host_->QueryOutputProtectionStatus();
    else if (Is("challenge")) host_->SendPlatformChallenge(nullptr, 0, nullptr, 0);
    else if (Is("storage")) host_->RequestStorageId(1);
    else if (Is("timer")) host_->SetTimer(1, this);
    else host_->OnInitialized(true);
  }
  void GetStatusForPolicy(uint32_t, const cdm::Policy&) override { std::abort(); }
  void SetServerCertificate(uint32_t, const uint8_t*, uint32_t) override { std::abort(); }
  void CreateSessionAndGenerateRequest(uint32_t, cdm::SessionType, cdm::InitDataType, const uint8_t*, uint32_t) override { std::abort(); }
  void LoadSession(uint32_t, cdm::SessionType, const char*, uint32_t) override { std::abort(); }
  void UpdateSession(uint32_t, const char*, uint32_t, const uint8_t*, uint32_t) override { std::abort(); }
  void CloseSession(uint32_t, const char*, uint32_t) override { std::abort(); }
  void RemoveSession(uint32_t, const char*, uint32_t) override { std::abort(); }
  void TimerExpired(void* context) override { assert(context == this); host_->OnInitialized(true); }
  cdm::Status Decrypt(const cdm::InputBuffer_2&, cdm::DecryptedBlock*, cdm::StreamType) override { std::abort(); }
  cdm::Status InitializeAudioDecoder(const cdm::AudioDecoderConfig_2&) override { std::abort(); }
  cdm::Status InitializeVideoDecoder(const cdm::VideoDecoderConfig_2&) override { std::abort(); }
  void DeinitializeDecoder(cdm::StreamType) override { std::abort(); }
  void ResetDecoder(cdm::StreamType) override { std::abort(); }
  cdm::Status DecryptAndDecodeFrame(const cdm::InputBuffer_2&, cdm::VideoFrame*) override { std::abort(); }
  cdm::Status DecryptAndDecodeSamples(const cdm::InputBuffer_2&, cdm::AudioFrames*) override { std::abort(); }
  void OnPlatformChallengeResponse(const cdm::PlatformChallengeResponse& response) override {
    assert(!response.signed_data && !response.signed_data_length);
    host_->OnInitialized(false);
  }
  void OnQueryOutputProtectionStatus(cdm::QueryResult result, uint32_t link, uint32_t protection) override {
    assert(result == cdm::kQueryFailed && link == 0 && protection == 0);
    host_->OnInitialized(false);
  }
  void OnStorageId(uint32_t version, const uint8_t* id, uint32_t size) override {
    assert(version == 1 && !id && size == 0);
    host_->OnInitialized(false);
  }
  void Destroy() override { --instances; delete this; }
 private:
  cdm::Host_10* host_;
};
}

extern "C" {
#if defined(MOCK_UNVERSIONED)
void InitializeCdmModule() { assert(!module_initialized); module_initialized = true; }
#else
void InitializeCdmModule_10() { assert(!module_initialized); module_initialized = true; }
#endif
void DeinitializeCdmModule() {
  assert(module_initialized && instances == 0);
  module_initialized = false;
}
const char* GetCdmVersion() { return "v16.3.0.0-LGE"; }
#if !defined(MOCK_INCOMPLETE)
void* CreateCdmInstance(int version, const char* key_system, uint32_t size,
                        GetCdmHostFunc get_host, void* context) {
  assert(module_initialized && version == 10);
  const char* expected = std::getenv("YTAF_DRM_MOCK_KEY_SYSTEM");
  if (!expected) expected = "com.widevine.alpha";
  assert(size == std::strlen(expected) && std::memcmp(key_system, expected, size) == 0);
  assert(get_host(999, context) == nullptr);
  auto* host = static_cast<cdm::Host_10*>(get_host(10, context));
  assert(host);
  return Is("create-rejected") ? nullptr : new Mock(host);
}
#endif
}
