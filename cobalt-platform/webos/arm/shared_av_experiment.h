#ifndef STARBOARD_WEBOS_ARM_SHARED_AV_EXPERIMENT_H_
#define STARBOARD_WEBOS_ARM_SHARED_AV_EXPERIMENT_H_

#include <pwd.h>
#include <unistd.h>

#include <cstddef>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

namespace starboard {
namespace shared {
namespace webos {

// Eligible Opus streams use the shared native backend by default. Explicit
// values retain the diagnostic modes and provide a rollback to the existing
// backend (0). Set the override before starting Cobalt; the first query latches
// it for this process so new players cannot mix two backend policies.
// Environment takes precedence over the
// temporary TV marker used by earlier diagnostic packages.
// 1 = H.264 SDR, 2 = VP9/AV1 UHD SDR, 3 = VP9/AV1 UHD HDR (default).
inline int ParseSharedAvBackendMode(const char* value) {
  if (!value) return 3;
  if (std::strcmp(value, "0") == 0) return 0;
  if (std::strcmp(value, "1") == 0) return 1;
  if (std::strcmp(value, "2") == 0) return 2;
  if (std::strcmp(value, "3") == 0) return 3;
  // An unrecognized explicit override fails closed to the legacy backend.
  return 0;
}

// /tmp is a RAM-backed tmpfs on webOS and is wiped by every cold boot (Quick
// Start+ disabled), so this marker only lasts until the TV is powered off.
constexpr char kVolatileSharedAvMarkerPath[] = "/tmp/ytaf-shared-av.enable";
// Relative to Cobalt's runtime home directory, next to Cobalt's own cache
// directory (kSbSystemPathCacheDirectory is "$HOME/.cache" on the inherited
// Linux port). On webOS, the app process runs with HOME set to the installed
// app directory (e.g. /media/developer/apps/usr/palm/applications/youtube.leanback.v4),
// not the root SSH shell's /home/root.
constexpr char kPersistentSharedAvMarkerName[] = "/.cache/ytaf-shared-av.enable";

// Resolves the home directory the same way Starboard's Linux user property
// does: $HOME first, then the passwd entry of the current user.
inline std::string SharedAvHomeDirectory() {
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

// Persistent marker that survives cold boots. Empty when no home directory can
// be resolved.
inline std::string PersistentSharedAvMarkerPath() {
  const std::string home = SharedAvHomeDirectory();
  if (home.empty()) return std::string();
  return home + kPersistentSharedAvMarkerName;
}

// Reads the first byte of a marker file. Returns false when the file cannot be
// opened so the caller can try the next location. An empty or unrecognized
// marker fails closed to the legacy backend, as before.
inline bool ReadSharedAvMarker(const char* path, int* mode) {
  if (!path || !*path || !mode) return false;
  FILE* marker = std::fopen(path, "r");
  if (!marker) return false;
  const int marker_value = std::fgetc(marker);
  std::fclose(marker);
  const char marker_mode[] = {static_cast<char>(marker_value), '\0'};
  *mode = ParseSharedAvBackendMode(marker_mode);
  return true;
}

// Resolution order: YTAF_SHARED_AV, the volatile /tmp marker (a per-boot
// override), the persistent marker, then the default shared mode. |source|, if
// given, receives a description of the winning input for diagnostics.
inline int ReadConfiguredSharedAvBackendMode(const char* volatile_marker,
                                             const char* persistent_marker,
                                             const char** source = nullptr) {
  const char* value = std::getenv("YTAF_SHARED_AV");
  if (value) {
    if (source) *source = "YTAF_SHARED_AV";
    return ParseSharedAvBackendMode(value);
  }
  int mode = 3;
  if (ReadSharedAvMarker(volatile_marker, &mode)) {
    if (source) *source = volatile_marker;
    return mode;
  }
  if (ReadSharedAvMarker(persistent_marker, &mode)) {
    if (source) *source = persistent_marker;
    return mode;
  }
  if (source) *source = "default";
  return 3;
}

inline int ReadConfiguredSharedAvBackendMode() {
  const std::string persistent = PersistentSharedAvMarkerPath();
  return ReadConfiguredSharedAvBackendMode(kVolatileSharedAvMarkerPath,
                                           persistent.c_str());
}

inline int SharedAvBackendMode() {
  static const int mode = [] {
    const std::string persistent = PersistentSharedAvMarkerPath();
    const char* source = nullptr;
    const int configured = ReadConfiguredSharedAvBackendMode(
        kVolatileSharedAvMarkerPath, persistent.c_str(), &source);
    std::fprintf(stderr, "[YTAF shared A/V] backend mode %d (%s)\n",
                 configured, source ? source : "default");
    return configured;
  }();
  return mode;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_WEBOS_ARM_SHARED_AV_EXPERIMENT_H_
