#ifndef STARBOARD_WEBOS_ARM_STARFISH_OPTIONAL_APIS_H_
#define STARBOARD_WEBOS_ARM_STARFISH_OPTIONAL_APIS_H_

#include <dlfcn.h>

#include <atomic>
#include <cstdio>

class StarfishMediaAPIs;

namespace starboard {
namespace shared {
namespace webos {

// StarfishMediaAPIs::setHdrInfo(const char*) was added after webOS 4.5.
// Calling it directly creates a PLT reference to this mangled symbol that
// aborts the process with an undefined symbol error on webOS 4.5 TVs when
// HDR playback begins. Resolve it once at runtime via dlsym instead.
constexpr char kStarfishSetHdrInfoSymbol[] =
    "_ZN17StarfishMediaAPIs10setHdrInfoEPKc";

using StarfishSetHdrInfoFn = bool (*)(StarfishMediaAPIs*, const char*);

enum class StarfishSetHdrInfoStatus {
  kAccepted,
  kRejected,
  kUnavailable,
};

inline StarfishSetHdrInfoStatus InvokeStarfishSetHdrInfo(
    StarfishSetHdrInfoFn fn,
    StarfishMediaAPIs* api,
    const char* payload,
    std::atomic<bool>* unavailable_logged,
    FILE* log_stream = stderr) {
  if (!api || !payload) {
    return StarfishSetHdrInfoStatus::kRejected;
  }
  if (!fn) {
    if (unavailable_logged && !unavailable_logged->exchange(true) &&
        log_stream) {
      std::fprintf(
          log_stream,
          "[YTAF shared A/V] StarfishMediaAPIs::setHdrInfo unavailable; "
          "skipping\n");
      std::fflush(log_stream);
    }
    return StarfishSetHdrInfoStatus::kUnavailable;
  }
  return fn(api, payload) ? StarfishSetHdrInfoStatus::kAccepted
                          : StarfishSetHdrInfoStatus::kRejected;
}

inline StarfishSetHdrInfoFn ResolveStarfishSetHdrInfo() {
  static const StarfishSetHdrInfoFn fn = []() {
    return reinterpret_cast<StarfishSetHdrInfoFn>(
        dlsym(RTLD_DEFAULT, kStarfishSetHdrInfoSymbol));
  }();
  return fn;
}

inline StarfishSetHdrInfoStatus TrySetStarfishHdrInfo(StarfishMediaAPIs* api,
                                                      const char* payload) {
  static std::atomic<bool> unavailable_logged{false};
  return InvokeStarfishSetHdrInfo(ResolveStarfishSetHdrInfo(), api, payload,
                                  &unavailable_logged);
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_WEBOS_ARM_STARFISH_OPTIONAL_APIS_H_
