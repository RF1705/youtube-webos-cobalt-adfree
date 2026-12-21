// Starboard home directory for jailed webOS apps.
//
// Cobalt keeps its whole savegame (cookies, local storage and therefore the
// YouTube sign-in) at <home>/.starboard.storage and writes it atomically via a
// temporary file next to it, so the home directory itself must be writable.
//
// In webOS Developer Mode the jail sets HOME=/media/developer (root:root 0775)
// while the app runs as an unprivileged uid in group 5000. Cobalt then cannot
// save anything: every launch starts signed out, and the devel build aborts on
// CHECK(false) in savegame_thread.cc. Rooted installs usually have a writable
// HOME and keep using it unchanged.
//
// When HOME is not writable, fall back to the packaged <app dir>/storage
// directory, which the IPK ships as root:5000 0775. Early Developer Mode
// launches can instead receive a writable app-directory HOME: select the
// established profile without moving or replacing any existing savegame.

#include <limits.h>
#include <pwd.h>
#include <stdlib.h>
#include <unistd.h>

#include <string>
#include <vector>

#include "starboard/webos/arm/webos_storage_path.h"

#include "starboard/common/log.h"
#include "starboard/common/string.h"
#include "starboard/configuration_constants.h"
#include "starboard/shared/nouser/user_internal.h"

namespace starboard {
namespace shared {
namespace nouser {
namespace {

bool IsWritableDirectory(const std::string& path) {
  return ::starboard::shared::webos::IsWritableStorageDirectory(path);
}

std::string ResolveHomeDirectory() {
  std::string home;
  std::string storage;
  using ::starboard::shared::webos::WebosStorageReason;
  WebosStorageReason reason;
  std::string resolved =
      ::starboard::shared::webos::ResolveWebosStorageDirectory(
          &home, &storage, nullptr, &reason);
  if (!resolved.empty()) {
    switch (reason) {
      case WebosStorageReason::kHomeNotWritable:
        SB_LOG(INFO) << "HOME '" << home << "' is not writable; keeping Cobalt "
                     << "storage in " << resolved;
        break;
      case WebosStorageReason::kPackagedState:
      case WebosStorageReason::kFreshInstall:
      case WebosStorageReason::kRememberedStorage:
        SB_LOG(INFO) << "Using packaged Cobalt storage '" << resolved
                     << "' instead of app-directory HOME '" << home << "'.";
        break;
      case WebosStorageReason::kAmbiguousHome:
        SB_LOG(WARNING) << "Ambiguous Cobalt state in HOME '" << home
                        << "' and '" << storage << "'; retaining HOME.";
        break;
      case WebosStorageReason::kStorageUnavailable:
        SB_LOG(INFO) << "Packaged Cobalt storage '" << storage
                     << "' is unavailable or aliases HOME; retaining writable HOME '"
                     << home << "'.";
        break;
      default:
        break;
    }
    return resolved;
  }
  SB_LOG(ERROR) << "Neither HOME '" << home << "' (writable="
                << IsWritableDirectory(home) << ") nor '" << storage
                << "' is writable; Cobalt storage will not persist.";
  return home;
}

}  // namespace

bool GetHomeDirectory(SbUser user, char* out_path, int path_size) {
  if (user != SbUserGetCurrent()) {
    return false;
  }
  static const std::string home_directory = ResolveHomeDirectory();
  if (home_directory.empty()) {
    return false;
  }
  starboard::strlcpy(out_path, home_directory.c_str(), path_size);
  return true;
}

}  // namespace nouser
}  // namespace shared
}  // namespace starboard
