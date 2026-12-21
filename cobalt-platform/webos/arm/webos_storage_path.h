#ifndef STARBOARD_WEBOS_ARM_WEBOS_STORAGE_PATH_H_
#define STARBOARD_WEBOS_ARM_WEBOS_STORAGE_PATH_H_

#include <dirent.h>
#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <pwd.h>
#include <stdlib.h>
#include <unistd.h>
#include <sys/stat.h>

#include <cstddef>
#include <string>
#include <vector>

namespace starboard {
namespace shared {
namespace webos {

inline bool IsWritableStorageDirectory(const std::string& path) {
  struct stat info;
  return !path.empty() && stat(path.c_str(), &info) == 0 &&
         S_ISDIR(info.st_mode) && access(path.c_str(), W_OK | X_OK) == 0;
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

// A nonempty savegame is evidence of existing state, not proof of a valid
// login. Cache directories, temporary savegames and timestamps are not reliable
// evidence of which profile belongs to the user.
enum class CobaltStorageState { kAbsent, kPresent, kUnknown };

inline bool IsCobaltSavegameName(const std::string& name) {
  const std::string prefix = ".starboard.";
  const std::string suffix = ".storage";
  return name == ".starboard.storage" ||
         (name.size() > prefix.size() + suffix.size() &&
          name.compare(0, prefix.size(), prefix) == 0 &&
          name.compare(name.size() - suffix.size(), suffix.size(), suffix) == 0);
}

inline CobaltStorageState GetCobaltStorageState(const std::string& path) {
  DIR* dir = opendir(path.c_str());
  if (!dir) return CobaltStorageState::kUnknown;
  CobaltStorageState result = CobaltStorageState::kAbsent;
  for (;;) {
    errno = 0;
    const struct dirent* entry = readdir(dir);
    if (!entry) {
      if (errno) result = CobaltStorageState::kUnknown;
      break;
    }
    const std::string name(entry->d_name);
    if (!IsCobaltSavegameName(name)) continue;
    struct stat info;
    if (stat((path + "/" + name).c_str(), &info) != 0) {
      result = CobaltStorageState::kUnknown;
      continue;
    }
    if (S_ISREG(info.st_mode) && info.st_size > 0) {
      result = CobaltStorageState::kPresent;
      break;
    }
  }
  closedir(dir);
  return result;
}

inline bool IsSameStorageDirectory(const std::string& a, const std::string& b) {
  struct stat left, right;
  return !a.empty() && !b.empty() && stat(a.c_str(), &left) == 0 &&
         stat(b.c_str(), &right) == 0 && S_ISDIR(left.st_mode) &&
         S_ISDIR(right.st_mode) && left.st_dev == right.st_dev &&
         left.st_ino == right.st_ino;
}

// This marker records a previously selected packaged storage directory. It
// never modifies a savegame and is only consulted when BOTH locations contain
// state. In particular it cannot redirect a rooted profile into empty storage.
inline std::string PackagedStorageMarker(const std::string& storage) {
  return storage + "/.ytaf-storage-selected";
}

inline bool HasPackagedStorageMarker(const std::string& storage) {
  struct stat info;
  return lstat(PackagedStorageMarker(storage).c_str(), &info) == 0 &&
         S_ISREG(info.st_mode);
}

inline void RememberPackagedStorage(const std::string& storage) {
  const int fd = open(PackagedStorageMarker(storage).c_str(),
                      O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0664);
  if (fd >= 0) close(fd);
}

enum class WebosStorageReason {
  kHome,
  kHomeNotWritable,
  kPackagedState,
  kFreshInstall,
  kAmbiguousHome,
  kRememberedStorage,
  kStorageUnavailable,
  kNoWritableDirectory,
};

inline std::string SelectWebosStorageDirectory(
    const std::string& home,
    const std::string& exe_path,
    bool* fell_back = nullptr,
    std::string* storage_candidate = nullptr,
    WebosStorageReason* reason = nullptr) {
  std::string app_dir;
  const std::size_t slash = exe_path.rfind('/');
  if (slash != std::string::npos && slash != 0) {
    app_dir = exe_path.substr(0, slash);
  }
  const std::string storage =
      app_dir.empty() ? std::string() : app_dir + "/storage";
  if (storage_candidate) *storage_candidate = storage;
  const auto select = [&](const std::string& dir, bool fallback,
                          WebosStorageReason why) {
    if (fell_back) *fell_back = fallback;
    if (reason) *reason = why;
    return dir;
  };

  const bool home_writable = IsWritableStorageDirectory(home);
  const bool storage_writable = IsWritableStorageDirectory(storage);
  if (!home_writable) {
    if (storage_writable) {
      return select(storage, true, WebosStorageReason::kHomeNotWritable);
    }
    return select("", false, WebosStorageReason::kNoWritableDirectory);
  }
  // An unrelated writable HOME always retains its original precedence.
  if (!IsSameStorageDirectory(home, app_dir)) {
    return select(home, false, WebosStorageReason::kHome);
  }
  if (!storage_writable || IsSameStorageDirectory(home, storage)) {
    return select(home, false, WebosStorageReason::kStorageUnavailable);
  }

  const auto home_state = GetCobaltStorageState(home);
  const auto storage_state = GetCobaltStorageState(storage);
  if (home_state == CobaltStorageState::kUnknown ||
      storage_state == CobaltStorageState::kUnknown) {
    return select(home, false, WebosStorageReason::kAmbiguousHome);
  }
  if (home_state == CobaltStorageState::kPresent) {
    if (storage_state == CobaltStorageState::kPresent) {
      if (HasPackagedStorageMarker(storage)) {
        return select(storage, true, WebosStorageReason::kRememberedStorage);
      }
      // Both profiles may be legitimate. Preserve v3.0.0 precedence until a
      // normal Developer Mode launch establishes which directory it uses.
      return select(home, false, WebosStorageReason::kAmbiguousHome);
    }
    return select(home, false, WebosStorageReason::kHome);
  }
  return select(storage, true,
                storage_state == CobaltStorageState::kPresent
                    ? WebosStorageReason::kPackagedState
                    : WebosStorageReason::kFreshInstall);
}

// Shared by Cobalt and the visualizer. Resolve once per process, so a savegame
// created later during startup cannot change the directory mid-session.
struct WebosStorageResolution {
  std::string home;
  std::string storage;
  std::string selected;
  bool fell_back = false;
  WebosStorageReason reason = WebosStorageReason::kNoWritableDirectory;
};

inline WebosStorageResolution ResolveWebosStorageDirectoryOnce() {
  WebosStorageResolution result;
  result.home = GetConfiguredHomeDirectory();
  result.selected = SelectWebosStorageDirectory(
      result.home, GetSelfExecutablePath(), &result.fell_back, &result.storage,
      &result.reason);
  if (result.fell_back) RememberPackagedStorage(result.selected);
  return result;
}

inline std::string ResolveWebosStorageDirectory(
    std::string* configured_home = nullptr,
    std::string* storage_candidate = nullptr,
    bool* fell_back = nullptr,
    WebosStorageReason* reason = nullptr) {
  static const WebosStorageResolution result =
      ResolveWebosStorageDirectoryOnce();
  if (configured_home) *configured_home = result.home;
  if (storage_candidate) *storage_candidate = result.storage;
  if (fell_back) *fell_back = result.fell_back;
  if (reason) *reason = result.reason;
  return result.selected;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif  // STARBOARD_WEBOS_ARM_WEBOS_STORAGE_PATH_H_
