#ifndef STARBOARD_WEBOS_ARM_STDOUT_LOG_CONFIG_H_
#define STARBOARD_WEBOS_ARM_STDOUT_LOG_CONFIG_H_

#include <fcntl.h>
#include <pwd.h>
#include <sys/stat.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

namespace starboard {
namespace shared {
namespace webos {

// Vendor libraries (for example MStar's audio renderer on webOS 6) can write
// high-frequency diagnostics to stdout on every audio packet. Discard stdout
// by default so /tmp/cobalt-starterless.log retains [YTAF ...], Cobalt, and
// Starboard stderr diagnostics without churning tmpfs.
constexpr char kVolatileStdoutLogMarkerPath[] = "/tmp/ytaf-stdout-log.enable";
// Relative to Cobalt's runtime home directory, matching kSbSystemPathCacheDirectory.
constexpr char kPersistentStdoutLogMarkerName[] =
    "/.cache/ytaf-stdout-log.enable";

struct ProcessLogStreamResult {
  bool stdout_ok = false;
  bool stderr_ok = false;
  int stdout_errno = 0;
  int stderr_errno = 0;
};

inline bool ParseStdoutLogEnv(const char* value) {
  return value && std::strcmp(value, "1") == 0;
}

// Resolves the home directory the same way Starboard's Linux user property
// does: $HOME first, then the passwd entry of the current user.
inline std::string StdoutLogHomeDirectory() {
  const char* home = std::getenv("HOME");
  if (home && *home) return home;
  long buffer_size = ::sysconf(_SC_GETPW_R_SIZE_MAX);
  if (buffer_size <= 0) buffer_size = 16384;
  std::vector<char> buffer(static_cast<size_t>(buffer_size));
  struct passwd entry;
  struct passwd* result = nullptr;
  if (::getpwuid_r(::getuid(), &entry, buffer.data(), buffer.size(),
                   &result) != 0 ||
      !result || !result->pw_dir || !*result->pw_dir) {
    return std::string();
  }
  return result->pw_dir;
}

inline std::string PersistentStdoutLogMarkerPath() {
  const std::string home = StdoutLogHomeDirectory();
  if (home.empty()) return std::string();
  return home + kPersistentStdoutLogMarkerName;
}

// Reads a stdout-capture marker file. Returns false when the file cannot be
// opened so the caller can try the next location. An empty file (e.g. created
// with `touch`) or a leading '1' enables stdout capture; a leading '0'
// explicitly disables it; unrecognized content fails closed to disabled.
inline bool ReadStdoutLogMarker(const char* path, bool* enabled) {
  if (!path || !*path || !enabled) return false;
  FILE* marker = std::fopen(path, "r");
  if (!marker) return false;
  const int value = std::fgetc(marker);
  std::fclose(marker);
  if (value == EOF || value == '\n' || value == '\r' || value == '1') {
    *enabled = true;
  } else {
    *enabled = false;
  }
  return true;
}

// Resolution order: YTAF_STDOUT_LOG, the volatile /tmp marker (a per-boot
// override), the persistent app-cache marker, then the default (discard stdout).
inline bool ReadConfiguredStdoutLogEnabled(const char* volatile_marker,
                                           const char* persistent_marker,
                                           const char** source = nullptr) {
  const char* env = std::getenv("YTAF_STDOUT_LOG");
  if (env) {
    if (source) *source = "YTAF_STDOUT_LOG";
    return ParseStdoutLogEnv(env);
  }
  bool enabled = false;
  if (ReadStdoutLogMarker(volatile_marker, &enabled)) {
    if (source) *source = volatile_marker;
    return enabled;
  }
  if (ReadStdoutLogMarker(persistent_marker, &enabled)) {
    if (source) *source = persistent_marker;
    return enabled;
  }
  if (source) *source = "default";
  return false;
}

// Retains the newest |retained_bytes| of |log_path| in place when |size|
// reaches |max_bytes|, using a fixed 64 KiB buffer (preserving PR #98).
// Returns true when the file was trimmed.
inline bool TrimLogFileIfOversized(const char* log_path,
                                   off_t size,
                                   off_t max_bytes,
                                   off_t retained_bytes) {
  if (!log_path || !*log_path || max_bytes <= 0 || retained_bytes <= 0 ||
      retained_bytes > max_bytes || size < max_bytes) {
    return false;
  }

  const off_t source_start = size - retained_bytes;
  int fd = ::open(log_path, O_RDWR);
  if (fd < 0) return false;

  char buffer[64 * 1024];
  off_t copied = 0;
  while (copied < retained_bytes) {
    const size_t chunk = static_cast<size_t>(
        std::min<off_t>(sizeof(buffer), retained_bytes - copied));
    const ssize_t bytes_read =
        ::pread(fd, buffer, chunk, source_start + copied);
    if (bytes_read <= 0) break;

    ssize_t written = 0;
    while (written < bytes_read) {
      const ssize_t result =
          ::pwrite(fd, buffer + written,
                   static_cast<size_t>(bytes_read - written),
                   copied + written);
      if (result <= 0) {
        ::close(fd);
        return false;
      }
      written += result;
    }
    copied += bytes_read;
  }

  bool trimmed = false;
  if (copied == retained_bytes) {
    trimmed = (::ftruncate(fd, retained_bytes) == 0);
  }
  ::close(fd);
  return trimmed;
}

// Redirects process stdout/stderr directly without introducing a pipe or
// filter thread (preserving PR #98's direct-logging design).
inline ProcessLogStreamResult ConfigureProcessLogStreams(
    const char* log_path,
    bool capture_stdout,
    const char* null_device_path = "/dev/null") {
  ProcessLogStreamResult result;
  if (!log_path || !*log_path) {
    result.stdout_errno = EINVAL;
    result.stderr_errno = EINVAL;
    return result;
  }
  const char* stdout_target =
      capture_stdout ? log_path : (null_device_path ? null_device_path : "/dev/null");
  const char* stdout_mode = capture_stdout ? "a" : "w";

  errno = 0;
  FILE* stdout_log = std::freopen(stdout_target, stdout_mode, stdout);
  if (stdout_log) {
    result.stdout_ok = true;
    if (capture_stdout) {
      std::setvbuf(stdout_log, nullptr, _IOLBF, 0);
    }
  } else {
    result.stdout_errno = errno;
  }

  errno = 0;
  FILE* stderr_log = std::freopen(log_path, "a", stderr);
  if (stderr_log) {
    result.stderr_ok = true;
    // Cobalt 23 logs unsupported modern YouTube selectors in large bursts.
    // Buffer those diagnostics so thousands of small writes cannot starve the
    // real-time PulseAudio thread during playback startup.
    std::setvbuf(stderr_log, nullptr, _IOFBF, 256 * 1024);
  } else {
    result.stderr_errno = errno;
  }
  return result;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_WEBOS_ARM_STDOUT_LOG_CONFIG_H_
