#include "widevine_cdm_probe.h"

#include <cassert>
#include <cstdlib>
#include <cstdio>
#include <cstring>
#include <string>

using starboard::shared::webos::RunWidevineCdmInitTest;
using starboard::shared::webos::RunPlayReadyCdmInitTest;
void Check(const char* library, const char* mode, int expected, const char* message,
           bool secure = true, bool playready = false) {
  setenv("YTAF_WV_MOCK", mode, 1);
  setenv("YTAF_DRM_MOCK_KEY_SYSTEM", playready ? "com.microsoft.playready" : "com.widevine.alpha", 1);
  FILE* log = tmpfile();
  assert(log);
  const int result = playready ? RunPlayReadyCdmInitTest(log, library, 100, secure)
                               : RunWidevineCdmInitTest(log, library, 100, secure);
  assert(result == expected);
  rewind(log);
  std::string text;
  char buffer[256];
  while (fgets(buffer, sizeof(buffer), log)) text += buffer;
  fclose(log);
  assert(text.find(message) != std::string::npos);
  assert(text.find(playready ? "[YTAF media] playready-init " : "[YTAF media] widevine-init ") != std::string::npos);
  assert(text.find(playready ? "[YTAF media] widevine-init " : "[YTAF media] playready-init ") == std::string::npos);
  assert(text.find("private-test-value") == std::string::npos);
  if (expected != 1) assert(text.find("version=v16.3.0.0-LGE") != std::string::npos);
  if (expected >= 2 && std::strcmp(mode, "create-rejected") != 0)
    assert(text.find("instance-destroyed") != std::string::npos);
}

void CheckSession(const char* library, const char* mode, int expected,
                  const char* message) {
  setenv("YTAF_WV_MOCK", mode, 1);
  setenv("YTAF_DRM_MOCK_KEY_SYSTEM", "com.microsoft.playready", 1);
  FILE* log = tmpfile();
  assert(log);
  assert(starboard::shared::webos::RunPlayReadyCdmSessionTest(log, library, 100) ==
         expected);
  rewind(log);
  std::string text;
  char buffer[256];
  while (fgets(buffer, sizeof(buffer), log)) text += buffer;
  fclose(log);
  assert(text.find(message) != std::string::npos);
  assert(text.find("[YTAF media] playready-session ") != std::string::npos);
  assert(text.find("private-test-value") == std::string::npos);
  assert(text.find("instance-destroyed") != std::string::npos);
  assert((text.find("license-request-generated") != std::string::npos) ==
         (expected == 0));
}
int main(int argc, char** argv) {
  assert(argc == 4);
  Check(argv[1], "", 0, "initialization-accepted");
  Check(argv[1], "timer", 0, "initialization-accepted");
  Check(argv[1], "rejected", 3, "callback=OnInitialized success=false");
  Check(argv[1], "immediate-output-reject", 3, "callback=QueryOutputProtectionStatus");
  Check(argv[1], "unexpected-rejection", 3, "system-code=42");
  Check(argv[1], "cdm-only", 0, "begin (CDM-only;", false);
  Check(argv[1], "timeout", 3, "initialization-timeout");
  Check(argv[1], "unexpected", 3, "callback=OnResolvePromise");
  Check(argv[1], "output", 3, "output-protection-unavailable");
  Check(argv[1], "challenge", 3, "platform-challenge-unavailable");
  Check(argv[1], "storage", 3, "storage-id-unavailable");
  Check(argv[1], "create-rejected", 2, "create-instance-rejected");
  Check(argv[2], "", 0, "entrypoint=InitializeCdmModule\n");
  Check(argv[3], "", 1, "required-export-missing");
  Check("/nonexistent/ytaf-widevine-test.so", "", 1, "dlopen-failed");
  Check(argv[1], "", 0, "initialization-accepted", true, true);
  Check(argv[1], "rejected", 3, "callback=OnInitialized success=false", true, true);
  Check(argv[1], "cdm-only", 0, "begin (CDM-only;", false, true);
  Check(argv[1], "timer", 0, "initialization-accepted", true, true);
  Check(argv[1], "create-rejected", 2, "create-instance-rejected", true, true);
  Check(argv[1], "output", 3, "output-protection-unavailable", true, true);
  CheckSession(argv[1], "", 0, "license-request-generated");
  CheckSession(argv[1], "session-timer", 0, "callback=TimerExpired");
  CheckSession(argv[1], "session-reversed", 0, "session-close-confirmed");
  CheckSession(argv[1], "session-individualization", 6, "individualization-required");
  CheckSession(argv[1], "session-reject", 4, "system-code=52");
  CheckSession(argv[1], "session-timeout", 4, "session-request-timeout");
  CheckSession(argv[1], "session-mismatch", 4, "session-rejected");
  CheckSession(argv[1], "session-wrong-promise", 4, "session-rejected");
  CheckSession(argv[1], "session-duplicate-message", 4, "session-rejected");
  CheckSession(argv[1], "session-close-reject", 5, "system-code=53");
  CheckSession(argv[1], "session-close-timeout", 5, "session-close-timeout");
  puts("Widevine and PlayReady CDM10 initialization and session tests passed");
}
