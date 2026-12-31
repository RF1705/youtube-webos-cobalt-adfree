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
// instead of refused. Returns -1 for links, files and other users' folders;
// |failed| then names the step and errno holds its error, if it had one.
inline int OpenPrivateDirectory(const std::string& path, const char** failed = nullptr) {
  const char* ignored;
  const char*& step = failed ? *failed : ignored;
  step = "create";
  if (mkdir(path.c_str(), 0700) != 0 && errno != EEXIST) return -1;
  step = "open";
  const int fd = open(path.c_str(), O_RDONLY | O_DIRECTORY | O_CLOEXEC | O_NOFOLLOW);
  if (fd < 0) return -1;
  struct stat st{};
  errno = 0;
  step = "stat";
  if (fstat(fd, &st) == 0 && S_ISDIR(st.st_mode)) {
    step = "owner";
    if (st.st_uid == geteuid()) {
      step = "mode";
      if ((st.st_mode & 0777) == 0700 ||
          (fchmod(fd, 0700) == 0 && fstat(fd, &st) == 0 && (st.st_mode & 0777) == 0700))
        return fd;
    }
  }
  const int error = errno;
  ::close(fd);
  errno = error;
  return -1;
}

}  // namespace ytaf_ce
