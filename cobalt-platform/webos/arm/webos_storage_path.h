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
#include <sys/file.h>
#include <stdio.h>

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

// Only finalized, nonempty Starboard savegames are migrated. Cache files,
// empty placeholders and unfinished temporary writes are not login state.
inline bool IsCobaltSavegameName(const std::string& name) {
  const std::string prefix = ".starboard.";
  const std::string suffix = ".storage";
  return name == ".starboard.storage" ||
         (name.size() > prefix.size() + suffix.size() &&
          name.compare(0, prefix.size(), prefix) == 0 &&
          name.compare(name.size() - suffix.size(), suffix.size(), suffix) == 0);
}

inline bool IsSameStorageDirectory(const std::string& a, const std::string& b) {
  struct stat left, right;
  return !a.empty() && !b.empty() && stat(a.c_str(), &left) == 0 &&
         stat(b.c_str(), &right) == 0 && S_ISDIR(left.st_mode) &&
         S_ISDIR(right.st_mode) && left.st_dev == right.st_dev &&
         left.st_ino == right.st_ino;
}

inline std::string StorageMigrationMarker(const std::string& storage) {
  return storage + "/.ytaf-storage-migrated-v1";
}

inline bool StorageMigrationComplete(const std::string& storage) {
  struct stat info;
  return lstat(StorageMigrationMarker(storage).c_str(), &info) == 0 &&
         S_ISREG(info.st_mode);
}

// Serialize migration against simultaneous launches. Never remove the lock
// file: another process may already be waiting on its inode.
class StorageMigrationLock {
 public:
  explicit StorageMigrationLock(const std::string& storage)
      : fd_(open((storage + "/.ytaf-storage-migration.lock").c_str(),
                 O_RDWR | O_CREAT | O_NOFOLLOW, 0600)) {
    if (fd_ >= 0) {
      struct stat info;
      if (fstat(fd_, &info) != 0 || !S_ISREG(info.st_mode) ||
          flock(fd_, LOCK_EX) != 0) {
        close(fd_);
        fd_ = -1;
      }
    }
  }
  ~StorageMigrationLock() { if (fd_ >= 0) close(fd_); }
  bool valid() const { return fd_ >= 0; }
  StorageMigrationLock(const StorageMigrationLock&) = delete;
  StorageMigrationLock& operator=(const StorageMigrationLock&) = delete;
 private:
  int fd_;
};

inline bool CollectLegacyStorageFiles(const std::string& app_dir,
                                      std::vector<std::string>* names) {
  DIR* dir = opendir(app_dir.c_str());
  if (!dir) return false;
  bool ok = true;
  for (;;) {
    errno = 0;
    const struct dirent* entry = readdir(dir);
    if (!entry) {
      if (errno) ok = false;
      break;
    }
    const std::string name(entry->d_name);
    if (!IsCobaltSavegameName(name) && name != ".ytaf-visualizer-mode") {
      continue;
    }
    struct stat info;
    if (lstat((app_dir + "/" + name).c_str(), &info) != 0 ||
        !S_ISREG(info.st_mode)) {
      ok = false;
      break;
    }
    if (info.st_size > 0) names->push_back(name);
  }
  closedir(dir);
  return ok;
}

enum class StorageMigrationResult { kAlreadyComplete, kMigrated, kFresh,
                                    kFailed };

// storage/ is the only supported persistent home after migration. The old
// app-directory savegame intentionally wins a same-name conflict ONCE.
// POSIX rename atomically replaces the destination and removes the old name.
// Both directories are in the packaged app, on the same filesystem. If a
// move fails, leave that source intact and don't launch with partial state;
// a later start can resume moving the remaining files. No backup is created.
inline StorageMigrationResult MigrateLegacyStorage(
    const std::string& app_dir, const std::string& storage) {
  if (StorageMigrationComplete(storage)) {
    return StorageMigrationResult::kAlreadyComplete;
  }
  StorageMigrationLock lock(storage);
  if (!lock.valid()) return StorageMigrationResult::kFailed;
  if (StorageMigrationComplete(storage)) {
    return StorageMigrationResult::kAlreadyComplete;
  }
  struct stat marker_info;
  if (lstat(StorageMigrationMarker(storage).c_str(), &marker_info) == 0 ||
      errno != ENOENT) {
    return StorageMigrationResult::kFailed;
  }

  std::vector<std::string> names;
  if (!CollectLegacyStorageFiles(app_dir, &names)) {
    return StorageMigrationResult::kFailed;
  }
  // Reject nonregular destinations before moving any file. In particular,
  // don't follow a symlink or replace a directory.
  for (const auto& name : names) {
    struct stat target;
    if (lstat((storage + "/" + name).c_str(), &target) == 0) {
      if (!S_ISREG(target.st_mode)) return StorageMigrationResult::kFailed;
    } else if (errno != ENOENT) {
      return StorageMigrationResult::kFailed;
    }
  }
  for (const auto& name : names) {
    const std::string source = app_dir + "/" + name;
    const std::string destination = storage + "/" + name;
    struct stat source_info, destination_info;
    if (lstat(source.c_str(), &source_info) != 0 ||
        !S_ISREG(source_info.st_mode)) {
      return StorageMigrationResult::kFailed;
    }
    // rename() is a no-op for two hard links to the same inode.
    if (lstat(destination.c_str(), &destination_info) == 0 &&
        source_info.st_dev == destination_info.st_dev &&
        source_info.st_ino == destination_info.st_ino) {
      if (unlink(source.c_str()) != 0) return StorageMigrationResult::kFailed;
    } else if (rename(source.c_str(), destination.c_str()) != 0) {
      return StorageMigrationResult::kFailed;
    }
  }

  // Flush both directory updates before committing the one-time marker.
  if (!names.empty()) {
    for (const auto& directory : {app_dir, storage}) {
      const int dir_fd = open(directory.c_str(), O_RDONLY | O_DIRECTORY);
      if (dir_fd < 0) return StorageMigrationResult::kFailed;
      const bool synced = fsync(dir_fd) == 0;
      close(dir_fd);
      if (!synced) return StorageMigrationResult::kFailed;
    }
  }

  // Commit only after every move succeeds. Subsequent launches never import
  // stale files from the app root, even if the packaged profile is reset.
  const int fd = open(StorageMigrationMarker(storage).c_str(),
                      O_WRONLY | O_CREAT | O_EXCL | O_NOFOLLOW, 0600);
  if (fd < 0) return StorageMigrationResult::kFailed;
  if (close(fd) != 0) return StorageMigrationResult::kFailed;
  return names.empty() ? StorageMigrationResult::kFresh
                       : StorageMigrationResult::kMigrated;
}

enum class WebosStorageReason {
  kPackagedState,
  kFreshInstall,
  kMigrated,
  kStorageUnavailable,
  kMigrationFailed,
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
  const auto select = [&](const std::string& dir, WebosStorageReason why) {
    if (fell_back) *fell_back = !dir.empty() && !IsSameStorageDirectory(home, dir);
    if (reason) *reason = why;
    return dir;
  };
  if (storage.empty() || !IsWritableStorageDirectory(storage) ||
      IsSameStorageDirectory(app_dir, storage)) {
    return select("", WebosStorageReason::kStorageUnavailable);
  }
  switch (MigrateLegacyStorage(app_dir, storage)) {
    case StorageMigrationResult::kAlreadyComplete:
      return select(storage, WebosStorageReason::kPackagedState);
    case StorageMigrationResult::kFresh:
      return select(storage, WebosStorageReason::kFreshInstall);
    case StorageMigrationResult::kMigrated:
      return select(storage, WebosStorageReason::kMigrated);
    case StorageMigrationResult::kFailed:
      return select("", WebosStorageReason::kMigrationFailed);
  }
  return select("", WebosStorageReason::kMigrationFailed);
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
