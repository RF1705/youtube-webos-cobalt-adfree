#ifndef STARBOARD_WEBOS_ARM_DRM_LIBRARY_PROBE_H_
#define STARBOARD_WEBOS_ARM_DRM_LIBRARY_PROBE_H_

#include <cerrno>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

namespace starboard {
namespace shared {
namespace webos {

// A readable ARM ELF is only an inventory result, not evidence that the CDM
// can be loaded, initialized, or used for protected playback.
inline const char* ProbeDrmLibrary(const char* path) {
  const int fd = open(path, O_RDONLY | O_NONBLOCK | O_CLOEXEC);
  if (fd < 0) {
    return errno == ENOENT || errno == ENOTDIR ? "not-visible" : "not-readable";
  }
  struct stat st {};
  if (fstat(fd, &st) != 0 || !S_ISREG(st.st_mode)) {
    close(fd);
    return "not-regular";
  }
  unsigned char header[20] = {};
  size_t offset = 0;
  while (offset < sizeof(header)) {
    const ssize_t count = read(fd, header + offset, sizeof(header) - offset);
    if (count < 0 && errno == EINTR) continue;
    if (count <= 0) break;
    offset += static_cast<size_t>(count);
  }
  close(fd);
  if (offset != sizeof(header) || header[0] != 0x7f ||
      header[1] != 'E' || header[2] != 'L' || header[3] != 'F') {
    return "not-elf";
  }
  // ELFCLASS32, ELFDATA2LSB, EM_ARM, ET_DYN.
  if (header[4] != 1 || header[5] != 1 || header[18] != 40 ||
      header[19] != 0 || header[16] != 3 || header[17] != 0) {
    return "other-elf";
  }
  return "readable-arm32-elf";
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_WEBOS_ARM_DRM_LIBRARY_PROBE_H_
