#include "widevine_cdm_probe.h"

#include <cassert>
#include <cstdlib>
#include <cstdio>
#include <cstring>
#include <string>

using starboard::shared::webos::RunWidevineCdmInitTest;
void Check(const char* library, const char* mode, int expected, const char* message) {
  setenv("YTAF_WV_MOCK", mode, 1);
  FILE* log = tmpfile();
  assert(log);
  assert(RunWidevineCdmInitTest(log, library, 100) == expected);
  rewind(log);
  std::string text;
  char buffer[256];
  while (fgets(buffer, sizeof(buffer), log)) text += buffer;
  fclose(log);
  assert(text.find(message) != std::string::npos);
  if (expected >= 2 && std::strcmp(mode, "create-rejected") != 0)
    assert(text.find("instance-destroyed") != std::string::npos);
}

int main(int argc, char** argv) {
  assert(argc == 4);
  Check(argv[1], "", 0, "initialization-accepted");
  Check(argv[1], "timer", 0, "initialization-accepted");
  Check(argv[1], "rejected", 3, "initialization-rejected");
  Check(argv[1], "timeout", 3, "initialization-timeout");
  Check(argv[1], "unexpected", 3, "initialization-rejected");
  Check(argv[1], "output", 3, "output-protection-unavailable");
  Check(argv[1], "challenge", 3, "platform-challenge-unavailable");
  Check(argv[1], "storage", 3, "storage-id-unavailable");
  Check(argv[1], "create-rejected", 2, "create-instance-rejected");
  Check(argv[2], "", 0, "entrypoint=InitializeCdmModule\n");
  Check(argv[3], "", 1, "required-export-missing");
  Check("/nonexistent/ytaf-widevine-test.so", "", 1, "dlopen-failed");
  puts("Widevine CDM10 initialization tests passed");
}
