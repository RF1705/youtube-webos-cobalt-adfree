#include "stdout_log_config.h"

#include <sys/stat.h>
#include <sys/wait.h>
#include <unistd.h>

#include <cassert>
#include <cerrno>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <fstream>
#include <sstream>
#include <string>

namespace {

using starboard::shared::webos::ConfigureProcessLogStreams;
using starboard::shared::webos::PersistentStdoutLogMarkerPath;
using starboard::shared::webos::ProcessLogStreamResult;
using starboard::shared::webos::ReadConfiguredStdoutLogEnabled;
using starboard::shared::webos::TrimLogFileIfOversized;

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
    const ProcessLogStreamResult res =
        ConfigureProcessLogStreams(log_path.c_str(), capture);
    if (!res.stdout_ok || !res.stderr_ok) _exit(11);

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

void TestStreamRedirectionFailures(const std::string& tmp_dir) {
  const std::string missing_log = tmp_dir + "/no-such-dir/cobalt.log";
  const std::string valid_log = tmp_dir + "/stderr-only.log";
  const std::string missing_null = tmp_dir + "/no-such-dir/null";

  // Case A: empty log_path fails with EINVAL without touching streams.
  {
    const ProcessLogStreamResult res = ConfigureProcessLogStreams("", false);
    assert(!res.stdout_ok && !res.stderr_ok);
    assert(res.stdout_errno == EINVAL && res.stderr_errno == EINVAL);
  }

  // Case B: missing parent directory with capture_stdout=false ->
  // stdout (/dev/null) succeeds, stderr fails with ENOENT.
  std::fflush(stdout);
  std::fflush(stderr);
  pid_t pid = ::fork();
  assert(pid >= 0);
  if (pid == 0) {
    const ProcessLogStreamResult res =
        ConfigureProcessLogStreams(missing_log.c_str(), false);
    if (!res.stdout_ok || res.stderr_ok) _exit(20);
    if (res.stderr_errno != ENOENT) _exit(21);
    _exit(0);
  }
  int status = 0;
  assert(::waitpid(pid, &status, 0) == pid);
  assert(WIFEXITED(status) && WEXITSTATUS(status) == 0);

  // Case C: missing parent directory with capture_stdout=true ->
  // both stdout and stderr fail with ENOENT.
  std::fflush(stdout);
  std::fflush(stderr);
  pid = ::fork();
  assert(pid >= 0);
  if (pid == 0) {
    const ProcessLogStreamResult res =
        ConfigureProcessLogStreams(missing_log.c_str(), true);
    if (res.stdout_ok || res.stderr_ok) _exit(22);
    if (res.stdout_errno != ENOENT || res.stderr_errno != ENOENT) _exit(23);
    _exit(0);
  }
  assert(::waitpid(pid, &status, 0) == pid);
  assert(WIFEXITED(status) && WEXITSTATUS(status) == 0);

  // Case D: stdout redirect fails while stderr succeeds -> reported cleanly,
  // and warning can be logged on stderr.
  std::fflush(stdout);
  std::fflush(stderr);
  pid = ::fork();
  assert(pid >= 0);
  if (pid == 0) {
    const ProcessLogStreamResult res = ConfigureProcessLogStreams(
        valid_log.c_str(), false, missing_null.c_str());
    if (res.stdout_ok || !res.stderr_ok) _exit(24);
    if (res.stdout_errno != ENOENT) _exit(25);
    std::fprintf(stderr,
                 "[YTAF log] warning: failed to redirect stdout (errno=%d)\n",
                 res.stdout_errno);
    std::fflush(stderr);
    _exit(0);
  }
  assert(::waitpid(pid, &status, 0) == pid);
  assert(WIFEXITED(status) && WEXITSTATUS(status) == 0);
  const std::string contents = ReadFile(valid_log);
  assert(contents.find("failed to redirect stdout") != std::string::npos);
  ::unlink(valid_log.c_str());
}

void RunRotationChild(const std::string& log_path, bool capture_stdout) {
  std::fflush(stdout);
  std::fflush(stderr);
  const pid_t pid = ::fork();
  assert(pid >= 0);
  if (pid == 0) {
    constexpr off_t kMaxBytes = 4096;
    constexpr off_t kRetainedBytes = 2048;

    const ProcessLogStreamResult res =
        ConfigureProcessLogStreams(log_path.c_str(), capture_stdout);
    if (!res.stdout_ok || !res.stderr_ok) _exit(30);

    // Emit > kMaxBytes of distinguishable records.
    for (int i = 0; i < 120; ++i) {
      std::fprintf(stderr, "[YTAF rot] stderr-rec-%04d-padding-0123456789\n",
                   i);
      std::printf("stdout-rec-%04d-padding-0123456789\n", i);
    }

    if (capture_stdout) flockfile(stdout);
    flockfile(stderr);
    if (capture_stdout) std::fflush(stdout);
    std::fflush(stderr);

    struct stat st{};
    if (::stat(log_path.c_str(), &st) != 0 || st.st_size < kMaxBytes) _exit(31);
    if (!TrimLogFileIfOversized(log_path.c_str(), st.st_size, kMaxBytes,
                                kRetainedBytes)) {
      _exit(32);
    }
    if (::stat(log_path.c_str(), &st) != 0 || st.st_size != kRetainedBytes) {
      _exit(33);
    }

    funlockfile(stderr);
    if (capture_stdout) funlockfile(stdout);

    // Subsequent writes must continue appending cleanly after truncation.
    std::fprintf(stderr, "[YTAF rot] post-trim-stderr-sentinel\n");
    std::printf("post-trim-stdout-sentinel\n");
    if (capture_stdout) std::fflush(stdout);
    std::fflush(stderr);
    _exit(0);
  }

  int status = 0;
  assert(::waitpid(pid, &status, 0) == pid);
  assert(WIFEXITED(status) && WEXITSTATUS(status) == 0);
}

void TestLogTrimmingAndRotation(const std::string& tmp_dir) {
  // Default mode (stdout discarded): trim keeps newest stderr tail, discards
  // stdout, and appends cleanly after trim.
  const std::string default_log = tmp_dir + "/rotate-default.log";
  RunRotationChild(default_log, false);
  const std::string default_contents = ReadFile(default_log);
  assert(default_contents.find("stderr-rec-0000") == std::string::npos);
  assert(default_contents.find("stderr-rec-0119") != std::string::npos);
  assert(default_contents.find("post-trim-stderr-sentinel") !=
         std::string::npos);
  assert(default_contents.find("stdout-rec-") == std::string::npos);
  assert(default_contents.find("post-trim-stdout-sentinel") ==
         std::string::npos);
  ::unlink(default_log.c_str());

  // Opt-in mode (stdout captured): trim keeps newest tail of combined log and
  // appends both stdout and stderr cleanly after trim.
  const std::string captured_log = tmp_dir + "/rotate-captured.log";
  RunRotationChild(captured_log, true);
  const std::string captured_contents = ReadFile(captured_log);
  assert(captured_contents.find("stderr-rec-0000") == std::string::npos);
  assert(captured_contents.find("stderr-rec-0119") != std::string::npos);
  assert(captured_contents.find("stdout-rec-0119") != std::string::npos);
  assert(captured_contents.find("post-trim-stderr-sentinel") !=
         std::string::npos);
  assert(captured_contents.find("post-trim-stdout-sentinel") !=
         std::string::npos);
  ::unlink(captured_log.c_str());
}

void TestBufferedStderrBehavior(const std::string& tmp_dir) {
  const std::string buffered_log = tmp_dir + "/buffered-stderr.log";
  std::fflush(stdout);
  std::fflush(stderr);
  const pid_t pid = ::fork();
  assert(pid >= 0);
  if (pid == 0) {
    const ProcessLogStreamResult res =
        ConfigureProcessLogStreams(buffered_log.c_str(), false);
    if (!res.stdout_ok || !res.stderr_ok) _exit(40);

    // Simulate non-fatal SbLog writes (no per-line fflush): small writes must
    // remain buffered in the 256 KiB _IOFBF buffer.
    std::fprintf(stderr, "buffered-sblog-info-line\n");
    std::fprintf(stderr, "buffered-sblog-warning-line\n");
    std::fprintf(stderr, "buffered-sblog-error-line\n");

    struct stat before_flush{};
    if (::stat(buffered_log.c_str(), &before_flush) != 0) _exit(41);
    if (before_flush.st_size != 0) _exit(42);

    // Simulate trimmer-thread flush, SbLogFlush(), or kSbLogPriorityFatal.
    std::fflush(stderr);
    struct stat after_flush{};
    if (::stat(buffered_log.c_str(), &after_flush) != 0) _exit(43);
    if (after_flush.st_size == 0) _exit(44);
    _exit(0);
  }

  int status = 0;
  assert(::waitpid(pid, &status, 0) == pid);
  assert(WIFEXITED(status) && WEXITSTATUS(status) == 0);
  const std::string contents = ReadFile(buffered_log);
  assert(contents.find("buffered-sblog-info-line") != std::string::npos);
  assert(contents.find("buffered-sblog-warning-line") != std::string::npos);
  assert(contents.find("buffered-sblog-error-line") != std::string::npos);
  ::unlink(buffered_log.c_str());
}

}  // namespace

int main() {
  char tmpl[] = "/tmp/ytaf-stdout-log-test-XXXXXX";
  char* dir = ::mkdtemp(tmpl);
  assert(dir != nullptr);
  const std::string tmp_dir(dir);

  TestMarkerConfigAndPrecedence(tmp_dir);
  TestStreamRedirection(tmp_dir);
  TestStreamRedirectionFailures(tmp_dir);
  TestLogTrimmingAndRotation(tmp_dir);
  TestBufferedStderrBehavior(tmp_dir);

  ::rmdir((tmp_dir + "/home/.cache").c_str());
  ::rmdir((tmp_dir + "/home").c_str());
  ::rmdir(tmp_dir.c_str());

  std::printf("stdout-log-config tests passed\n");
  return 0;
}
