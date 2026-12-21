// Starboard home directory for jailed webOS apps.
//
// Cobalt keeps its whole savegame (cookies, local storage and therefore the
// YouTube sign-in) at <home>/.starboard.storage and writes it atomically via a
// temporary file next to it, so the home directory itself must be writable.
//
// Both rooted and Developer Mode packages use <app dir>/storage, shipped
// writable by the app's group (root:5000 0775). On the first launch, move
// legacy app-directory savegames to storage/ before Cobalt opens them.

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

std::string ResolveHomeDirectory() {
  std::string home;
  std::string storage;
  using ::starboard::shared::webos::WebosStorageReason;
  WebosStorageReason reason;
  std::string resolved =
      ::starboard::shared::webos::ResolveWebosStorageDirectory(
          &home, &storage, nullptr, &reason);
  if (!resolved.empty()) {
    if (reason == WebosStorageReason::kMigrated) {
      SB_LOG(INFO) << "Migrated legacy Cobalt profile to '" << resolved << "'.";
    } else {
      SB_LOG(INFO) << "Using packaged Cobalt storage '" << resolved
                   << "' (configured HOME '" << home << "').";
    }
    return resolved;
  }
  if (reason == WebosStorageReason::kMigrationFailed) {
    SB_LOG(ERROR) << "Cobalt storage migration failed for '" << storage
                  << "'; refusing to open an incomplete profile.";
  } else {
    SB_LOG(ERROR) << "Packaged Cobalt storage '" << storage
                  << "' is not writable; refusing to use a different HOME.";
  }
  return std::string();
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
