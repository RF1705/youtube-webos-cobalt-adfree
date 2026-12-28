// SPDX-License-Identifier: GPL-3.0-only
// What the probe process writes to the log so that a crash inside the vendor's
// Widevine libraries can be located from a user's report (#280). Only code
// addresses and access rights are logged, no memory contents.
#ifndef STARBOARD_WEBOS_ARM_WIDEVINE_CE_PROBE_REPORT_H_
#define STARBOARD_WEBOS_ARM_WIDEVINE_CE_PROBE_REPORT_H_

#include <dirent.h>
#include <dlfcn.h>
#include <pthread.h>
#include <signal.h>
#include <ucontext.h>
#include <unistd.h>

#include <cstdint>
#include <cstdio>
#include <cstring>
#include <string>

namespace ytaf_ce {

// "library+offset symbol" for a code address; false if it is in no library.
inline bool LogCodeAddress(const char* label, uintptr_t address) {
  Dl_info info{};
  if (!dladdr(reinterpret_cast<void*>(address), &info) || !info.dli_fname) return false;
  const char* file = std::strrchr(info.dli_fname, '/');
  std::fprintf(stderr, "[YTAF media] widevine-ce probe-crash %s %s+0x%lx %s\n", label,
               file ? file + 1 : info.dli_fname,
               static_cast<unsigned long>(address - reinterpret_cast<uintptr_t>(info.dli_fbase)),
               info.dli_sname ? info.dli_sname : "-");
  return true;
}

// Not limited to async-signal-safe calls: this process is lost anyway, and if
// the report hangs, the app ends it after the timeout.
inline void ReportProbeCrash(int signal_number, siginfo_t* signal_info, void* raw_context) {
  signal(signal_number, SIG_DFL);
  std::fprintf(stderr, "[YTAF media] widevine-ce probe-crash signal=%d address=%p\n",
               signal_number, signal_info ? signal_info->si_addr : nullptr);
  uintptr_t stack = 0;
#if defined(__arm__)
  const auto& registers = static_cast<ucontext_t*>(raw_context)->uc_mcontext;
  if (!LogCodeAddress("pc", registers.arm_pc))
    std::fprintf(stderr, "[YTAF media] widevine-ce probe-crash pc outside any library\n");
  LogCodeAddress("lr", registers.arm_lr);
  stack = registers.arm_sp;
#else
  (void)raw_context;
  stack = reinterpret_cast<uintptr_t>(__builtin_frame_address(0));
#endif
  std::fflush(stderr);
  // The vendor code has no unwind data, so list possible return addresses.
  pthread_attr_t attributes;
  void* low = nullptr;
  size_t size = 0;
  if (pthread_getattr_np(pthread_self(), &attributes) == 0) {
    pthread_attr_getstack(&attributes, &low, &size);
    pthread_attr_destroy(&attributes);
  }
  const uintptr_t begin = reinterpret_cast<uintptr_t>(low), end = begin + size;
  if (stack >= begin && stack < end) {
    int found = 0;
    const auto* word = reinterpret_cast<const uintptr_t*>(stack & ~(sizeof(uintptr_t) - 1));
    for (int i = 0; i < 1024 && found < 32 && reinterpret_cast<uintptr_t>(word + 1) <= end; ++i, ++word)
      if (LogCodeAddress("stack", *word)) ++found;
  }
  std::fflush(stderr);
  raise(signal_number);
}

inline void InstallProbeCrashReport() {
  struct sigaction action;
  std::memset(&action, 0, sizeof(action));
  action.sa_sigaction = ReportProbeCrash;
  action.sa_flags = SA_SIGINFO;
  for (int signal_number : {SIGSEGV, SIGBUS, SIGILL, SIGFPE, SIGABRT})
    sigaction(signal_number, &action, nullptr);
}

inline void LogDeviceAccess() {
  std::string groups, denied;
  gid_t ids[64];
  const int count = getgroups(64, ids);
  for (int i = 0; i < count; ++i) groups += " " + std::to_string(ids[i]);
  std::fprintf(stderr, "[YTAF media] widevine-ce process uid=%u gid=%u groups=%s\n",
               static_cast<unsigned>(geteuid()), static_cast<unsigned>(getegid()), groups.c_str());
  int total = 0;
  if (DIR* dir = opendir("/dev/lg")) {
    while (dirent* entry = readdir(dir)) {
      if (entry->d_name[0] == '.') continue;
      ++total;
      if (access((std::string("/dev/lg/") + entry->d_name).c_str(), R_OK | W_OK) != 0)
        denied += std::string(" ") + entry->d_name;
    }
    closedir(dir);
  }
  std::fprintf(stderr, "[YTAF media] widevine-ce dev-lg nodes=%d denied=%s\n", total, denied.c_str());
  for (const char* node : {"/dev/tee0", "/dev/teepriv0"})
    std::fprintf(stderr, "[YTAF media] widevine-ce %s %s\n", node,
                 access(node, F_OK) != 0 ? "missing" :
                 access(node, R_OK | W_OK) == 0 ? "usable" : "denied");
  std::fflush(stderr);
}

}  // namespace ytaf_ce

#endif  // STARBOARD_WEBOS_ARM_WIDEVINE_CE_PROBE_REPORT_H_
