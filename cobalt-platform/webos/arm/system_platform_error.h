#ifndef STARBOARD_WEBOS_ARM_SYSTEM_PLATFORM_ERROR_H_
#define STARBOARD_WEBOS_ARM_SYSTEM_PLATFORM_ERROR_H_

#include <condition_variable>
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
//
// Identity: every scheduled event receives its own non-zero token, which is
// passed to the scheduler as the event context (never a raw |this|). A fired
// event only consumes the pending callback when its token matches the pending
// registration, so a stale event A that is still delivered after B was
// scheduled is a no-op and cannot consume B's callback or user data.
//
// Cancellation during scheduling: the mutex is not held while |schedule_fn|
// runs. If the registration is canceled (or replaced) before |schedule_fn|
// returns, the returned event ID is canceled immediately as stale instead of
// being lost.
//
// Lifetime: Shutdown() permanently disables the dispatcher. It cancels the
// pending event, makes every later delivery (including an event the run loop
// already dequeued) a no-op, and blocks until a callback that is currently
// executing on another thread has returned. After Shutdown() returns, no
// Cobalt callback is invoked again. Calling Shutdown() from inside the
// callback itself does not wait, to avoid self-deadlock.
//
// Caller contract (Cobalt 23.lts.6 SystemPlatformErrorHandler): returning
// false makes Cobalt delete the callback data immediately and never expect a
// response; returning true means the callback is invoked at most once.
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

  // |trampoline| is the scheduler callback. It must forward its context to
  // OnScheduledRetry(TokenFromContext(context)) on this dispatcher.
  PlatformErrorRetryDispatcher(ScheduleFn schedule_fn,
                               CancelFn cancel_fn,
                               EventCallback trampoline)
      : schedule_fn_(schedule_fn),
        cancel_fn_(cancel_fn),
        trampoline_(trampoline) {}

  PlatformErrorRetryDispatcher(const PlatformErrorRetryDispatcher&) = delete;
  PlatformErrorRetryDispatcher& operator=(const PlatformErrorRetryDispatcher&) =
      delete;

  static void* ContextFromToken(uintptr_t token) {
    return reinterpret_cast<void*>(token);
  }
  static uintptr_t TokenFromContext(void* context) {
    return reinterpret_cast<uintptr_t>(context);
  }

  // Returns true when |callback| has been, or will be, invoked exactly once
  // with a positive response. Returns false when it will never be invoked.
  bool RaiseConnectionError(ErrorCallback callback, void* user_data) {
    if (!callback || !schedule_fn_ || !trampoline_) {
      return false;
    }

    uintptr_t token = 0;
    bool fired = false;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (shutdown_) {
        return false;
      }
      if (pending_token_ != 0) {
        // A retry is already scheduled. Cobalt deletes this second callback
        // data; the pending retry still navigates to BrowserModule's latest
        // pending URL and clears its waiting-for-retry state.
        return false;
      }
      token = NextTokenLocked();
      pending_token_ = token;
      pending_event_id_ = kInvalidEventId;
      pending_callback_ = callback;
      pending_user_data_ = user_data;
      pending_fired_ = &fired;
    }

    const EventId event_id = schedule_fn_(trampoline_, ContextFromToken(token),
                                          kConnectionErrorRetryDelayUsec);

    std::unique_lock<std::mutex> lock(mutex_);
    if (pending_token_ == token) {
      pending_fired_ = nullptr;
      if (event_id != kInvalidEventId) {
        pending_event_id_ = event_id;
        return true;
      }
      // Scheduling failed. Respond synchronously instead of returning false,
      // because false would leave BrowserModule waiting for a retry forever.
      ClearPendingLocked();
      return InvokeLocked(&lock, callback, user_data);
    }

    if (fired) {
      // The event fired while |schedule_fn| was still running.
      return true;
    }

    // Canceled or shut down while |schedule_fn| was running: the callback
    // will never be invoked, and the returned event ID is stale.
    lock.unlock();
    if (cancel_fn_ && event_id != kInvalidEventId) {
      cancel_fn_(event_id);
    }
    return false;
  }

  // Delivers the event identified by |token|. Stale or late deliveries are
  // ignored.
  void OnScheduledRetry(uintptr_t token) {
    std::unique_lock<std::mutex> lock(mutex_);
    if (shutdown_ || token == 0 || token != pending_token_) {
      return;
    }
    ErrorCallback callback = pending_callback_;
    void* user_data = pending_user_data_;
    if (pending_fired_) {
      *pending_fired_ = true;
    }
    ClearPendingLocked();
    InvokeLocked(&lock, callback, user_data);
  }

  // Cancels the pending retry without disabling future retries. Its callback
  // will never be invoked.
  void CancelPending() {
    EventId event_id = kInvalidEventId;
    {
      std::lock_guard<std::mutex> lock(mutex_);
      if (pending_token_ == 0) {
        return;
      }
      event_id = pending_event_id_;
      ClearPendingLocked();
    }
    if (cancel_fn_ && event_id != kInvalidEventId) {
      cancel_fn_(event_id);
    }
  }

  // Permanently disables the dispatcher; see the class comment.
  void Shutdown() {
    EventId event_id = kInvalidEventId;
    {
      std::unique_lock<std::mutex> lock(mutex_);
      shutdown_ = true;
      if (pending_token_ != 0) {
        event_id = pending_event_id_;
        ClearPendingLocked();
      }
      // Wait for callbacks running on other threads. Callbacks on this
      // thread's stack (Shutdown() called from inside a callback) are
      // excluded to avoid self-deadlock.
      const int own_depth = ThreadCallbackDepth();
      if (in_flight_count_ > own_depth) {
        ++shutdown_waiters_;
        in_flight_done_.wait(
            lock, [this, own_depth] { return in_flight_count_ <= own_depth; });
        --shutdown_waiters_;
      }
    }
    if (cancel_fn_ && event_id != kInvalidEventId) {
      cancel_fn_(event_id);
    }
  }

  bool HasPending() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return pending_token_ != 0;
  }

  bool IsCallbackInFlightForTesting() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return in_flight_count_ > 0;
  }

  int ShutdownWaitersForTesting() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return shutdown_waiters_;
  }

 private:
  uintptr_t NextTokenLocked() {
    if (++last_token_ == 0) {
      ++last_token_;  // Zero means "no registration".
    }
    return last_token_;
  }

  void ClearPendingLocked() {
    pending_token_ = 0;
    pending_event_id_ = kInvalidEventId;
    pending_callback_ = nullptr;
    pending_user_data_ = nullptr;
    pending_fired_ = nullptr;
  }

  // Runs |callback| without holding the mutex while tracking it as in flight
  // so Shutdown() can wait for it. |lock| is held on entry and on return.
  bool InvokeLocked(std::unique_lock<std::mutex>* lock,
                    ErrorCallback callback,
                    void* user_data) {
    if (shutdown_ || !callback) {
      return false;
    }
    ++in_flight_count_;
    ++ThreadCallbackDepth();
    lock->unlock();
    callback(kPositiveResponse, user_data);
    lock->lock();
    --ThreadCallbackDepth();
    --in_flight_count_;
    in_flight_done_.notify_all();
    return true;
  }

  // Number of dispatcher callbacks currently on the calling thread's stack.
  static int& ThreadCallbackDepth() {
    static thread_local int depth = 0;
    return depth;
  }

  const ScheduleFn schedule_fn_;
  const CancelFn cancel_fn_;
  const EventCallback trampoline_;

  mutable std::mutex mutex_;
  std::condition_variable in_flight_done_;
  bool shutdown_ = false;
  int in_flight_count_ = 0;
  int shutdown_waiters_ = 0;
  uintptr_t last_token_ = 0;
  uintptr_t pending_token_ = 0;
  EventId pending_event_id_ = kInvalidEventId;
  ErrorCallback pending_callback_ = nullptr;
  void* pending_user_data_ = nullptr;
  bool* pending_fired_ = nullptr;
};

// Cancels any pending retry and waits for an in-flight retry callback.
// Called from ApplicationSdl::Teardown().
void ShutdownPlatformErrorRetry();

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_WEBOS_ARM_SYSTEM_PLATFORM_ERROR_H_
