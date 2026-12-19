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
// directory, which the IPK ships as root:5000 0775.

#include <limits.h>
#include <pwd.h>
#include <stdlib.h>
#include <unistd.h>

#include <string>
#include <vector>

#include "starboard/common/log.h"
#include "starboard/common/string.h"
#include "starboard/configuration_constants.h"
#include "starboard/shared/nouser/user_internal.h"

namespace starboard {
namespace shared {
namespace nouser {
namespace {

bool IsWritableDirectory(const std::string& path) {
  return !path.empty() && access(path.c_str(), W_OK | X_OK) == 0;
}

std::string GetConfiguredHome() {
  const char* home = getenv("HOME");
  if (home && *home) {
    return home;
  }
  struct passwd passwd;
  std::vector<char> buffer(kSbFileMaxPath * 4);
  struct passwd* pw_result = NULL;
  if (getpwuid_r(getuid(), &passwd, buffer.data(), buffer.size(),
                 &pw_result) == 0 &&
      pw_result && passwd.pw_dir) {
    return passwd.pw_dir;
  }
  return std::string();
}

std::string GetAppDirectory() {
  char exe_path[PATH_MAX];
  ssize_t length = readlink("/proc/self/exe", exe_path, sizeof(exe_path) - 1);
  if (length <= 0) {
    return std::string();
  }
  exe_path[length] = '\0';
  std::string app_dir(exe_path);
  size_t slash = app_dir.rfind('/');
  if (slash == std::string::npos || slash == 0) {
    return std::string();
  }
  return app_dir.substr(0, slash);
}

bool IsSameDirectory(const std::string& a, const std::string& b) {
  char real_a[PATH_MAX];
  char real_b[PATH_MAX];
  if (a.empty() || b.empty() || !realpath(a.c_str(), real_a) ||
      !realpath(b.c_str(), real_b)) {
    return false;
  }
  return std::string(real_a) == real_b;
}

std::string ResolveHomeDirectory() {
  std::string home = GetConfiguredHome();
  std::string app_dir = GetAppDirectory();
  std::string storage = app_dir.empty() ? std::string() : app_dir + "/storage";
  // Right after a cold boot in Developer Mode the jailer starts the app before
  // the devmode service has written its jail config. HOME is then the app
  // directory itself, which is writable at that point; using it would start a
  // fresh, empty savegame next to the binary instead of the one in storage/.
  if (IsWritableDirectory(home) && !IsSameDirectory(home, app_dir)) {
    return home;
  }
  if (IsWritableDirectory(storage)) {
    SB_LOG(INFO) << "HOME '" << home << "' is not usable; keeping Cobalt "
                 << "storage in " << storage;
    return storage;
  }
  SB_LOG(ERROR) << "Neither HOME '" << home << "' nor '" << storage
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
