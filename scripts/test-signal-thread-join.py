#!/usr/bin/env python3
"""Host regression test for SignalHandlerThread against real starboard::Thread.

Compiles Cobalt 23.lts.6's real starboard/common/{thread,semaphore,mutex,
condition_variable}.cc, starboard/shared/pthread/*, starboard/shared/posix/*,
and the patched starboard/shared/signal/suspend_signals.cc with SB_DCHECK and
UBSan active, then exercises normal teardown, early exit, self-join, and
concurrent shutdown in isolated forked processes.
"""

import argparse
import os
from pathlib import Path
import shutil
import subprocess
import tempfile

REPO_ROOT = Path(__file__).resolve().parent.parent
DEFAULT_COBALT_ROOT = REPO_ROOT / "workdir" / "cobalt-23.lts.6"
PATCH_PATH = (
    REPO_ROOT
    / "cobalt-platform"
    / "cobalt-23.lts.6-webos-signal-thread-join.patch"
)

REAL_STRICT_SOURCES = [
    "starboard/common/condition_variable.cc",
    "starboard/common/mutex.cc",
    "starboard/common/semaphore.cc",
    "starboard/common/thread.cc",
]

REAL_UPSTREAM_PTHREAD_SOURCES = [
    "starboard/shared/posix/thread_sleep.cc",
    "starboard/shared/posix/time_get_monotonic_now.cc",
    "starboard/shared/posix/time_get_now.cc",
    "starboard/shared/pthread/condition_variable_broadcast.cc",
    "starboard/shared/pthread/condition_variable_create.cc",
    "starboard/shared/pthread/condition_variable_destroy.cc",
    "starboard/shared/pthread/condition_variable_signal.cc",
    "starboard/shared/pthread/condition_variable_wait.cc",
    "starboard/shared/pthread/condition_variable_wait_timed.cc",
    "starboard/shared/pthread/mutex_acquire.cc",
    "starboard/shared/pthread/mutex_acquire_try.cc",
    "starboard/shared/pthread/mutex_create.cc",
    "starboard/shared/pthread/mutex_destroy.cc",
    "starboard/shared/pthread/mutex_release.cc",
    "starboard/shared/pthread/thread_create.cc",
    "starboard/shared/pthread/thread_detach.cc",
    "starboard/shared/pthread/thread_get_current.cc",
    "starboard/shared/pthread/thread_is_equal.cc",
    "starboard/shared/pthread/thread_join.cc",
    "starboard/shared/pthread/thread_yield.cc",
]

APPLICATION_STUB_HEADER = r"""
#ifndef STARBOARD_SHARED_STARBOARD_APPLICATION_H_
#define STARBOARD_SHARED_STARBOARD_APPLICATION_H_

namespace starboard {
namespace shared {
namespace starboard {

class Application {
 public:
  static Application* Get() {
    static Application instance;
    return &instance;
  }

  void Focus(void*, void (*)(void*)) {}
  void Stop(int) {}
  void Unpause(void*, void (*)(void*)) {}
  void InjectLowMemoryEvent() {}
};

}  // namespace starboard
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_SHARED_STARBOARD_APPLICATION_H_
"""

HOST_CONFIG_HEADER = r"""
#ifndef YTAF_HOST_CONFIGURATION_PUBLIC_H_
#define YTAF_HOST_CONFIGURATION_PUBLIC_H_

#define SB_API_VERSION 14
#define SB_IS_LITTLE_ENDIAN 1
#define SB_IS_BIG_ENDIAN 0
#define SB_HAS_CROSS_CORE_SCHEDULER 1

#if defined(__x86_64__) || defined(__aarch64__) || defined(__LP64__)
#if defined(__aarch64__)
#define SB_IS_ARCH_ARM64 1
#else
#define SB_IS_ARCH_X64 1
#endif
#define SB_IS_64_BIT 1
#define SB_SIZE_OF_POINTER 8
#define SB_SIZE_OF_LONG 8
#else
#if defined(__arm__)
#define SB_IS_ARCH_ARM 1
#else
#define SB_IS_ARCH_X86 1
#endif
#define SB_IS_32_BIT 1
#define SB_SIZE_OF_POINTER 4
#define SB_SIZE_OF_LONG 4
#endif

#define SB_SIZE_OF_CHAR 1
#define SB_SIZE_OF_SHORT 2
#define SB_SIZE_OF_INT 4
#define SB_SIZE_OF_LLONG 8
#define SB_SIZE_OF_FLOAT 4
#define SB_SIZE_OF_DOUBLE 8
#define SB_SIZE_OF_ENUM 4

#include "starboard/linux/x64x11/configuration_public.h"

#endif  // YTAF_HOST_CONFIGURATION_PUBLIC_H_
"""

HARNESS_SOURCE = r"""
#include <errno.h>
#include <pthread.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <time.h>
#include <unistd.h>

#include <atomic>
#include <cassert>
#include <cstdarg>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <functional>
#include <iostream>
#include <thread>
#include <vector>

#include "starboard/common/log.h"
#include "starboard/common/thread.h"
#include "starboard/shared/pthread/thread_create_priority.h"
#include "starboard/shared/signal/suspend_signals.h"
#include "starboard/shared/starboard/application.h"
#include "starboard/system.h"
#include "starboard/thread.h"
#include "starboard/time.h"

// Minimal Starboard runtime boundary hooks so the unmodified Starboard Thread,
// Semaphore, Mutex, ConditionVariable, and patched suspend_signals.cc link and
// enforce real SB_DCHECK fatal aborts.
namespace starboard {
namespace logging {

SbLogPriority GetMinLogLevel() {
  return SB_LOG_WARNING;
}

void Break() {
  std::abort();
}

LogMessage::LogMessage(const char* file, int line, SbLogPriority priority)
    : priority_(priority), message_start_(0), file_(file), line_(line) {
  stream_ << "[" << file_ << "(" << line_ << ")] ";
}

LogMessage::~LogMessage() {
  if (priority_ >= SB_LOG_FATAL) {
    const std::string text = stream_.str();
    std::fwrite(text.data(), 1, text.size(), stderr);
    std::fputc('\n', stderr);
    std::fflush(stderr);
    std::abort();
  }
}

std::ostream& LogMessage::stream() {
  return stream_;
}

LogMessageVoidify::LogMessageVoidify() = default;
void LogMessageVoidify::operator&(std::ostream&) {}

}  // namespace logging

namespace shared {
namespace pthread {

void ThreadSetPriority(SbThreadPriority) {}

}  // namespace pthread
}  // namespace shared
}  // namespace starboard

extern "C" {

void SbLogRawFormat(const char*, va_list) {}
void SbLogRawDumpStack(int) {}
void SbLogFlush() {}

void SbThreadSetName(const char* name) {
  if (!name) {
    return;
  }
  char truncated[16];
  std::snprintf(truncated, sizeof(truncated), "%s", name);
  pthread_setname_np(pthread_self(), truncated);
}

}  // extern "C"

namespace {

enum class ConcealAction {
  kRecordOnly = 0,
  kCallStdExit = 1,
  kCallUninstall = 2,
  kBarrierThenStdExit = 3,
};

std::atomic<int> g_conceal_count{0};
std::atomic<SbThread> g_conceal_thread{kSbThreadInvalid};
std::atomic<int> g_conceal_action{static_cast<int>(ConcealAction::kRecordOnly)};
std::atomic<bool> g_signal_entered_barrier{false};
std::atomic<bool> g_release_signal_barrier{false};

void SleepUs(int microseconds) {
  struct timespec req;
  req.tv_sec = microseconds / 1000000;
  req.tv_nsec = static_cast<long>(microseconds % 1000000) * 1000L;
  nanosleep(&req, nullptr);
}

}  // namespace

extern "C" {

void SbSystemRequestConceal() {
  g_conceal_thread.store(SbThreadGetCurrent(), std::memory_order_release);
  g_conceal_count.fetch_add(1, std::memory_order_acq_rel);

  const ConcealAction action = static_cast<ConcealAction>(
      g_conceal_action.load(std::memory_order_acquire));
  if (action == ConcealAction::kCallStdExit) {
    std::exit(0);
  }
  if (action == ConcealAction::kCallUninstall) {
    ::starboard::shared::signal::UninstallSuspendSignalHandlers();
    return;
  }
  if (action == ConcealAction::kBarrierThenStdExit) {
    g_signal_entered_barrier.store(true, std::memory_order_release);
    while (!g_release_signal_barrier.load(std::memory_order_acquire)) {
    }
    std::exit(0);
  }
}

void SbSystemRequestFreeze() {}

}  // extern "C"

namespace {

class DummyUnjoinedThread : public ::starboard::Thread {
 public:
  DummyUnjoinedThread() : Thread("DummyUnjoined") {}
  void Run() override {
    while (!WaitForJoin(10 * kSbTimeMillisecond)) {
    }
  }
};

void RunInSubprocess(const char* name,
                     bool expect_signal_abort,
                     const std::function<void()>& child_fn) {
  std::fflush(nullptr);
  const pid_t pid = ::fork();
  assert(pid >= 0);
  if (pid == 0) {
    if (expect_signal_abort) {
      // Silence expected fatal check output in negative-control children.
      FILE* sink = std::freopen("/dev/null", "w", stderr);
      (void)sink;
    }
    child_fn();
    std::exit(0);
  }

  int status = 0;
  constexpr int kTimeoutMs = 5000;
  int waited_ms = 0;
  while (true) {
    const pid_t got = ::waitpid(pid, &status, WNOHANG);
    assert(got >= 0);
    if (got == pid) {
      break;
    }
    if (waited_ms >= kTimeoutMs) {
      ::kill(pid, SIGKILL);
      ::waitpid(pid, &status, 0);
      std::cerr << "Subprocess timed out (deadlock) in case: " << name << "\n";
      std::abort();
    }
    SleepUs(2000);
    waited_ms += 2;
  }

  if (expect_signal_abort) {
    if (!WIFSIGNALED(status)) {
      std::cerr << "Expected fatal signal abort in case " << name
                << ", got status=" << status << "\n";
      std::abort();
    }
    return;
  }

  if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
    std::cerr << "Subprocess failed in case " << name << ": exited="
              << WIFEXITED(status) << " code=" << WEXITSTATUS(status)
              << " signaled=" << WIFSIGNALED(status)
              << " termsig=" << (WIFSIGNALED(status) ? WTERMSIG(status) : 0)
              << "\n";
    std::abort();
  }
}

void WaitForConcealDelivery() {
  const SbThread caller = SbThreadGetCurrent();
  assert(::kill(::getpid(), SIGUSR1) == 0);
  for (int i = 0; i < 2000; ++i) {
    if (g_conceal_count.load(std::memory_order_acquire) > 0) {
      const SbThread handler = g_conceal_thread.load(std::memory_order_acquire);
      assert(SbThreadIsValid(handler));
      // Signal must be serviced on SignalHandlerThread, not the main thread.
      assert(!SbThreadIsEqual(caller, handler));
      return;
    }
    SleepUs(1000);
  }
  std::cerr << "Timed out waiting for SIGUSR1 delivery on SignalHandlerThread\n";
  std::abort();
}

}  // namespace

int main() {
  using ::starboard::shared::signal::InstallSuspendSignalHandlers;
  using ::starboard::shared::signal::UninstallSuspendSignalHandlers;

  // 1a. Negative control: real Thread::~Thread() aborts even when unstarted if
  //     join_called_ was never set.
  RunInSubprocess("real_thread_unstarted_dcheck_active",
                  /*expect_signal_abort=*/true, []() {
                    DummyUnjoinedThread unstarted;
                  });

  // 1b. Negative control: real Thread::~Thread() aborts when started and
  //     destroyed without Join().
  RunInSubprocess("real_thread_unjoined_dcheck_active",
                  /*expect_signal_abort=*/true, []() {
                    DummyUnjoinedThread started;
                    started.Start();
                  });

  // 2. Normal lifecycle: Install -> handle SIGUSR1 -> Uninstall -> std::exit().
  RunInSubprocess("normal_teardown", /*expect_signal_abort=*/false, []() {
    InstallSuspendSignalHandlers();
    WaitForConcealDelivery();
    UninstallSuspendSignalHandlers();
    std::exit(0);
  });

  // 3a. Early exit before InstallSuspendSignalHandlers() is ever called.
  RunInSubprocess("early_exit_before_install",
                  /*expect_signal_abort=*/false, []() {
                    std::exit(0);
                  });

  // 3b. Early exit after UninstallSuspendSignalHandlers() when Start() was
  //     never called (unstarted SignalHandlerThread destroyed at exit).
  RunInSubprocess("early_exit_unstarted_uninstall",
                  /*expect_signal_abort=*/false, []() {
                    UninstallSuspendSignalHandlers();
                    std::exit(0);
                  });

  // 3c. Premature UninstallSuspendSignalHandlers() must not poison a subsequent
  //     InstallSuspendSignalHandlers() -> UninstallSuspendSignalHandlers().
  RunInSubprocess("premature_uninstall_then_start",
                  /*expect_signal_abort=*/false, []() {
                    UninstallSuspendSignalHandlers();
                    InstallSuspendSignalHandlers();
                    WaitForConcealDelivery();
                    UninstallSuspendSignalHandlers();
                    std::exit(0);
                  });

  // 3d. Repeated InstallSuspendSignalHandlers() and repeated
  //     UninstallSuspendSignalHandlers() must not trip Thread::Start() or
  //     Thread::Join() SB_DCHECKs.
  RunInSubprocess("repeated_install_and_repeated_uninstall",
                  /*expect_signal_abort=*/false, []() {
                    InstallSuspendSignalHandlers();
                    InstallSuspendSignalHandlers();
                    WaitForConcealDelivery();
                    UninstallSuspendSignalHandlers();
                    UninstallSuspendSignalHandlers();
                    std::exit(0);
                  });

  // 4. Early exit after Start() without UninstallSuspendSignalHandlers()
  //    (reproduces Issue #110 Sub-issue 2 on a worker thread).
  RunInSubprocess("early_exit_after_start_from_worker",
                  /*expect_signal_abort=*/false, []() {
                    InstallSuspendSignalHandlers();
                    WaitForConcealDelivery();
                    std::thread player_worker([]() { std::exit(0); });
                    player_worker.join();
                  });

  // 5a. Self-join: asynchronous SIGUSR1 handler on SignalHandlerThread calls
  //     std::exit(0) directly while Run()'s sem_wait frame is underneath.
  RunInSubprocess("self_join_exit_from_signal_handler",
                  /*expect_signal_abort=*/false, []() {
                    g_conceal_action.store(
                        static_cast<int>(ConcealAction::kCallStdExit),
                        std::memory_order_release);
                    InstallSuspendSignalHandlers();
                    assert(::kill(::getpid(), SIGUSR1) == 0);
                    for (int i = 0; i < 2000; ++i) {
                      SleepUs(1000);
                    }
                    std::abort();
                  });

  // 5b. Self-join: asynchronous SIGUSR1 handler on SignalHandlerThread calls
  //     UninstallSuspendSignalHandlers() and returns; main thread then reaps.
  RunInSubprocess("self_join_uninstall_from_signal_handler",
                  /*expect_signal_abort=*/false, []() {
                    g_conceal_action.store(
                        static_cast<int>(ConcealAction::kCallUninstall),
                        std::memory_order_release);
                    InstallSuspendSignalHandlers();
                    assert(::kill(::getpid(), SIGUSR1) == 0);
                    while (g_conceal_count.load(std::memory_order_acquire) ==
                           0) {
                      SleepUs(1000);
                    }
                    UninstallSuspendSignalHandlers();
                    std::exit(0);
                  });

  // 6a. Concurrent shutdown: multiple threads racing in
  //     UninstallSuspendSignalHandlers() against std::exit(0) (~ScopedExitJoiner).
  for (int iter = 0; iter < 30; ++iter) {
    RunInSubprocess("concurrent_uninstall_and_exit",
                    /*expect_signal_abort=*/false, [iter]() {
                      InstallSuspendSignalHandlers();
                      WaitForConcealDelivery();

                      std::atomic<int> ready{0};
                      std::atomic<bool> go{false};
                      std::vector<std::thread> racers;
                      for (int t = 0; t < 3; ++t) {
                        racers.emplace_back([&ready, &go, t, iter]() {
                          ready.fetch_add(1, std::memory_order_acq_rel);
                          while (!go.load(std::memory_order_acquire)) {
                          }
                          if (((iter + t) % 3) == 0) {
                            SleepUs((iter % 5) * 50);
                          }
                          UninstallSuspendSignalHandlers();
                        });
                      }
                      std::thread exiter([&ready, &go, iter]() {
                        ready.fetch_add(1, std::memory_order_acq_rel);
                        while (!go.load(std::memory_order_acquire)) {
                        }
                        SleepUs((iter % 6) * 40);
                        std::exit(0);
                      });

                      while (ready.load(std::memory_order_acquire) < 4) {
                        SleepUs(100);
                      }
                      go.store(true, std::memory_order_release);
                      exiter.join();
                    });
  }

  // 6b. Concurrent shutdown + self-join: main thread calling
  //     UninstallSuspendSignalHandlers() racing directly with std::exit(0) on
  //     SignalHandlerThread itself (including post-__cxa_atexit window).
  for (int iter = 0; iter < 30; ++iter) {
    RunInSubprocess("concurrent_uninstall_and_self_exit",
                    /*expect_signal_abort=*/false, [iter]() {
                      g_conceal_action.store(
                          static_cast<int>(ConcealAction::kBarrierThenStdExit),
                          std::memory_order_release);
                      InstallSuspendSignalHandlers();
                      assert(::kill(::getpid(), SIGUSR1) == 0);
                      while (!g_signal_entered_barrier.load(
                          std::memory_order_acquire)) {
                        SleepUs(200);
                      }
                      g_release_signal_barrier.store(true,
                                                     std::memory_order_release);
                      if ((iter % 2) == 0) {
                        SleepUs((iter % 6) * 30);
                      }
                      UninstallSuspendSignalHandlers();
                      for (int i = 0; i < 2000; ++i) {
                        SleepUs(1000);
                      }
                      std::abort();
                    });
  }

  std::cout << "Real Starboard Thread + SignalHandlerThread lifecycle tests "
               "passed (normal, early-exit, self-join, concurrent shutdown)\n";
  return 0;
}
"""


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "cobalt_root",
        nargs="?",
        type=Path,
        default=DEFAULT_COBALT_ROOT,
        help="Path to a Cobalt 23.lts.6 checkout (clean or overlay-patched).",
    )
    args = parser.parse_args()
    cobalt_root = args.cobalt_root.resolve()

    for rel in REAL_STRICT_SOURCES + REAL_UPSTREAM_PTHREAD_SOURCES + [
        "starboard/shared/signal/suspend_signals.cc"
    ]:
        full = cobalt_root / rel
        if not full.is_file():
            raise SystemExit(
                f"Missing required Cobalt 23.lts.6 source file: {full}"
            )

    patch_text = PATCH_PATH.read_text(encoding="utf-8")
    for required in (
        "~SignalHandlerThread() override",
        "void ShutdownForProcessExit()",
        "struct ScopedExitJoiner",
        "void Join() override",
        "IsCurrentThread()",
        "sem_wait(&stop_sem_)",
    ):
        assert required in patch_text, f"Missing expected patch line: {required}"

    compiler = os.environ.get("CXX", "c++")
    common_defines = [
        "-DSTARBOARD",
        "-DSTARBOARD_IMPLEMENTATION",
        "-D_DEBUG",
        "-DCOBALT_LOGGING_ENABLED",
        "-DSB_GN_GL_TYPE_IS_NONE=0",
        '-DSTARBOARD_ATOMIC_INCLUDE="starboard/linux/x64x11/atomic_public.h"',
        '-DSTARBOARD_CONFIGURATION_INCLUDE="host_configuration_public.h"',
    ]
    sanitizer_flags = [
        "-fsanitize=undefined",
        "-fno-sanitize-recover=all",
    ]

    with tempfile.TemporaryDirectory(prefix="ytaf-signal-thread-test-") as tmp:
        root = Path(tmp)
        obj_dir = root / "obj"
        obj_dir.mkdir()

        (root / "host_configuration_public.h").write_text(
            HOST_CONFIG_HEADER, encoding="utf-8"
        )
        app_stub = root / "starboard/shared/starboard/application.h"
        app_stub.parent.mkdir(parents=True, exist_ok=True)
        app_stub.write_text(APPLICATION_STUB_HEADER, encoding="utf-8")

        # Stage suspend_signals.cc and verify patch forward or reverse check.
        staged_rel = Path("starboard/shared/signal/suspend_signals.cc")
        staged_signal_cc = root / staged_rel
        staged_signal_cc.parent.mkdir(parents=True, exist_ok=True)
        shutil.copyfile(cobalt_root / staged_rel, staged_signal_cc)

        if "~SignalHandlerThread" not in staged_signal_cc.read_text(
            encoding="utf-8"
        ):
            subprocess.run(
                ["git", "apply", "--check", str(PATCH_PATH)],
                cwd=root,
                check=True,
            )
            subprocess.run(
                ["git", "apply", str(PATCH_PATH)],
                cwd=root,
                check=True,
            )
        else:
            subprocess.run(
                ["git", "apply", "--reverse", "--check", str(PATCH_PATH)],
                cwd=root,
                check=True,
            )

        harness_cc = root / "test_signal_thread_join.cc"
        harness_cc.write_text(HARNESS_SOURCE, encoding="utf-8")

        include_flags = [
            f"-I{root}",
            f"-isystem{cobalt_root}",
        ]
        objects = []

        # 1. Compile the test harness and real starboard/common/* sources with
        #    full -Wall -Wextra -Werror and UBSan.
        for src in [harness_cc] + [cobalt_root / p for p in REAL_STRICT_SOURCES]:
            obj = obj_dir / (src.stem + ".o")
            subprocess.run(
                [
                    compiler,
                    "-std=c++14",
                    "-Wall",
                    "-Wextra",
                    "-Werror",
                    "-Wno-expansion-to-defined",
                    "-pthread",
                    *sanitizer_flags,
                    *common_defines,
                    *include_flags,
                    "-c",
                    str(src),
                    "-o",
                    str(obj),
                ],
                check=True,
            )
            objects.append(obj)

        # 2. Compile the patched suspend_signals.cc under -Wall -Wextra -Werror
        #    and UBSan (-Wno-missing-field-initializers and -Wno-unused-function
        #    are only for upstream's unchanged SetSignalHandler/Ignore helpers).
        signal_obj = obj_dir / "suspend_signals.o"
        subprocess.run(
            [
                compiler,
                "-std=c++14",
                "-Wall",
                "-Wextra",
                "-Werror",
                "-Wno-expansion-to-defined",
                "-Wno-missing-field-initializers",
                "-Wno-unused-function",
                "-pthread",
                *sanitizer_flags,
                *common_defines,
                *include_flags,
                "-c",
                str(staged_signal_cc),
                "-o",
                str(signal_obj),
            ],
            check=True,
        )
        objects.append(signal_obj)

        # 3. Compile unmodified upstream pthread/posix support sources.
        for rel in REAL_UPSTREAM_PTHREAD_SOURCES:
            src = cobalt_root / rel
            obj = obj_dir / (rel.replace("/", "_") + ".o")
            subprocess.run(
                [
                    compiler,
                    "-std=c++14",
                    "-Wall",
                    "-Wextra",
                    "-Werror",
                    "-Wno-expansion-to-defined",
                    "-Wno-unused-local-typedefs",
                    "-Wno-unused-parameter",
                    "-pthread",
                    *sanitizer_flags,
                    *common_defines,
                    *include_flags,
                    "-c",
                    str(src),
                    "-o",
                    str(obj),
                ],
                check=True,
            )
            objects.append(obj)

        exe = root / "test_signal_thread_join"
        subprocess.run(
            [
                compiler,
                "-pthread",
                *sanitizer_flags,
                *(str(o) for o in objects),
                "-o",
                str(exe),
            ],
            check=True,
        )
        subprocess.run([str(exe)], check=True)


if __name__ == "__main__":
    main()
