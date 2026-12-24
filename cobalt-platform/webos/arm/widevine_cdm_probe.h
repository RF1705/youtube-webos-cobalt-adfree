#ifndef YTAF_WEBOS_WIDEVINE_CDM_PROBE_H_
#define YTAF_WEBOS_WIDEVINE_CDM_PROBE_H_

#include <cstdio>

namespace starboard {
namespace shared {
namespace webos {

// Isolated native initialization test only. Does not advertise EME support,
// open sessions, send license requests, or access the secure decoder.
int RunWidevineCdmInitTest(
    FILE* log, const char* library = "/usr/lib/libwvcdm_shared.so",
    int timeout_ms = 5000, bool use_hw_secure_codecs = true);

int RunPlayReadyCdmInitTest(
    FILE* log, const char* library = "/usr/lib/libplayreadycdm.so",
    int timeout_ms = 5000, bool use_hw_secure_codecs = true);

// Explicit, offline temporary-session test with synthetic init data. It does
// not transmit the generated challenge, install a license or decode media.
int RunPlayReadyCdmSessionTest(
    FILE* log, const char* library = "/usr/lib/libplayreadycdm.so",
    int timeout_ms = 5000);

}  // namespace webos
}  // namespace shared
}  // namespace starboard
#endif
