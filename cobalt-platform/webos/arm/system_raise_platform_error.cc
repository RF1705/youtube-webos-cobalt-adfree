#include <cstdint>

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

void OnRetryEvent(void* context);

WebosPlatformErrorDispatcher& GetPlatformErrorDispatcher() {
  // Intentionally leaked: a timed event dequeued during process shutdown must
  // never observe a destroyed dispatcher.
  static WebosPlatformErrorDispatcher* dispatcher =
      new WebosPlatformErrorDispatcher(&SbEventSchedule, &SbEventCancel,
                                       &OnRetryEvent);
  return *dispatcher;
}

// The event context is the registration token, not a dispatcher pointer.
void OnRetryEvent(void* context) {
  GetPlatformErrorDispatcher().OnScheduledRetry(
      WebosPlatformErrorDispatcher::TokenFromContext(context));
}

}  // namespace

void ShutdownPlatformErrorRetry() {
  GetPlatformErrorDispatcher().Shutdown();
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

  const bool handled =
      starboard::shared::webos::GetPlatformErrorDispatcher()
          .RaiseConnectionError(callback, user_data);
  if (handled) {
    SB_LOG(INFO) << "Accepted automatic retry for connection error.";
  } else {
    SB_LOG(INFO) << "Connection error retry not accepted (already pending "
                    "or shutting down).";
  }
  return handled;
}
