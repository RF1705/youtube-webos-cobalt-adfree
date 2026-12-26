// SPDX-License-Identifier: GPL-3.0-only
#include "tee_node.h"

#include <dirent.h>
#include <luna-service2/lunaservice.h>
#include <unistd.h>

#include <chrono>
#include <condition_variable>
#include <cstdio>
#include <cstdlib>
#include <mutex>

#include "starboard/webos/arm/lg_native_bus.h"

namespace ytaf_ce {
namespace {
constexpr char kNode[] = "/dev/tee0";
constexpr char kExec[] = "luna://org.webosbrew.hbchannel.service/exec";

struct Reply {
  std::mutex mutex;
  std::condition_variable changed;
  bool done = false;
};

void Log(const char* event) {
  std::fprintf(stderr, "[YTAF media] widevine-ce tee-node %s\n", event);
  std::fflush(stderr);
}

// Not just present: the owner is set a moment after the node appears.
bool NodeUsable() { return access(kNode, R_OK | W_OK) == 0; }

// TVs with LG's own SoC reach the secure hardware through /dev/lg instead.
bool HasLgDevices() {
  DIR* dir = opendir("/dev/lg");
  if (!dir) return false;
  bool found = false;
  while (dirent* entry = readdir(dir)) {
    if (entry->d_name[0] != '.') { found = true; break; }
  }
  closedir(dir);
  return found;
}

bool OnReply(LSHandle*, LSMessage*, void* context) {
  auto* reply = static_cast<Reply*>(context);
  std::lock_guard<std::mutex> lock(reply->mutex);
  reply->done = true;
  reply->changed.notify_all();
  return true;
}
}  // namespace

bool TeeNodeSettled() {
  // Never freed: a late reply may still arrive at any time.
  static Reply* reply = new Reply;
  static std::mutex* call_mutex = new std::mutex;
  static bool requested = false;
  static bool settled = false;
  static std::chrono::steady_clock::time_point sent_at;

  std::lock_guard<std::mutex> call_lock(*call_mutex);
  if (settled) return true;
  if (NodeUsable() || (!requested && HasLgDevices())) {
    if (requested) Log("created");
    return settled = true;
  }
  if (!requested) {
    requested = true;
    sent_at = std::chrono::steady_clock::now();
    const char* app_id = std::getenv("APPID");
    const std::string command = TeeNodeCommand(app_id ? app_id : "");
    LSHandle* bus = starboard::shared::webos::LgNativeAppBus();
    if (command.empty() || !bus) { Log("unavailable"); return settled = true; }
    const std::string payload = "{\"command\":\"" + command + "\"}";
    LSError error;
    LSErrorInit(&error);
    LSMessageToken token = LSMESSAGE_TOKEN_INVALID;
    const bool sent = LSCallOneReply(bus, kExec, payload.c_str(), OnReply,
                                     reply, &token, &error);
    LSErrorFree(&error);
    if (!sent) { Log("request-failed"); return settled = true; }
  }
  bool done;
  {
    const auto age = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - sent_at).count();
    std::unique_lock<std::mutex> lock(reply->mutex);
    done = reply->changed.wait_for(
        lock, std::chrono::milliseconds(TeeNodeWaitMs(age)),
        [] { return reply->done; });
  }
  const bool present = NodeUsable();
  if (!done && !present) return false;
  Log(present ? "created" : "not-created");
  return settled = true;
}

}  // namespace ytaf_ce
