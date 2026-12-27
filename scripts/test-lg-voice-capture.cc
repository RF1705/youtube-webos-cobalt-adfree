// Exercise the real socket/buffer/lifecycle code with a deterministic LS2 peer.
#include <glib.h>
#include <json-c/json.h>
#include <luna-service2/lunaservice.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#include <atomic>
#include <cassert>
#include <chrono>
#include <cstdio>
#include <cstring>
#include <string>
#include <thread>
#include <vector>

#include "lg_native_bus.h"
#include "lg_voice_capture.h"

namespace starboard {
namespace shared {
namespace webos {
void SetLgVoiceSocketDirsForTest(const std::string& primary_dir,
                                 const std::string& fallback_dir);
void ResetLgVoiceDirectBlockedForTest();
}  // namespace webos
}  // namespace shared
}  // namespace starboard

struct LSHandle {
  GMainContext* context = nullptr;
};
struct LSMessage {
  std::string payload;
};
namespace {
std::string path;
std::string stream_path_override;
std::string record_ticket = "TEST-TICKET";
bool use_socket_path_field = false;
bool omit_stream_socket_field = false;
bool reject_record = false;
bool reject_register = false;
bool fallback = false;
bool fallback_no_device = false;
bool fallback_devices_error = false;
int fallback_devices_error_code = -1001;
bool fallback_reject_stream = false;
unsigned reply_delay_ms = 0;
unsigned stop_reply_delay_ms = 0;
unsigned devices_delay_ms = 0;
unsigned stream_delay_ms = 0;
unsigned late_subscription_delay_ms = 0;
std::atomic<int> stops{0}, stream_stops{0}, cancellations{0}, handles{0};
std::atomic<int> stream_calls{0}, device_calls{0}, ime_fallback_calls{0};
LSHandle app_bus;
std::vector<std::pair<LSMessageToken, GSource*>> pending;
struct Reply {
  LSHandle* bus;
  LSFilterFunc callback;
  void* data;
  std::string payload;
};
gboolean Deliver(gpointer opaque) {
  auto* reply = static_cast<Reply*>(opaque);
  LSMessage message{reply->payload};
  reply->callback(reply->bus, &message, reply->data);
  return G_SOURCE_REMOVE;
}
unsigned DelayFor(LSMessageToken token) {
  if (token == 43 || token == 46) return stop_reply_delay_ms;
  if (token == 44) return devices_delay_ms ? devices_delay_ms : reply_delay_ms;
  if (token == 45) return stream_delay_ms ? stream_delay_ms : reply_delay_ms;
  return reply_delay_ms;
}
void Queue(LSHandle* bus, LSFilterFunc callback, void* data,
           const std::string& payload, LSMessageToken token = 42,
           unsigned delay = ~0u) {
  if (delay == ~0u) delay = DelayFor(token);
  GSource* source = delay ? g_timeout_source_new(delay) : g_idle_source_new();
  g_source_set_callback(
      source, Deliver, new Reply{bus, callback, data, payload},
      [](gpointer opaque) { delete static_cast<Reply*>(opaque); });
  g_source_attach(source, bus->context);
  pending.emplace_back(token, g_source_ref(source));
  g_source_unref(source);
}
std::string DevicesPayload() {
  if (fallback_devices_error) {
    return "{\"returnValue\":false,\"errorCode\":" +
           std::to_string(fallback_devices_error_code) +
           ",\"errorText\":\"Not permitted\"}";
  }
  if (fallback_no_device) {
    return "{\"returnValue\":true,\"devices\":[]}";
  }
  return "{\"returnValue\":true,\"devices\":[{\"id\":\"remote1\","
         "\"deviceType\":\"remote\",\"deviceName\":\"test\"}]}";
}
}  // namespace
namespace starboard {
namespace shared {
namespace webos {
LSHandle* LgNativeAppBus() { return reject_register ? nullptr : &app_bus; }
}  // namespace webos
}  // namespace shared
}  // namespace starboard
extern "C" {
bool LSErrorInit(LSError* error) {
  std::memset(error, 0, sizeof(*error));
  return true;
}
void LSErrorFree(LSError*) {}
bool LSRegister(const char* name, LSHandle** handle, LSError*) {
  assert(name && std::strcmp(name, "youtube.leanback.v4") == 0);
  if (reject_register) return false;
  *handle = new LSHandle;
  ++handles;
  return true;
}
bool LSGmainContextAttach(LSHandle* bus, GMainContext* context, LSError*) {
  bus->context = context;
  return true;
}
GMainContext* LSGmainGetContext(LSHandle* bus, LSError*) {
  return bus->context;
}
bool LSCall(LSHandle* bus, const char* uri, const char* payload,
            LSFilterFunc callback, void* data, LSMessageToken* token,
            LSError*) {
  if (std::strstr(uri, "/getDevices")) {
    *token = 44;
    ++device_calls;
    Queue(bus, callback, data, DevicesPayload(), 44);
    return true;
  }
  if (std::strstr(uri, "/startStreaming")) {
    assert(std::strstr(payload, "remote1"));
    assert(std::strstr(payload, "\"subscribe\":true"));
    *token = 45;
    ++stream_calls;
    if (fallback_reject_stream) {
      Queue(bus, callback, data,
            "{\"returnValue\":false,\"errorCode\":2000,"
            "\"errorText\":\"fail to find voice device\"}",
            45);
    } else {
      json_object* object = json_object_new_object();
      json_object_object_add(object, "returnValue",
                             json_object_new_boolean(true));
      json_object_object_add(object, "subscribed",
                             json_object_new_boolean(true));
      if (!omit_stream_socket_field) {
        const std::string& effective_path =
            stream_path_override.empty() ? path : stream_path_override;
        json_object_object_add(
            object, use_socket_path_field ? "socketPath" : "websocket",
            json_object_new_string(effective_path.c_str()));
      }
      std::string body = json_object_to_json_string(object);
      Queue(bus, callback, data, body, 45);
      if (late_subscription_delay_ms)
        Queue(bus, callback, data, body, 45, late_subscription_delay_ms);
      json_object_put(object);
    }
    return true;
  }
  assert(std::strstr(uri, "/recordVoice"));
  assert(std::strstr(payload, "\"socketType\":\"socket\""));
  *token = 42;
  if (fallback) {
    Queue(bus, callback, data,
          "{\"returnValue\":false,\"errorCode\":300,"
          "\"errorText\":\"precondition not satisfied\"}",
          42);
  } else if (reject_record) {
    Queue(bus, callback, data,
          "{\"returnValue\":true,\"event\":\"error\",\"errorCode\":\"6020\","
          "\"errorText\":\"failed to open voice stream\"}");
  } else {
    json_object* object = json_object_new_object();
    json_object_object_add(object, "returnValue",
                           json_object_new_boolean(true));
    json_object_object_add(object, "voiceTicket",
                           json_object_new_string(record_ticket.c_str()));
    json_object_object_add(object,
                           use_socket_path_field ? "socketPath" : "websocket",
                           json_object_new_string(path.c_str()));
    Queue(bus, callback, data, json_object_to_json_string(object));
    json_object_put(object);
  }
  return true;
}
bool LSCallOneReply(LSHandle* bus, const char* uri, const char* payload,
                    LSFilterFunc callback, void* data, LSMessageToken* token,
                    LSError*) {
  if (std::strstr(uri, "/getDevices")) {
    *token = 44;
    ++device_calls;
    Queue(bus, callback, data, DevicesPayload(), 44);
    return true;
  }
  if (std::strstr(uri, "/stopStreaming")) {
    // Stop only after a stream was confirmed, so the device id must be valid.
    assert(std::strstr(payload, "\"deviceId\":\"remote1\""));
    assert(std::strstr(payload, "\"deviceType\":\"remote\""));
    ++stream_stops;
    *token = 46;
    Queue(bus, callback, data, "{\"returnValue\":true}", 46);
    return true;
  }
  assert(std::strstr(uri, "/stopRecordingVoice"));
  assert(std::strstr(payload, record_ticket.c_str()));
  ++stops;
  *token = 43;
  Queue(bus, callback, data, "{\"returnValue\":true}", 43);
  return true;
}
const char* LSMessageGetPayload(LSMessage* message) {
  return message->payload.c_str();
}
bool LSCallCancel(LSHandle*, LSMessageToken token, LSError*) {
  assert(token >= 42 && token <= 46);
  if (token == 42 || token == 44 || token == 45) ++cancellations;
  for (auto it = pending.begin(); it != pending.end();) {
    if (it->first == token) {
      g_source_destroy(it->second);
      g_source_unref(it->second);
      it = pending.erase(it);
    } else
      ++it;
  }
  return true;
}
bool LSUnregister(LSHandle* bus, LSError*) {
  delete bus;
  --handles;
  return true;
}
}

int main() {
  using namespace std::chrono;
  app_bus.context = g_main_context_new();
  GMainLoop* app_loop = g_main_loop_new(app_bus.context, false);
  std::thread app_dispatch([&] { g_main_loop_run(app_loop); });
  char directory[] = "/tmp/ytaf-mic-test-XXXXXX";
  assert(mkdtemp(directory));
  path = std::string(directory) + "/pcm.sock";
  int server = socket(AF_UNIX, SOCK_STREAM, 0);
  assert(server >= 0);
  sockaddr_un address{};
  address.sun_family = AF_UNIX;
  std::strcpy(address.sun_path, path.c_str());
  assert(bind(server, reinterpret_cast<sockaddr*>(&address), sizeof(address)) ==
         0);
  assert(listen(server, 1) == 0);
  std::thread writer([server] {
    int client = accept(server, nullptr, nullptr);
    assert(client >= 0);
    // Split a sample across recv calls; overflow must discard complete samples.
    const unsigned char data[]{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12};
    assert(send(client, data, 1, 0) == 1);
    std::this_thread::sleep_for(milliseconds(30));
    assert(send(client, data + 1, sizeof(data) - 1, 0) == 11);
    std::this_thread::sleep_for(milliseconds(300));
    close(client);
  });
  ::starboard::shared::webos::LgVoiceCapture capture(8);
  assert(capture.Open());
  unsigned char data[16]{};
  int received = 0;
  auto read_deadline = steady_clock::now() + seconds(2);
  while (received == 0 && steady_clock::now() < read_deadline) {
    received = capture.Read(data, sizeof(data));
    if (received == 0) std::this_thread::sleep_for(milliseconds(10));
  }
  assert(received == 8);
  for (int i = 0; i < 8; ++i) assert(data[i] == i + 1);
  assert(capture.Read(data, sizeof(data)) == 0);
  // Opening an already open microphone clears unread data gracefully.
  assert(capture.Open());
  capture.Close();
  capture.Close();
  assert(capture.Read(data, sizeof(data)) == -1);
  writer.join();
  close(server);
  assert(stops == 1 && cancellations == 1 && handles == 0);

  // Closing before the asynchronous ticket arrives must still stop that ticket.
  // A recording ticket can arrive after the old 500 ms shutdown window.
  reply_delay_ms = 900;
  assert(capture.Open());
  capture.Close();
  assert(stops == 2 && cancellations == 2 && handles == 0);
  reply_delay_ms = 0;

  // Non-300 recordVoice error (6020) tries voiceinput fallback once and
  // surfaces both codes when fallback also fails.
  reject_record = true;
  fallback_devices_error = true;
  fallback_devices_error_code = -1001;
  {
    const int devices_before = device_calls.load();
    const int cancels_before = cancellations.load();
    assert(capture.Open());
    auto deadline = steady_clock::now() + seconds(1);
    while (capture.Read(data, sizeof(data)) >= 0 &&
           steady_clock::now() < deadline)
      std::this_thread::sleep_for(milliseconds(10));
    assert(capture.Error().find("6020") != std::string::npos);
    assert(capture.Error().find("-1001") != std::string::npos);
    capture.Close();
    assert(device_calls.load() == devices_before + 1);
    assert(cancellations == cancels_before + 2 && handles == 0);
  }
  fallback_devices_error = false;

  // Non-300 recordVoice error (6020) succeeds when voiceinput fallback works.
  {
    const std::string broadened_sock =
        std::string(directory) + "/broadened-fallback.sock";
    int br_server = socket(AF_UNIX, SOCK_STREAM, 0);
    assert(br_server >= 0);
    sockaddr_un br_addr{};
    br_addr.sun_family = AF_UNIX;
    std::strcpy(br_addr.sun_path, broadened_sock.c_str());
    assert(bind(br_server, reinterpret_cast<sockaddr*>(&br_addr),
                sizeof(br_addr)) == 0);
    assert(listen(br_server, 1) == 0);
    std::thread br_writer([br_server] {
      int client = accept(br_server, nullptr, nullptr);
      assert(client >= 0);
      const unsigned char pcm[]{21, 22, 23, 24, 25, 26, 27, 28};
      assert(send(client, pcm, sizeof(pcm), 0) ==
             static_cast<ssize_t>(sizeof(pcm)));
      std::this_thread::sleep_for(milliseconds(150));
      close(client);
    });
    stream_path_override = broadened_sock;
    ::starboard::shared::webos::LgVoiceCapture br_capture(8);
    assert(br_capture.Open());
    unsigned char br_data[16]{};
    int br_received = 0;
    auto br_deadline = steady_clock::now() + seconds(2);
    while (br_received == 0 && steady_clock::now() < br_deadline) {
      br_received = br_capture.Read(br_data, sizeof(br_data));
      if (br_received == 0) std::this_thread::sleep_for(milliseconds(10));
    }
    assert(br_received == 8 && br_data[0] == 21 && br_data[7] == 28);
    br_capture.Close();
    br_writer.join();
    close(br_server);
    unlink(broadened_sock.c_str());
    stream_path_override.clear();
  }

  reject_register = true;
  assert(!capture.Open());
  capture.Close();
  assert(handles == 0);
  reject_register = false;
  reject_record = false;
  // A delayed stop reply must be cancelled before the microphone is destroyed;
  // libhelpers' shared app connection and dispatch thread keep running.
  stop_reply_delay_ms = 900;
  {
    ::starboard::shared::webos::LgVoiceCapture delayed_stop(320);
    assert(delayed_stop.Open());
    std::this_thread::sleep_for(milliseconds(30));
    delayed_stop.Close();
  }
  std::this_thread::sleep_for(milliseconds(950));
  assert(pending.empty() && handles == 0);
  stop_reply_delay_ms = 0;

  // AdoptStream supports "socketPath" as well as "websocket".
  {
    const std::string sp_sock =
        std::string(directory) + "/direct-socketpath.sock";
    path = sp_sock;
    use_socket_path_field = true;
    int sp_server = socket(AF_UNIX, SOCK_STREAM, 0);
    assert(sp_server >= 0);
    sockaddr_un sp_addr{};
    sp_addr.sun_family = AF_UNIX;
    std::strcpy(sp_addr.sun_path, path.c_str());
    assert(bind(sp_server, reinterpret_cast<sockaddr*>(&sp_addr),
                sizeof(sp_addr)) == 0);
    assert(listen(sp_server, 1) == 0);
    std::thread sp_writer([sp_server] {
      int client = accept(sp_server, nullptr, nullptr);
      assert(client >= 0);
      const unsigned char pcm[]{11, 22, 33, 44, 55, 66, 77, 88};
      assert(send(client, pcm, sizeof(pcm), 0) ==
             static_cast<ssize_t>(sizeof(pcm)));
      std::this_thread::sleep_for(milliseconds(150));
      close(client);
    });
    ::starboard::shared::webos::LgVoiceCapture sp_capture(8);
    assert(sp_capture.Open());
    unsigned char sp_data[16]{};
    int sp_received = 0;
    auto sp_deadline = steady_clock::now() + seconds(2);
    while (sp_received == 0 && steady_clock::now() < sp_deadline) {
      sp_received = sp_capture.Read(sp_data, sizeof(sp_data));
      if (sp_received == 0) std::this_thread::sleep_for(milliseconds(10));
    }
    assert(sp_received == 8 && sp_data[0] == 11 && sp_data[7] == 88);
    sp_capture.Close();
    sp_writer.join();
    close(sp_server);
    unlink(sp_sock.c_str());
    use_socket_path_field = false;
  }

  // Socket directory candidates:
  // (1) /tmp/voiceinput_<id>.soc falls back to /var/voiceinput/voiceinput_<id>.soc.
  // (2) /var/voiceinput/voiceinput_<id>.soc checks /tmp/voiceinput_<id>.soc
  //     as a second candidate when it exists.
  {
    const std::string primary_dir = std::string(directory) + "/tmp-dir";
    const std::string fallback_dir = std::string(directory) + "/var-dir";
    assert(mkdir(primary_dir.c_str(), 0700) == 0);
    assert(mkdir(fallback_dir.c_str(), 0700) == 0);
    ::starboard::shared::webos::SetLgVoiceSocketDirsForTest(primary_dir,
                                                            fallback_dir);

    // (1) Missing primary /tmp socket -> connects to fallback /var/voiceinput.
    {
      const std::string primary_sock = primary_dir + "/voiceinput_varfb.soc";
      const std::string fallback_sock = fallback_dir + "/voiceinput_varfb.soc";
      int var_server = socket(AF_UNIX, SOCK_STREAM, 0);
      assert(var_server >= 0);
      sockaddr_un var_addr{};
      var_addr.sun_family = AF_UNIX;
      std::strcpy(var_addr.sun_path, fallback_sock.c_str());
      assert(bind(var_server, reinterpret_cast<sockaddr*>(&var_addr),
                  sizeof(var_addr)) == 0);
      assert(listen(var_server, 1) == 0);
      std::thread var_writer([var_server] {
        int client = accept(var_server, nullptr, nullptr);
        assert(client >= 0);
        const unsigned char pcm[]{31, 32, 33, 34, 35, 36, 37, 38};
        assert(send(client, pcm, sizeof(pcm), 0) ==
               static_cast<ssize_t>(sizeof(pcm)));
        std::this_thread::sleep_for(milliseconds(150));
        close(client);
      });
      path = primary_sock;
      use_socket_path_field = true;
      const int devices_before = device_calls.load();
      ::starboard::shared::webos::LgVoiceCapture var_capture(8);
      assert(var_capture.Open());
      unsigned char var_data[16]{};
      int var_received = 0;
      auto var_deadline = steady_clock::now() + seconds(2);
      while (var_received == 0 && steady_clock::now() < var_deadline) {
        var_received = var_capture.Read(var_data, sizeof(var_data));
        if (var_received == 0) std::this_thread::sleep_for(milliseconds(10));
      }
      assert(var_received == 8 && var_data[0] == 31 && var_data[7] == 38);
      var_capture.Close();
      assert(device_calls.load() == devices_before);
      var_writer.join();
      close(var_server);
      unlink(fallback_sock.c_str());
      use_socket_path_field = false;
    }

    // (2) Reported /var/voiceinput socket missing, /tmp counterpart exists.
    {
      const std::string tmp_dual_sock = primary_dir + "/voiceinput_dual.soc";
      const std::string var_dual_sock = fallback_dir + "/voiceinput_dual.soc";
      int dual_server = socket(AF_UNIX, SOCK_STREAM, 0);
      assert(dual_server >= 0);
      sockaddr_un dual_addr{};
      dual_addr.sun_family = AF_UNIX;
      std::strcpy(dual_addr.sun_path, tmp_dual_sock.c_str());
      assert(bind(dual_server, reinterpret_cast<sockaddr*>(&dual_addr),
                  sizeof(dual_addr)) == 0);
      assert(listen(dual_server, 1) == 0);
      std::thread dual_writer([dual_server] {
        int client = accept(dual_server, nullptr, nullptr);
        assert(client >= 0);
        const unsigned char pcm[]{41, 42, 43, 44, 45, 46, 47, 48};
        assert(send(client, pcm, sizeof(pcm), 0) ==
               static_cast<ssize_t>(sizeof(pcm)));
        std::this_thread::sleep_for(milliseconds(150));
        close(client);
      });
      path = var_dual_sock;
      use_socket_path_field = true;
      const int devices_before = device_calls.load();
      ::starboard::shared::webos::LgVoiceCapture dual_capture(8);
      assert(dual_capture.Open());
      unsigned char dual_data[16]{};
      int dual_received = 0;
      auto dual_deadline = steady_clock::now() + seconds(2);
      while (dual_received == 0 && steady_clock::now() < dual_deadline) {
        dual_received = dual_capture.Read(dual_data, sizeof(dual_data));
        if (dual_received == 0) std::this_thread::sleep_for(milliseconds(10));
      }
      assert(dual_received == 8 && dual_data[0] == 41 && dual_data[7] == 48);
      dual_capture.Close();
      assert(device_calls.load() == devices_before);
      dual_writer.join();
      close(dual_server);
      unlink(tmp_dual_sock.c_str());
      use_socket_path_field = false;
    }

    ::starboard::shared::webos::SetLgVoiceSocketDirsForTest("", "");
    rmdir(primary_dir.c_str());
    rmdir(fallback_dir.c_str());
  }

  // recordVoice socket timeout must cleanly stop the first voiceconductor
  // session (stopRecordingVoice with voiceTicket) and try voiceinput once.
  {
    const std::string missing_rec_sock =
        std::string(directory) + "/voiceinput_missing_rec.soc";
    const std::string fallback_ok_sock =
        std::string(directory) + "/voiceinput_fb_after_timeout.soc";
    int fb_server = socket(AF_UNIX, SOCK_STREAM, 0);
    assert(fb_server >= 0);
    sockaddr_un fb_addr{};
    fb_addr.sun_family = AF_UNIX;
    std::strcpy(fb_addr.sun_path, fallback_ok_sock.c_str());
    assert(bind(fb_server, reinterpret_cast<sockaddr*>(&fb_addr),
                sizeof(fb_addr)) == 0);
    assert(listen(fb_server, 1) == 0);
    std::thread fb_writer([fb_server] {
      int client = accept(fb_server, nullptr, nullptr);
      assert(client >= 0);
      const unsigned char pcm[]{51, 52, 53, 54, 55, 56, 57, 58};
      assert(send(client, pcm, sizeof(pcm), 0) ==
             static_cast<ssize_t>(sizeof(pcm)));
      std::this_thread::sleep_for(milliseconds(150));
      close(client);
    });
    record_ticket = "TIMEOUT-TICKET";
    path = missing_rec_sock;
    stream_path_override = fallback_ok_sock;
    use_socket_path_field = true;
    const int stops_before = stops.load();
    const int devices_before = device_calls.load();
    const int streams_before = stream_calls.load();
    const int stream_stops_before = stream_stops.load();
    {
      ::starboard::shared::webos::LgVoiceCapture timeout_fb(8);
      assert(timeout_fb.Open());
      unsigned char fb_data[16]{};
      int fb_received = 0;
      auto fb_deadline = steady_clock::now() + seconds(5);
      while (fb_received == 0 && steady_clock::now() < fb_deadline) {
        fb_received = timeout_fb.Read(fb_data, sizeof(fb_data));
        if (fb_received == 0) std::this_thread::sleep_for(milliseconds(10));
      }
      assert(fb_received == 8 && fb_data[0] == 51 && fb_data[7] == 58);
      timeout_fb.Close();
    }
    fb_writer.join();
    close(fb_server);
    unlink(fallback_ok_sock.c_str());
    assert(stops.load() == stops_before + 1);
    assert(device_calls.load() == devices_before + 1);
    assert(stream_calls.load() == streams_before + 1);
    assert(stream_stops.load() == stream_stops_before + 1);
    stream_path_override.clear();
    use_socket_path_field = false;
    record_ticket = "TEST-TICKET";
  }

  // If voiceinput fallback also fails after recordVoice socket timeout, fail
  // cleanly without looping.
  {
    const std::string missing_rec_sock =
        std::string(directory) + "/voiceinput_missing_both.soc";
    path = missing_rec_sock;
    fallback_devices_error = true;
    fallback_devices_error_code = -1001;
    const int stops_before = stops.load();
    const int devices_before = device_calls.load();
    {
      ::starboard::shared::webos::LgVoiceCapture timeout_fail(8);
      assert(timeout_fail.Open());
      unsigned char fail_data[8]{};
      auto fail_deadline = steady_clock::now() + seconds(5);
      while (timeout_fail.Read(fail_data, sizeof(fail_data)) >= 0 &&
             steady_clock::now() < fail_deadline) {
        std::this_thread::sleep_for(milliseconds(10));
      }
      assert(timeout_fail.Error().find("sock-timeout") != std::string::npos);
      assert(timeout_fail.Error().find("-1001") != std::string::npos);
      timeout_fail.Close();
    }
    assert(stops.load() == stops_before + 1);
    assert(device_calls.load() == devices_before + 1);
    fallback_devices_error = false;
  }

  // C1: voiceconductor returns 300, so capture must fall back to voiceinput.
  const std::string pcm_path = std::string(directory) + "/pcm.sock";
  const std::string fallback_path = std::string(directory) + "/fallback.sock";
  path = fallback_path;
  int fallback_server = socket(AF_UNIX, SOCK_STREAM, 0);
  assert(fallback_server >= 0);
  sockaddr_un fallback_address{};
  fallback_address.sun_family = AF_UNIX;
  std::strcpy(fallback_address.sun_path, path.c_str());
  assert(bind(fallback_server,
              reinterpret_cast<sockaddr*>(&fallback_address),
              sizeof(fallback_address)) == 0);
  assert(listen(fallback_server, 1) == 0);
  std::thread fallback_writer([fallback_server] {
    int client = accept(fallback_server, nullptr, nullptr);
    assert(client >= 0);
    const unsigned char pcm[]{1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12};
    assert(send(client, pcm, sizeof(pcm), 0) ==
           static_cast<ssize_t>(sizeof(pcm)));
    std::this_thread::sleep_for(milliseconds(300));
    close(client);
  });
  fallback = true;
  const int stops_before = stops.load();
  const int stream_stops_before_c1 = stream_stops.load();
  const int cancels_before = cancellations.load();
  {
    ::starboard::shared::webos::LgVoiceCapture fallback_capture(8);
    assert(fallback_capture.Open());
    unsigned char fallback_data[16]{};
    int fallback_received = 0;
    auto fallback_deadline = steady_clock::now() + seconds(2);
    while (fallback_received == 0 &&
           steady_clock::now() < fallback_deadline) {
      fallback_received = fallback_capture.Read(fallback_data,
                                                sizeof(fallback_data));
      if (fallback_received == 0)
        std::this_thread::sleep_for(milliseconds(10));
    }
    assert(fallback_received == 8);
    for (int i = 0; i < 8; ++i) assert(fallback_data[i] == i + 1);
    fallback_capture.Close();
  }
  fallback_writer.join();
  close(fallback_server);
  fallback = false;
  assert(stops == stops_before);
  assert(stream_stops == stream_stops_before_c1 + 1);
  assert(cancellations == cancels_before + 3);
  assert(handles == 0);

  // No remote in the device list must fail cleanly instead of hanging.
  fallback = true;
  fallback_no_device = true;
  {
    ::starboard::shared::webos::LgVoiceCapture no_device(8);
    assert(no_device.Open());
    auto no_device_deadline = steady_clock::now() + seconds(1);
    while (no_device.Error().empty() &&
           steady_clock::now() < no_device_deadline)
      std::this_thread::sleep_for(milliseconds(10));
    assert(no_device.Error().find("no remote device") != std::string::npos);
    no_device.Close();
  }
  fallback_no_device = false;
  fallback = false;
  assert(handles == 0);

  // Fallback lifecycle: Close() must never leave a streaming session behind.
  const std::string lifecycle_path = std::string(directory) + "/lifecycle.sock";
  path = lifecycle_path;
  int lifecycle_server = socket(AF_UNIX, SOCK_STREAM, 0);
  assert(lifecycle_server >= 0);
  sockaddr_un lifecycle_address{};
  lifecycle_address.sun_family = AF_UNIX;
  std::strcpy(lifecycle_address.sun_path, path.c_str());
  assert(bind(lifecycle_server,
              reinterpret_cast<sockaddr*>(&lifecycle_address),
              sizeof(lifecycle_address)) == 0);
  // Connections may queue without accept(); these tests never read audio.
  assert(listen(lifecycle_server, 16) == 0);
  auto wait_for = [](auto predicate) {
    auto limit = steady_clock::now() + seconds(2);
    while (!predicate() && steady_clock::now() < limit)
      std::this_thread::sleep_for(milliseconds(2));
    return predicate();
  };

  // Closing while getDevices is pending must not start or stop a stream.
  {
    fallback = true;
    devices_delay_ms = 400;
    int calls_before = stream_calls.load();
    int stops_before = stream_stops.load();
    int devices_before = device_calls.load();
    {
      ::starboard::shared::webos::LgVoiceCapture pending_devices(8);
      assert(pending_devices.Open());
      assert(wait_for([&] { return device_calls.load() > devices_before; }));
      pending_devices.Close();
    }
    assert(stream_calls.load() == calls_before);
    assert(stream_stops.load() == stops_before);
    std::this_thread::sleep_for(milliseconds(500));
    assert(stream_calls.load() == calls_before);
    assert(stream_stops.load() == stops_before);
    assert(handles == 0);
    devices_delay_ms = 0;
    fallback = false;
  }

  // Closing while startStreaming is pending must stop the late stream once.
  {
    fallback = true;
    stream_delay_ms = 400;
    int calls_before = stream_calls.load();
    int stops_before = stream_stops.load();
    {
      ::starboard::shared::webos::LgVoiceCapture pending_stream(8);
      assert(pending_stream.Open());
      assert(wait_for([&] { return stream_calls.load() > calls_before; }));
      pending_stream.Close();
    }
    assert(stream_calls.load() == calls_before + 1);
    assert(stream_stops.load() == stops_before + 1);
    assert(handles == 0);
    stream_delay_ms = 0;
    fallback = false;
  }

  // A start reply that misses the shutdown window still must not leak a stream.
  {
    fallback = true;
    stream_delay_ms = 2500;
    int calls_before = stream_calls.load();
    int stops_before = stream_stops.load();
    {
      ::starboard::shared::webos::LgVoiceCapture timed_out(8);
      assert(timed_out.Open());
      assert(wait_for([&] { return stream_calls.load() > calls_before; }));
      auto closed_at = steady_clock::now();
      timed_out.Close();
      // Shutdown stays bounded even though the start reply is still pending.
      assert(steady_clock::now() - closed_at < seconds(5));
    }
    assert(stream_calls.load() == calls_before + 1);
    assert(stream_stops.load() == stops_before + 1);
    std::this_thread::sleep_for(milliseconds(600));
    assert(stream_stops.load() == stops_before + 1);
    assert(pending.empty() && handles == 0);
    stream_delay_ms = 0;
    fallback = false;
  }

  // A late subscription reply after stop must not reopen or double-stop.
  {
    fallback = true;
    stop_reply_delay_ms = 400;
    late_subscription_delay_ms = 150;
    int calls_before = stream_calls.load();
    int stops_before = stream_stops.load();
    int native_stops_before = stops.load();
    {
      ::starboard::shared::webos::LgVoiceCapture late_reply(8);
      assert(late_reply.Open());
      assert(wait_for([&] { return stream_calls.load() > calls_before; }));
      std::this_thread::sleep_for(milliseconds(20));
      late_reply.Close();
    }
    assert(stream_stops.load() == stops_before + 1);
    assert(stops.load() == native_stops_before);
    std::this_thread::sleep_for(milliseconds(200));
    assert(stream_stops.load() == stops_before + 1);
    assert(pending.empty() && handles == 0);
    late_subscription_delay_ms = 0;
    stop_reply_delay_ms = 0;
    fallback = false;
  }

  // Repeated Open/Close cycles stop exactly one stream per cycle.
  {
    fallback = true;
    int stops_before = stream_stops.load();
    int calls_before = stream_calls.load();
    ::starboard::shared::webos::LgVoiceCapture cycle(8);
    for (int i = 0; i < 3; ++i) {
      assert(cycle.Open());
      int target = calls_before + i + 1;
      assert(wait_for([&] { return stream_calls.load() >= target; }));
      cycle.Close();
    }
    assert(stream_calls.load() == calls_before + 3);
    assert(stream_stops.load() == stops_before + 3);
    assert(pending.empty() && handles == 0);
    fallback = false;
  }
  close(lifecycle_server);

  // Native LG IME fallback callback:
  // (a) Must NEVER fire when direct PCM capture succeeds.
  // (b) Must fire once on 0-byte failure (recordVoice + voiceinput both fail).
  // (c) Must latch direct_capture_blocked on ENOENT + fallback denied (-1) so
  //     subsequent Open() calls trigger immediately without waiting on LS2.
  {
    ::starboard::shared::webos::ResetLgVoiceDirectBlockedForTest();
    ime_fallback_calls.store(0);
    ::starboard::shared::webos::SetLgVoiceImeFallbackHandler(
        []() { ime_fallback_calls.fetch_add(1); });

    // (a) Direct capture succeeds -> IME fallback must NOT fire.
    const std::string ime_ok_sock = std::string(directory) + "/ime-ok.sock";
    int ok_server = socket(AF_UNIX, SOCK_STREAM, 0);
    assert(ok_server >= 0);
    sockaddr_un ok_addr{};
    ok_addr.sun_family = AF_UNIX;
    std::strcpy(ok_addr.sun_path, ime_ok_sock.c_str());
    assert(bind(ok_server, reinterpret_cast<sockaddr*>(&ok_addr),
                sizeof(ok_addr)) == 0);
    assert(listen(ok_server, 1) == 0);
    std::thread ok_writer([ok_server] {
      int client = accept(ok_server, nullptr, nullptr);
      assert(client >= 0);
      const unsigned char pcm[]{61, 62, 63, 64};
      assert(send(client, pcm, sizeof(pcm), 0) ==
             static_cast<ssize_t>(sizeof(pcm)));
      std::this_thread::sleep_for(milliseconds(100));
      close(client);
    });
    path = ime_ok_sock;
    {
      ::starboard::shared::webos::LgVoiceCapture cap(8);
      assert(cap.Open());
      unsigned char buf[8]{};
      int got = 0;
      auto lim = steady_clock::now() + seconds(2);
      while (got == 0 && steady_clock::now() < lim) {
        got = cap.Read(buf, sizeof(buf));
        if (got == 0) std::this_thread::sleep_for(milliseconds(10));
      }
      assert(got == 4 && buf[0] == 61 && buf[3] == 64);
      cap.Close();
    }
    ok_writer.join();
    close(ok_server);
    unlink(ime_ok_sock.c_str());
    assert(ime_fallback_calls.load() == 0);

    // (b) + (c) recordVoice socket ENOENT timeout + voiceinput getDevices
    // denied (-1) -> fires IME fallback once AND latches direct_capture_blocked.
    path = std::string(directory) + "/does-not-exist-ime.sock";
    fallback_devices_error = true;
    fallback_devices_error_code = -1;
    const int devices_before = device_calls.load();
    {
      ::starboard::shared::webos::LgVoiceCapture cap(8);
      assert(cap.Open());
      unsigned char buf[8]{};
      auto lim = steady_clock::now() + seconds(5);
      while (cap.Read(buf, sizeof(buf)) >= 0 && steady_clock::now() < lim) {
        std::this_thread::sleep_for(milliseconds(10));
      }
      assert(ime_fallback_calls.load() == 1);
      cap.Close();
    }
    assert(device_calls.load() == devices_before + 1);
    fallback_devices_error = false;
    fallback_devices_error_code = -1001;

    // Subsequent mic click skips the 2s socket timeout and LS2 completely.
    const int devices_after_latch = device_calls.load();
    const int stops_after_latch = stops.load();
    {
      auto start_ts = steady_clock::now();
      ::starboard::shared::webos::LgVoiceCapture latched(8);
      assert(!latched.Open());
      assert(steady_clock::now() - start_ts < milliseconds(500));
      assert(ime_fallback_calls.load() == 2);
      latched.Close();
    }
    assert(device_calls.load() == devices_after_latch);
    assert(stops.load() == stops_after_latch);

    ::starboard::shared::webos::SetLgVoiceImeFallbackHandler(nullptr);
    ::starboard::shared::webos::ResetLgVoiceDirectBlockedForTest();
  }

  unlink(lifecycle_path.c_str());
  unlink(fallback_path.c_str());
  unlink(pcm_path.c_str());
  rmdir(directory);
  g_main_loop_quit(app_loop);
  app_dispatch.join();
  g_main_loop_unref(app_loop);
  g_main_context_unref(app_bus.context);
  std::puts(
      "LG voice capture: PCM, overflow, reopen, shutdown, service failures, "
      "socketPath, /var/voiceinput + /tmp candidates, broadened + timeout "
      "fallback, IME fallback + latch, and lifecycle races passed");
}
