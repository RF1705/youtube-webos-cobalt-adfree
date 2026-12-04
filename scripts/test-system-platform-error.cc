#include <atomic>
#include <cassert>
#include <condition_variable>
#include <cstdint>
#include <functional>
#include <iostream>
#include <mutex>
#include <thread>
#include <vector>

#include "system_platform_error.h"

namespace {

using TestEventId = uint32_t;
constexpr TestEventId kTestInvalidEventId = 0;

enum TestResponse {
  kTestResponsePositive = 0,
  kTestResponseNegative = 1,
};

using Dispatcher =
    starboard::shared::webos::PlatformErrorRetryDispatcher<TestEventId,
                                                           kTestInvalidEventId,
                                                           TestResponse,
                                                           kTestResponsePositive>;

struct ScheduledEvent {
  TestEventId id;
  Dispatcher::EventCallback callback;
  void* context;
  int64_t delay_usec;
  bool canceled;
};

// Single-threaded fake of SbEventSchedule/SbEventCancel. Events only run when
// a test explicitly delivers them, which models the Starboard run loop
// dequeuing a timed event; cancellation is recorded but never prevents an
// explicit delivery, which models an event that was already dequeued.
struct FakeScheduler {
  std::vector<ScheduledEvent> events;
  std::vector<TestEventId> canceled_ids;
  TestEventId next_id = 1;
  bool fail_next = false;
  bool fire_immediately = false;
  // Runs inside schedule_fn after the event is registered and before its ID
  // is returned. Cleared before it runs so nested schedules do not repeat it.
  std::function<void()> before_return;

  void Reset() {
    events.clear();
    canceled_ids.clear();
    next_id = 1;
    fail_next = false;
    fire_immediately = false;
    before_return = nullptr;
  }
};

FakeScheduler g_scheduler;
Dispatcher* g_dispatcher = nullptr;

void Trampoline(void* context) {
  assert(g_dispatcher);
  g_dispatcher->OnScheduledRetry(Dispatcher::TokenFromContext(context));
}

TestEventId FakeSchedule(Dispatcher::EventCallback callback,
                         void* context,
                         int64_t delay_usec) {
  if (g_scheduler.fail_next) {
    g_scheduler.fail_next = false;
    return kTestInvalidEventId;
  }
  const TestEventId id = g_scheduler.next_id++;
  g_scheduler.events.push_back({id, callback, context, delay_usec, false});
  if (g_scheduler.fire_immediately) {
    callback(context);
  }
  if (g_scheduler.before_return) {
    std::function<void()> hook = g_scheduler.before_return;
    g_scheduler.before_return = nullptr;
    hook();
  }
  return id;
}

void FakeCancel(TestEventId id) {
  g_scheduler.canceled_ids.push_back(id);
  for (auto& event : g_scheduler.events) {
    if (event.id == id) {
      event.canceled = true;
    }
  }
}

void Deliver(const ScheduledEvent& event) {
  event.callback(event.context);
}

bool WasCanceled(TestEventId id) {
  for (TestEventId canceled : g_scheduler.canceled_ids) {
    if (canceled == id) {
      return true;
    }
  }
  return false;
}

struct CallbackRecord {
  int calls = 0;
  TestResponse last_response = kTestResponseNegative;
  void* last_user_data = nullptr;
};

void RecordResponse(TestResponse response, void* user_data) {
  auto* record = static_cast<CallbackRecord*>(user_data);
  ++record->calls;
  record->last_response = response;
  record->last_user_data = user_data;
}

struct TestDispatcher {
  TestDispatcher() : dispatcher(&FakeSchedule, &FakeCancel, &Trampoline) {
    g_scheduler.Reset();
    g_dispatcher = &dispatcher;
  }
  ~TestDispatcher() { g_dispatcher = nullptr; }
  Dispatcher dispatcher;
};

void TestAsyncRetryUsesTokenContext() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  CallbackRecord record;

  assert(d.RaiseConnectionError(&RecordResponse, &record));
  assert(d.HasPending());
  assert(record.calls == 0);
  assert(g_scheduler.events.size() == 1);
  assert(g_scheduler.events[0].callback == &Trampoline);
  assert(g_scheduler.events[0].context != static_cast<void*>(&d));
  assert(Dispatcher::TokenFromContext(g_scheduler.events[0].context) != 0);
  assert(g_scheduler.events[0].delay_usec ==
         starboard::shared::webos::kConnectionErrorRetryDelayUsec);

  Deliver(g_scheduler.events[0]);
  assert(!d.HasPending());
  assert(record.calls == 1);
  assert(record.last_response == kTestResponsePositive);
  assert(record.last_user_data == &record);

  // A repeated delivery of the same event is ignored.
  Deliver(g_scheduler.events[0]);
  assert(record.calls == 1);

  // A later error (e.g. VPN still starting) gets a fresh, distinct token.
  assert(d.RaiseConnectionError(&RecordResponse, &record));
  assert(g_scheduler.events.size() == 2);
  assert(g_scheduler.events[1].context != g_scheduler.events[0].context);
  Deliver(g_scheduler.events[1]);
  assert(record.calls == 2);
}

// Cobalt contract: on false, SystemPlatformErrorHandler deletes the callback
// data and never expects a response; the pending retry still answers the
// first callback, which navigates to BrowserModule's latest pending URL.
void TestOverlappingRequestIsRejectedWithoutSideEffects() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  CallbackRecord first;
  CallbackRecord second;

  assert(d.RaiseConnectionError(&RecordResponse, &first));
  assert(!d.RaiseConnectionError(&RecordResponse, &second));
  assert(g_scheduler.events.size() == 1);
  assert(g_scheduler.canceled_ids.empty());
  assert(d.HasPending());

  Deliver(g_scheduler.events[0]);
  assert(first.calls == 1);
  assert(second.calls == 0);
}

// Returning false on a scheduling failure would leave BrowserModule's
// waiting_for_error_retry_ set forever, so respond synchronously instead.
void TestSchedulingFailureRespondsSynchronously() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  CallbackRecord record;

  assert(!d.RaiseConnectionError(nullptr, &record));
  assert(g_scheduler.events.empty());

  g_scheduler.fail_next = true;
  assert(d.RaiseConnectionError(&RecordResponse, &record));
  assert(record.calls == 1);
  assert(record.last_response == kTestResponsePositive);
  assert(!d.HasPending());
  assert(!d.IsCallbackInFlightForTesting());

  // The dispatcher keeps working afterwards.
  assert(d.RaiseConnectionError(&RecordResponse, &record));
  assert(g_scheduler.events.size() == 1);
  Deliver(g_scheduler.events[0]);
  assert(record.calls == 2);
}

void TestCancelDuringScheduleCancelsStaleEventId() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  CallbackRecord record;

  g_scheduler.before_return = [&d] { d.CancelPending(); };
  assert(!d.RaiseConnectionError(&RecordResponse, &record));
  assert(g_scheduler.events.size() == 1);
  const TestEventId stale_id = g_scheduler.events[0].id;
  assert(WasCanceled(stale_id));
  assert(!d.HasPending());

  // Even if the stale event is still delivered, nothing is invoked.
  Deliver(g_scheduler.events[0]);
  assert(record.calls == 0);
}

void TestCancelDuringScheduleThenBScheduledBeforeAReturns() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  CallbackRecord a;
  CallbackRecord b;
  bool b_accepted = false;

  g_scheduler.before_return = [&] {
    d.CancelPending();
    b_accepted = d.RaiseConnectionError(&RecordResponse, &b);
  };
  assert(!d.RaiseConnectionError(&RecordResponse, &a));
  assert(b_accepted);
  assert(g_scheduler.events.size() == 2);
  const ScheduledEvent event_a = g_scheduler.events[0];
  const ScheduledEvent event_b = g_scheduler.events[1];

  // A's returned ID was canceled as stale; B's registration is untouched.
  assert(WasCanceled(event_a.id));
  assert(!WasCanceled(event_b.id));
  assert(d.HasPending());

  Deliver(event_a);
  assert(a.calls == 0);
  assert(b.calls == 0);
  assert(d.HasPending());

  Deliver(event_b);
  assert(b.calls == 1);
  assert(b.last_user_data == &b);
  assert(a.calls == 0);
  assert(!d.HasPending());
}

void TestStaleAFiringAfterBIsScheduled() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  CallbackRecord a;
  CallbackRecord b;

  assert(d.RaiseConnectionError(&RecordResponse, &a));
  const ScheduledEvent event_a = g_scheduler.events[0];
  d.CancelPending();
  assert(WasCanceled(event_a.id));

  assert(d.RaiseConnectionError(&RecordResponse, &b));
  const ScheduledEvent event_b = g_scheduler.events[1];

  // A was already dequeued by the run loop, so cancellation did not stop it.
  Deliver(event_a);
  assert(a.calls == 0);
  assert(b.calls == 0);
  assert(d.HasPending());

  Deliver(event_b);
  assert(b.calls == 1);
  assert(b.last_user_data == &b);
  assert(a.calls == 0);
}

void TestEventFiringDuringScheduleIsDeliveredOnce() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  CallbackRecord record;

  g_scheduler.fire_immediately = true;
  assert(d.RaiseConnectionError(&RecordResponse, &record));
  assert(record.calls == 1);
  assert(!d.HasPending());
  assert(g_scheduler.canceled_ids.empty());
}

struct ReentrantContext {
  Dispatcher* dispatcher;
  int remaining_retries;
  int calls;
};

void ReentrantRetryCallback(TestResponse response, void* user_data) {
  auto* ctx = static_cast<ReentrantContext*>(user_data);
  assert(response == kTestResponsePositive);
  ++ctx->calls;
  if (ctx->remaining_retries > 0) {
    --ctx->remaining_retries;
    assert(ctx->dispatcher->RaiseConnectionError(&ReentrantRetryCallback, ctx));
  }
}

void TestReentrantRetryFromCallback() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  ReentrantContext ctx{&d, 2, 0};

  assert(d.RaiseConnectionError(&ReentrantRetryCallback, &ctx));
  for (size_t i = 0; i < 3; ++i) {
    assert(i < g_scheduler.events.size());
    Deliver(g_scheduler.events[i]);
  }
  assert(ctx.calls == 3);
  assert(!d.HasPending());
}

void TestShutdownCancelsPendingAndBlocksNewRetries() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  CallbackRecord record;

  assert(d.RaiseConnectionError(&RecordResponse, &record));
  const ScheduledEvent event = g_scheduler.events[0];
  d.Shutdown();
  assert(WasCanceled(event.id));
  assert(!d.HasPending());

  assert(!d.RaiseConnectionError(&RecordResponse, &record));
  assert(g_scheduler.events.size() == 1);

  // Scheduling failure after shutdown must not call back synchronously.
  g_scheduler.fail_next = true;
  assert(!d.RaiseConnectionError(&RecordResponse, &record));
  assert(record.calls == 0);

  d.Shutdown();  // Idempotent.
}

void TestShutdownWithAlreadyDequeuedEvent() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  CallbackRecord record;

  assert(d.RaiseConnectionError(&RecordResponse, &record));
  // The run loop has dequeued the event but not yet run it.
  const ScheduledEvent dequeued = g_scheduler.events[0];
  d.Shutdown();
  Deliver(dequeued);
  assert(record.calls == 0);
}

void TestShutdownDuringScheduleCancelsStaleEventId() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  CallbackRecord record;

  g_scheduler.before_return = [&d] { d.Shutdown(); };
  assert(!d.RaiseConnectionError(&RecordResponse, &record));
  assert(WasCanceled(g_scheduler.events[0].id));
  Deliver(g_scheduler.events[0]);
  assert(record.calls == 0);
}

struct BlockingCallback {
  std::mutex mutex;
  std::condition_variable cv;
  bool entered = false;
  bool release = false;
  std::atomic<bool> finished{false};
};

void BlockingResponse(TestResponse response, void* user_data) {
  assert(response == kTestResponsePositive);
  auto* blocking = static_cast<BlockingCallback*>(user_data);
  std::unique_lock<std::mutex> lock(blocking->mutex);
  blocking->entered = true;
  blocking->cv.notify_all();
  blocking->cv.wait(lock, [blocking] { return blocking->release; });
  blocking->finished = true;
}

void TestShutdownWaitsForInFlightCallback() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  BlockingCallback blocking;

  assert(d.RaiseConnectionError(&BlockingResponse, &blocking));
  const ScheduledEvent event = g_scheduler.events[0];

  std::thread run_loop([&event] { Deliver(event); });
  {
    std::unique_lock<std::mutex> lock(blocking.mutex);
    blocking.cv.wait(lock, [&blocking] { return blocking.entered; });
  }
  assert(d.IsCallbackInFlightForTesting());

  std::atomic<bool> shutdown_returned{false};
  bool callback_finished_before_return = false;
  std::thread teardown([&] {
    d.Shutdown();
    callback_finished_before_return = blocking.finished;
    shutdown_returned = true;
  });

  // Deterministically wait until Teardown is blocked inside Shutdown().
  while (d.ShutdownWaitersForTesting() != 1) {
    std::this_thread::yield();
  }
  assert(!shutdown_returned);

  {
    std::lock_guard<std::mutex> lock(blocking.mutex);
    blocking.release = true;
  }
  blocking.cv.notify_all();
  run_loop.join();
  teardown.join();

  assert(shutdown_returned);
  assert(callback_finished_before_return);
  assert(!d.IsCallbackInFlightForTesting());
}

struct ShutdownFromCallbackContext {
  Dispatcher* dispatcher;
  int calls;
};

void ShutdownFromCallback(TestResponse, void* user_data) {
  auto* ctx = static_cast<ShutdownFromCallbackContext*>(user_data);
  ++ctx->calls;
  ctx->dispatcher->Shutdown();  // Must not self-deadlock.
}

void TestShutdownFromInsideCallbackDoesNotDeadlock() {
  TestDispatcher t;
  Dispatcher& d = t.dispatcher;
  ShutdownFromCallbackContext ctx{&d, 0};

  assert(d.RaiseConnectionError(&ShutdownFromCallback, &ctx));
  Deliver(g_scheduler.events[0]);
  assert(ctx.calls == 1);
  assert(!d.IsCallbackInFlightForTesting());
  assert(!d.RaiseConnectionError(&ShutdownFromCallback, &ctx));
}

}  // namespace

int main() {
  TestAsyncRetryUsesTokenContext();
  TestOverlappingRequestIsRejectedWithoutSideEffects();
  TestSchedulingFailureRespondsSynchronously();
  TestCancelDuringScheduleCancelsStaleEventId();
  TestCancelDuringScheduleThenBScheduledBeforeAReturns();
  TestStaleAFiringAfterBIsScheduled();
  TestEventFiringDuringScheduleIsDeliveredOnce();
  TestReentrantRetryFromCallback();
  TestShutdownCancelsPendingAndBlocksNewRetries();
  TestShutdownWithAlreadyDequeuedEvent();
  TestShutdownDuringScheduleCancelsStaleEventId();
  TestShutdownWaitsForInFlightCallback();
  TestShutdownFromInsideCallbackDoesNotDeadlock();
  std::cout << "System platform error retry tests passed (13 cases)\n";
  return 0;
}
