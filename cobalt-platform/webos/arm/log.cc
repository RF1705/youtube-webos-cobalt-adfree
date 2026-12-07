#include "starboard/common/log.h"

#include <stdio.h>

#include "starboard/shared/starboard/log_mutex.h"

void SbLog(SbLogPriority priority, const char* message) {
  (void)priority;
  starboard::shared::starboard::GetLoggingMutex()->Acquire();
  fprintf(stderr, "%s", message);
  fflush(stderr);
  starboard::shared::starboard::GetLoggingMutex()->Release();
}
