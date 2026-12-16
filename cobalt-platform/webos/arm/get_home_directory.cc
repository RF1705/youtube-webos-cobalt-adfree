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

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdio.h>
#include <sys/stat.h>
#include <sys/statvfs.h>
#include <sys/vfs.h>
#include <time.h>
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

// Diagnostic build for #210: preserve the original access decision and record
// its errno before any other system call can change it.
bool IsWritableDirectory(const std::string& path, int* error) {
  if (path.empty()) {
    *error = ENOENT;
    return false;
  }
  const int result = access(path.c_str(), W_OK | X_OK);
  *error = result == 0 ? 0 : errno;
  return result == 0;
}

int AccessError(const std::string& path, int mode) {
  if (path.empty()) return ENOENT;
  return access(path.c_str(), mode) == 0 ? 0 : errno;
}

void LogPath(const char* label, const std::string& path, bool probe_read) {
  if (path.empty()) {
    fprintf(stderr, "[YTAF storage] %s: empty path\n", label);
    return;
  }
  struct stat st;
  const int stat_error = stat(path.c_str(), &st) == 0 ? 0 : errno;
  const int read_error = AccessError(path, R_OK);
  const int write_error = AccessError(path, W_OK);
  const int search_error = AccessError(path, X_OK);
  fprintf(stderr,
          "[YTAF storage] %s path='%s' stat_errno=%d read_errno=%d "
          "write_errno=%d search_errno=%d\n",
          label, path.c_str(), stat_error, read_error, write_error,
          search_error);
  if (stat_error != 0) return;
  fprintf(stderr,
          "[YTAF storage] %s mode=%04o uid=%lu gid=%lu size=%lld "
          "dev=%llu inode=%llu mtime=%lld\n",
          label, static_cast<unsigned>(st.st_mode & 07777),
          static_cast<unsigned long>(st.st_uid),
          static_cast<unsigned long>(st.st_gid),
          static_cast<long long>(st.st_size),
          static_cast<unsigned long long>(st.st_dev),
          static_cast<unsigned long long>(st.st_ino),
          static_cast<long long>(st.st_mtime));
  if (S_ISDIR(st.st_mode)) {
    struct statfs fs;
    const int fs_error = statfs(path.c_str(), &fs) == 0 ? 0 : errno;
    struct statvfs vfs;
    const int vfs_error = statvfs(path.c_str(), &vfs) == 0 ? 0 : errno;
    fprintf(stderr,
            "[YTAF storage] %s fs_errno=%d fs_type=0x%lx "
            "statvfs_errno=%d read_only=%d\n",
            label, fs_error,
            fs_error == 0 ? static_cast<unsigned long>(fs.f_type) : 0UL,
            vfs_error,
            vfs_error == 0 ? ((vfs.f_flag & ST_RDONLY) != 0 ? 1 : 0) : -1);
  } else if (probe_read && S_ISREG(st.st_mode)) {
    // Open only, without reading any saved credentials or writing anything.
    const int fd = open(path.c_str(), O_RDONLY | O_NONBLOCK | O_CLOEXEC);
    const int open_error = fd < 0 ? errno : 0;
    if (fd >= 0) close(fd);
    fprintf(stderr, "[YTAF storage] %s open_read_errno=%d\n",
            label, open_error);
  }
}

void LogCandidate(const char* label, const std::string& path) {
  LogPath(label, path, false);
  if (path.empty()) return;
  LogPath("legacy-save", path + "/.starboard.storage", true);
  LogPath("youtube-save",
          path + "/.starboard.aHR0cHM6Ly93d3cueW91dHViZS5jb20vdHY=.storage",
          true);
}

void LogStorageDecision(const std::string& home, const std::string& storage,
                        const std::string& selected, int home_error,
                        int storage_error) {
  const int saved_errno = errno;
  struct timespec uptime;
  const bool have_uptime = clock_gettime(CLOCK_MONOTONIC, &uptime) == 0;
  const char* env_home = getenv("HOME");
  fprintf(stderr,
          "[YTAF storage] begin pid=%ld uid=%lu euid=%lu gid=%lu egid=%lu "
          "uptime_ms=%lld HOME='%s'\n",
          static_cast<long>(getpid()), static_cast<unsigned long>(getuid()),
          static_cast<unsigned long>(geteuid()),
          static_cast<unsigned long>(getgid()),
          static_cast<unsigned long>(getegid()),
          have_uptime ? static_cast<long long>(uptime.tv_sec) * 1000 +
                            uptime.tv_nsec / 1000000 : -1LL,
          env_home ? env_home : "(unset)");
  fprintf(stderr,
          "[YTAF storage] decision home_errno=%d storage_errno=%d "
          "(-1=not checked) selected='%s'\n",
          home_error, storage_error, selected.c_str());
  LogPath("developer", "/media/developer", false);
  LogCandidate("configured-home", home);
  LogCandidate("packaged-storage", storage);
  fprintf(stderr, "[YTAF storage] end\n");
  fflush(stderr);
  errno = saved_errno;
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

std::string GetPackagedStorageDirectory() {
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
  return app_dir.substr(0, slash) + "/storage";
}

std::string ResolveHomeDirectory() {
  std::string home = GetConfiguredHome();
  int home_error = 0;
  if (IsWritableDirectory(home, &home_error)) {
    LogStorageDecision(home, GetPackagedStorageDirectory(), home,
                       home_error, -1);
    return home;
  }
  std::string storage = GetPackagedStorageDirectory();
  int storage_error = 0;
  if (IsWritableDirectory(storage, &storage_error)) {
    SB_LOG(INFO) << "HOME '" << home << "' is not writable; keeping Cobalt "
                 << "storage in " << storage;
    LogStorageDecision(home, storage, storage, home_error, storage_error);
    return storage;
  }
  SB_LOG(ERROR) << "Neither HOME '" << home << "' nor '" << storage
                << "' is writable; Cobalt storage will not persist.";
  LogStorageDecision(home, storage, home, home_error, storage_error);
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
