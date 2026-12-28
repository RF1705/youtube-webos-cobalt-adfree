#ifndef STARBOARD_WEBOS_ARM_LAUNCH_PARAMETERS_H_
#define STARBOARD_WEBOS_ARM_LAUNCH_PARAMETERS_H_

#include <string>
#include <vector>

namespace starboard {
namespace shared {
namespace webos {
// Returns an ordinary YouTube deep link, never an arbitrary URI or JS string.
std::string WebosLaunchUrl(const std::string& payload);
// Builds an in-app YouTube TV voice search deep-link URL for a UTF-8 query.
std::string BuildVoiceSearchUrl(const std::string& query);
bool WebosIsPreload(const std::string& payload);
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
