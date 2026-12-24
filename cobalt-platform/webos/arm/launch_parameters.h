#ifndef STARBOARD_WEBOS_ARM_LAUNCH_PARAMETERS_H_
#define STARBOARD_WEBOS_ARM_LAUNCH_PARAMETERS_H_

#include <string>
#include <vector>

namespace starboard {
namespace shared {
namespace webos {
// Returns an ordinary YouTube deep link, never an arbitrary URI or JS string.
std::string WebosLaunchUrl(const std::string& payload);
bool WebosIsPreload(const std::string& payload);
// Explicit native CDM self-test, never triggered by ordinary preloads.
enum class DrmInitTestMode { kNone, kHardwareSecure, kCdmOnly };
using WidevineInitTestMode = DrmInitTestMode;
DrmInitTestMode WebosGetWidevineInitTestMode(const std::string& payload);
DrmInitTestMode WebosGetPlayReadyInitTestMode(const std::string& payload);
bool WebosIsPlayReadySessionTest(const std::string& payload);
bool WebosIsPlayReadyEmeTest(const std::string& payload);
bool WebosIsWidevineSvp40(const std::string& payload);
bool WebosIsWidevineCeEme(const std::string& payload);
inline bool WebosIsWidevineInitTest(const std::string& payload) {
  return WebosGetWidevineInitTestMode(payload) != WidevineInitTestMode::kNone;
}
// Insert generated switches before the option terminator. Cobalt 25 also
// accepts a positional initial URL, which must not be overridden.
void WebosAddLaunchSwitches(std::vector<std::string>& argv, bool preload,
                            const std::string& launch_url,
                            bool supports_positional_url);
constexpr int kWebosRelaunchEvent = 0x59544146;
}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif  // STARBOARD_WEBOS_ARM_LAUNCH_PARAMETERS_H_
