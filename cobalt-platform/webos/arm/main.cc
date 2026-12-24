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
#include "starboard/webos/arm/widevine_cdm_probe.h"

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
  // Explicit cold-launch switch for testing the genuine EME path with real
  // content. No ordinary launch reports the experimental PlayReady capability.
  // Never enable it in inherited environment or ordinary preload.
  unsetenv("YTAF_PLAYREADY_EME_TEST");
  unsetenv("YTAF_WIDEVINE_CE_EME");
  unsetenv("YTAF_WIDEVINE_SVP40");
  for (int i = 1; i < argc; ++i) {
    if (argv[i] && starboard::shared::webos::WebosIsWidevineSvp40(argv[i])) {
      setenv("YTAF_WIDEVINE_SVP40", "1", 1);
      std::fprintf(stderr, "[YTAF media] Widevine SVP 4.0 video requested\n");
      break;
    }
  }
  for (int i = 1; !std::getenv("YTAF_WIDEVINE_SVP40") && i < argc; ++i) {
    if (argv[i] && starboard::shared::webos::WebosIsWidevineCeEme(argv[i])) {
      setenv("YTAF_WIDEVINE_CE_EME", "1", 1);
      std::fprintf(stderr, "[YTAF media] widevine-ce software-output EME enabled; hardware-secure output unavailable\n");
      std::fflush(stderr);
      break;
    }
  }
  for (int i = 1; i < argc; ++i) {
    if (!std::getenv("YTAF_WIDEVINE_SVP40") && !std::getenv("YTAF_WIDEVINE_CE_EME") && argv[i] && starboard::shared::webos::WebosIsPlayReadyEmeTest(argv[i])) {
      setenv("YTAF_PLAYREADY_EME_TEST", "1", 1);
      std::fprintf(stderr, "[YTAF media] playready-eme explicit session integration test; protected playback unavailable\n");
      std::fflush(stderr);
      break;
    }
  }
  // A deliberate cold launch runs the vendor CDM in the actual app process,
  // then exits without starting Cobalt or changing playback capabilities.
  for (int i = 1; i < argc; ++i) {
    if (!argv[i]) continue;
    using starboard::shared::webos::DrmInitTestMode;
    auto widevine = starboard::shared::webos::WebosGetWidevineInitTestMode(argv[i]);
    auto playready = starboard::shared::webos::WebosGetPlayReadyInitTestMode(argv[i]);
    bool playready_session =
        starboard::shared::webos::WebosIsPlayReadySessionTest(argv[i]);
    if (std::strcmp(argv[i], "--ytaf-playready-session-test") == 0)
      playready_session = true;
    else if (std::strcmp(argv[i], "--ytaf-widevine-init-test") == 0)
      widevine = DrmInitTestMode::kHardwareSecure;
    else if (std::strcmp(argv[i], "--ytaf-widevine-init-test=cdm-only") == 0)
      widevine = DrmInitTestMode::kCdmOnly;
    else if (std::strcmp(argv[i], "--ytaf-playready-init-test") == 0)
      playready = DrmInitTestMode::kHardwareSecure;
    else if (std::strcmp(argv[i], "--ytaf-playready-init-test=cdm-only") == 0)
      playready = DrmInitTestMode::kCdmOnly;
    if ((widevine != DrmInitTestMode::kNone && playready != DrmInitTestMode::kNone) ||
        (playready_session && (widevine != DrmInitTestMode::kNone ||
                               playready != DrmInitTestMode::kNone))) {
      std::fprintf(stderr, "[YTAF media] drm-init ambiguous-test-request\n");
      std::fflush(stderr);
      return 4;
    }
    if (playready_session || widevine != DrmInitTestMode::kNone ||
        playready != DrmInitTestMode::kNone) {
      const bool use_playready = playready != DrmInitTestMode::kNone;
      const auto mode = use_playready ? playready : widevine;
      // Also bound the test if a synchronous vendor call becomes stuck.
      alarm(20);
      int result;
      const char* tag;
      if (playready_session) {
        tag = "playready-session";
        result = starboard::shared::webos::RunPlayReadyCdmSessionTest(stderr);
      } else if (use_playready) {
        tag = "playready-init";
        result = starboard::shared::webos::RunPlayReadyCdmInitTest(
            stderr, "/usr/lib/libplayreadycdm.so", 5000,
            mode == DrmInitTestMode::kHardwareSecure);
      } else {
        tag = "widevine-init";
        result = starboard::shared::webos::RunWidevineCdmInitTest(
            stderr, "/usr/lib/libwvcdm_shared.so", 5000,
            mode == DrmInitTestMode::kHardwareSecure);
      }
      std::fprintf(stderr, "[YTAF media] %s exit-code=%d\n", tag, result);
      std::fflush(stderr);
      alarm(0);
      return result;
    }
  }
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
             "/usr/lib/libwidevine_ce_cdm_shared.so",
             "/usr/lib/libwvcdm_shared.so",
             "/usr/lib/svp/libwidevine-modular_decryptor.so"}) {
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
