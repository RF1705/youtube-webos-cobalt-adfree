#include "stdout_log_config.h"

#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include <cassert>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>

namespace {

using starboard::shared::webos::ConfigureProcessLogStreams;
using starboard::shared::webos::PersistentStdoutLogMarkerPath;
using starboard::shared::webos::ReadConfiguredStdoutLogEnabled;

struct ScopedEnv {
  explicit ScopedEnv(const char* name) : name_(name) {
    const char* current = std::getenv(name);
    if (current) {
      had_value_ = true;
      old_value_ = current;
    }
  }
  ~ScopedEnv() {
    if (had_value_) {
      setenv(name_, old_value_.c_str(), 1);
    } else {
      unsetenv(name_);
    }
  }
  const char* name_;
  bool had_value_ = false;
  std::string old_value_;
};

void WriteFile(const std::string& path, const std::string& content) {
  std::ofstream out(path.c_str(), std::ios::binary | std::ios::trunc);
  assert(out.good());
  out.write(content.data(), static_cast<std::streamsize>(content.size()));
  out.close();
  assert(out.good());
}

std::string ReadFile(const std::string& path) {
  std::ifstream in(path.c_str(), std::ios::binary);
  assert(in.good());
  std::ostringstream ss;
  ss << in.rdbuf();
  return ss.str();
}

void RunRedirectionChild(const std::string& log_path,
                         const std::string& volatile_marker,
                         const std::string& persistent_marker,
                         bool expect_stdout_captured) {
  std::fflush(stdout);
  std::fflush(stderr);
  const pid_t pid = ::fork();
  assert(pid >= 0);
  if (pid == 0) {
    const char* source = nullptr;
    const bool capture = ReadConfiguredStdoutLogEnabled(
        volatile_marker.c_str(), persistent_marker.c_str(), &source);
    if (capture != expect_stdout_captured) _exit(10);
    if (!ConfigureProcessLogStreams(log_path.c_str(), capture)) _exit(11);

    if (!expect_stdout_captured) {
      struct stat null_stat{};
      struct stat out_stat{};
      if (::stat("/dev/null", &null_stat) != 0) _exit(12);
      if (::fstat(STDOUT_FILENO, &out_stat) != 0) _exit(13);
      if (null_stat.st_dev != out_stat.st_dev ||
          null_stat.st_rdev != out_stat.st_rdev) {
        _exit(14);
      }
    }

    const char vendor_stdio[] =
        "MS_OMX_ARenderer_SetParameter: Media Sync OMX_IndexArenderPause "
        "bPause = 0x0\n";
    const char vendor_raw[] = "raw-stdout-vendor-line\n";
    const char app_stderr[] = "[YTAF shared A/V] stderr diagnostic line\n";
    const char sb_raw[] = "raw-stderr-sblog-line\n";

    std::printf("%s", vendor_stdio);
    std::fflush(stdout);
    if (::write(STDOUT_FILENO, vendor_raw, sizeof(vendor_raw) - 1) < 0) {
      _exit(15);
    }

    std::fprintf(stderr, "%s", app_stderr);
    std::fflush(stderr);
    if (::write(STDERR_FILENO, sb_raw, sizeof(sb_raw) - 1) < 0) {
      _exit(16);
    }
    _exit(0);
  }

  int status = 0;
  assert(::waitpid(pid, &status, 0) == pid);
  assert(WIFEXITED(status));
  assert(WEXITSTATUS(status) == 0);
}

void TestMarkerConfigAndPrecedence(const std::string& tmp_dir) {
  ScopedEnv env_guard("YTAF_STDOUT_LOG");
  ScopedEnv home_guard("HOME");
  unsetenv("YTAF_STDOUT_LOG");

  const std::string home_dir = tmp_dir + "/home";
  const std::string cache_dir = home_dir + "/.cache";
  assert(::mkdir(home_dir.c_str(), 0755) == 0);
  assert(::mkdir(cache_dir.c_str(), 0755) == 0);
  setenv("HOME", home_dir.c_str(), 1);

  const std::string persistent_marker = PersistentStdoutLogMarkerPath();
  assert(persistent_marker == cache_dir + "/ytaf-stdout-log.enable");
  const std::string volatile_marker = tmp_dir + "/ytaf-stdout-log.enable";

  // Default: discard stdout.
  const char* source = nullptr;
  assert(!ReadConfiguredStdoutLogEnabled(volatile_marker.c_str(),
                                         persistent_marker.c_str(), &source));
  assert(source && std::strcmp(source, "default") == 0);

  // Persistent marker with '1' enables stdout capture.
  WriteFile(persistent_marker, "1\n");
  assert(ReadConfiguredStdoutLogEnabled(volatile_marker.c_str(),
                                        persistent_marker.c_str(), &source));
  assert(source && persistent_marker == source);

  // Volatile marker with '0' overrides persistent marker.
  WriteFile(volatile_marker, "0\n");
  assert(!ReadConfiguredStdoutLogEnabled(volatile_marker.c_str(),
                                         persistent_marker.c_str(), &source));
  assert(source && volatile_marker == source);

  // Empty volatile marker (e.g. `touch`) enables stdout capture.
  WriteFile(volatile_marker, "");
  assert(ReadConfiguredStdoutLogEnabled(volatile_marker.c_str(),
                                        persistent_marker.c_str(), &source));
  assert(source && volatile_marker == source);

  // Unrecognized marker content fails closed.
  WriteFile(volatile_marker, "yes\n");
  assert(!ReadConfiguredStdoutLogEnabled(volatile_marker.c_str(),
                                         persistent_marker.c_str(), &source));
  assert(source && volatile_marker == source);

  // Removing volatile marker falls back to persistent marker.
  assert(::unlink(volatile_marker.c_str()) == 0);
  assert(ReadConfiguredStdoutLogEnabled(volatile_marker.c_str(),
                                        persistent_marker.c_str(), &source));
  assert(source && persistent_marker == source);

  // YTAF_STDOUT_LOG environment variable takes highest precedence.
  setenv("YTAF_STDOUT_LOG", "0", 1);
  assert(!ReadConfiguredStdoutLogEnabled(volatile_marker.c_str(),
                                         persistent_marker.c_str(), &source));
  assert(source && std::strcmp(source, "YTAF_STDOUT_LOG") == 0);

  WriteFile(volatile_marker, "0\n");
  setenv("YTAF_STDOUT_LOG", "1", 1);
  assert(ReadConfiguredStdoutLogEnabled(volatile_marker.c_str(),
                                        persistent_marker.c_str(), &source));
  assert(source && std::strcmp(source, "YTAF_STDOUT_LOG") == 0);

  // Unrecognized env value fails closed.
  setenv("YTAF_STDOUT_LOG", "true", 1);
  assert(!ReadConfiguredStdoutLogEnabled(volatile_marker.c_str(),
                                         persistent_marker.c_str(), &source));
  assert(source && std::strcmp(source, "YTAF_STDOUT_LOG") == 0);

  ::unlink(volatile_marker.c_str());
  ::unlink(persistent_marker.c_str());
}

void TestStreamRedirection(const std::string& tmp_dir) {
  ScopedEnv env_guard("YTAF_STDOUT_LOG");
  unsetenv("YTAF_STDOUT_LOG");

  const std::string volatile_marker = tmp_dir + "/redir-volatile.enable";
  const std::string persistent_marker = tmp_dir + "/redir-persistent.enable";

  // 1. Default mode: stdout goes to /dev/null, stderr goes to bounded log file.
  const std::string default_log = tmp_dir + "/default.log";
  RunRedirectionChild(default_log, volatile_marker, persistent_marker, false);
  const std::string default_contents = ReadFile(default_log);
  assert(default_contents.find("OMX_IndexArenderPause") == std::string::npos);
  assert(default_contents.find("raw-stdout-vendor-line") == std::string::npos);
  assert(default_contents.find("[YTAF shared A/V] stderr diagnostic line") !=
         std::string::npos);
  assert(default_contents.find("raw-stderr-sblog-line") != std::string::npos);

  // 2. Opt-in marker enabled: both stdout and stderr write to the same log.
  WriteFile(volatile_marker, "1\n");
  const std::string enabled_log = tmp_dir + "/enabled.log";
  RunRedirectionChild(enabled_log, volatile_marker, persistent_marker, true);
  const std::string enabled_contents = ReadFile(enabled_log);
  assert(enabled_contents.find("OMX_IndexArenderPause") != std::string::npos);
  assert(enabled_contents.find("raw-stdout-vendor-line") != std::string::npos);
  assert(enabled_contents.find("[YTAF shared A/V] stderr diagnostic line") !=
         std::string::npos);
  assert(enabled_contents.find("raw-stderr-sblog-line") != std::string::npos);

  ::unlink(volatile_marker.c_str());
  ::unlink(default_log.c_str());
  ::unlink(enabled_log.c_str());
}

}  // namespace

int main() {
  char tmpl[] = "/tmp/ytaf-stdout-log-test-XXXXXX";
  char* dir = ::mkdtemp(tmpl);
  assert(dir != nullptr);
  const std::string tmp_dir(dir);

  TestMarkerConfigAndPrecedence(tmp_dir);
  TestStreamRedirection(tmp_dir);

  ::rmdir((tmp_dir + "/home/.cache").c_str());
  ::rmdir((tmp_dir + "/home").c_str());
  ::rmdir(tmp_dir.c_str());

  std::printf("stdout-log-config tests passed\n");
  return 0;
}
