// SPDX-License-Identifier: GPL-3.0-only
// The vendor CDM crashes on some TVs as soon as it is used (#280). YouTube asks
// for Widevine right after the start, even when no video needs it, so a crash
// there would close the app every time. The first use therefore happens in a
// short-lived second process of this executable.
#ifndef STARBOARD_WEBOS_ARM_WIDEVINE_CE_PROBE_PROCESS_H_
#define STARBOARD_WEBOS_ARM_WIDEVINE_CE_PROBE_PROCESS_H_

#include <errno.h>
#include <signal.h>
#include <spawn.h>
#include <sys/wait.h>
#include <unistd.h>

#include <chrono>
#include <cstdio>
#include <cstring>

extern char** environ;

namespace ytaf_ce {

constexpr char kProbeArgument[] = "--ytaf-widevine-probe";

inline bool IsProbeProcess(int argc, char** argv) {
  return argc == 2 && argv[1] && !std::strcmp(argv[1], kProbeArgument);
}

// The whole job of that process. Returns its exit code, 0 if Widevine works.
// main() must call this before it sets anything else up.
int RunProbeProcess();

// Runs the probe and waits for it. Crashes, hangs and start failures all count
// as "Widevine does not work here".
inline bool ProbeInSeparateProcess(int timeout_ms) {
  using Clock = std::chrono::steady_clock;
  const auto start = Clock::now();
  const auto log = [start](const char* result, int code) {
    const auto ms = std::chrono::duration_cast<std::chrono::milliseconds>(
        Clock::now() - start).count();
    std::fprintf(stderr, "[YTAF media] widevine-ce probe-process %s code=%d ms=%lld\n",
                 result, code, static_cast<long long>(ms));
    std::fflush(stderr);
  };
  char name[] = "cobalt";
  char argument[sizeof(kProbeArgument)];
  std::memcpy(argument, kProbeArgument, sizeof(argument));
  char* const argv[] = {name, argument, nullptr};
  // Undo what the calling thread may have blocked, so the child can be ended.
  posix_spawnattr_t attributes;
  sigset_t none;
  sigemptyset(&none);
  posix_spawnattr_init(&attributes);
  posix_spawnattr_setsigmask(&attributes, &none);
  posix_spawnattr_setflags(&attributes, POSIX_SPAWN_SETSIGMASK);
  pid_t pid = -1;
  const int error = posix_spawn(&pid, "/proc/self/exe", nullptr, &attributes, argv, environ);
  posix_spawnattr_destroy(&attributes);
  if (error != 0) { log("not-started", error); return false; }
  for (;;) {
    int status = 0;
    const pid_t done = waitpid(pid, &status, WNOHANG);
    if (done == pid) {
      if (WIFSIGNALED(status)) { log("crashed", WTERMSIG(status)); return false; }
      log("finished", WEXITSTATUS(status));
      return WIFEXITED(status) && WEXITSTATUS(status) == 0;
    }
    if (done < 0 && errno != EINTR) { log("lost", errno); return false; }
    if (Clock::now() - start > std::chrono::milliseconds(timeout_ms)) {
      kill(pid, SIGKILL);
      while (waitpid(pid, &status, 0) < 0 && errno == EINTR) {}
      log("timed-out", 0);
      return false;
    }
    usleep(10000);
  }
}

}  // namespace ytaf_ce

#endif  // STARBOARD_WEBOS_ARM_WIDEVINE_CE_PROBE_PROCESS_H_
