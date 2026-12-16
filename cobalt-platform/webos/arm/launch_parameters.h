#ifndef STARBOARD_WEBOS_ARM_LAUNCH_PARAMETERS_H_
#define STARBOARD_WEBOS_ARM_LAUNCH_PARAMETERS_H_

#include <string>

namespace starboard {
namespace shared {
namespace webos {
// Returns an ordinary YouTube deep link, never an arbitrary URI or JS string.
std::string WebosLaunchUrl(const std::string& payload);
bool WebosIsPreload(const std::string& payload);
// Matches stock LG webOS Cobalt's startup URL so youtube.com/tv publishes
// its active screenId/session metadata to com.webos.service.dial (port 18181),
// allowing casting clients to merge the foreground YouTube session with the
// TV's webOS DIAL/Cast entry instead of listing a greyed-out duplicate.
constexpr char kWebosDefaultUrlSwitch[] =
    "--url=https://www.youtube.com/tv?launch=menu&"
    "additionalDataUrl=http%3A%2F%2Flocalhost%3A18181%2Fapps%2FYouTube%2F"
    "dial_data";
bool WebosHasExplicitUrlSwitch(int argc, const char* const* argv);
constexpr int kWebosRelaunchEvent = 0x59544146;
}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif  // STARBOARD_WEBOS_ARM_LAUNCH_PARAMETERS_H_
