#include <cassert>
#include <cstdint>
#include <iostream>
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

struct FakeScheduler {
  std::vector<ScheduledEvent> events;
  TestEventId next_id = 1;
  bool fail_next = false;
  bool fire_immediately = false;
  int cancel_calls = 0;

  void Reset() {
    events.clear();
    next_id = 1;
    fail_next = false;
    fire_immediately = false;
    cancel_calls = 0;
  }
};

FakeScheduler g_scheduler;

extern "C" TestEventId FakeSchedule(Dispatcher::EventCallback callback,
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
  return id;
}

extern "C" void FakeCancel(TestEventId id) {
  ++g_scheduler.cancel_calls;
  for (auto& event : g_scheduler.events) {
    if (event.id == id) {
      event.canceled = true;
    }
  }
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

void TestAsyncRetryAndRecovery() {
  g_scheduler.Reset();
  Dispatcher dispatcher(&FakeSchedule, &FakeCancel);
  CallbackRecord record;

  assert(!dispatcher.HasPending());
  assert(dispatcher.RaiseConnectionError(&RecordResponse, &record));
  assert(dispatcher.HasPending());
  assert(record.calls == 0);
  assert(g_scheduler.events.size() == 1);
  assert(g_scheduler.events[0].delay_usec ==
         starboard::shared::webos::kConnectionErrorRetryDelayUsec);

  // Overlapping error while retry is already scheduled is rejected.
  CallbackRecord duplicate;
  assert(!dispatcher.RaiseConnectionError(&RecordResponse, &duplicate));
  assert(g_scheduler.events.size() == 1);

  // Fire scheduled retry and verify positive response triggers navigation retry.
  g_scheduler.events[0].callback(g_scheduler.events[0].context);
  assert(!dispatcher.HasPending());
  assert(record.calls == 1);
  assert(record.last_response == kTestResponsePositive);
  assert(record.last_user_data == &record);
  assert(duplicate.calls == 0);

  // Subsequent connection error can be scheduled again (e.g. VPN still starting).
  assert(dispatcher.RaiseConnectionError(&RecordResponse, &record));
  assert(dispatcher.HasPending());
  assert(g_scheduler.events.size() == 2);
  g_scheduler.events[1].callback(g_scheduler.events[1].context);
  assert(!dispatcher.HasPending());
  assert(record.calls == 2);
}

void TestReentrantRetryFromCallback() {
  g_scheduler.Reset();
  Dispatcher dispatcher(&FakeSchedule, &FakeCancel);
  ReentrantContext ctx{&dispatcher, 2, 0};

  assert(dispatcher.RaiseConnectionError(&ReentrantRetryCallback, &ctx));
  for (size_t i = 0; i < 3; ++i) {
    assert(i < g_scheduler.events.size());
    g_scheduler.events[i].callback(g_scheduler.events[i].context);
  }
  assert(ctx.calls == 3);
  assert(!dispatcher.HasPending());
}

void TestNullAndSchedulerFailure() {
  g_scheduler.Reset();
  Dispatcher dispatcher(&FakeSchedule, &FakeCancel);
  CallbackRecord record;

  assert(!dispatcher.RaiseConnectionError(nullptr, &record));
  assert(!dispatcher.HasPending());
  assert(g_scheduler.events.empty());

  g_scheduler.fail_next = true;
  assert(!dispatcher.RaiseConnectionError(&RecordResponse, &record));
  assert(!dispatcher.HasPending());
  assert(g_scheduler.events.empty());

  // Dispatcher recovers cleanly after a failed schedule attempt.
  assert(dispatcher.RaiseConnectionError(&RecordResponse, &record));
  assert(dispatcher.HasPending());
  g_scheduler.events[0].callback(g_scheduler.events[0].context);
  assert(record.calls == 1);
}

void TestCancelPreventsStaleCallback() {
  g_scheduler.Reset();
  Dispatcher dispatcher(&FakeSchedule, &FakeCancel);
  CallbackRecord record;

  assert(dispatcher.RaiseConnectionError(&RecordResponse, &record));
  assert(dispatcher.HasPending());
  dispatcher.CancelPending();
  assert(!dispatcher.HasPending());
  assert(g_scheduler.cancel_calls == 1);
  assert(g_scheduler.events[0].canceled);

  // Even if a stale scheduled callback runs after cancellation, ignore it.
  g_scheduler.events[0].callback(g_scheduler.events[0].context);
  assert(record.calls == 0);

  // Subsequent cancellation is a safe no-op.
  dispatcher.CancelPending();
  assert(g_scheduler.cancel_calls == 1);
}

void TestSynchronousScheduleCompletion() {
  g_scheduler.Reset();
  g_scheduler.fire_immediately = true;
  Dispatcher dispatcher(&FakeSchedule, &FakeCancel);
  CallbackRecord record;

  assert(dispatcher.RaiseConnectionError(&RecordResponse, &record));
  assert(record.calls == 1);
  assert(!dispatcher.HasPending());
}

}  // namespace

int main() {
  TestAsyncRetryAndRecovery();
  TestReentrantRetryFromCallback();
  TestNullAndSchedulerFailure();
  TestCancelPreventsStaleCallback();
  TestSynchronousScheduleCompletion();
  std::cout << "System platform error retry tests passed\n";
  return 0;
}
