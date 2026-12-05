#include <cstddef>
#include <string>

#include "starboard/common/log.h"
#include "starboard/common/string.h"
#include "starboard/configuration.h"
#include "starboard/system.h"
#include "starboard/webos/arm/webos_system_properties.h"

namespace starboard {
namespace shared {
namespace webos {
namespace {

bool CopyPropertyString(char* out_value,
                        int value_length,
                        const std::string& value) {
  if (!out_value || value_length <= 0) {
    return false;
  }
  if (value.empty() ||
      value.size() + 1 > static_cast<size_t>(value_length)) {
    return false;
  }
  starboard::strlcpy(out_value, value.c_str(), value_length);
  return true;
}

}  // namespace

bool CopyWebOsSystemProperty(const WebOsSystemIdentity& identity,
                             SbSystemPropertyId property_id,
                             char* out_value,
                             int value_length) {
  if (!out_value || value_length <= 0) {
    return false;
  }

  switch (property_id) {
    case kSbSystemPropertyBrandName:
      return CopyPropertyString(out_value, value_length, identity.brand_name);
    case kSbSystemPropertyChipsetModelNumber:
      return CopyPropertyString(out_value, value_length,
                                identity.chipset_model_number);
    case kSbSystemPropertyFirmwareVersion:
      return CopyPropertyString(out_value, value_length,
                                identity.firmware_version);
    case kSbSystemPropertyFriendlyName:
      return CopyPropertyString(out_value, value_length,
                                identity.friendly_name);
    case kSbSystemPropertyModelName:
      return CopyPropertyString(out_value, value_length, identity.model_name);
    case kSbSystemPropertyModelYear:
      return CopyPropertyString(out_value, value_length, identity.model_year);
    case kSbSystemPropertyPlatformName:
      return CopyPropertyString(out_value, value_length,
                                identity.platform_name);
    case kSbSystemPropertySystemIntegratorName:
      return CopyPropertyString(out_value, value_length,
                                identity.system_integrator_name);
    case kSbSystemPropertyCertificationScope:
    case kSbSystemPropertySpeechApiKey:
    case kSbSystemPropertyUserAgentAuxField:
      return false;
#if SB_API_VERSION >= 14
    case kSbSystemPropertyAdvertisingId:
    case kSbSystemPropertyLimitAdTracking:
      return false;
#endif
    default:
      SB_DLOG(WARNING) << __FUNCTION__
                       << ": Unrecognized property: " << property_id;
      return false;
  }
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard

bool SbSystemGetProperty(SbSystemPropertyId property_id,
                         char* out_value,
                         int value_length) {
  return starboard::shared::webos::CopyWebOsSystemProperty(
      starboard::shared::webos::GetWebOsSystemIdentity(), property_id,
      out_value, value_length);
}
