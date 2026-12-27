#include "starboard/webos/arm/lg_voice_capture.h"

#include <glib.h>
#include <json-c/json.h>
#include <luna-service2/lunaservice.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

#include <algorithm>
#include <atomic>
#include <cerrno>
#include <chrono>
#include <condition_variable>
#include <cstring>
#include <functional>
#include <mutex>
#include <thread>
#include <vector>

#include "starboard/common/log.h"
#include "starboard/webos/arm/lg_native_bus.h"

namespace starboard {
namespace shared {
namespace webos {
namespace {
const char kRecord[] = "luna://com.webos.service.voiceconductor/recordVoice";
const char kStop[] =
    "luna://com.webos.service.voiceconductor/stopRecordingVoice";
// C1 (and newer webOS) voiceconductor can reject app recordVoice or expose an
// inaccessible socket. The raw voiceinput service may still expose the remote
// microphone, so use it as a single fallback attempt before failing.
const char kDevices[] = "luna://com.webos.service.voiceinput/getDevices";
const char kStream[] = "luna://com.webos.service.voiceinput/startStreaming";
const char kStreamStop[] = "luna://com.webos.service.voiceinput/stopStreaming";

std::atomic<VoiceImeFallbackHandler> g_voice_ime_handler{nullptr};
std::atomic<bool> g_direct_capture_blocked{false};

std::mutex g_socket_dirs_mutex;
std::string g_primary_socket_dir = "/tmp";
std::string g_fallback_socket_dir = "/var/voiceinput";

std::string StringField(json_object* object, const char* key) {
  json_object* value = nullptr;
  if (!json_object_object_get_ex(object, key, &value) ||
      !json_object_is_type(value, json_type_string))
    return {};
  return json_object_get_string(value);
}

std::string SocketPathField(json_object* object) {
  std::string path = StringField(object, "socketPath");
  if (!path.empty()) return path;
  return StringField(object, "websocket");
}

std::string ErrorCode(json_object* object) {
  json_object* value = nullptr;
  if (!json_object_object_get_ex(object, "errorCode", &value)) return "-1";
  if (json_object_is_type(value, json_type_string))
    return json_object_get_string(value);
  if (json_object_is_type(value, json_type_int))
    return std::to_string(json_object_get_int(value));
  return "-1";
}

void GetVoiceSocketDirs(std::string* primary_dir, std::string* fallback_dir) {
  std::lock_guard<std::mutex> lock(g_socket_dirs_mutex);
  *primary_dir = g_primary_socket_dir;
  *fallback_dir = g_fallback_socket_dir;
}

std::vector<std::string> BuildVoiceSocketCandidates(
    const std::string& explicit_path,
    const std::string& device_id,
    bool allow_default_fallback) {
  std::string primary_dir;
  std::string fallback_dir;
  GetVoiceSocketDirs(&primary_dir, &fallback_dir);
  const std::string tmp_prefix = primary_dir + "/voiceinput_";
  const std::string var_prefix = fallback_dir + "/voiceinput_";

  std::vector<std::string> candidates;
  const auto add_unique = [&candidates](const std::string& candidate) {
    if (candidate.empty()) return;
    if (std::find(candidates.begin(), candidates.end(), candidate) ==
        candidates.end()) {
      candidates.push_back(candidate);
    }
  };

  if (!explicit_path.empty()) {
    add_unique(explicit_path);
    if (explicit_path.compare(0, tmp_prefix.size(), tmp_prefix) == 0 &&
        explicit_path.size() > tmp_prefix.size()) {
      add_unique(var_prefix + explicit_path.substr(tmp_prefix.size()));
    } else if (explicit_path.compare(0, var_prefix.size(), var_prefix) == 0 &&
               explicit_path.size() > var_prefix.size()) {
      // If voiceconductor reports /var/voiceinput/voiceinput_<id>.soc and a
      // matching /tmp/voiceinput_<id>.soc exists, queue it as second candidate.
      const std::string alt_tmp =
          tmp_prefix + explicit_path.substr(var_prefix.size());
      struct stat st {};
      if (stat(alt_tmp.c_str(), &st) == 0) {
        add_unique(alt_tmp);
      }
    }
  } else if (allow_default_fallback && !device_id.empty()) {
    add_unique(tmp_prefix + device_id + ".soc");
    add_unique(var_prefix + device_id + ".soc");
  }
  return candidates;
}
}  // namespace

void SetLgVoiceImeFallbackHandler(VoiceImeFallbackHandler handler) {
  g_voice_ime_handler.store(handler);
}

// Host-test hooks to redirect socket directories and reset the per-process
// direct-capture-blocked latch without touching system paths.
void SetLgVoiceSocketDirsForTest(const std::string& primary_dir,
                                 const std::string& fallback_dir) {
  std::lock_guard<std::mutex> lock(g_socket_dirs_mutex);
  g_primary_socket_dir = primary_dir.empty() ? "/tmp" : primary_dir;
  g_fallback_socket_dir =
      fallback_dir.empty() ? "/var/voiceinput" : fallback_dir;
}

void ResetLgVoiceDirectBlockedForTest() {
  g_direct_capture_blocked.store(false);
}

struct LgVoiceCapture::Impl {
  explicit Impl(size_t capacity) : buffer(capacity & ~size_t(1)) {}
  std::vector<unsigned char> buffer;
  size_t head = 0;
  size_t count = 0;
  std::mutex mutex;
  std::condition_variable ready_cv;
  std::thread worker;
  bool ready = false;
  bool registered = false;
  bool stopping = false;
  bool stop_sent = false;
  bool ended = false;
  std::string error;
  GMainContext* context = nullptr;
  GMainLoop* loop = nullptr;
  LSHandle* bus = nullptr;
  GMainContext* bus_context = nullptr;
  LSMessageToken token = LSMESSAGE_TOKEN_INVALID;
  LSMessageToken stop_token = LSMESSAGE_TOKEN_INVALID;
  LSMessageToken record_stop_token = LSMESSAGE_TOKEN_INVALID;
  LSMessageToken device_token = LSMESSAGE_TOKEN_INVALID;
  LSMessageToken fallback_token = LSMESSAGE_TOKEN_INVALID;
  bool fallback_requested = false;
  // startStreaming was issued (or completed) but no successful reply yet.
  bool stream_requested = false;
  // voiceinput confirmed a stream; stopStreaming is now allowed.
  bool fallback_active = false;
  std::string device_id;
  int audio_fd = -1;
  bool connecting = false;
  std::vector<std::string> pending_paths;
  size_t pending_path_index = 0;
  std::string active_connect_path;
  std::chrono::steady_clock::time_point connect_deadline;
  bool pending_byte = false;
  unsigned char first_byte = 0;
  std::string ticket;
  std::chrono::steady_clock::time_point deadline;
  std::string record_error_code;
  int record_sock_errno = 0;
  std::string fallback_error_code;
  size_t total_bytes_received = 0;
  bool ime_fallback_triggered = false;

  void Fail(const std::string& reason) {
    std::string full_reason = reason;
    if (fallback_requested && !record_error_code.empty() &&
        full_reason.find("recordVoice") == std::string::npos) {
      full_reason = "recordVoice(" + record_error_code + ") -> " + full_reason;
    }
    bool first_failure = false;
    size_t bytes_received = 0;
    {
      std::lock_guard<std::mutex> lock(mutex);
      bytes_received = total_bytes_received;
      if (error.empty()) {
        error = full_reason;
        first_failure = true;
      }
    }
    if (first_failure) {
      SB_LOG(WARNING) << "[voice] capture failed: " << full_reason;
    }
    if (first_failure && bytes_received == 0 && !stopping &&
        !ime_fallback_triggered) {
      VoiceImeFallbackHandler handler = g_voice_ime_handler.load();
      if (handler != nullptr) {
        if ((record_sock_errno == ENOENT || record_sock_errno == EACCES) &&
            fallback_error_code == "-1") {
          g_direct_capture_blocked.store(true);
          SB_LOG(INFO) << "[voice] Direct capture blocked (errno="
                       << record_sock_errno
                       << ", fallback=" << fallback_error_code
                       << "); latching native keyboard fallback";
        }
        ime_fallback_triggered = true;
        SB_LOG(INFO) << "[voice] Direct capture failed with 0 bytes; opening "
                        "native keyboard fallback";
        handler();
      }
    }
  }

  // Serialize calls and cancellation with libhelpers' dispatch thread.
  void OnBus(const std::function<void()>& function) {
    if (!bus_context) {
      function();
      return;
    }
    struct Task {
      std::function<void()> function;
      std::mutex mutex;
      std::condition_variable cv;
      bool done = false;
    } task;
    task.function = function;
    g_main_context_invoke(
        bus_context,
        [](gpointer opaque) -> gboolean {
          auto* task = static_cast<Task*>(opaque);
          task->function();
          {
            std::lock_guard<std::mutex> lock(task->mutex);
            task->done = true;
            task->cv.notify_one();
          }
          return G_SOURCE_REMOVE;
        },
        &task);
    std::unique_lock<std::mutex> lock(task.mutex);
    task.cv.wait(lock, [&task] { return task.done; });
  }

  static bool QueuePayload(LSMessage* message, void* opaque,
                           void (Impl::*handler)(const std::string&)) {
    auto* self = static_cast<Impl*>(opaque);
    struct Reply {
      Impl* self;
      std::string payload;
      void (Impl::*handler)(const std::string&);
    };
    const char* raw_payload = LSMessageGetPayload(message);
    auto* reply = new Reply{self, raw_payload ? raw_payload : "", handler};
    GSource* source = g_idle_source_new();
    g_source_set_callback(
        source,
        [](gpointer opaque) -> gboolean {
          auto* reply = static_cast<Reply*>(opaque);
          (reply->self->*reply->handler)(reply->payload);
          return G_SOURCE_REMOVE;
        },
        reply, [](gpointer opaque) { delete static_cast<Reply*>(opaque); });
    g_source_attach(source, self->context);
    g_source_unref(source);
    return true;
  }

  static bool QueueRecord(LSHandle*, LSMessage* message, void* opaque) {
    return QueuePayload(message, opaque, &Impl::OnRecord);
  }

  static bool QueueDevices(LSHandle*, LSMessage* message, void* opaque) {
    return QueuePayload(message, opaque, &Impl::OnDevices);
  }

  static bool QueueStream(LSHandle*, LSMessage* message, void* opaque) {
    return QueuePayload(message, opaque, &Impl::OnStream);
  }

  static bool IgnoreStopReply(LSHandle*, LSMessage*, void*) { return true; }

  void QueueSocketCandidates(const std::string& explicit_path,
                             const std::string& dev_id,
                             bool allow_default_fallback) {
    if (stopping || audio_fd >= 0 || !pending_paths.empty()) return;
    pending_paths = BuildVoiceSocketCandidates(explicit_path, dev_id,
                                               allow_default_fallback);
    pending_path_index = 0;
    if (!pending_paths.empty()) {
      connect_deadline =
          std::chrono::steady_clock::now() + std::chrono::seconds(2);
    }
  }

  void AdoptStream(json_object* object) {
    std::string ticket = StringField(object, "voiceTicket");
    std::string path = SocketPathField(object);
    if (!ticket.empty()) this->ticket = ticket;
    if (stopping) RequestStopRecording();
    if (!path.empty()) {
      QueueSocketCandidates(path, "", /*allow_default_fallback=*/false);
    }
    std::string event = StringField(object, "event");
    if (event == "stop" || event == "end" || event == "cancel") {
      std::lock_guard<std::mutex> lock(mutex);
      ended = true;
    }
  }

  void StartFallbackAfterSocketFailure(int err, bool timed_out) {
    record_sock_errno = err;
    record_error_code = timed_out ? ("sock-timeout-" + std::to_string(err))
                                  : ("sock-" + std::to_string(err));
    SB_LOG(WARNING) << "[voice] recordVoice socket failed (errno=" << err
                    << (timed_out ? ", timeout" : "")
                    << "); stopping recordVoice and trying voiceinput fallback";

    if (audio_fd >= 0) {
      close(audio_fd);
      audio_fd = -1;
    }
    connecting = false;
    pending_paths.clear();
    pending_path_index = 0;
    active_connect_path.clear();

    if (bus && token != LSMESSAGE_TOKEN_INVALID) {
      LSError ls_error;
      LSErrorInit(&ls_error);
      OnBus([&] { LSCallCancel(bus, token, &ls_error); });
      LSErrorFree(&ls_error);
      token = LSMESSAGE_TOKEN_INVALID;
    }

    if (bus && !ticket.empty()) {
      const std::string ticket_to_stop = ticket;
      ticket.clear();
      LSError ls_error;
      LSErrorInit(&ls_error);
      json_object* request = json_object_new_object();
      json_object_object_add(request, "voiceTicket",
                             json_object_new_string(ticket_to_stop.c_str()));
      const std::string body = json_object_to_json_string_ext(
          request, JSON_C_TO_STRING_PLAIN);
      json_object_put(request);
      OnBus([&] {
        LSCallOneReply(bus, kStop, body.c_str(), IgnoreStopReply, nullptr,
                       &record_stop_token, &ls_error);
      });
      LSErrorFree(&ls_error);
    } else {
      ticket.clear();
    }

    fallback_requested = true;
    StartFallback();
  }

  void StartFallback() {
    // There is nothing to stop if shutdown already began.
    if (stopping) return;
    LSError ls_error;
    LSErrorInit(&ls_error);
    OnBus([&] {
      if (!LSCallOneReply(bus, kDevices, "{}", QueueDevices, this,
                          &device_token, &ls_error))
        Fail("voiceinput getDevices call failed");
    });
    LSErrorFree(&ls_error);
  }

  void StartStreaming() {
    // A delayed getDevices reply must never start capture after Close().
    if (stopping) return;
    json_object* request = json_object_new_object();
    json_object_object_add(request, "deviceId",
                           json_object_new_string(device_id.c_str()));
    json_object_object_add(request, "deviceType",
                           json_object_new_string("remote"));
    json_object_object_add(request, "keyType",
                           json_object_new_string("thinQtv"));
    json_object_object_add(request, "subscribe", json_object_new_boolean(true));
    std::string body = json_object_to_json_string_ext(
        request, JSON_C_TO_STRING_PLAIN);
    json_object_put(request);
    LSError ls_error;
    LSErrorInit(&ls_error);
    bool called = false;
    OnBus([&] {
      called = LSCall(bus, kStream, body.c_str(), QueueStream, this,
                      &fallback_token, &ls_error);
      if (!called) Fail("voiceinput startStreaming call failed");
    });
    stream_requested = called;
    LSErrorFree(&ls_error);
  }

  void OnDevices(const std::string& payload) {
    json_object* object = json_tokener_parse(payload.c_str());
    if (!object) {
      Fail("voiceinput getDevices returned invalid JSON");
      return;
    }
    json_object* result = nullptr;
    json_object* devices = nullptr;
    const bool rv_ok =
        json_object_object_get_ex(object, "returnValue", &result) &&
        json_object_get_boolean(result);
    if (!rv_ok) {
      std::string code = ErrorCode(object);
      std::string err_text = StringField(object, "errorText").substr(0, 160);
      fallback_error_code = code;
      json_object_put(object);
      if (stopping) {
        g_main_loop_quit(loop);
        return;
      }
      Fail("getDevices failed (" + code + "): " + err_text);
      return;
    }
    if (json_object_object_get_ex(object, "devices", &devices) &&
        json_object_is_type(devices, json_type_array)) {
      const int device_count = json_object_array_length(devices);
      for (int i = 0; i < device_count && device_id.empty(); ++i) {
        json_object* device = json_object_array_get_idx(devices, i);
        if (StringField(device, "deviceType") == "remote") {
          std::string id = StringField(device, "id");
          if (!id.empty()) device_id = id;
        }
      }
    }
    json_object_put(object);
    if (stopping) return;
    if (device_id.empty()) {
      Fail("voiceinput has no remote device");
      return;
    }
    StartStreaming();
  }

  void SendStreamStop() {
    // The device id is guaranteed once startStreaming was issued.
    if (stop_sent || device_id.empty()) return;
    stop_sent = true;
    json_object* request = json_object_new_object();
    // Only call this once a stream was confirmed, so the device id is valid.
    json_object_object_add(request, "deviceId",
                           json_object_new_string(device_id.c_str()));
    json_object_object_add(request, "deviceType",
                           json_object_new_string("remote"));
    json_object_object_add(request, "keyType",
                           json_object_new_string("thinQtv"));
    std::string body = json_object_to_json_string_ext(
        request, JSON_C_TO_STRING_PLAIN);
    json_object_put(request);
    LSError ls_error;
    LSErrorInit(&ls_error);
    OnBus([&] {
      if (!LSCallOneReply(bus, kStreamStop, body.c_str(), StopReply, this,
                          &stop_token, &ls_error))
        Fail("voiceinput stopStreaming call failed");
    });
    LSErrorFree(&ls_error);
  }

  void OnStream(const std::string& payload) {
    json_object* object = json_tokener_parse(payload.c_str());
    if (!object) {
      stream_requested = false;
      if (stopping) {
        g_main_loop_quit(loop);
      } else {
        Fail("voiceinput startStreaming returned invalid JSON");
      }
      return;
    }
    json_object* result = nullptr;
    bool ok = json_object_object_get_ex(object, "returnValue", &result) &&
              json_object_get_boolean(result);
    if (!ok) {
      stream_requested = false;
      std::string code = ErrorCode(object);
      fallback_error_code = code;
      std::string reason =
          "startStreaming failed (" + code + "): " +
          StringField(object, "errorText").substr(0, 160);
      json_object_put(object);
      if (stopping) {
        // No stream exists, so there is nothing to stop.
        g_main_loop_quit(loop);
      } else {
        Fail(reason);
      }
      return;
    }
    if (fallback_active) {
      // Later subscription messages must not reopen the PCM socket.
      std::string event = StringField(object, "event");
      if (event == "stop" || event == "end" || event == "cancel") {
        std::lock_guard<std::mutex> lock(mutex);
        ended = true;
      }
      json_object_put(object);
      return;
    }
    fallback_active = true;
    stream_requested = false;
    if (stopping) {
      // A startStreaming reply that arrives during shutdown is the only point
      // where a stop with a valid device id can be issued.
      SendStreamStop();
      json_object_put(object);
      return;
    }
    std::string path = SocketPathField(object);
    QueueSocketCandidates(path, device_id, /*allow_default_fallback=*/true);
    json_object_put(object);
  }

  void OnRecord(const std::string& payload) {
    if (fallback_requested) return;
    auto* self = this;
    json_object* object = json_tokener_parse(payload.c_str());
    if (!object) {
      self->Fail("voiceconductor returned invalid JSON");
      return;
    }
    json_object* result = nullptr;
    if (StringField(object, "event") == "error" ||
        (json_object_object_get_ex(object, "returnValue", &result) &&
         !json_object_get_boolean(result))) {
      std::string code = ErrorCode(object);
      std::string err_text = StringField(object, "errorText").substr(0, 160);
      record_error_code = code;
      json_object_put(object);
      if (audio_fd < 0 && total_bytes_received == 0) {
        // Broaden fallback beyond errorCode 300: any recordVoice error before
        // audio flows triggers one voiceinput fallback attempt before failing.
        self->fallback_requested = true;
        self->pending_paths.clear();
        self->pending_path_index = 0;
        self->ticket.clear();
        SB_LOG(WARNING) << "[voice] recordVoice failed (code=" << code
                        << "); trying voiceinput fallback";
        if (self->stopping) {
          // Close() happened before voiceconductor rejected recordVoice.
          g_main_loop_quit(self->loop);
          return;
        }
        self->StartFallback();
        return;
      }
      self->Fail("recordVoice failed (" + code + "): " + err_text);
      return;
    }
    self->AdoptStream(object);
    json_object_put(object);
  }

  void ConnectNext() {
    if (pending_paths.empty()) return;
    if (pending_path_index >= pending_paths.size()) pending_path_index = 0;
    const std::string path = pending_paths[pending_path_index];
    // Despite its JSON field name, the official app uses an AF_UNIX stream.
    if (path.empty() || path.size() >= sizeof(sockaddr_un::sun_path)) {
      pending_paths.erase(pending_paths.begin() +
                          static_cast<std::ptrdiff_t>(pending_path_index));
      if (pending_paths.empty()) {
        if (!fallback_requested && !stopping && total_bytes_received == 0) {
          StartFallbackAfterSocketFailure(ENAMETOOLONG, false);
        } else {
          Fail("Invalid voice socket path");
        }
      } else {
        pending_path_index %= pending_paths.size();
      }
      return;
    }
    int fd = socket(AF_UNIX, SOCK_STREAM | SOCK_NONBLOCK | SOCK_CLOEXEC, 0);
    if (fd < 0) {
      pending_paths.clear();
      Fail("Cannot create voice socket");
      return;
    }
    sockaddr_un address{};
    address.sun_family = AF_UNIX;
    std::memcpy(address.sun_path, path.c_str(), path.size() + 1);
    int result = connect(fd, reinterpret_cast<sockaddr*>(&address), sizeof(address));
    if (result < 0 && errno != EINPROGRESS) {
      const int saved_errno = errno;
      close(fd);
      const bool transient = saved_errno == ENOENT ||
                             saved_errno == ECONNREFUSED ||
                             saved_errno == EAGAIN;
      const bool timed_out =
          std::chrono::steady_clock::now() >= connect_deadline;
      if (!transient) {
        pending_paths.erase(pending_paths.begin() +
                            static_cast<std::ptrdiff_t>(pending_path_index));
        if (!pending_paths.empty() && !timed_out) {
          pending_path_index %= pending_paths.size();
          return;
        }
        pending_paths.clear();
        if (!fallback_requested && !stopping && total_bytes_received == 0) {
          StartFallbackAfterSocketFailure(saved_errno, timed_out);
          return;
        }
        Fail("Cannot connect to voice socket (errno=" +
             std::to_string(saved_errno) + ")");
        return;
      }
      if (timed_out) {
        pending_paths.clear();
        if (!fallback_requested && !stopping && total_bytes_received == 0) {
          StartFallbackAfterSocketFailure(saved_errno, true);
          return;
        }
        Fail("Cannot connect to voice socket (errno=" +
             std::to_string(saved_errno) + ")");
        return;
      }
      pending_path_index = (pending_path_index + 1) % pending_paths.size();
      return;
    }
    audio_fd = fd;
    connecting = (result < 0);
    active_connect_path = path;
    if (!connecting) pending_paths.clear();
  }

  // Nonblocking connect() can report EINPROGRESS. Confirm completion before
  // receiving audio, and retry transient failures until the deadline.
  void FinishConnect() {
    if (!connecting) return;
    if (std::chrono::steady_clock::now() >= connect_deadline) {
      close(audio_fd);
      audio_fd = -1;
      connecting = false;
      pending_paths.clear();
      if (!fallback_requested && !stopping && total_bytes_received == 0) {
        StartFallbackAfterSocketFailure(ETIMEDOUT, true);
        return;
      }
      Fail("Voice socket connection timed out");
      return;
    }
    pollfd descriptor{audio_fd, POLLOUT, 0};
    int result = poll(&descriptor, 1, 0);
    if (result == 0 || (result < 0 && errno == EINTR)) return;
    int socket_error = 0;
    socklen_t length = sizeof(socket_error);
    if (result < 0 ||
        getsockopt(audio_fd, SOL_SOCKET, SO_ERROR, &socket_error, &length) < 0)
      socket_error = errno;
    if (socket_error != 0) {
      close(audio_fd);
      audio_fd = -1;
      connecting = false;
      const bool transient = socket_error == ENOENT ||
                             socket_error == ECONNREFUSED ||
                             socket_error == EAGAIN;
      if (!transient) {
        if (pending_path_index < pending_paths.size()) {
          pending_paths.erase(pending_paths.begin() +
                              static_cast<std::ptrdiff_t>(pending_path_index));
        }
        if (!pending_paths.empty()) {
          pending_path_index %= pending_paths.size();
          return;
        }
        pending_paths.clear();
        if (!fallback_requested && !stopping && total_bytes_received == 0) {
          StartFallbackAfterSocketFailure(socket_error, false);
          return;
        }
        Fail("Cannot connect to voice socket (errno=" +
             std::to_string(socket_error) + ")");
        return;
      }
      if (!pending_paths.empty()) {
        pending_path_index = (pending_path_index + 1) % pending_paths.size();
      }
      return;
    }
    connecting = false;
    pending_paths.clear();
  }

  static gboolean Poll(gpointer opaque) {
    auto* self = static_cast<Impl*>(opaque);
    if (self->stopping) return G_SOURCE_CONTINUE;
    if (std::chrono::steady_clock::now() >= self->deadline) {
      self->Fail("Voice session exceeded 30 seconds");
      StopOnLoop(self);
      return G_SOURCE_REMOVE;
    }
    if (self->audio_fd < 0 && !self->pending_paths.empty())
      self->ConnectNext();
    if (self->audio_fd < 0) return G_SOURCE_CONTINUE;
    self->FinishConnect();
    if (self->audio_fd < 0 || self->connecting) return G_SOURCE_CONTINUE;
    unsigned char bytes[4096];
    for (;;) {
      ssize_t size = recv(self->audio_fd, bytes, sizeof(bytes), 0);
      if (size > 0) {
        std::lock_guard<std::mutex> lock(self->mutex);
        self->total_bytes_received += static_cast<size_t>(size);
        // Preserve unread audio; discard incoming overflow (Starboard rule).
        for (ssize_t i = 0; i < size; ++i) {
          if (!self->pending_byte) {
            self->first_byte = bytes[i];
            self->pending_byte = true;
          } else {
            if (self->buffer.size() - self->count >= 2) {
              self->buffer[(self->head + self->count++) % self->buffer.size()] =
                  self->first_byte;
              self->buffer[(self->head + self->count++) % self->buffer.size()] =
                  bytes[i];
            }
            self->first_byte = 0;
            self->pending_byte = false;
          }
        }
        std::memset(bytes, 0, sizeof(bytes));
      } else if (size == 0) {
        std::lock_guard<std::mutex> lock(self->mutex);
        self->ended = true;
        close(self->audio_fd);
        self->audio_fd = -1;
        break;
      } else {
        if (errno != EAGAIN && errno != EWOULDBLOCK && errno != EINTR)
          self->Fail("Voice socket read failed");
        break;
      }
    }
    return G_SOURCE_CONTINUE;
  }

  static bool StopReply(LSHandle*, LSMessage*, void* opaque) {
    auto* self = static_cast<Impl*>(opaque);
    g_main_context_invoke(self->context, Quit, self);
    return true;
  }

  static gboolean Quit(gpointer opaque) {
    g_main_loop_quit(static_cast<Impl*>(opaque)->loop);
    return G_SOURCE_REMOVE;
  }

  void RequestStopRecording() {
    if (!bus || stop_sent) return;
    if (fallback_requested || fallback_active) {
      // Do not issue stopStreaming until voiceinput confirmed a session (and
      // therefore supplied a device id). A pending startStreaming reply is
      // handled in OnStream(); a pending getDevices reply is handled by the
      // stopping checks in OnDevices()/StartStreaming().
      if (fallback_active) SendStreamStop();
      return;
    }
    if (ticket.empty()) return;
    stop_sent = true;
    LSError ls_error;
    LSErrorInit(&ls_error);
    {
      json_object* request = json_object_new_object();
      json_object_object_add(request, "voiceTicket",
                             json_object_new_string(ticket.c_str()));
      OnBus([&] {
        LSCallOneReply(
            bus, kStop,
            json_object_to_json_string_ext(request, JSON_C_TO_STRING_PLAIN),
            StopReply, this, &stop_token, &ls_error);
      });
      json_object_put(request);
    }
    LSErrorFree(&ls_error);
  }

  static gboolean StopTimeout(gpointer opaque) {
    auto* self = static_cast<Impl*>(opaque);
    // startStreaming was sent; its reply may be lost or late. Stop with the
    // known device id so a stream that did start cannot outlive Close().
    if (self->fallback_requested && self->stream_requested) {
      self->SendStreamStop();
    }
    return Quit(self);
  }

  static gboolean StopOnLoop(gpointer opaque) {
    auto* self = static_cast<Impl*>(opaque);
    if (self->stopping) return G_SOURCE_REMOVE;
    self->stopping = true;
    self->RequestStopRecording();
    // A fallback without a confirmed or in-flight stream has nothing to stop;
    // do not wait for a stop reply that will never come.
    if (self->fallback_requested && !self->fallback_active &&
        !self->stream_requested) {
      return Quit(self);
    }
    // Allow late recordVoice/startStreaming replies time to deliver their
    // ticket or stream. Keep shutdown bounded if the service never responds.
    GSource* source = g_timeout_source_new(2000);
    g_source_set_callback(source, StopTimeout, self, nullptr);
    g_source_attach(source, self->context);
    g_source_unref(source);
    return G_SOURCE_REMOVE;
  }

  void Run() {
    context = g_main_context_new();
    g_main_context_push_thread_default(context);
    loop = g_main_loop_new(context, false);
    LSError ls_error;
    LSErrorInit(&ls_error);
    bus = LgNativeAppBus();
    if (bus) bus_context = LSGmainGetContext(bus, &ls_error);
    bool ok = bus && bus_context;
    if (bus_context) g_main_context_ref(bus_context);
    if (ok) {
      OnBus([&] {
        ok = LSCall(bus, kRecord,
                    "{\"subscribe\":true,\"socketType\":\"socket\"}",
                    QueueRecord, this, &token, &ls_error);
      });
    }
    {
      std::lock_guard<std::mutex> lock(mutex);
      registered = ok;
      ready = true;
      if (!ok)
        error = std::string("LS2 initialization failed: ") +
                (ls_error.message ? ls_error.message : "unknown error");
    }
    LSErrorFree(&ls_error);
    ready_cv.notify_all();
    if (ok) {
      deadline = std::chrono::steady_clock::now() + std::chrono::seconds(30);
      GSource* poll = g_timeout_source_new(10);
      g_source_set_callback(poll, Poll, this, nullptr);
      g_source_attach(poll, context);
      g_source_unref(poll);
      g_main_loop_run(loop);
    }
    if (audio_fd >= 0) {
      close(audio_fd);
      audio_fd = -1;
    }
    if (bus) {
      // The barrier also drains callbacks already running on the shared bus.
      OnBus([&] {
        for (auto value : {token, stop_token, record_stop_token, device_token,
                           fallback_token}) {
          LSErrorInit(&ls_error);
          if (value != LSMESSAGE_TOKEN_INVALID)
            LSCallCancel(bus, value, &ls_error);
          LSErrorFree(&ls_error);
        }
      });
      bus = nullptr;
    }
    if (bus_context) {
      g_main_context_unref(bus_context);
      bus_context = nullptr;
    }
    GMainContext* finished_context = context;
    GMainLoop* finished_loop = loop;
    {
      std::lock_guard<std::mutex> lock(mutex);
      context = nullptr;
      loop = nullptr;
      registered = false;
      ticket.clear();
      fallback_requested = false;
      stream_requested = false;
      fallback_active = false;
      device_id.clear();
      record_stop_token = LSMESSAGE_TOKEN_INVALID;
      device_token = LSMESSAGE_TOKEN_INVALID;
      fallback_token = LSMESSAGE_TOKEN_INVALID;
      pending_paths.clear();
      pending_path_index = 0;
      active_connect_path.clear();
      pending_byte = false;
      first_byte = 0;
      std::fill(buffer.begin(), buffer.end(), 0);
      head = count = 0;
    }
    // Destroy pending sources before their opaque pointer becomes invalid.
    g_main_context_pop_thread_default(finished_context);
    g_main_loop_unref(finished_loop);
    g_main_context_unref(finished_context);
  }
};

LgVoiceCapture::LgVoiceCapture(size_t capacity) : impl_(new Impl(capacity)) {}
LgVoiceCapture::~LgVoiceCapture() { Close(); }

bool LgVoiceCapture::Open() {
  if (impl_->buffer.size() < 2) return false;
  const VoiceImeFallbackHandler ime_handler = g_voice_ime_handler.load();
  if (ime_handler != nullptr && g_direct_capture_blocked.load()) {
    Close();
    {
      std::lock_guard<std::mutex> lock(impl_->mutex);
      impl_->ready = true;
      impl_->registered = false;
      impl_->stopping = impl_->stop_sent = impl_->ended = false;
      impl_->total_bytes_received = 0;
      impl_->ime_fallback_triggered = true;
      impl_->error = "Direct voice capture blocked; opening native keyboard";
    }
    SB_LOG(INFO) << "[voice] Direct capture latched as blocked; opening native "
                    "keyboard fallback";
    ime_handler();
    return false;
  }
  {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    if (impl_->registered && impl_->error.empty() && !impl_->ended) {
      std::fill(impl_->buffer.begin(), impl_->buffer.end(), 0);
      impl_->head = impl_->count = 0;
      return true;
    }
  }
  Close();
  {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    impl_->ready = impl_->stopping = impl_->stop_sent = impl_->ended = false;
    impl_->error.clear();
    impl_->token = LSMESSAGE_TOKEN_INVALID;
    impl_->stop_token = LSMESSAGE_TOKEN_INVALID;
    impl_->record_stop_token = LSMESSAGE_TOKEN_INVALID;
    impl_->device_token = LSMESSAGE_TOKEN_INVALID;
    impl_->fallback_token = LSMESSAGE_TOKEN_INVALID;
    impl_->fallback_requested = impl_->stream_requested =
        impl_->fallback_active = false;
    impl_->device_id.clear();
    impl_->pending_paths.clear();
    impl_->pending_path_index = 0;
    impl_->active_connect_path.clear();
    impl_->record_error_code.clear();
    impl_->record_sock_errno = 0;
    impl_->fallback_error_code.clear();
    impl_->total_bytes_received = 0;
    impl_->ime_fallback_triggered = false;
  }
  impl_->worker = std::thread([this] { impl_->Run(); });
  std::unique_lock<std::mutex> lock(impl_->mutex);
  impl_->ready_cv.wait(lock, [this] { return impl_->ready; });
  return impl_->registered;
}

void LgVoiceCapture::Close() {
  if (!impl_->worker.joinable()) return;
  {
    std::lock_guard<std::mutex> lock(impl_->mutex);
    if (impl_->context && impl_->registered)
      g_main_context_invoke(impl_->context, Impl::StopOnLoop, impl_.get());
  }
  impl_->worker.join();
}

int LgVoiceCapture::Read(void* output, size_t size) {
  std::lock_guard<std::mutex> lock(impl_->mutex);
  if (!output || !impl_->registered || !impl_->error.empty()) return -1;
  size_t amount = std::min(size & ~size_t(1), impl_->count & ~size_t(1));
  auto* bytes = static_cast<unsigned char*>(output);
  for (size_t i = 0; i < amount; ++i) {
    bytes[i] = impl_->buffer[impl_->head];
    impl_->buffer[impl_->head] = 0;
    impl_->head = (impl_->head + 1) % impl_->buffer.size();
  }
  impl_->count -= amount;
  return amount ? static_cast<int>(amount) : impl_->ended ? -1 : 0;
}

std::string LgVoiceCapture::Error() const {
  std::lock_guard<std::mutex> lock(impl_->mutex);
  return impl_->error;
}
}  // namespace webos
}  // namespace shared
}  // namespace starboard
