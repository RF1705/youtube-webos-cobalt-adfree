#include <time.h>

#include <algorithm>
#include <cerrno>
#include <cstdlib>
#include <cstdio>
#include <cstring>
#include <thread>
#include <vector>

#include <fcntl.h>
#include <sys/resource.h>
#include <sys/stat.h>
#include <unistd.h>

#include "starboard/configuration.h"
#include "starboard/shared/signal/crash_signals.h"
#include "starboard/shared/signal/debug_signals.h"
#include "starboard/shared/signal/suspend_signals.h"
#include "starboard/shared/starboard/link_receiver.h"
#include "starboard/webos/arm/application_sdl.h"
#include "starboard/webos/arm/drm_library_probe.h"
#include "starboard/webos/arm/launch_parameters.h"
#include "starboard/webos/arm/stdout_log_config.h"
#if SB_API_VERSION >= 14
#include "starboard/webos/arm/widevine_ce/probe_process.h"
#endif

namespace {

void ApplySystemLocale() {
  if (std::getenv("LANG")) {
    return;
  }
  FILE* pipe = popen(
      "luna-send-pub -n 1 luna://com.webos.settingsservice/getSystemSettings "
      "'{\"keys\":[\"localeInfo\"]}' 2>/dev/null",
      "r");
  if (!pipe) {
    return;
  }
  char reply[4096];
  const size_t size = std::fread(reply, 1, sizeof(reply) - 1, pipe);
  pclose(pipe);
  reply[size] = '\0';
  const char* ui = std::strstr(reply, "\"UI\"");
  const char* begin = ui ? std::strchr(ui + 4, '"') : nullptr;
  const char* end = begin ? std::strchr(begin + 1, '"') : nullptr;
  if (!end || end - begin <= 1 || end - begin >= 32) {
    return;
  }
  char locale[48];
  const int length = static_cast<int>(end - begin - 1);
  std::snprintf(locale, sizeof(locale), "%.*s.UTF-8", length, begin + 1);
  std::replace(locale, locale + length, '-', '_');
  setenv("LANG", locale, 1);
  std::fprintf(stderr, "Using webOS UI locale %s\n", locale);
}

}

extern "C" SB_EXPORT_PLATFORM int main(int argc, char** argv) {
  // A child of the running app that only tries out the TV's Widevine library.
  // It shares the app's log and must not run any exit handlers.
#if SB_API_VERSION >= 14  // Older Cobalt builds have no Widevine backend.
  if (ytaf_ce::IsProbeProcess(argc, argv)) _exit(ytaf_ce::RunProbeProcess());
#endif

  // Core dumps can consume hundreds of MiB on storage-constrained TVs.
  // Allow explicit opt-in for crash diagnosis before starting Cobalt.
  const char* enable_core_dumps = std::getenv("YTAF_ENABLE_CORE_DUMPS");
  int core_limit_errno = 0;
  if (!enable_core_dumps || std::strcmp(enable_core_dumps, "1") != 0) {
    const struct rlimit core_limit = {0, 0};
    if (setrlimit(RLIMIT_CORE, &core_limit) != 0) {
      core_limit_errno = errno;
    }
  }

  // webOS exposes its system PulseAudio server here.  XDG_RUNTIME_DIR points
  // at the compositor runtime owned by root, so libpulse cannot discover the
  // socket automatically and would otherwise fall back to the incompatible
  // raw ALSA device.
  setenv("PULSE_SERVER", "unix:/var/run/pulse/native", 1);

  // Keep Cobalt diagnostics bounded. /tmp is memory-backed on webOS, so an
  // unbounded append-only log can otherwise consume the complete tmpfs during
  // a long-running session. Once the log reaches 16 MiB, retain the newest
  // 8 MiB and continue appending.
  constexpr off_t kMaxLogBytes = 16 * 1024 * 1024;
  constexpr off_t kRetainedLogBytes = 8 * 1024 * 1024;
  const char* log_path = "/tmp/cobalt-starterless.log";

  struct stat log_stat;
  if (stat(log_path, &log_stat) == 0) {
    starboard::shared::webos::TrimLogFileIfOversized(
        log_path, log_stat.st_size, kMaxLogBytes, kRetainedLogBytes);
  }

  const std::string persistent_stdout_marker =
      starboard::shared::webos::PersistentStdoutLogMarkerPath();
  const char* stdout_source = nullptr;
  const bool capture_stdout =
      starboard::shared::webos::ReadConfiguredStdoutLogEnabled(
          starboard::shared::webos::kVolatileStdoutLogMarkerPath,
          persistent_stdout_marker.c_str(), &stdout_source);
  const starboard::shared::webos::ProcessLogStreamResult stream_result =
      starboard::shared::webos::ConfigureProcessLogStreams(log_path,
                                                           capture_stdout);
  const bool flush_stdout = capture_stdout && stream_result.stdout_ok;
  const bool flush_stderr = stream_result.stderr_ok;

  if (flush_stderr || flush_stdout) {
    std::thread([log_path, kMaxLogBytes, kRetainedLogBytes, flush_stdout,
                 flush_stderr]() {
      while (true) {
        sleep(1);
        if (flush_stdout) {
          flockfile(stdout);
        }
        if (flush_stderr) {
          flockfile(stderr);
        }
        if (flush_stdout) {
          std::fflush(stdout);
        }
        if (flush_stderr) {
          std::fflush(stderr);
        }

        struct stat current_stat;
        if (stat(log_path, &current_stat) == 0 &&
            current_stat.st_size >= kMaxLogBytes) {
          starboard::shared::webos::TrimLogFileIfOversized(
              log_path, current_stat.st_size, kMaxLogBytes, kRetainedLogBytes);
        }

        if (flush_stderr) {
          funlockfile(stderr);
        }
        if (flush_stdout) {
          funlockfile(stdout);
        }
      }
    }).detach();
  }

  if (core_limit_errno != 0) {
    std::fprintf(stderr, "[YTAF log] warning: failed to disable core dumps (errno=%d)\n",
                 core_limit_errno);
  }

  if (stream_result.stderr_ok) {
    std::fprintf(stderr, "\n=== Cobalt starterless process started ===\n");
    std::fprintf(stderr, "[YTAF log] stdout %s (%s)\n",
                 capture_stdout ? "captured" : "discarded",
                 stdout_source ? stdout_source : "default");
    // Read-only, from the actual application jail (not the SSH root shell).
    // Do not load the CDM, create sessions or advertise support here.
    using starboard::shared::webos::ProbeDrmLibrary;
    for (const char* path : {
             "/usr/lib/libwidevine_ce_cdm_shared.so"}) {
      std::fprintf(stderr, "[YTAF media] drm-library %s %s\n", path,
                   ProbeDrmLibrary(path));
    }
    std::fflush(stderr);
    if (!stream_result.stdout_ok) {
      std::fprintf(stderr,
                   "[YTAF log] warning: failed to redirect stdout (errno=%d)\n",
                   stream_result.stdout_errno);
    }
  }

  ApplySystemLocale();
  tzset();
  starboard::shared::signal::InstallCrashSignalHandlers();
  starboard::shared::signal::InstallDebugSignalHandlers();
  starboard::shared::signal::InstallSuspendSignalHandlers();

  starboard::shared::webos::ApplicationSdl application;
  std::vector<std::string> launch_args;
  launch_args.emplace_back(argv[0]);
  bool preload = false;
  std::string launch_url;
  for (int i = 1; i < argc; ++i) {
    if (argv[i] && argv[i][0] == '{') {
      if (starboard::shared::webos::WebosIsPreload(argv[i])) {
        preload = true;
      }
      const std::string target =
          starboard::shared::webos::WebosLaunchUrl(argv[i]);
      if (!target.empty()) launch_url = target;
      continue;
    }
    if (argv[i]) launch_args.emplace_back(argv[i]);
  }
#if SB_API_VERSION >= 14
  constexpr bool kSupportsPositionalUrl = true;
#else
  constexpr bool kSupportsPositionalUrl = false;
#endif
  starboard::shared::webos::WebosAddLaunchSwitches(
      launch_args, preload, launch_url, kSupportsPositionalUrl);
  if (preload) {
    std::fprintf(stderr, "Translating webOS hidden preload launch.\n");
  }
  if (!launch_url.empty()) {
    std::fprintf(stderr, "Applying webOS initial content target.\n");
  }
  // Keep the strings alive and unchanged for the entire application run.
  std::vector<char*> cobalt_argv;
  for (std::string& arg : launch_args) cobalt_argv.push_back(&arg[0]);
  int result = 0;
  {
    starboard::shared::starboard::LinkReceiver receiver(&application);
    result = application.Run(static_cast<int>(cobalt_argv.size()),
                             cobalt_argv.data());
  }

  starboard::shared::signal::UninstallSuspendSignalHandlers();
  starboard::shared::signal::UninstallDebugSignalHandlers();
  starboard::shared::signal::UninstallCrashSignalHandlers();
  return result;
}
