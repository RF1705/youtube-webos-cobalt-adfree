#ifndef STARBOARD_WEBOS_ARM_SYSTEM_PLATFORM_ERROR_H_
#define STARBOARD_WEBOS_ARM_SYSTEM_PLATFORM_ERROR_H_

#include <cstdint>
#include <mutex>

namespace starboard {
namespace shared {
namespace webos {

// Delay before automatically confirming a retry after Cobalt reports a
// connection error. Cobalt's BrowserModule already applies exponential backoff
// across consecutive failures; this short delay avoids immediate tight retries
// on the very first instant error while still letting on-demand router VPN
// tunnels spin up promptly.
constexpr int64_t kConnectionErrorRetryDelayUsec = 1000000;

// Coordinates asynchronous retry responses for SbSystemRaisePlatformError.
// Only one connection-error retry may be in flight at a time so overlapping
// failures do not queue duplicate navigations. Once the scheduled retry fires
// or is canceled, subsequent connection errors can be scheduled again.
template <typename EventId,
          EventId kInvalidEventId,
          typename Response,
          Response kPositiveResponse>
class PlatformErrorRetryDispatcher {
 public:
  using ErrorCallback = void (*)(Response, void*);
  using EventCallback = void (*)(void*);
  using ScheduleFn = EventId (*)(EventCallback, void*, int64_t);
  using CancelFn = void (*)(EventId);

  PlatformErrorRetryDispatcher(ScheduleFn schedule_fn, CancelFn cancel_fn)
      : schedule_fn_(schedule_fn), cancel_fn_(cancel_fn) {}

  bool RaiseConnectionError(ErrorCallback callback, void* user_data) {
    if (!callback || !schedule_fn_) {
      return false;
    }

    uint64_t generation = 0;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (pending_) {
        return false;
      }
      pending_ = true;
      ++generation_;
      generation = generation_;
      callback_ = callback;
      user_data_ = user_data;
      scheduled_event_id_ = kInvalidEventId;
    }

    const EventId event_id = schedule_fn_(
        &PlatformErrorRetryDispatcher::OnScheduledRetry, this,
        kConnectionErrorRetryDelayUsec);
    if (event_id == kInvalidEventId) {
      std::lock_guard<std::mutex> lock(mutex_);
      if (pending_ && generation_ == generation) {
        pending_ = false;
        callback_ = nullptr;
        user_data_ = nullptr;
        scheduled_event_id_ = kInvalidEventId;
      }
      return false;
    }

    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (pending_ && generation_ == generation) {
        scheduled_event_id_ = event_id;
      }
    }
    return true;
  }

  void CancelPending() {
    EventId event_id = kInvalidEventId;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (!pending_) {
        return;
      }
      event_id = scheduled_event_id_;
      pending_ = false;
      callback_ = nullptr;
      user_data_ = nullptr;
      scheduled_event_id_ = kInvalidEventId;
    }
    if (cancel_fn_ && event_id != kInvalidEventId) {
      cancel_fn_(event_id);
    }
  }

  bool HasPending() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return pending_;
  }

 private:
  static void OnScheduledRetry(void* context) {
    auto* dispatcher = static_cast<PlatformErrorRetryDispatcher*>(context);
    if (!dispatcher) {
      return;
    }

    ErrorCallback callback = nullptr;
    void* user_data = nullptr;
    {
      std::lock_guard<std::mutex> lock(dispatcher->mutex_);
      if (!dispatcher->pending_) {
        return;
      }
      callback = dispatcher->callback_;
      user_data = dispatcher->user_data_;
      dispatcher->pending_ = false;
      dispatcher->callback_ = nullptr;
      dispatcher->user_data_ = nullptr;
      dispatcher->scheduled_event_id_ = kInvalidEventId;
    }

    if (callback) {
      callback(kPositiveResponse, user_data);
    }
  }

  ScheduleFn schedule_fn_;
  CancelFn cancel_fn_;
  mutable std::mutex mutex_;
  bool pending_ = false;
  uint64_t generation_ = 0;
  ErrorCallback callback_ = nullptr;
  void* user_data_ = nullptr;
  EventId scheduled_event_id_ = kInvalidEventId;
};

void CancelPendingPlatformErrorRetry();

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_WEBOS_ARM_SYSTEM_PLATFORM_ERROR_H_
