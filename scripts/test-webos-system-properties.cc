#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <unistd.h>

#include "starboard/system.h"
#include "starboard/webos/arm/webos_system_properties.h"

namespace starboard {
namespace shared {
namespace webos {
bool CopyWebOsSystemProperty(const WebOsSystemIdentity& identity,
                             SbSystemPropertyId property_id,
                             char* out_value,
                             int value_length);
}  // namespace webos
}  // namespace shared
}  // namespace starboard

namespace {

using starboard::shared::webos::CopyWebOsSystemProperty;
using starboard::shared::webos::ExtractJsonStringValue;
using starboard::shared::webos::LoadWebOsSystemIdentityFromPaths;
using starboard::shared::webos::ParseWebOsSystemIdentity;
using starboard::shared::webos::WebOsSystemIdentity;

void AssertPropertyFailsUntouched(const WebOsSystemIdentity& id,
                                  SbSystemPropertyId prop) {
  char buf[128];
  std::memset(buf, 0xCD, sizeof(buf));
  assert(!CopyWebOsSystemProperty(id, prop, buf, static_cast<int>(sizeof(buf))));
  for (char ch : buf) {
    assert(ch == '\xCD');
  }
}

void AssertPropertyEquals(const WebOsSystemIdentity& id,
                          SbSystemPropertyId prop,
                          const std::string& expected) {
  char buf[256];
  std::memset(buf, 0xCD, sizeof(buf));
  assert(CopyWebOsSystemProperty(id, prop, buf, static_cast<int>(sizeof(buf))));
  assert(expected == buf);

  // Buffer one byte too small for NUL terminator must fail without touching buf.
  std::memset(buf, 0xCD, sizeof(buf));
  assert(!CopyWebOsSystemProperty(id, prop, buf,
                                  static_cast<int>(expected.size())));
  for (char ch : buf) {
    assert(ch == '\xCD');
  }

  // Exact-fit buffer (size + 1) must succeed.
  assert(CopyWebOsSystemProperty(id, prop, buf,
                                 static_cast<int>(expected.size() + 1)));
  assert(expected == buf);
}

void TestRealLg55Nano80SpaWebOs65Fixture() {
  // Real sanitized NYX sample from LG 55NANO80SPA (LM21A, webOS 6.5.0).
  const std::string device_json = R"({
    "board_type": "LM21A_ATSC",
    "device_name": "lm21a",
    "hardware_id": "HE_DTV_W21A_AFADATAA",
    "hardware_revision": "BOARD_DV_1ST",
    "keyboard_type": "virtual",
    "modem_present": "N",
    "nduid": "REDACTED_NDUID",
    "product_id": "55NANO80SPA",
    "ram_size": "1.5 GB",
    "serial_number": "REDACTED_SERIAL",
    "storage_size": "8 GB",
    "wifi_addr": "REDACTED_WIFI",
    "wired_addr": "REDACTED_WIRED"
  })";
  const std::string os_json = R"({
    "core_os_kernel_version": "4.4.84-899.19.koli.1",
    "core_os_name": "Rockhopper",
    "core_os_release": "6.5.0-2402",
    "core_os_release_codename": "kisscurl-koli",
    "encryption_key_type": "prodkey",
    "webos_build_datetime": "20250418074510",
    "webos_build_id": "2402",
    "webos_imagename": "starfish-global-secured",
    "webos_manufacturing_version": "03.51.17",
    "webos_name": "webOS TV Lite",
    "webos_prerelease": "",
    "webos_release": "6.5.0",
    "webos_release_codename": "kisscurl-koli",
    "webos_release_platformcode": "6"
  })";

  const WebOsSystemIdentity id = ParseWebOsSystemIdentity(device_json, os_json);
  AssertPropertyEquals(id, kSbSystemPropertyBrandName, "LG");
  AssertPropertyEquals(id, kSbSystemPropertySystemIntegratorName, "LG");
  AssertPropertyEquals(id, kSbSystemPropertyFriendlyName, "LG webOS TV");
  AssertPropertyEquals(id, kSbSystemPropertyPlatformName, "webOS.TV 6.5.0");
  // Must select commercial product_id ("55NANO80SPA"), never device_name ("lm21a").
  AssertPropertyEquals(id, kSbSystemPropertyModelName, "55NANO80SPA");
  AssertPropertyEquals(id, kSbSystemPropertyChipsetModelNumber, "LM21A_ATSC");
  AssertPropertyEquals(id, kSbSystemPropertyFirmwareVersion, "03.51.17");

  // Model year is resolved from hardware_id ("HE_DTV_W21A_AFADATAA" -> "2021").
  AssertPropertyEquals(id, kSbSystemPropertyModelYear, "2021");
  AssertPropertyFailsUntouched(id, kSbSystemPropertyCertificationScope);
  AssertPropertyFailsUntouched(id, kSbSystemPropertySpeechApiKey);
  AssertPropertyFailsUntouched(id, kSbSystemPropertyUserAgentAuxField);

  // Ensure unique/PII fields never leak into any property.
  for (const std::string& field :
       {id.brand_name, id.system_integrator_name, id.platform_name,
        id.model_name, id.chipset_model_number, id.firmware_version,
        id.friendly_name, id.model_year}) {
    assert(field.find("REDACTED") == std::string::npos);
    assert(field.find("lm21a") == std::string::npos);
  }
}

void TestWebOsGenerationsAndModelYears() {
  // 1. webOS 4.x (2019 OLED55B9PLA on webOS 4.10.2 / 5.5 UI, goldilocks2):
  {
    const std::string device_json = R"({
      "board_type": "M16PP_DVB",
      "device_name": "m16pp",
      "hardware_id": "HE_DTV_W19P_AFADABAA",
      "product_id": "OLED55B9PLA"
    })";
    const std::string os_json = R"({
      "core_os_release_codename": "goldilocks2-bighorn",
      "webos_manufacturing_version": "05.50.00",
      "webos_release": "4.10.2"
    })";
    const WebOsSystemIdentity id =
        ParseWebOsSystemIdentity(device_json, os_json);
    AssertPropertyEquals(id, kSbSystemPropertyPlatformName, "webOS.TV 4.10.2");
    AssertPropertyEquals(id, kSbSystemPropertyModelName, "OLED55B9PLA");
    AssertPropertyEquals(id, kSbSystemPropertyChipsetModelNumber, "M16PP_DVB");
    AssertPropertyEquals(id, kSbSystemPropertyFirmwareVersion, "05.50.00");
    AssertPropertyEquals(id, kSbSystemPropertyModelYear, "2019");
  }

  // 2. webOS 5.x (OLED55BX9LB, jhericurl):
  {
    const std::string device_json = R"({
      "board_type": "O20N_DVB",
      "device_name": "o20n",
      "hardware_id": "HE_DTV_W20O_AFABABAA",
      "product_id": "OLED55BX9LB"
    })";
    const std::string os_json = R"({
      "webos_manufacturing_version": "04.64.00",
      "webos_release": "5.6.2"
    })";
    const WebOsSystemIdentity id =
        ParseWebOsSystemIdentity(device_json, os_json);
    AssertPropertyEquals(id, kSbSystemPropertyPlatformName, "webOS.TV 5.6.2");
    AssertPropertyEquals(id, kSbSystemPropertyModelName, "OLED55BX9LB");
    AssertPropertyEquals(id, kSbSystemPropertyChipsetModelNumber, "O20N_DVB");
    AssertPropertyEquals(id, kSbSystemPropertyFirmwareVersion, "04.64.00");
    AssertPropertyEquals(id, kSbSystemPropertyModelYear, "2020");
  }

  // 3. webOS 22->23 Re:New upgrade (OLED55C24LA running webOS 8.3.0) and
  // webOS 25 QNED86A6A without board_type / manufacturing_version:
  {
    const std::string c2_device = R"({
      "board_type": "O22_DVB",
      "device_name": "o22",
      "hardware_id": "HE_DTV_W22O_AFABATAA",
      "product_id": "OLED55C24LA"
    })";
    const std::string c2_os = R"({
      "webos_manufacturing_version": "13.30.85",
      "webos_release": "8.3.0"
    })";
    const WebOsSystemIdentity c2 = ParseWebOsSystemIdentity(c2_device, c2_os);
    AssertPropertyEquals(c2, kSbSystemPropertyPlatformName, "webOS.TV 8.3.0");
    AssertPropertyEquals(c2, kSbSystemPropertyModelName, "OLED55C24LA");
    AssertPropertyEquals(c2, kSbSystemPropertyChipsetModelNumber, "O22_DVB");
    AssertPropertyEquals(c2, kSbSystemPropertyFirmwareVersion, "13.30.85");
    // hardware_id ("_W22O") takes precedence over Re:New webos_release ("8.3.0").
    AssertPropertyEquals(c2, kSbSystemPropertyModelYear, "2022");

    // Projector / newer TV fixture where board_type and manufacturing_version
    // are omitted: falls back to shared hardware_id and webos_release.
    const std::string qned_device = R"({
      "device_name": "k25lp",
      "hardware_id": "HE_DTV_W25M_AFABATAA",
      "product_id": "QNED86A6A"
    })";
    const std::string qned_os = R"({
      "webos_release": "10.3.1"
    })";
    const WebOsSystemIdentity qned =
        ParseWebOsSystemIdentity(qned_device, qned_os);
    AssertPropertyEquals(qned, kSbSystemPropertyPlatformName,
                         "webOS.TV 10.3.1");
    AssertPropertyEquals(qned, kSbSystemPropertyModelName, "QNED86A6A");
    AssertPropertyEquals(qned, kSbSystemPropertyChipsetModelNumber,
                         "HE_DTV_W25M_AFABATAA");
    AssertPropertyEquals(qned, kSbSystemPropertyFirmwareVersion, "10.3.1");
    AssertPropertyEquals(qned, kSbSystemPropertyModelYear, "2025");
  }
}

void TestModelYearResolutionAndFallbacks() {
  // Primary: hardware_id _W<YY> parsing across generations and Re:New upgrades.
  {
    const WebOsSystemIdentity w21 = ParseWebOsSystemIdentity(
        R"({"hardware_id": "HE_DTV_W21A_AFADATAA"})",
        R"({"webos_release": "6.5.0"})");
    AssertPropertyEquals(w21, kSbSystemPropertyModelYear, "2021");

    const WebOsSystemIdentity w18 = ParseWebOsSystemIdentity(
        R"({"hardware_id": "HE_DTV_W18L_AFADABAA"})",
        R"({"webos_release": "4.1.0"})");
    AssertPropertyEquals(w18, kSbSystemPropertyModelYear, "2018");

    // 2024 TV upgraded to webOS 25 (10.3.1) via Re:New keeps 2024 from hardware_id.
    const WebOsSystemIdentity w24_renew = ParseWebOsSystemIdentity(
        R"({"hardware_id": "HE_DTV_W24H_AFABATAA"})",
        R"({"webos_release": "10.3.1"})");
    AssertPropertyEquals(w24_renew, kSbSystemPropertyModelYear, "2024");

    // End-of-string and underscore-delimited _W<YY> tokens and bounds (14..26).
    AssertPropertyEquals(
        ParseWebOsSystemIdentity(R"({"hardware_id": "HE_DTV_W24"})", "{}"),
        kSbSystemPropertyModelYear, "2024");
    AssertPropertyEquals(
        ParseWebOsSystemIdentity(R"({"hardware_id": "HE_DTV_W24_AFABATAA"})",
                                 "{}"),
        kSbSystemPropertyModelYear, "2024");
    AssertPropertyEquals(
        ParseWebOsSystemIdentity(R"({"hardware_id": "HE_DTV_W14A_TEST"})",
                                 "{}"),
        kSbSystemPropertyModelYear, "2014");
    AssertPropertyEquals(
        ParseWebOsSystemIdentity(R"({"hardware_id": "HE_DTV_W26Z_TEST"})",
                                 "{}"),
        kSbSystemPropertyModelYear, "2026");
    AssertPropertyEquals(
        ParseWebOsSystemIdentity(R"({"hardware_id": "FOO_WXX_W23P_BAR"})",
                                 "{}"),
        kSbSystemPropertyModelYear, "2023");

    // Out-of-range or invalid-suffix _W tokens must not match and must fall
    // back to webos_release.
    AssertPropertyEquals(
        ParseWebOsSystemIdentity(R"({"hardware_id": "HE_DTV_W13A_TEST"})",
                                 R"({"webos_release": "6.5.0"})"),
        kSbSystemPropertyModelYear, "2021");
    AssertPropertyEquals(
        ParseWebOsSystemIdentity(R"({"hardware_id": "HE_DTV_W27A_TEST"})",
                                 R"({"webos_release": "6.5.0"})"),
        kSbSystemPropertyModelYear, "2021");
    AssertPropertyEquals(
        ParseWebOsSystemIdentity(R"({"hardware_id": "HE_DTV_W21-BAD"})",
                                 R"({"webos_release": "8.3.0"})"),
        kSbSystemPropertyModelYear, "2023");
  }

  // Secondary: webos_release fallback when hardware_id is missing/unrecognized.
  struct ReleaseCase {
    const char* release;
    const char* expected_year;
  };
  const ReleaseCase kReleaseCases[] = {
      {"3.0", "2016"},    {"3.4", "2016"},    {"3.5", "2017"},
      {"4.1", "2018"},    {"4.4", "2018"},    {"4.5", "2019"},
      {"4.10.2", "2019"}, {"5.5.0", "2020"},  {"6.5.0", "2021"},
      {"7.3.1", "2022"},  {"8.3.0", "2023"},  {"9.2.0", "2024"},
      {"10.3.1", "2025"}, {"11.0.0", "2026"},
  };
  for (const ReleaseCase& tc : kReleaseCases) {
    const std::string os_json =
        std::string(R"({"webos_release": ")") + tc.release + R"("})";
    const WebOsSystemIdentity missing_hw =
        ParseWebOsSystemIdentity("{}", os_json);
    AssertPropertyEquals(missing_hw, kSbSystemPropertyModelYear,
                         tc.expected_year);

    const WebOsSystemIdentity unrecognized_hw = ParseWebOsSystemIdentity(
        R"({"hardware_id": "UNRECOGNIZED_HW_TOKEN"})", os_json);
    AssertPropertyEquals(unrecognized_hw, kSbSystemPropertyModelYear,
                         tc.expected_year);
  }

  // Final fallback ("2022") when webos_release is out-of-range or malformed.
  for (const char* bad_release : {"2.0.0", "12.0.0", "22.0.0", "25.0.0",
                                  "26.0.0", "6.5abc", "invalid"}) {
    const std::string os_json =
        std::string(R"({"webos_release": ")") + bad_release + R"("})";
    AssertPropertyEquals(ParseWebOsSystemIdentity("{}", os_json),
                         kSbSystemPropertyModelYear, "2022");
  }
}

void TestDeviceNameNeverExposedAsModelFallback() {
  // Even if product_id and model_name are absent, device_name must NOT be used.
  const std::string machine_only = R"({
    "device_name": "lm21a",
    "board_type": "LM21A_ATSC"
  })";
  const WebOsSystemIdentity id1 = ParseWebOsSystemIdentity(machine_only, "{}");
  assert(id1.model_name == "webOS_TV");

  const std::string custom_name = R"({
    "device_name": "Alice's Bedroom TV"
  })";
  const WebOsSystemIdentity id2 = ParseWebOsSystemIdentity(custom_name, "{}");
  assert(id2.model_name == "webOS_TV");
}

void TestUnicodeEscapesViaJsonC() {
  // ASCII \uXXXX escapes must decode cleanly without leaving hex digits behind.
  const std::string escaped_device = R"({
    "product_id": "\u0035\u0035NANO80\u0053PA",
    "board_type": "LM21A\u005FATSC"
  })";
  const std::string escaped_os = R"({
    "webos_release": "6\u002E5.0",
    "webos_manufacturing_version": "\u0030\u0033.51.17"
  })";
  const WebOsSystemIdentity id =
      ParseWebOsSystemIdentity(escaped_device, escaped_os);
  assert(id.model_name == "55NANO80SPA");
  assert(id.chipset_model_number == "LM21A_ATSC");
  assert(id.platform_name == "webOS.TV 6.5.0");
  assert(id.firmware_version == "03.51.17");

  // Non-ASCII BMP (\u00AE -> UTF-8 C2 AE) and surrogate pairs (\uD83D\uDCFA).
  std::string value;
  assert(ExtractJsonStringValue(R"({"label": "LG\u0020OLED\u00AE"})", "label",
                                &value));
  assert(value == "LG OLED\xC2\xAE");

  assert(ExtractJsonStringValue(R"({"label": "TV \uD83D\uDCFA"})", "label",
                                &value));
  assert(value == "TV \xF0\x9F\x93\xBA");

  // Escaped control-only strings must be rejected; embedded NUL/LF stripped.
  assert(!ExtractJsonStringValue(R"({"label": "\u0000\u0007\u000A"})", "label",
                                 &value));
  assert(ExtractJsonStringValue(R"({"label": "  OLED\u0000C1\r\n "})", "label",
                                &value));
  assert(value == "OLEDC1");
}

void TestEmptyMissingMalformedAndStarboardEntrypoints() {
  assert(SbSystemGetDeviceType() == kSbSystemDeviceTypeDesktopPC);

  const WebOsSystemIdentity empty_id = ParseWebOsSystemIdentity("", "");
  AssertPropertyEquals(empty_id, kSbSystemPropertyBrandName, "LG");
  AssertPropertyEquals(empty_id, kSbSystemPropertySystemIntegratorName, "LG");
  AssertPropertyEquals(empty_id, kSbSystemPropertyFriendlyName, "LG webOS TV");
  AssertPropertyEquals(empty_id, kSbSystemPropertyPlatformName, "webOS.TV");
  AssertPropertyEquals(empty_id, kSbSystemPropertyModelName, "webOS_TV");
  AssertPropertyFailsUntouched(empty_id, kSbSystemPropertyChipsetModelNumber);
  AssertPropertyFailsUntouched(empty_id, kSbSystemPropertyFirmwareVersion);
  AssertPropertyEquals(empty_id, kSbSystemPropertyModelYear, "2022");

  const WebOsSystemIdentity missing_id = LoadWebOsSystemIdentityFromPaths(
      "/nonexistent/webos/device_info.json", "/nonexistent/webos/os_info.json");
  assert(missing_id.platform_name == "webOS.TV");
  assert(missing_id.model_name == "webOS_TV");
  assert(missing_id.chipset_model_number.empty());
  assert(missing_id.firmware_version.empty());
  assert(missing_id.model_year == "2022");

  // Malformed JSON, non-object roots, embedded raw NUL, and non-string values.
  std::string out;
  assert(!ExtractJsonStringValue(R"(["not", "an", "object"])", "0", &out));
  assert(!ExtractJsonStringValue(
      R"({"product_id": 12345, "board_type": null, "webos_release": "   "})",
      "product_id", &out));
  assert(!ExtractJsonStringValue(R"({"board_type": false})", "board_type",
                                 &out));
  const std::string raw_nul("{\"product_id\":\"A\0B\"}", 20);
  assert(!ExtractJsonStringValue(raw_nul, "product_id", &out));

  const WebOsSystemIdentity truncated =
      ParseWebOsSystemIdentity(R"({"product_id": "UNTERMINATED)", "{broken");
  assert(truncated.model_name == "webOS_TV");
  assert(truncated.platform_name == "webOS.TV");
  assert(truncated.chipset_model_number.empty());
  assert(truncated.firmware_version.empty());
  assert(truncated.model_year == "2022");

  // Exercise SbSystemGetProperty entrypoint directly (null/zero/bogus IDs and
  // model_year buffer bounds).
  char buf[128];
  assert(!SbSystemGetProperty(kSbSystemPropertyBrandName, nullptr, 128));
  assert(!SbSystemGetProperty(kSbSystemPropertyBrandName, buf, 0));
  assert(!SbSystemGetProperty(kSbSystemPropertyBrandName, buf, -1));
  std::memset(buf, 0xCD, sizeof(buf));
  assert(!SbSystemGetProperty(static_cast<SbSystemPropertyId>(15), buf,
                              static_cast<int>(sizeof(buf))));
  assert(buf[0] == '\xCD');

  assert(!SbSystemGetProperty(kSbSystemPropertyModelYear, nullptr, 128));
  assert(!SbSystemGetProperty(kSbSystemPropertyModelYear, buf, 0));
  assert(!SbSystemGetProperty(kSbSystemPropertyModelYear, buf, -1));
  std::memset(buf, 0xCD, sizeof(buf));
  assert(!SbSystemGetProperty(kSbSystemPropertyModelYear, buf, 4));
  for (char ch : buf) {
    assert(ch == '\xCD');
  }
  assert(SbSystemGetProperty(kSbSystemPropertyModelYear, buf, 5));
  assert(std::string(buf) == "2022");
  std::memset(buf, 0xCD, sizeof(buf));
  assert(SbSystemGetProperty(kSbSystemPropertyModelYear, buf,
                             static_cast<int>(sizeof(buf))));
  assert(std::string(buf) == "2022");

  // Public Starboard metadata must stay generic while the NYX fixtures above
  // continue to verify the real device identity independently.
  const struct {
    SbSystemPropertyId property;
    const char* expected;
  } legacy_properties[] = {
      {kSbSystemPropertyBrandName, "BrandName"},
      {kSbSystemPropertySystemIntegratorName, "SystemIntegratorName"},
      {kSbSystemPropertyPlatformName, "X11; Linux x86_64"},
      {kSbSystemPropertyModelName, "ModelName"},
      {kSbSystemPropertyChipsetModelNumber, "ChipsetModelNumber"},
      {kSbSystemPropertyFirmwareVersion, "FirmwareVersion"},
      {kSbSystemPropertyFriendlyName, "Linux Desktop"},
      {kSbSystemPropertyModelYear, "2022"},
  };
  for (const auto& entry : legacy_properties) {
    assert(SbSystemGetProperty(entry.property, buf,
                               static_cast<int>(sizeof(buf))));
    assert(std::string(buf) == entry.expected);
  }
}

void TestLocalDeviceInformation() {
  using starboard::shared::webos::GetWebOsVoiceImeFallbackSeq;
  using starboard::shared::webos::NotifyWebOsVoiceImeFallbackOpened;
  using starboard::shared::webos::ResetWebOsVoiceImeFallbackSeqForTest;
  using starboard::shared::webos::SerializeWebOsLocalDeviceInformation;
  ResetWebOsVoiceImeFallbackSeqForTest();
  const auto id = ParseWebOsSystemIdentity(
      R"({"product_id":"OLED55C24LA","board_type":"O22_DVB","serial_number":"PRIVATE_SERIAL","nduid":"PRIVATE_ID","wifi_addr":"PRIVATE_MAC"})",
      R"({"webos_release":"8.3.0","webos_manufacturing_version":"13.30.85"})");
  const std::string json = SerializeWebOsLocalDeviceInformation(id);
  const struct { const char* key; const char* value; } fields[] = {
      {"brand", "LG"}, {"model", "OLED55C24LA"}, {"webos", "8.3.0"},
      {"firmware", "13.30.85"}, {"chipset", "O22_DVB"},
  };
  for (const auto& field : fields) {
    std::string out;
    assert(ExtractJsonStringValue(json, field.key, &out));
    assert(out == field.value);
  }
  assert(json.find("PRIVATE_") == std::string::npos);
  assert(json.find("voiceImeSeq") == std::string::npos);
  assert(GetWebOsVoiceImeFallbackSeq() == 0);

  NotifyWebOsVoiceImeFallbackOpened();
  assert(GetWebOsVoiceImeFallbackSeq() == 1);
  const std::string with_seq1 = SerializeWebOsLocalDeviceInformation(id);
  assert(with_seq1.find("\"voiceImeSeq\":1") != std::string::npos);

  NotifyWebOsVoiceImeFallbackOpened();
  assert(GetWebOsVoiceImeFallbackSeq() == 2);
  const std::string with_seq2 = SerializeWebOsLocalDeviceInformation(id);
  assert(with_seq2.find("\"voiceImeSeq\":2") != std::string::npos);

  ResetWebOsVoiceImeFallbackSeqForTest();
  assert(GetWebOsVoiceImeFallbackSeq() == 0);

  const auto missing = ParseWebOsSystemIdentity("{}", R"({"webos_release":"10.3.1"})");
  const std::string partial = SerializeWebOsLocalDeviceInformation(missing);
  std::string value;
  assert(ExtractJsonStringValue(partial, "webos", &value) && value == "10.3.1");
  for (const char* key : {"model", "firmware", "chipset"}) {
    assert(!ExtractJsonStringValue(partial, key, &value));
  }
  // The externally visible profile must still use the v2.0.3 identity.
  char model[128];
  assert(SbSystemGetDeviceType() == kSbSystemDeviceTypeDesktopPC);
  assert(SbSystemGetProperty(kSbSystemPropertyModelName, model, sizeof(model)));
  assert(std::string(model) == "ModelName");
}

void TestFileLoadingFromDisk() {
  char device_tmpl[] = "/tmp/ytaf-device-info-XXXXXX";
  char os_tmpl[] = "/tmp/ytaf-os-info-XXXXXX";
  const int device_fd = mkstemp(device_tmpl);
  const int os_fd = mkstemp(os_tmpl);
  assert(device_fd >= 0);
  assert(os_fd >= 0);

  const char device_body[] =
      "{\"product_id\":\"55NANO80SPA\",\"device_name\":\"lm21a\","
      "\"board_type\":\"LM21A_ATSC\",\"hardware_id\":\"HE_DTV_W21A_AFADATAA\"}\n";
  const char os_body[] =
      "{\"webos_release\":\"6.5.0\",\"webos_manufacturing_version\":\"03.51.17\"}\n";

  assert(write(device_fd, device_body, std::strlen(device_body)) ==
         static_cast<ssize_t>(std::strlen(device_body)));
  assert(write(os_fd, os_body, std::strlen(os_body)) ==
         static_cast<ssize_t>(std::strlen(os_body)));
  close(device_fd);
  close(os_fd);

  const WebOsSystemIdentity loaded =
      LoadWebOsSystemIdentityFromPaths(device_tmpl, os_tmpl);
  unlink(device_tmpl);
  unlink(os_tmpl);

  assert(loaded.brand_name == "LG");
  assert(loaded.platform_name == "webOS.TV 6.5.0");
  assert(loaded.model_name == "55NANO80SPA");
  assert(loaded.chipset_model_number == "LM21A_ATSC");
  assert(loaded.firmware_version == "03.51.17");
  assert(loaded.model_year == "2021");
}

}  // namespace

int main() {
  TestRealLg55Nano80SpaWebOs65Fixture();
  TestWebOsGenerationsAndModelYears();
  TestModelYearResolutionAndFallbacks();
  TestDeviceNameNeverExposedAsModelFallback();
  TestUnicodeEscapesViaJsonC();
  TestEmptyMissingMalformedAndStarboardEntrypoints();
  TestLocalDeviceInformation();
  TestFileLoadingFromDisk();
  std::puts("webos system properties tests passed.");
  return 0;
}
