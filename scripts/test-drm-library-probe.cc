#include "drm_library_probe.h"

#include <cassert>
#include <cstdlib>
#include <cstring>

using starboard::shared::webos::ProbeDrmLibrary;

int main() {
  char file[] = "/tmp/ytaf-drm-probe-XXXXXX";
  const int fd = mkstemp(file);
  assert(fd >= 0);
  assert(std::strcmp(ProbeDrmLibrary(file), "not-elf") == 0);

  unsigned char elf[20] = {0x7f, 'E', 'L', 'F', 1, 1};
  elf[16] = 3;
  elf[18] = 40;
  assert(write(fd, elf, sizeof(elf)) == sizeof(elf));
  assert(std::strcmp(ProbeDrmLibrary(file), "readable-arm32-elf") == 0);

  // ELF64 does not match the ARMv7 application ABI.
  elf[4] = 2;
  assert(lseek(fd, 0, SEEK_SET) == 0);
  assert(write(fd, elf, sizeof(elf)) == sizeof(elf));
  assert(std::strcmp(ProbeDrmLibrary(file), "other-elf") == 0);

  assert(close(fd) == 0);
  assert(unlink(file) == 0);
  assert(std::strcmp(ProbeDrmLibrary(file), "not-visible") == 0);
  assert(std::strcmp(ProbeDrmLibrary("/tmp"), "not-regular") == 0);
}
