#include "starboard/common/log.h"

#include <stdio.h>

#include "starboard/shared/starboard/log_mutex.h"

void SbLog(SbLogPriority priority, const char* message) {
  starboard::shared::starboard::GetLoggingMutex()->Acquire();
  fprintf(stderr, "%s", message);
  // Keep INFO/WARNING/ERROR buffered in stderr's 256 KiB _IOFBF buffer
  // (configured in main.cc per PR #98) so Cobalt CSS/selector log bursts do
  // not trigger per-line syscalls. Always flush immediately on fatal logs;
  // normal logs are flushed when the buffer fills, by main.cc's 1-second
  // trimmer thread, or when callers invoke SbLogFlush().
  if (priority >= kSbLogPriorityFatal) {
    fflush(stderr);
  }
  starboard::shared::starboard::GetLoggingMutex()->Release();
}
