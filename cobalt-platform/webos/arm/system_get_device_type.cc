#include "starboard/system.h"

SbSystemDeviceType SbSystemGetDeviceType() {
  // Match the generic desktop identity used by v2.0.3.
  return kSbSystemDeviceTypeDesktopPC;
}
