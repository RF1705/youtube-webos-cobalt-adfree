#ifndef STARBOARD_WEBOS_ARM_WEBOS_STORAGE_PATH_H_
#define STARBOARD_WEBOS_ARM_WEBOS_STORAGE_PATH_H_

#include <limits.h>
#include <pwd.h>
#include <stdlib.h>
#include <unistd.h>

#include <cstddef>
#include <string>
#include <vector>

namespace starboard {
namespace shared {
namespace webos {

inline bool IsWritableStorageDirectory(const std::string& path) {
  return !path.empty() && access(path.c_str(), W_OK | X_OK) == 0;
}

inline bool IsSameStorageDirectory(const std::string& a, const std::string& b) {
  char real_a[PATH_MAX];
  char real_b[PATH_MAX];
  if (a.empty() || b.empty() || !realpath(a.c_str(), real_a) ||
      !realpath(b.c_str(), real_b)) {
    return false;
  }
  return std::string(real_a) == real_b;
}

inline std::string GetConfiguredHomeDirectory() {
  const char* home = getenv("HOME");
  if (home && *home) {
    return home;
  }
  struct passwd passwd;
  std::vector<char> buffer(4096);
  struct passwd* pw_result = nullptr;
  if (getpwuid_r(getuid(), &passwd, buffer.data(), buffer.size(),
                 &pw_result) == 0 &&
      pw_result && passwd.pw_dir) {
    return passwd.pw_dir;
  }
  return std::string();
}

inline std::string GetSelfExecutablePath() {
  char exe_path[PATH_MAX];
  const ssize_t length =
      readlink("/proc/self/exe", exe_path, sizeof(exe_path) - 1);
  if (length <= 0) {
    return std::string();
  }
  exe_path[length] = '\0';
  return std::string(exe_path, static_cast<std::size_t>(length));
}

// Shared by Cobalt's Starboard home directory override (get_home_directory.cc)
// and native visualizer preferences so both always pick the exact same folder.
// When HOME is writable and distinct from the packaged app directory, keep
// using HOME (rooted installs). Otherwise fall back to <app_dir>/storage
// (Developer Mode installs, including cold-boot launches where HOME=app_dir).
inline std::string SelectWebosStorageDirectory(
    const std::string& home,
    const std::string& exe_path,
    bool* fell_back = nullptr,
    std::string* storage_candidate = nullptr) {
  std::string app_dir;
  const std::size_t slash = exe_path.rfind('/');
  if (slash != std::string::npos && slash != 0) {
    app_dir = exe_path.substr(0, slash);
  }
  const std::string storage =
      app_dir.empty() ? std::string() : app_dir + "/storage";
  if (storage_candidate) {
    *storage_candidate = storage;
  }
  if (IsWritableStorageDirectory(home) &&
      !IsSameStorageDirectory(home, app_dir)) {
    if (fell_back) *fell_back = false;
    return home;
  }
  if (IsWritableStorageDirectory(storage)) {
    if (fell_back) *fell_back = true;
    return storage;
  }
  if (fell_back) *fell_back = false;
  return std::string();
}

inline std::string ResolveWebosStorageDirectory(
    std::string* configured_home = nullptr,
    std::string* storage_candidate = nullptr,
    bool* fell_back = nullptr) {
  const std::string home = GetConfiguredHomeDirectory();
  if (configured_home) {
    *configured_home = home;
  }
  return SelectWebosStorageDirectory(home, GetSelfExecutablePath(), fell_back,
                                     storage_candidate);
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif  // STARBOARD_WEBOS_ARM_WEBOS_STORAGE_PATH_H_
