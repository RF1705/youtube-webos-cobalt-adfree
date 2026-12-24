#include <cassert>
#include <cstdio>

#include "launch_parameters.h"
int main() {
  using ::starboard::shared::webos::WebosIsPreload;
  using ::starboard::shared::webos::WebosLaunchUrl;
  assert(WebosLaunchUrl("garbage").empty());
  assert(WebosLaunchUrl("{}").empty());
  assert(
      WebosLaunchUrl(
          R"({"@system_native_app":true,"contentTarget":"v=aqz-KE-bpKQ"})") ==
      "https://www.youtube.com/watch?v=aqz-KE-bpKQ");
  assert(
      WebosLaunchUrl(
          R"({"event":"relaunch","parameters":{"contentTarget":"v=v=abc&list=123"}})") ==
      "https://www.youtube.com/watch?v=abc&list=123");
  assert(
      WebosLaunchUrl(
          R"({"params":{"contentTarget":"pairingCode=TEST&theme=cl&dialLaunch=watch"}})") ==
      "https://www.youtube.com/tv?pairingCode=TEST&theme=cl&dialLaunch=watch");
  assert(
      WebosLaunchUrl(
          R"({"contentTarget":{"intent":"SearchContent","intentParam":"ação & gatos"}})") ==
      "https://www.youtube.com/"
      "tv?inApp=true&vs=9&va=search&launch=voice&launch=search&vq=a%C3%A7%C3%"
      "A3o%20%26%20gatos");
  assert(
      WebosLaunchUrl(
          R"({"contentTarget":"https://www.youtube.com/tv#/watch?v=abc"})") ==
      "https://www.youtube.com/watch?v=abc");
  assert(
      WebosLaunchUrl(
          R"({"contentTarget":"https://www.youtube.com.attacker.test/watch?v=abc"})")
          .empty());
  assert(WebosLaunchUrl(R"json({"contentTarget":"javascript:alert(1)"})json")
             .empty());
  assert(WebosLaunchUrl(R"({"contentTarget":"v=abc\nignored"})").empty());
  assert(WebosLaunchUrl(
             R"({"contentTarget":{"intent":"Unknown","intentParam":"text"}})")
             .empty());
  assert(WebosIsPreload(
      R"({"@system_native_app":true,"reason":"preload","interfaceVersion":2,"event":"launch","appId":"youtube.leanback.v4","preload":"partial","parameters":{}})"));
  assert(WebosIsPreload(R"({"preload":"semi-full"})"));
  assert(WebosIsPreload(R"({"event":"preload"})"));
  assert(!WebosIsPreload(
      R"({"event":"launch","appId":"youtube.leanback.v4","parameters":{}})"));
  assert(!WebosIsPreload("garbage"));
  assert(WebosIsPreload(R"({"reason": "preload"})"));
  assert(WebosIsPreload(R"({"preload": "partial"})"));
  assert(!WebosIsPreload(R"({"parameters":{"event":"preload"}})"));
  assert(!WebosIsPreload(R"({"event":"launch","preload":false})"));
  assert(!WebosIsPreload(R"({"event":"launch","reason":"user"})"));
  assert(!WebosIsPreload(R"({"event":"preload)"));
  using ::starboard::shared::webos::WebosIsWidevineInitTest;
  assert(WebosIsWidevineInitTest(R"({"ytafWidevineInitTest":true})"));
  assert(WebosIsWidevineInitTest(R"({"event":"launch","parameters":{"ytafWidevineInitTest":true}})"));
  assert(WebosIsWidevineInitTest(R"({"params":"{\"ytafWidevineInitTest\":true}"})"));
  assert(!WebosIsWidevineInitTest(R"({"reason":"preload","parameters":{"ytafWidevineInitTest":true}})"));
  assert(!WebosIsWidevineInitTest(R"({"ytafWidevineInitTest":"true"})"));
  assert(!WebosIsWidevineInitTest(R"({"ytafWidevineInitTest":false})"));
  assert(!WebosIsWidevineInitTest(R"({"contentTarget":"ytafWidevineInitTest=true"})"));
  assert(!WebosIsWidevineInitTest("garbage"));
  using ::starboard::shared::webos::WidevineInitTestMode;
  using ::starboard::shared::webos::WebosGetWidevineInitTestMode;
  assert(WebosGetWidevineInitTestMode(R"({"params":{"ytafWidevineInitTest":true}})") ==
         WidevineInitTestMode::kHardwareSecure);
  assert(WebosGetWidevineInitTestMode(R"({"params":{"ytafWidevineInitTest":"cdm-only"}})") ==
         WidevineInitTestMode::kCdmOnly);
  assert(WebosGetWidevineInitTestMode(R"({"reason":"preload","parameters":{"ytafWidevineInitTest":"cdm-only"}})") ==
         WidevineInitTestMode::kNone);
  assert(WebosGetWidevineInitTestMode(R"({"ytafWidevineInitTest":"unknown"})") ==
         WidevineInitTestMode::kNone);
  using ::starboard::shared::webos::WebosGetPlayReadyInitTestMode;
  assert(WebosGetPlayReadyInitTestMode(R"({"params":{"ytafPlayReadyInitTest":true}})") ==
         WidevineInitTestMode::kHardwareSecure);
  assert(WebosGetPlayReadyInitTestMode(R"({"params":{"ytafPlayReadyInitTest":"cdm-only"}})") ==
         WidevineInitTestMode::kCdmOnly);
  assert(WebosGetPlayReadyInitTestMode(R"({"reason":"preload","parameters":{"ytafPlayReadyInitTest":true}})") ==
         WidevineInitTestMode::kNone);
  assert(WebosGetWidevineInitTestMode(R"({"ytafPlayReadyInitTest":true})") ==
         WidevineInitTestMode::kNone);
  assert(WebosGetPlayReadyInitTestMode(R"({"ytafWidevineInitTest":true})") ==
         WidevineInitTestMode::kNone);
  assert(WebosGetPlayReadyInitTestMode(R"({"ytafPlayReadyInitTest":"unknown"})") ==
         WidevineInitTestMode::kNone);
  using ::starboard::shared::webos::WebosIsPlayReadySessionTest;
  assert(WebosIsPlayReadySessionTest(R"({"params":{"ytafPlayReadySessionTest":true}})"));
  assert(WebosIsPlayReadySessionTest(R"({"params":"{\"ytafPlayReadySessionTest\":true}"})"));
  assert(!WebosIsPlayReadySessionTest(R"({"reason":"preload","parameters":{"ytafPlayReadySessionTest":true}})"));
  assert(!WebosIsPlayReadySessionTest(R"({"ytafPlayReadySessionTest":"cdm-only"})"));
  assert(!WebosIsPlayReadySessionTest(R"({"ytafPlayReadySessionTest":"true"})"));
  assert(!WebosIsPlayReadySessionTest(R"({"ytafPlayReadySessionTest":false})"));
  assert(!WebosIsPlayReadySessionTest(R"({"ytafPlayReadyInitTest":true})"));
  assert(!WebosIsPlayReadySessionTest("garbage"));
  using ::starboard::shared::webos::WebosIsPlayReadyEmeTest;
  assert(WebosIsPlayReadyEmeTest(R"({"params":{"ytafPlayReadyEmeTest":true}})"));
  assert(!WebosIsPlayReadyEmeTest(R"({"reason":"preload","parameters":{"ytafPlayReadyEmeTest":true}})"));
  assert(!WebosIsPlayReadyEmeTest(R"({"ytafPlayReadyEmeTest":"cdm-only"})"));
  assert(!WebosIsPlayReadyEmeTest(R"({"ytafPlayReadyEmeTest":false})"));
  using ::starboard::shared::webos::WebosIsWidevineCeEme;
  assert(WebosIsWidevineCeEme(R"({"params":{"ytafWidevineCeEme":true}})"));
  assert(!WebosIsWidevineCeEme(R"({"reason":"preload","params":{"ytafWidevineCeEme":true}})"));
  assert(!WebosIsWidevineCeEme(R"({"ytafWidevineCeEme":false})"));
  assert(!WebosIsPlayReadyEmeTest(R"({"ytafPlayReadySessionTest":true})"));
  using ::starboard::shared::webos::WebosAddLaunchSwitches;
  using Args = std::vector<std::string>;
  const std::string dial = "additionalDataUrl=http%3A%2F%2Flocalhost%3A"
                           "18181%2Fapps%2FYouTube%2Fdial_data";
  const std::string menu = "--url=https://www.youtube.com/tv?launch=menu&" + dial;
  const std::string hidden = "--url=https://www.youtube.com/tv?" + dial;
  const std::string target = "https://www.youtube.com/watch?v=abc";
  const auto check = [&](Args args, bool preload, const std::string& link,
                         bool positional, const Args& expected) {
    WebosAddLaunchSwitches(args, preload, link, positional);
    assert(args == expected);
  };
  for (bool positional : {false, true}) {
    check({"cobalt"}, false, "", positional, {"cobalt", menu});
    check({"cobalt"}, true, "", positional, {"cobalt", hidden, "--preload"});
    check({"cobalt", "--preload"}, false, "", positional,
          {"cobalt", "--preload", hidden});
    check({"cobalt", "-preload"}, true, "", positional,
          {"cobalt", "-preload", hidden});
    check({"cobalt", "--preload=true"}, false, "", positional,
          {"cobalt", "--preload=true", hidden});
    check({"cobalt", "--url=" + target}, true, "", positional,
          {"cobalt", "--url=" + target, "--preload"});
    check({"cobalt", "-url=" + target}, false, "", positional,
          {"cobalt", "-url=" + target});
    // A bare switch remains explicit; Cobalt does not consume the next arg.
    check({"cobalt", "--url", target}, false, "", positional,
          {"cobalt", "--url", target});
    check({"cobalt", "--"}, true, target, positional,
          {"cobalt", hidden, "--preload", "--link=" + target, "--"});
    check({"cobalt"}, false, target, positional,
          {"cobalt", menu, "--link=" + target});
  }
  check({"cobalt", target}, false, "", true, {"cobalt", target});
  check({"cobalt", target}, false, "", false, {"cobalt", target, menu});
  check({"cobalt", "--", target}, true, target, true,
        {"cobalt", "--preload", "--link=" + target, "--", target});
  check({"cobalt", "--", "--url=" + target}, false, "", false,
        {"cobalt", menu, "--", "--url=" + target});
  check({"cobalt", "--", "--preload"}, false, "", false,
        {"cobalt", menu, "--", "--preload"});
  std::puts("webOS launch parsing and startup argument tests passed");
}
