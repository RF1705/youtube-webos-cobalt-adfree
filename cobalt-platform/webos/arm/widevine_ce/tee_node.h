// SPDX-License-Identifier: GPL-3.0-only
#ifndef STARBOARD_WEBOS_ARM_WIDEVINE_CE_TEE_NODE_H_
#define STARBOARD_WEBOS_ARM_WIDEVINE_CE_TEE_NODE_H_

#include <string>

namespace ytaf_ce {

// Shell command that copies the TV's /dev/tee0 node into this app's own
// sandbox. Empty when |app_id| is not a plain webOS app id. It contains no
// double quotes or backslashes, so it can be placed in JSON unchanged.
inline std::string TeeNodeCommand(const std::string& app_id) {
  if (app_id.empty() || app_id.size() > 100 || app_id.front() == '.' ||
      app_id.find("..") != std::string::npos) return {};
  for (char c : app_id) {
    if (!((c >= 'a' && c <= 'z') || (c >= '0' && c <= '9') || c == '.' || c == '-'))
      return {};
  }
  return "d=/var/palm/jail/" + app_id + "/dev; "
      "[ -c /dev/tee0 ] && [ -d $d ] && [ ! -L $d ] && "
      "[ ! -e $d/tee0 ] && [ ! -L $d/tee0 ] && "
      "set -- $(stat -c '%t %T' /dev/tee0) && "
      "mknod -m 660 $d/tee0 c $((0x$1)) $((0x$2)) && "
      "chown -h 0:5000 $d/tee0";
}

// LG's sandbox rules for native developer apps expose /dev/tee0 on Realtek
// TVs only, but the CDM also needs it on MediaTek. On a rooted TV, ask the
// Homebrew Channel once to add the node. Without root this changes nothing.
//
// Returns false while the request is still running: the service can take ten
// seconds to start. Ask again later in that case. May wait, see TeeNodeWaitMs.
bool TeeNodeSettled();

// How long a query may wait for a request sent |age_ms| ago. The queries of the
// app's start get no wait, so it is not delayed. A later one means that a video
// is being opened: it waits, because it would fail without the node. After 15
// seconds nothing waits any more.
inline int TeeNodeWaitMs(long long age_ms) {
  return age_ms < 5000 || age_ms >= 15000 ? 0 : static_cast<int>(15000 - age_ms);
}

}  // namespace ytaf_ce

#endif  // STARBOARD_WEBOS_ARM_WIDEVINE_CE_TEE_NODE_H_
