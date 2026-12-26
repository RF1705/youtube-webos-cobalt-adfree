#pragma once

#include <errno.h>
#include <fcntl.h>
#include <sys/stat.h>
#include <unistd.h>

#include <string>

namespace ytaf_ce {

// Opens |path| as a directory only this user can access, creating it if
// needed. webOS resets everything in the app folder to 0777 when an app is
// installed or the TV restarts, so rights that are too wide are taken back
// instead of refused. Returns -1 for links, files and other users' folders.
inline int OpenPrivateDirectory(const std::string& path) {
  if (mkdir(path.c_str(), 0700) != 0 && errno != EEXIST) return -1;
  const int fd = open(path.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
  if (fd < 0) return -1;
  struct stat st{};
  if (fstat(fd, &st) == 0 && S_ISDIR(st.st_mode) && st.st_uid == geteuid() &&
      ((st.st_mode & 0777) == 0700 ||
       (fchmod(fd, 0700) == 0 && fstat(fd, &st) == 0 &&
        (st.st_mode & 0777) == 0700)))
    return fd;
  ::close(fd);
  return -1;
}

}  // namespace ytaf_ce
