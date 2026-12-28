#include "starboard/webos/arm/webos_system_properties.h"

#include <json-c/json.h>

#include <atomic>
#include <cctype>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <string>

namespace starboard {
namespace shared {
namespace webos {
namespace {

constexpr size_t kMaxNyxJsonBytes = 65536;
std::atomic<uint32_t> g_voice_ime_fallback_seq{0};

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

constexpr char kDefaultModelYear[] = "2022";
// Extend these bounds when the corresponding NYX identifiers are verified.
// Marketing versions such as 25 must not become a model year of 2040.
constexpr int kLastHardwareYear = 26;
constexpr int kLastWebOsMajor = 11;

bool IsAsciiDigit(unsigned char ch) {
  return ch >= '0' && ch <= '9';
}

bool IsValidHardwareIdYearSuffix(unsigned char ch) {
  return (ch >= 'A' && ch <= 'Z') || (ch >= 'a' && ch <= 'z') ||
         IsAsciiDigit(ch) || ch == '_';
}

std::string ParseModelYearFromHardwareId(const std::string& hardware_id) {
  size_t pos = hardware_id.find("_W");
  while (pos != std::string::npos) {
    if (pos + 3 < hardware_id.size()) {
      const unsigned char d0 = static_cast<unsigned char>(hardware_id[pos + 2]);
      const unsigned char d1 = static_cast<unsigned char>(hardware_id[pos + 3]);
      if (IsAsciiDigit(d0) && IsAsciiDigit(d1)) {
        const bool valid_suffix =
            (pos + 4 == hardware_id.size()) ||
            IsValidHardwareIdYearSuffix(
                static_cast<unsigned char>(hardware_id[pos + 4]));
        const int yy = static_cast<int>(d0 - '0') * 10 +
                       static_cast<int>(d1 - '0');
        if (valid_suffix && yy >= 14 && yy <= kLastHardwareYear) {
          return std::to_string(2000 + yy);
        }
      }
    }
    pos = hardware_id.find("_W", pos + 2);
  }
  return std::string();
}

bool ParseNonNegativeInt(const std::string& input,
                         size_t* pos,
                         int* out_value) {
  if (!pos || !out_value || *pos >= input.size()) {
    return false;
  }
  const size_t start = *pos;
  int value = 0;
  while (*pos < input.size()) {
    const unsigned char ch = static_cast<unsigned char>(input[*pos]);
    if (!IsAsciiDigit(ch)) {
      break;
    }
    if (value > 1000000) {
      return false;
    }
    value = value * 10 + static_cast<int>(ch - '0');
    ++(*pos);
  }
  if (*pos == start) {
    return false;
  }
  *out_value = value;
  return true;
}

std::string ParseModelYearFromWebOsRelease(const std::string& webos_release) {
  size_t pos = 0;
  int major = 0;
  if (!ParseNonNegativeInt(webos_release, &pos, &major)) {
    return std::string();
  }

  int minor = 0;
  if (pos < webos_release.size()) {
    if (webos_release[pos] == '.') {
      ++pos;
      if (!ParseNonNegativeInt(webos_release, &pos, &minor)) {
        return std::string();
      }
      if (pos < webos_release.size() && webos_release[pos] != '.' &&
          webos_release[pos] != '-') {
        return std::string();
      }
    } else if (webos_release[pos] != '-') {
      return std::string();
    }
  }

  if (major == 3) {
    return minor <= 4 ? "2016" : "2017";
  }
  if (major == 4) {
    return minor <= 4 ? "2018" : "2019";
  }
  if (major == 5) {
    return "2020";
  }
  if (major == 6) {
    return "2021";
  }
  if (major >= 7 && major <= kLastWebOsMajor) {
    return std::to_string(2015 + major);
  }
  return std::string();
}

std::string ResolveModelYear(const std::string& hardware_id,
                             const std::string& webos_release) {
  std::string year = ParseModelYearFromHardwareId(hardware_id);
  if (!year.empty()) {
    return year;
  }
  year = ParseModelYearFromWebOsRelease(webos_release);
  if (!year.empty()) {
    return year;
  }
  return kDefaultModelYear;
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

  std::string hardware_id;
  ExtractObjectStringField(device_obj, "hardware_id", &hardware_id);

  // Prefer board_type (e.g. "LM21A_ATSC"); fall back to hardware_id, which is
  // the shared EPK/OTA firmware family code (e.g. "HE_DTV_W21A_AFADATAA") and
  // not a per-unit identifier. Unique fields (nduid, serial_number, MACs) are
  // never read. Leave empty if neither is available.
  std::string chipset;
  if (ExtractObjectStringField(device_obj, "board_type", &chipset)) {
    id.chipset_model_number = chipset;
  } else if (!hardware_id.empty()) {
    id.chipset_model_number = hardware_id;
  }

  std::string firmware;
  if (ExtractObjectStringField(os_obj, "webos_manufacturing_version",
                               &firmware) ||
      !webos_release.empty()) {
    id.firmware_version = firmware.empty() ? webos_release : firmware;
  }

  // Cobalt formats the TVHTML5 device segment as <chipset>_<model_year>. When
  // kSbSystemPropertyModelYear returns false, Cobalt emits <chipset>_0, which
  // causes YouTube TV to disable side-panel video squeezeback and Home screen
  // inline auto-previews. Resolve model_year from LG's hardware_id (_W<YY>),
  // falling back to webos_release and finally "2022" (matching Cobalt 23.lts.6
  // x64x11 default for SB_API_VERSION 13).
  id.model_year = ResolveModelYear(hardware_id, webos_release);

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

void NotifyWebOsVoiceImeFallbackOpened() {
  uint32_t current = g_voice_ime_fallback_seq.load(std::memory_order_relaxed);
  for (;;) {
    const uint32_t next = (current + 1u == 0u) ? 1u : (current + 1u);
    if (g_voice_ime_fallback_seq.compare_exchange_weak(
            current, next, std::memory_order_relaxed,
            std::memory_order_relaxed)) {
      return;
    }
  }
}

uint32_t GetWebOsVoiceImeFallbackSeq() {
  return g_voice_ime_fallback_seq.load(std::memory_order_relaxed);
}

void ResetWebOsVoiceImeFallbackSeqForTest() {
  g_voice_ime_fallback_seq.store(0, std::memory_order_relaxed);
}

std::string SerializeWebOsLocalDeviceInformation(
    const WebOsSystemIdentity& identity) {
  const std::string prefix = "webOS.TV ";
  const std::string webos = identity.platform_name.compare(
      0, prefix.size(), prefix) == 0
      ? identity.platform_name.substr(prefix.size()) : std::string();
  const std::string model = identity.model_name == "webOS_TV"
      ? std::string() : identity.model_name;
  const std::string firmware = identity.firmware_version == webos
      ? std::string() : identity.firmware_version;

  json_object* result = json_object_new_object();
  if (!result) {
    return std::string();
  }
  json_object_object_add(result, "brand",
                         json_object_new_string(identity.brand_name.c_str()));
  json_object_object_add(result, "model", json_object_new_string(model.c_str()));
  json_object_object_add(result, "webos", json_object_new_string(webos.c_str()));
  json_object_object_add(result, "firmware",
                         json_object_new_string(firmware.c_str()));
  json_object_object_add(result, "chipset",
                         json_object_new_string(identity.chipset_model_number.c_str()));
  const uint32_t voice_ime_seq = GetWebOsVoiceImeFallbackSeq();
  if (voice_ime_seq > 0) {
    json_object_object_add(
        result, "voiceImeSeq",
        json_object_new_int64(static_cast<int64_t>(voice_ime_seq)));
  }
  const char* json = json_object_to_json_string_ext(result, JSON_C_TO_STRING_PLAIN);
  const std::string output = json ? json : "";
  json_object_put(result);
  return output;
}

const WebOsSystemIdentity& GetWebOsSystemIdentity() {
  static const WebOsSystemIdentity identity = LoadWebOsSystemIdentityFromPaths(
      "/var/run/nyx/device_info.json", "/var/run/nyx/os_info.json");
  return identity;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard
