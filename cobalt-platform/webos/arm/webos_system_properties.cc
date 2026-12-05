#include "starboard/webos/arm/webos_system_properties.h"

#include <json-c/json.h>

#include <cctype>
#include <cstddef>
#include <cstdio>
#include <string>

namespace starboard {
namespace shared {
namespace webos {
namespace {

constexpr size_t kMaxNyxJsonBytes = 65536;

std::string SanitizePropertyValue(const std::string& input) {
  std::string cleaned;
  cleaned.reserve(input.size());
  for (size_t i = 0; i < input.size(); ++i) {
    const unsigned char ch = static_cast<unsigned char>(input[i]);
    if (ch == '\t') {
      cleaned.push_back(' ');
    } else if (ch >= 0x20 && ch != 0x7F) {
      // Preserve printable ASCII and valid UTF-8 multibyte bytes decoded by
      // json-c while stripping ASCII control characters (including NUL/CR/LF).
      cleaned.push_back(static_cast<char>(ch));
    }
  }

  size_t begin = 0;
  while (begin < cleaned.size() &&
         std::isspace(static_cast<unsigned char>(cleaned[begin]))) {
    ++begin;
  }
  size_t end = cleaned.size();
  while (end > begin &&
         std::isspace(static_cast<unsigned char>(cleaned[end - 1]))) {
    --end;
  }
  return cleaned.substr(begin, end - begin);
}

json_object* ParseJsonObject(const std::string& json) {
  if (json.empty() || json.size() > kMaxNyxJsonBytes ||
      json.find('\0') != std::string::npos) {
    return nullptr;
  }
  json_tokener* tok = json_tokener_new();
  if (!tok) {
    return nullptr;
  }
  json_object* root =
      json_tokener_parse_ex(tok, json.c_str(), static_cast<int>(json.size()));
  const json_tokener_error err = json_tokener_get_error(tok);
  json_tokener_free(tok);
  if (err != json_tokener_success || !root) {
    if (root) {
      json_object_put(root);
    }
    return nullptr;
  }
  if (!json_object_is_type(root, json_type_object)) {
    json_object_put(root);
    return nullptr;
  }
  return root;
}

bool ExtractObjectStringField(json_object* obj,
                              const char* key,
                              std::string* out) {
  if (!obj || !key || key[0] == '\0' || !out) {
    return false;
  }
  json_object* field = nullptr;
  if (!json_object_object_get_ex(obj, key, &field) || !field ||
      !json_object_is_type(field, json_type_string)) {
    return false;
  }
  const char* raw = json_object_get_string(field);
  const int raw_len = json_object_get_string_len(field);
  if (!raw || raw_len <= 0) {
    return false;
  }
  const std::string sanitized =
      SanitizePropertyValue(std::string(raw, static_cast<size_t>(raw_len)));
  if (sanitized.empty()) {
    return false;
  }
  *out = sanitized;
  return true;
}

std::string ReadSmallFile(const char* path) {
  if (!path || path[0] == '\0') {
    return std::string();
  }
  FILE* file = std::fopen(path, "r");
  if (!file) {
    return std::string();
  }
  char buffer[16384];
  const size_t bytes_read = std::fread(buffer, 1, sizeof(buffer) - 1, file);
  std::fclose(file);
  buffer[bytes_read] = '\0';
  return std::string(buffer, bytes_read);
}

}  // namespace

bool ExtractJsonStringValue(const std::string& json,
                            const char* key,
                            std::string* out) {
  json_object* root = ParseJsonObject(json);
  if (!root) {
    return false;
  }
  const bool found = ExtractObjectStringField(root, key, out);
  json_object_put(root);
  return found;
}

WebOsSystemIdentity ParseWebOsSystemIdentity(
    const std::string& device_info_json,
    const std::string& os_info_json) {
  WebOsSystemIdentity id;
  id.brand_name = "LG";
  id.system_integrator_name = "LG";
  id.friendly_name = "LG webOS TV";

  json_object* device_obj = ParseJsonObject(device_info_json);
  json_object* os_obj = ParseJsonObject(os_info_json);

  std::string webos_release;
  ExtractObjectStringField(os_obj, "webos_release", &webos_release);
  id.platform_name =
      webos_release.empty() ? "webOS.TV" : ("webOS.TV " + webos_release);

  // NYX stores the commercial model in product_id (e.g. "55NANO80SPA").
  // Do not fall back to device_name, which holds WEBOS_TARGET_MACHINE
  // (e.g. "lm21a") rather than the commercial model number.
  std::string model;
  if (!ExtractObjectStringField(device_obj, "product_id", &model) &&
      !ExtractObjectStringField(device_obj, "model_name", &model)) {
    model = "webOS_TV";
  }
  id.model_name = model;

  // Prefer board_type (e.g. "LM21A_ATSC"); fall back to hardware_id, which is
  // the shared EPK/OTA firmware family code (e.g. "HE_DTV_W21A_AFADATAA") and
  // not a per-unit identifier. Unique fields (nduid, serial_number, MACs) are
  // never read. Leave empty if neither is available.
  std::string chipset;
  if (ExtractObjectStringField(device_obj, "board_type", &chipset) ||
      ExtractObjectStringField(device_obj, "hardware_id", &chipset)) {
    id.chipset_model_number = chipset;
  }

  std::string firmware;
  if (ExtractObjectStringField(os_obj, "webos_manufacturing_version",
                               &firmware) ||
      !webos_release.empty()) {
    id.firmware_version = firmware.empty() ? webos_release : firmware;
  }

  // NYX device_info.json and os_info.json do not expose an authoritative
  // commercial launch year (webos_release changes across webOS Re:New upgrades
  // and spans multiple years on webOS 4.x, while hardware_id reflects SoC
  // platform generation rather than commercial release year). Leave model_year
  // empty so SbSystemGetProperty(kSbSystemPropertyModelYear, ...) returns false
  // and Cobalt omits/zeros the optional field instead of inventing a year.

  if (device_obj) {
    json_object_put(device_obj);
  }
  if (os_obj) {
    json_object_put(os_obj);
  }
  return id;
}

WebOsSystemIdentity LoadWebOsSystemIdentityFromPaths(
    const char* device_info_path,
    const char* os_info_path) {
  return ParseWebOsSystemIdentity(ReadSmallFile(device_info_path),
                                  ReadSmallFile(os_info_path));
}

const WebOsSystemIdentity& GetWebOsSystemIdentity() {
  static const WebOsSystemIdentity identity = LoadWebOsSystemIdentityFromPaths(
      "/var/run/nyx/device_info.json", "/var/run/nyx/os_info.json");
  return identity;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard
