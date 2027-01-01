#ifndef STARBOARD_WEBOS_ARM_IAMF_SUPPORT_H_
#define STARBOARD_WEBOS_ARM_IAMF_SUPPORT_H_

#include <atomic>
#include <cstddef>
#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>

#include "starboard/webos/arm/shared_av_experiment.h"

namespace starboard {
namespace shared {
namespace webos {

// LG lists the codecs of the TV's media pipeline here. A G5 on webOS 11.2
// contains "name" : "IAMF".
constexpr char kCodecCapabilityPath[] =
    "/etc/umediaserver/device_codec_capability_config.json";

// The file is not strict JSON (LG leaves trailing commas and unnamed objects),
// so look for the exact "name" : "<codec>" member instead of parsing it.
inline bool CodecCapabilityListed(const std::string& config,
                                  const std::string& codec) {
  static const std::string kKey = "\"name\"";
  static const char kSpace[] = " \t\r\n";
  const std::string value = "\"" + codec + "\"";
  for (size_t at = config.find(kKey); at != std::string::npos;
       at = config.find(kKey, at + kKey.size())) {
    size_t next = config.find_first_not_of(kSpace, at + kKey.size());
    if (next == std::string::npos || config[next] != ':') continue;
    next = config.find_first_not_of(kSpace, next + 1);
    if (next != std::string::npos &&
        config.compare(next, value.size(), value) == 0) return true;
  }
  return false;
}

// Unknown or unreadable configurations count as unsupported.
inline bool ReadCodecCapability(const char* path, const std::string& codec) {
  FILE* file = std::fopen(path, "r");
  if (!file) return false;
  std::string config;
  char buffer[4096];
  size_t size;
  while (config.size() < 1024 * 1024 &&
         (size = std::fread(buffer, 1, sizeof(buffer), file)) > 0)
    config.append(buffer, size);
  std::fclose(file);
  return CodecCapabilityListed(config, codec);
}

// Set after a native IAMF failure. There is no software decoder to fall back
// to, so stop offering IAMF and let YouTube choose another format.
inline std::atomic<bool>& IamfPlaybackFailed() {
  static std::atomic<bool> failed{false};
  return failed;
}

// One gate for both the answer given to YouTube and the native player. IAMF
// only plays through the shared Starfish backend in its default mode.
inline bool IamfPlaybackAvailable() {
  static const bool supported =
      SharedAvBackendMode() == 3 &&
      ReadCodecCapability(kCodecCapabilityPath, "IAMF");
  return supported && !IamfPlaybackFailed().load();
}

// Cobalt's MP4 demuxer prepends the descriptors to every sample. A sample must
// therefore start with an IA Sequence Header OBU (type 31, "iamf").
inline bool IsIamfSampleWithDescriptors(const uint8_t* data, size_t size) {
  return data && size > 8 && (data[0] >> 3) == 31 &&
         std::memcmp(data + 2, "iamf", 4) == 0;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_WEBOS_ARM_IAMF_SUPPORT_H_
