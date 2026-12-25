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
    else {
      if (Is("eme")) host_->SetTimer(60000, this);
      host_->OnInitialized(true);
    }
  }
  void GetStatusForPolicy(uint32_t, const cdm::Policy&) override { std::abort(); }
  void SetServerCertificate(uint32_t promise, const uint8_t* cert, uint32_t size) override {
    assert(Is("eme") && promise == 3 && size == 4 && std::memcmp(cert, "cert", 4) == 0);
    host_->OnResolvePromise(promise);
  }
  void CreateSessionAndGenerateRequest(uint32_t promise, cdm::SessionType session,
      cdm::InitDataType type, const uint8_t* data, uint32_t size) override {
    assert(promise == 1 && session == cdm::kTemporary && type == cdm::kCenc);
    if (Is("eme") || Is("eme-rejected")) {
      assert(size == 9 && std::memcmp(data, "real-init", 9) == 0);
      if (Is("eme-rejected")) {
        host_->OnRejectPromise(promise, cdm::kExceptionTypeError, 0x8004dd01, nullptr, 0);
      } else {
        session_open_ = true;
        EmitSessionCallbacks();
      }
      return;
    }
    assert(data && size > 42);
    auto be32 = [&](unsigned i) {
      return (uint32_t(data[i]) << 24) | (uint32_t(data[i + 1]) << 16) |
             (uint32_t(data[i + 2]) << 8) | data[i + 3];
    };
    assert(be32(0) == size && std::memcmp(data + 4, "pssh", 4) == 0);
    assert(be32(8) == 0 && be32(28) == size - 32);
    const uint8_t pr[] = {0x9a,0x04,0xf0,0x79,0x98,0x40,0x42,0x86,
                          0xab,0x92,0xe6,0x5b,0xe0,0x88,0x5f,0x95};
    assert(std::memcmp(data + 12, pr, sizeof(pr)) == 0);
    assert((uint32_t(data[32]) | (uint32_t(data[33]) << 8) |
           (uint32_t(data[34]) << 16) | (uint32_t(data[35]) << 24)) == size - 32);
    assert(data[36] == 1 && data[37] == 0 && data[38] == 1 && data[39] == 0);
    assert((unsigned(data[40]) | (unsigned(data[41]) << 8)) == size - 42);
    assert(data[42] == '<' && data[43] == 0);
    assert(!session_open_);
    if (Is("session-reject")) {
      host_->OnRejectPromise(promise, cdm::kExceptionTypeError, 52,
                             "private-test-value", 18);
      return;
    }
    if (Is("session-timeout")) return;
    session_open_ = true;
    if (Is("session-timer")) { host_->SetTimer(1, this); return; }
    EmitSessionCallbacks();
  }
  void LoadSession(uint32_t, cdm::SessionType, const char*, uint32_t) override { std::abort(); }
  void UpdateSession(uint32_t promise, const char* id, uint32_t id_size,
                     const uint8_t* data, uint32_t size) override {
    assert(Is("eme") && promise == 2 && id_size == sizeof(kSession));
    assert(std::memcmp(id, kSession, id_size) == 0 && size == 14);
    assert(std::memcmp(data, "mock-response!", 14) == 0);
    const uint8_t kid[16] = {1, 2, 3};
    cdm::KeyInformation info{kid, sizeof(kid), cdm::kUsable, 0};
    host_->OnSessionKeysChange(id, id_size, true, &info, 1);
    host_->OnResolvePromise(promise);
  }
  void CloseSession(uint32_t promise, const char* id, uint32_t size) override {
    assert(promise == (Is("eme") ? 4u : 2u) && session_open_ && size == sizeof(kSession));
    assert(std::memcmp(id, kSession, size) == 0);
    if (Is("session-close-reject")) {
      host_->OnRejectPromise(promise, cdm::kExceptionTypeError, 53, nullptr, 0);
      return;
    }
    if (Is("session-close-timeout")) return;
    session_open_ = false;
    if (Is("session-reversed")) {
      host_->OnSessionClosed(id, size);
      host_->OnResolvePromise(promise);
    } else {
      host_->OnResolvePromise(promise);
      host_->OnSessionClosed(id, size);
    }
  }
  void RemoveSession(uint32_t, const char*, uint32_t) override { std::abort(); }
  void TimerExpired(void* context) override {
    assert(context == this);
    if (Is("session-timer") && session_open_) EmitSessionCallbacks();
    else host_->OnInitialized(true);
  }
  cdm::Status Decrypt(const cdm::InputBuffer_2& sample, cdm::DecryptedBlock* block,
                      cdm::StreamType type) override {
    const bool audio = sample.iv && sample.iv[0] == 7;
    assert(Is("eme") && session_open_);
    assert(type == (audio ? cdm::kStreamTypeAudio : cdm::kStreamTypeVideo));
    assert(sample.timestamp == 19000 && (sample.data_size == 16 || sample.data_size == 4));
    if (std::getenv("YTAF_MOCK_NO_KEY")) return cdm::kNoKey;
    if (audio && std::getenv("YTAF_MOCK_AUDIO_REJECT")) return cdm::kDecryptError;
    block->DecryptedBuffer()->SetSize(audio ? 12 : 8);
    return cdm::kSuccess;
  }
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
  // Deliberately include a zero byte: a session ID is not a C string.
  static constexpr char kSession[] = {'s', '\0', 'i', 'd'};
  void EmitSessionCallbacks() {
    auto message = [&] {
      const auto type = Is("session-individualization")
                            ? cdm::kIndividualizationRequest : cdm::kLicenseRequest;
      host_->OnSessionMessage(Is("session-mismatch") ? "oops" : kSession,
                              sizeof(kSession), type, "private-test-value", 18);
    };
    if (Is("session-reversed")) message();
    host_->OnResolveNewSessionPromise(Is("session-wrong-promise") ? 99 : 1,
                                      kSession, sizeof(kSession));
    if (!Is("session-reversed")) message();
    if (Is("session-duplicate-message")) message();
    host_->OnExpirationChange(kSession, sizeof(kSession), 0);
    host_->OnSessionKeysChange(kSession, sizeof(kSession), false, nullptr, 0);
  }
  bool session_open_ = false;
  cdm::Host_10* host_;
};
constexpr char Mock::kSession[];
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
