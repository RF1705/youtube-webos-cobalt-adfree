#ifndef STARBOARD_WEBOS_ARM_WEBOS_SYSTEM_PROPERTIES_H_
#define STARBOARD_WEBOS_ARM_WEBOS_SYSTEM_PROPERTIES_H_

#include <cstdint>
#include <string>

namespace starboard {
namespace shared {
namespace webos {

struct WebOsSystemIdentity {
  std::string brand_name;
  std::string system_integrator_name;
  std::string platform_name;
  std::string model_name;
  std::string chipset_model_number;
  std::string firmware_version;
  std::string friendly_name;
  std::string model_year;
};

bool ExtractJsonStringValue(const std::string& json,
                            const char* key,
                            std::string* out);

WebOsSystemIdentity ParseWebOsSystemIdentity(
    const std::string& device_info_json,
    const std::string& os_info_json);

WebOsSystemIdentity LoadWebOsSystemIdentityFromPaths(
    const char* device_info_path,
    const char* os_info_path);

const WebOsSystemIdentity& GetWebOsSystemIdentity();

// Monotonic sequence incremented only when the native LG IME fallback opens
// after direct microphone capture fails.
void NotifyWebOsVoiceImeFallbackOpened();
uint32_t GetWebOsVoiceImeFallbackSeq();
void ResetWebOsVoiceImeFallbackSeqForTest();

// Only non-unique local display fields; never used for client identification.
std::string SerializeWebOsLocalDeviceInformation(const WebOsSystemIdentity& identity);

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_WEBOS_ARM_WEBOS_SYSTEM_PROPERTIES_H_
