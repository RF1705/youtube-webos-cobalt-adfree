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

void EnsureTeeNode() {
  if (access(kNode, F_OK) == 0 || HasLgDevices()) return;
  const char* app_id = std::getenv("APPID");
  const std::string command = TeeNodeCommand(app_id ? app_id : "");
  LSHandle* bus = starboard::shared::webos::LgNativeAppBus();
  if (command.empty() || !bus) { Log("unavailable"); return; }

  // Never freed: a late reply may still arrive after the timeout.
  static Reply* reply = new Reply;
  const std::string payload = "{\"command\":\"" + command + "\"}";
  LSError error;
  LSErrorInit(&error);
  LSMessageToken token = LSMESSAGE_TOKEN_INVALID;
  const bool sent = LSCallOneReply(bus, kExec, payload.c_str(), OnReply, reply,
                                   &token, &error);
  LSErrorFree(&error);
  if (!sent) { Log("request-failed"); return; }
  {
    std::unique_lock<std::mutex> lock(reply->mutex);
    reply->changed.wait_for(lock, std::chrono::seconds(3), [] { return reply->done; });
  }
  Log(access(kNode, F_OK) == 0 ? "created" : "not-created");
}

}  // namespace ytaf_ce
