#include "starboard/common/log.h"
#include "starboard/event.h"
#include "starboard/system.h"
#include "starboard/webos/arm/system_platform_error.h"

namespace starboard {
namespace shared {
namespace webos {
namespace {

using WebosPlatformErrorDispatcher =
    PlatformErrorRetryDispatcher<SbEventId,
                                 kSbEventIdInvalid,
                                 SbSystemPlatformErrorResponse,
                                 kSbSystemPlatformErrorResponsePositive>;

WebosPlatformErrorDispatcher& GetPlatformErrorDispatcher() {
  static WebosPlatformErrorDispatcher dispatcher(&SbEventSchedule,
                                                 &SbEventCancel);
  return dispatcher;
}

}  // namespace

void CancelPendingPlatformErrorRetry() {
  GetPlatformErrorDispatcher().CancelPending();
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard

bool SbSystemRaisePlatformError(SbSystemPlatformErrorType type,
                                SbSystemPlatformErrorCallback callback,
                                void* user_data) {
  if (type != kSbSystemPlatformErrorTypeConnectionError) {
    SB_LOG(WARNING) << "Ignoring unsupported platform error type " << type;
    return false;
  }

  const bool scheduled =
      starboard::shared::webos::GetPlatformErrorDispatcher()
          .RaiseConnectionError(callback, user_data);
  if (scheduled) {
    SB_LOG(INFO) << "Scheduled automatic retry for connection error.";
  } else {
    SB_LOG(WARNING) << "Connection error retry not scheduled.";
  }
  return scheduled;
}
