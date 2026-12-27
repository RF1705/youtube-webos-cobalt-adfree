#include "starboard/webos/arm/application_sdl.h"

#include <SDL2/SDL_syswm.h>
#include <SDL2/SDL_webOS.h>
#include <appswitching-control-block/AcbAPI.h>
#include <dlfcn.h>
#include <json-c/json.h>
#include <luna-service2/lunaservice.h>
#include <starfish-media-pipeline/StarfishMediaAPIs.h>

#include <EGL/egl.h>

#include <algorithm>
#include <atomic>
#include <cmath>
#include <cstdint>
#include <cstdlib>
#include <cstring>
#include <limits>
#include <set>
#include <utility>

#include "starboard/common/log.h"
#include "starboard/input.h"
#include "starboard/key.h"
#include "starboard/shared/starboard/audio_sink/audio_sink_internal.h"
#include "starboard/webos/arm/background_audio_gesture.h"
#include "starboard/webos/arm/background_audio_screen_off.h"
#include "starboard/webos/arm/background_audio_visualizer.h"
#include "starboard/webos/arm/sdl_key_input.h"
#include "starboard/webos/arm/sdl_wheel_input.h"
#include "starboard/webos/arm/launch_parameters.h"
#include "starboard/webos/arm/lg_native_bus.h"
#include "starboard/webos/arm/lg_voice_capture.h"
#include "starboard/webos/arm/system_platform_error.h"
#include "starboard/webos/arm/voice_ime_session.h"
#include "starboard/webos/arm/webos_system_properties.h"
#include "starboard/webos/arm/window_internal.h"

namespace starboard {
namespace shared {
namespace webos {
namespace {

// Issue #143: native panel power, with input owned by the SDL event thread.
// Luna callbacks run on libhelpers' dispatch thread; only the observed state
// crosses threads. In particular, a dispatched request is not a power state.
constexpr char kScreenOffUri[] =
    "luna://com.webos.service.tvpower/power/turnOffScreen";
constexpr char kScreenOnUri[] =
    "luna://com.webos.service.tvpower/power/turnOnScreen";
constexpr char kPowerStateUri[] =
    "luna://com.webos.service.tvpower/power/getPowerState";
enum class PanelState { kUnknown, kActive, kOff };
std::atomic<PanelState> background_panel{PanelState::kUnknown};
LSMessageToken background_subscription = LSMESSAGE_TOKEN_INVALID;
BackgroundAudioGesture background_gesture;
BackgroundAudioPointerGuard background_pointer;
BackgroundScreenOffFallback background_screen_off;
uint32_t background_screen_off_seq = 0;
std::atomic<uint32_t> background_screen_off_active_id{0};
std::atomic<uint32_t> background_screen_off_failed_id{0};
std::atomic<bool> background_screen_off_pending{false};
std::atomic<bool> background_auto_visualizer_requested{false};
// Consume a whole gesture, including autorepeat and keyup after exiting.
std::set<std::pair<int, int>> visualizer_keys;
std::set<Uint8> visualizer_mouse_buttons;
VoiceImeSession voice_ime_state;
std::set<std::pair<int, int>> voice_ime_swallowed_keys;

void SyncActiveScreenOffId() {
  background_screen_off_active_id.store(background_screen_off.request_id());
  background_screen_off_pending.store(background_screen_off.pending());
}

BackgroundOverlayMode CurrentBackgroundOverlayMode() {
  if (BackgroundAudioBlackScreenActive()) {
    return BackgroundOverlayMode::kBlackScreen;
  }
  if (BackgroundAudioActive()) {
    return BackgroundOverlayMode::kVisualizer;
  }
  if (background_panel.load() == PanelState::kOff) {
    return BackgroundOverlayMode::kNativeScreenOff;
  }
  if (background_screen_off.pending()) {
    return BackgroundOverlayMode::kNativeScreenOffPending;
  }
  return BackgroundOverlayMode::kNone;
}

void WakeSdlForBackgroundState() {
  if (auto* app = ApplicationSdl::Get()) app->WakeBackgroundAudio();
}

uint32_t NextScreenOffRequestId() {
  ++background_screen_off_seq;
  if (!background_screen_off_seq) ++background_screen_off_seq;
  return background_screen_off_seq;
}

bool ParseScreenPowerReplySuccess(const char* payload) {
  json_object* object = payload ? json_tokener_parse(payload) : nullptr;
  bool ok = false;
  json_object* result = nullptr;
  if (object && json_object_object_get_ex(object, "returnValue", &result) &&
      json_object_is_type(result, json_type_boolean)) {
    ok = json_object_get_boolean(result) != 0;
  }
  if (object) json_object_put(object);
  return ok;
}

bool ScreenPowerReply(LSHandle*, LSMessage* message, void* user_data) {
  const char* payload = LSMessageGetPayload(message);
  SB_LOG(INFO) << "[background-audio] tvpower reply: "
               << (payload ? payload : "(empty)");
  if (user_data) {
    const uint32_t request_id =
        static_cast<uint32_t>(reinterpret_cast<uintptr_t>(user_data));
    if (!ParseScreenPowerReplySuccess(payload) &&
        background_screen_off_active_id.load() == request_id) {
      background_screen_off_failed_id.store(request_id);
      WakeSdlForBackgroundState();
    }
  }
  // The subscription is authoritative. Never overwrite a newer wake event
  // with an older one-shot command response.
  return true;
}

bool PowerStateReply(LSHandle*, LSMessage* message, void*) {
  const char* payload = LSMessageGetPayload(message);
  json_object* object = payload ? json_tokener_parse(payload) : nullptr;
  PanelState state = PanelState::kUnknown;
  json_object* result = nullptr;
  json_object* value = nullptr;
  if (object && json_object_object_get_ex(object, "returnValue", &result) &&
      json_object_get_boolean(result) &&
      json_object_object_get_ex(object, "state", &value) &&
      json_object_is_type(value, json_type_string)) {
    const char* name = json_object_get_string(value);
    if (std::strcmp(name, "Screen Off") == 0) {
      state = PanelState::kOff;
    } else if (std::strcmp(name, "Active") == 0 ||
               std::strcmp(name, "Screen Saver") == 0) {
      state = PanelState::kActive;
    }
  }
  if (object) json_object_put(object);
  const PanelState previous = background_panel.exchange(state);
  if (previous != state) WakeSdlForBackgroundState();
  SB_LOG(INFO) << "[background-audio] tvpower state: "
               << (payload ? payload : "(empty)");
  return true;
}

void SubscribeScreenPower() {
  if (background_subscription != LSMESSAGE_TOKEN_INVALID) return;
  LSHandle* bus = LgNativeAppBus();
  if (!bus) return;
  LSError error;
  LSErrorInit(&error);
  if (!LSCall(bus, kPowerStateUri, "{\"subscribe\":true}", PowerStateReply,
              nullptr, &background_subscription, &error)) {
    background_subscription = LSMESSAGE_TOKEN_INVALID;
    SB_LOG(WARNING) << "[background-audio] state subscription failed: "
                    << (error.message ? error.message : "unknown error");
  }
  LSErrorFree(&error);
}

bool RequestScreenPower(bool turn_off, uint32_t request_id = 0) {
  LSHandle* bus = LgNativeAppBus();
  if (!bus) {
    SB_LOG(WARNING) << "[background-audio] no app Luna bus available";
    return false;
  }
  LSError error;
  LSErrorInit(&error);
  LSMessageToken token = LSMESSAGE_TOKEN_INVALID;
  void* context = turn_off
      ? reinterpret_cast<void*>(static_cast<uintptr_t>(request_id))
      : nullptr;
  const bool dispatched =
      LSCallOneReply(bus, turn_off ? kScreenOffUri : kScreenOnUri, "{}",
                     ScreenPowerReply, context, &token, &error);
  if (!dispatched) {
    SB_LOG(WARNING) << "[background-audio] tvpower call failed: "
                    << (error.message ? error.message : "unknown error");
  } else {
    SB_LOG(INFO) << "[background-audio] tvpower request sent: "
                 << (turn_off ? "off" : "on");
  }
  LSErrorFree(&error);
  return dispatched;
}

void CancelBackgroundGesture() {
  background_gesture.Cancel();
}

void StopBackgroundOverlays() {
  background_auto_visualizer_requested.store(false);
  background_screen_off.Reset();
  SyncActiveScreenOffId();
  StopBackgroundAudioVisualizer();
  StopBackgroundAudioBlackScreen();
  background_pointer.Reset();
}

void ShutdownBackgroundAudio() {
  visualizer_keys.clear();
  visualizer_mouse_buttons.clear();
  const bool restore_panel = background_screen_off.ShouldRestorePanelOnShutdown(
      background_panel.load() == PanelState::kOff);
  StopBackgroundOverlays();
  CancelBackgroundGesture();
  if (restore_panel) RequestScreenPower(false);
  background_panel.store(PanelState::kUnknown);
  if (background_subscription != LSMESSAGE_TOKEN_INVALID) {
    LSHandle* bus = LgNativeAppBus();
    if (bus) {
      LSError error;
      LSErrorInit(&error);
      LSCallCancel(bus, background_subscription, &error);
      LSErrorFree(&error);
    }
    background_subscription = LSMESSAGE_TOKEN_INVALID;
  }
}

ColorKey SbKeyToColorKey(SbKey key) {
  switch (key) {
    case kSbKeyRed:
      return ColorKey::kRed;
    case kSbKeyYellow:
      return ColorKey::kYellow;
    case kSbKeyBlue:
      return ColorKey::kBlue;
    default:
      return ColorKey::kNone;
  }
}

SbKey ColorKeyToSbKey(ColorKey key) {
  switch (key) {
    case ColorKey::kRed:
      return kSbKeyRed;
    case ColorKey::kYellow:
      return kSbKeyYellow;
    case ColorKey::kBlue:
      return kSbKeyBlue;
    case ColorKey::kNone:
      return kSbKeyUnknown;
  }
  return kSbKeyUnknown;
}

unsigned int ColorGestureToSbModifiers(ColorGesture gesture) {
  switch (gesture) {
    case ColorGesture::kSingle:
      return kSbKeyModifiersCtrl | kSbKeyModifiersAlt;
    case ColorGesture::kDouble:
      return kSbKeyModifiersCtrl | kSbKeyModifiersAlt | kSbKeyModifiersShift;
    case ColorGesture::kLong:
      return kSbKeyModifiersCtrl | kSbKeyModifiersAlt | kSbKeyModifiersMeta;
    case ColorGesture::kDisabled:
      return kSbKeyModifiersNone;
  }
  return kSbKeyModifiersNone;
}

void ExecuteColorAction(ColorKey key, BackgroundAudioGesture::Action action) {
  using Action = BackgroundAudioGesture::Action;
  if (action == Action::kWake) {
    if (background_panel.load() == PanelState::kOff) RequestScreenPower(false);
    StopBackgroundOverlays();
    return;
  }
  ColorGesture gesture;
  switch (action) {
    case Action::kSingle: gesture = ColorGesture::kSingle; break;
    case Action::kDouble: gesture = ColorGesture::kDouble; break;
    case Action::kLong: gesture = ColorGesture::kLong; break;
    default: return;
  }
  // Never send a new power-off command in response to a wake gesture.
  if (background_panel.load() == PanelState::kOff) return;
  switch (GetYtafColorActionMode(key, gesture)) {
    case ColorActionMode::kVisualizer:
      background_auto_visualizer_requested.store(false);
      background_screen_off.Reset();
      SyncActiveScreenOffId();
      StopBackgroundAudioBlackScreen();
      if (ToggleBackgroundAudioVisualizer()) {
        background_pointer.Activate(SDL_GetTicks());
      } else {
        background_pointer.Reset();
      }
      break;
    case ColorActionMode::kScreenOff: {
      StopBackgroundOverlays();
      SubscribeScreenPower();
      const uint32_t now = SDL_GetTicks();
      const uint32_t request_id = NextScreenOffRequestId();
      background_screen_off_active_id.store(request_id);
      const bool dispatched = RequestScreenPower(true, request_id);
      const auto event =
          background_screen_off.BeginRequest(now, request_id, dispatched);
      SyncActiveScreenOffId();
      background_pointer.Activate(now);
      if (event == BackgroundScreenOffFallback::Event::kEnterFallback) {
        StartBackgroundAudioBlackScreen();
        SB_LOG(INFO) << "[background-audio] native Screen Off failed; "
                        "using pure-black fallback";
      }
      break;
    }
    case ColorActionMode::kWebapp:
      if (BackgroundAudioOverlayActive()) {
        StopBackgroundOverlays();
        return;
      }
      if (auto* app = ApplicationSdl::Get()) {
        app->EnqueueColorGestureEvent(key, gesture);
      }
      break;
    case ColorActionMode::kUnassigned:
      break;
  }
}

void ProcessBackgroundDeadline() {
  const auto gesture_result = background_gesture.PollColor(SDL_GetTicks());
  ExecuteColorAction(gesture_result.key, gesture_result.action);
  // Refresh after ExecuteColorAction(): it may have started a new
  // Screen Off request with a newer SDL_GetTicks() timestamp.
  const uint32_t now = SDL_GetTicks();
  const auto prev_state = background_screen_off.state();
  const auto event = background_screen_off.Poll(
      now, background_panel.load() == PanelState::kOff,
      background_screen_off_failed_id.load());
  SyncActiveScreenOffId();
  switch (event) {
    case BackgroundScreenOffFallback::Event::kEnterFallback:
      StartBackgroundAudioBlackScreen();
      background_pointer.Activate(now);
      SB_LOG(INFO) << "[background-audio] native Screen Off unavailable; "
                      "using pure-black fallback";
      break;
    case BackgroundScreenOffFallback::Event::kExitFallback:
      StopBackgroundAudioBlackScreen();
      if (background_screen_off.state() ==
          BackgroundScreenOffFallback::State::kNativeOff) {
        background_pointer.Activate(now);
      } else {
        background_pointer.Reset();
      }
      SB_LOG(INFO) << "[background-audio] native panel turned off; "
                      "exiting pure-black fallback";
      break;
    case BackgroundScreenOffFallback::Event::kNativeConfirmed:
      background_pointer.Activate(now);
      break;
    case BackgroundScreenOffFallback::Event::kNone:
      if (prev_state == BackgroundScreenOffFallback::State::kNativeOff &&
          background_screen_off.state() ==
              BackgroundScreenOffFallback::State::kIdle &&
          !BackgroundAudioOverlayActive()) {
        background_pointer.Reset();
      }
      break;
  }
  if (background_auto_visualizer_requested.exchange(false)) {
    if (CanAutoStartBackgroundVisualizer(
            BackgroundAudioSourceAvailable(), BackgroundAudioActive(),
            BackgroundAudioBlackScreenActive(),
            background_panel.load() == PanelState::kOff,
            background_screen_off.pending(),
            background_gesture.in_progress())) {
      if (StartBackgroundAudioVisualizer()) {
        background_pointer.Activate(SDL_GetTicks());
        SB_LOG(INFO) << "[background-audio] visualizer auto-started";
      }
    }
  }
}

bool HandleColorKey(const SDL_KeyboardEvent& key) {
  const ColorKey color = SbKeyToColorKey(SdlKeyToSbKey(key.keysym));
  if (color == ColorKey::kNone) return false;
  if (!ColorKeyHasAnyBinding(color) &&
      !(key.type == SDL_KEYUP && background_gesture.IsHolding(color))) {
    return false;
  }
  const bool off = background_panel.load() == PanelState::kOff ||
                   BackgroundAudioBlackScreenActive();
  const ColorKeyCapabilities caps = GetColorKeyCapabilities(color);
  if (key.type == SDL_KEYDOWN) {
    if (!key.repeat) {
      SubscribeScreenPower();
      ProcessBackgroundDeadline();
    }
    const auto immediate = background_gesture.Press(
        color, SDL_GetTicks(), key.repeat != 0, off, caps);
    if (immediate != BackgroundAudioGesture::Action::kNone) {
      ExecuteColorAction(color, immediate);
    }
    return true;
  }
  ExecuteColorAction(
      color, background_gesture.Release(color, SDL_GetTicks(), off, caps));
  return true;
}

unsigned int SdlModifiersToSbModifiers(SDL_Keymod modifiers) {
  unsigned int result = kSbKeyModifiersNone;
  if (modifiers & KMOD_SHIFT) {
    result |= kSbKeyModifiersShift;
  }
  if (modifiers & KMOD_CTRL) {
    result |= kSbKeyModifiersCtrl;
  }
  if (modifiers & KMOD_ALT) {
    result |= kSbKeyModifiersAlt;
  }
  if (modifiers & KMOD_GUI) {
    result |= kSbKeyModifiersMeta;
  }
  return result;
}

struct AcbApi {
  decltype(&AcbAPI_create) create;
  decltype(&AcbAPI_initialize) initialize;
  decltype(&AcbAPI_setMediaId) set_media_id;
  int (*set_media_video_data)(long, const char*, long*);
  decltype(&AcbAPI_setSinkType) set_sink_type;
  decltype(&AcbAPI_setState) set_state;
  decltype(&AcbAPI_setDisplayWindow) set_display_window;
  decltype(&AcbAPI_finalize) finalize;
  decltype(&AcbAPI_destroy) destroy;
};

template <typename T>
bool LoadSymbol(void* library, const char* name, T* out) {
  *out = reinterpret_cast<T>(dlsym(library, name));
  if (!*out) {
    SB_LOG(ERROR) << "libAcbAPI is missing " << name;
  }
  return *out != nullptr;
}

const AcbApi* GetAcbApi() {
  static const AcbApi* api = []() -> const AcbApi* {
    void* library = dlopen("libAcbAPI.so.1", RTLD_NOW | RTLD_LOCAL);
    if (!library) {
      SB_LOG(ERROR) << "Cannot load libAcbAPI.so.1: " << dlerror();
      return nullptr;
    }
    static AcbApi loaded;
    if (!LoadSymbol(library, "AcbAPI_create", &loaded.create) ||
        !LoadSymbol(library, "AcbAPI_initialize", &loaded.initialize) ||
        !LoadSymbol(library, "AcbAPI_setMediaId", &loaded.set_media_id) ||
        !LoadSymbol(library, "AcbAPI_setMediaVideoData",
                    &loaded.set_media_video_data) ||
        !LoadSymbol(library, "AcbAPI_setSinkType", &loaded.set_sink_type) ||
        !LoadSymbol(library, "AcbAPI_setState", &loaded.set_state) ||
        !LoadSymbol(library, "AcbAPI_setDisplayWindow",
                    &loaded.set_display_window) ||
        !LoadSymbol(library, "AcbAPI_finalize", &loaded.finalize) ||
        !LoadSymbol(library, "AcbAPI_destroy", &loaded.destroy)) {
      return nullptr;
    }
    return &loaded;
  }();
  return api;
}

void AcbCallback(long acb_id,
                 long task_id,
                 long event_type,
                 long app_state,
                 long play_state,
                 const char* reply) {
  SB_LOG(INFO) << "ACB event acb=" << acb_id << " task=" << task_id
               << " event=" << event_type << " app=" << app_state
               << " play=" << play_state << " reply=" << (reply ? reply : "");
}

const char* AppId() {
  const char* app_id = std::getenv("APPID");
  return app_id && *app_id ? app_id : "youtube.leanback.v4";
}

}  // namespace

ApplicationSdl::ApplicationSdl()
    : sdl_initialized_(false),
      window_(kSbWindowInvalid),
      gl_context_(nullptr),
      egl_surface_(nullptr),
      egl_config_id_(0),
      wake_event_type_(static_cast<Uint32>(-1)),
      voice_ime_event_type_(static_cast<Uint32>(-1)) {}

ApplicationSdl::~ApplicationSdl() = default;

ApplicationSdl* ApplicationSdl::Get() {
  return static_cast<ApplicationSdl*>(starboard::Application::Get());
}

void ApplicationSdl::Initialize() {
  SbAudioSinkPrivate::Initialize();
  SDL_SetMainReady();
  SDL_SetHint(SDL_HINT_WEBOS_REGISTER_APP, "1");
  SDL_SetHint(SDL_HINT_WEBOS_ACCESS_POLICY_KEYS_BACK, "1");
  SDL_SetHint(SDL_HINT_WEBOS_ACCESS_POLICY_KEYS_EXIT, "1");
  // SDL disables the screen saver by default.  On webOS that registers a
  // process-wide wake lock whose response vetoes every screen-saver request,
  // including while this app is only semi-full preloaded.  Start uninhibited;
  // the Starfish decoder below controls inhibition during active playback.
  SDL_SetHint(SDL_HINT_VIDEO_ALLOW_SCREENSAVER, "1");
  if (SDL_Init(SDL_INIT_VIDEO | SDL_INIT_EVENTS) != 0) {
    SB_LOG(ERROR) << "SDL_Init failed: " << SDL_GetError();
    Stop(10);
    return;
  }
  sdl_initialized_ = true;
  wake_event_type_ = SDL_RegisterEvents(1);
  voice_ime_event_type_ = SDL_RegisterEvents(1);
  SetLgVoiceImeFallbackHandler([]() {
    if (auto* app = ApplicationSdl::Get()) {
      app->RequestVoiceImeFallback();
    }
  });
  SB_LOG(INFO) << "webOS SDL initialized with driver "
               << SDL_GetCurrentVideoDriver();
}

void ApplicationSdl::Teardown() {
  SetLgVoiceImeFallbackHandler(nullptr);
  StopVoiceImeSession("teardown");
  voice_ime_swallowed_keys.clear();
  ShutdownBackgroundAudio();
  ClearPendingSyntheticEvents();
  ShutdownPlatformErrorRetry();
  if (SbWindowIsValid(window_)) {
    DestroyWindow(window_);
  }
  if (sdl_initialized_) {
    SDL_Quit();
    sdl_initialized_ = false;
  }
  SbAudioSinkPrivate::TearDown();
}

SbWindow ApplicationSdl::CreateWindow(const SbWindowOptions* options) {
  if (!sdl_initialized_ || SbWindowIsValid(window_)) {
    return kSbWindowInvalid;
  }

  // Keep SDL's Wayland EGL window format aligned with Cobalt's renderer.
  // webOS otherwise chooses its default native format, which may reject the
  // RGBA8 EGLConfig later passed to eglCreateWindowSurface().
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_PROFILE_MASK, SDL_GL_CONTEXT_PROFILE_ES);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MAJOR_VERSION, 2);
  SDL_GL_SetAttribute(SDL_GL_CONTEXT_MINOR_VERSION, 0);
  SDL_GL_SetAttribute(SDL_GL_DOUBLEBUFFER, 1);
  SDL_GL_SetAttribute(SDL_GL_RED_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_GREEN_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_BLUE_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_ALPHA_SIZE, 8);
  SDL_GL_SetAttribute(SDL_GL_DEPTH_SIZE, 0);
  SDL_GL_SetAttribute(SDL_GL_STENCIL_SIZE, 0);

  int panel_width = 1920;
  int panel_height = 1080;
  SDL_webOSGetPanelResolution(&panel_width, &panel_height);
  int width = panel_width;
  int height = panel_height;
  if (options) {
    if (options->size.width > 0) {
      width = options->size.width;
    }
    if (options->size.height > 0) {
      height = options->size.height;
    }
  }

  // Keep Cobalt's GLES/HTML UI at webOS' logical Full-HD application
  // resolution.  Rendering the complete UI at the physical 4K panel size is
  // needlessly expensive on TV SoCs; Starfish still decodes and presents the
  // exported video layer at its native resolution.
  if (width > 1920 || height > 1080) {
    width = 1920;
    height = 1080;
  }
  const float video_pixel_ratio = std::min(
      static_cast<float>(panel_width) / width,
      static_cast<float>(panel_height) / height);

  SDL_Window* sdl_window = SDL_CreateWindow(
      "Cobalt", SDL_WINDOWPOS_UNDEFINED, SDL_WINDOWPOS_UNDEFINED, width,
      height, SDL_WINDOW_OPENGL | SDL_WINDOW_FULLSCREEN | SDL_WINDOW_SHOWN);
  if (!sdl_window) {
    SB_LOG(ERROR) << "SDL_CreateWindow failed: " << SDL_GetError();
    return kSbWindowInvalid;
  }

  gl_context_ = SDL_GL_CreateContext(sdl_window);
  if (!gl_context_) {
    SB_LOG(ERROR) << "SDL_GL_CreateContext failed: " << SDL_GetError();
    SDL_DestroyWindow(sdl_window);
    return kSbWindowInvalid;
  }
  SDL_GL_SetSwapInterval(1);
  EGLDisplay egl_display = eglGetCurrentDisplay();
  EGLContext egl_context = eglGetCurrentContext();
  egl_surface_ = eglGetCurrentSurface(EGL_DRAW);
  if (egl_display == EGL_NO_DISPLAY || egl_context == EGL_NO_CONTEXT ||
      egl_surface_ == EGL_NO_SURFACE ||
      !eglQueryContext(egl_display, egl_context, EGL_CONFIG_ID,
                       &egl_config_id_)) {
    SB_LOG(ERROR) << "SDL did not expose its current EGL surface/config.";
    SDL_GL_DeleteContext(gl_context_);
    gl_context_ = nullptr;
    egl_surface_ = nullptr;
    egl_config_id_ = 0;
    SDL_DestroyWindow(sdl_window);
    return kSbWindowInvalid;
  }

  SDL_SysWMinfo info;
  SDL_VERSION(&info.version);
  if (!SDL_GetWindowWMInfo(sdl_window, &info) ||
      info.subsystem != SDL_SYSWM_WAYLAND || !info.info.wl.display ||
      !info.info.wl.egl_window) {
    SB_LOG(ERROR) << "SDL did not expose a Wayland EGL window: "
                  << SDL_GetError();
    SDL_GL_DeleteContext(gl_context_);
    gl_context_ = nullptr;
    egl_surface_ = nullptr;
    egl_config_id_ = 0;
    SDL_DestroyWindow(sdl_window);
    return kSbWindowInvalid;
  }

  window_ = new SbWindowPrivate(sdl_window, info.info.wl.display,
                                info.info.wl.egl_window, width, height,
                                video_pixel_ratio);
  // SDL_VideoInit() on webOS enables SDL_TEXTINPUT without showing the OSK.
  // Clear that startup state so OSK dismissal tracking starts clean.
  SDL_StopTextInput();
  return window_;
}

bool ApplicationSdl::DestroyWindow(SbWindow window) {
  if (!SbWindowIsValid(window) || window != window_) {
    return false;
  }
  StopVoiceImeSession("destroy-window");
  voice_ime_swallowed_keys.clear();
  ClearPendingSyntheticEvents();
  if (gl_context_) {
    SDL_GL_DeleteContext(gl_context_);
    gl_context_ = nullptr;
  }
  if (!exported_window_id_.empty()) {
    SDL_webOSDestroyExportedWindow(exported_window_id_.c_str());
    exported_window_id_.clear();
  }
  {
    ScopedLock lock(exported_geometry_mutex_);
    DestroyAcbLocked();
  }
  SDL_EnableScreenSaver();
  exported_video_clients_ = 0;
  video_screen_saver_inhibited_ = false;
  exported_geometry_valid_ = false;
  egl_surface_ = nullptr;
  egl_config_id_ = 0;
  SDL_DestroyWindow(window->sdl_window);
  delete window;
  window_ = kSbWindowInvalid;
  return true;
}

bool ApplicationSdl::AcquireExportedVideoWindow() {
  ScopedLock lock(exported_geometry_mutex_);
  if (!SbWindowIsValid(window_)) {
    return false;
  }
  if (!exported_window_id_.empty() || acb_id_) {
    ++exported_video_clients_;
    return true;
  }

  const char* exported_window = SDL_webOSCreateExportedWindow(
      SDL_WEBOS_EXPORED_WINDOW_TYPE_VIDEO);
  if (!exported_window) {
    // Only the missing Wayland protocol is a supported reason to use ACB.
    // Other SDL failures must not silently switch backends on newer TVs.
    const char* error = SDL_GetError();
    if (!error ||
        std::strcmp(error,
                    "Failed creating exported window: wl_webos_foreign is not available") != 0) {
      SB_LOG(ERROR) << "SDL_webOSCreateExportedWindow failed: "
                    << (error ? error : "unknown error");
      return false;
    }
    SB_LOG(WARNING) << error << "; using the webOS 4 ACB path.";
    if (!CreateAcbLocked()) {
      return false;
    }
    acb_video_ = true;
    exported_video_clients_ = 1;
    SDL_DisableScreenSaver();
    video_screen_saver_inhibited_ = true;
    return true;
  }
  exported_window_id_ = exported_window;
  exported_video_clients_ = 1;
  exported_geometry_valid_ = false;
  SDL_DisableScreenSaver();
  video_screen_saver_inhibited_ = true;
  SB_LOG(INFO) << "Created exported video window " << exported_window_id_;
  return true;
}

void ApplicationSdl::ReleaseExportedVideoWindow() {
  ScopedLock lock(exported_geometry_mutex_);
  if (exported_video_clients_ <= 0) {
    return;
  }
  --exported_video_clients_;
  if (exported_video_clients_ != 0) {
    return;
  }
  if (acb_id_) {
    DestroyAcbLocked();
    acb_video_ = false;
    SDL_EnableScreenSaver();
    video_screen_saver_inhibited_ = false;
    return;
  }
  if (exported_window_id_.empty()) {
    return;
  }
  SDL_webOSDestroyExportedWindow(exported_window_id_.c_str());
  SB_LOG(INFO) << "Destroyed exported video window " << exported_window_id_;
  exported_window_id_.clear();
  exported_geometry_valid_ = false;
  SDL_EnableScreenSaver();
  video_screen_saver_inhibited_ = false;
}

void ApplicationSdl::SetVideoPaused(bool paused) {
  ScopedLock lock(exported_geometry_mutex_);
  if (!sdl_initialized_ || (exported_window_id_.empty() && !acb_id_)) {
    return;
  }
  acb_paused_ = paused;
  ApplyAcbPlayStateLocked();
  const bool inhibit_screen_saver = !paused;
  if (video_screen_saver_inhibited_ == inhibit_screen_saver) {
    return;
  }
  video_screen_saver_inhibited_ = inhibit_screen_saver;
  inhibit_screen_saver ? SDL_DisableScreenSaver() : SDL_EnableScreenSaver();
  SB_LOG(INFO) << "Screen saver " << (paused ? "allowed" : "inhibited")
               << " for video pause state.";
}

void* ApplicationSdl::GetNativeDisplay() const {
  return SbWindowIsValid(window_) ? window_->display : nullptr;
}

void ApplicationSdl::ConfigureFullscreenVideo() {
  if (!SbWindowIsValid(window_)) {
    return;
  }
  AcceptFrame(kSbPlayerInvalid, scoped_refptr<VideoFrame>(), 0, 0, 0,
              window_->width, window_->height);
}

void ApplicationSdl::AcceptFrame(SbPlayer,
                                 const scoped_refptr<VideoFrame>&,
                                 int,
                                 int x,
                                 int y,
                                 int width,
                                 int height) {
  if ((exported_window_id_.empty() && !acb_id_) || !SbWindowIsValid(window_) ||
      width <= 0 || height <= 0) {
    return;
  }
  ScopedLock lock(exported_geometry_mutex_);
  if (acb_id_) {
    const int logical_width = std::min(window_->width, 1920);
    const int logical_height = std::min(window_->height, 1080);
    acb_window_ = {x * logical_width / window_->width,
                   y * logical_height / window_->height,
                   width * logical_width / window_->width,
                   height * logical_height / window_->height};
    ApplyAcbWindowLocked();
    return;
  }
  const int video_width = video_width_.load() > 0 ? video_width_.load()
                                                   : window_->width;
  const int video_height = video_height_.load() > 0 ? video_height_.load()
                                                     : window_->height;
  SDL_Rect original = {0, 0, video_width, video_height};
  SDL_Rect source = original;

  // webOS' exported-video protocol uses the logical 1080p application
  // coordinate space even when SDL exposes the physical 3840x2160 panel.
  // Passing physical coordinates makes the compositor scale a second time and
  // displays only the upper-left quarter of the decoded image.
  const int logical_width = std::min(window_->width, 1920);
  const int logical_height = std::min(window_->height, 1080);
  if (window_->width > logical_width &&
      (x + width > logical_width || y + height > logical_height)) {
    x = x * logical_width / window_->width;
    y = y * logical_height / window_->height;
    width = width * logical_width / window_->width;
    height = height * logical_height / window_->height;
  }
  SDL_Rect destination = {x, y, width, height};
  if (exported_geometry_valid_ &&
      std::memcmp(&original, &last_video_original_, sizeof(original)) == 0 &&
      std::memcmp(&source, &last_video_source_, sizeof(source)) == 0 &&
      std::memcmp(&destination, &last_video_destination_,
                  sizeof(destination)) == 0) {
    return;
  }
  if (SDL_webOSExportedSetCropRegion(exported_window_id_.c_str(), &original,
                                     &source, &destination) == SDL_TRUE) {
    last_video_original_ = original;
    last_video_source_ = source;
    last_video_destination_ = destination;
    exported_geometry_valid_ = true;
    SB_LOG(INFO) << "Configured exported video crop " << video_width << "x"
                 << video_height << " -> " << x << "," << y << " "
                 << width << "x" << height;
  } else {
    SB_LOG(ERROR) << "SDL_webOSExportedSetCropRegion failed: "
                  << SDL_GetError();
  }
}

bool ApplicationSdl::CreateAcbLocked() {
  const AcbApi* acb = GetAcbApi();
  if (!acb) {
    return false;
  }
  acb_id_ = acb->create();
  if (!acb_id_) {
    SB_LOG(ERROR) << "AcbAPI_create failed.";
    return false;
  }
  if (!acb->initialize(acb_id_, PLAYER_TYPE_MSE, AppId(), &AcbCallback)) {
    SB_LOG(ERROR) << "AcbAPI_initialize failed.";
    acb->destroy(acb_id_);
    acb_id_ = 0;
    return false;
  }
  acb_loaded_ = false;
  acb_applied_window_ = {0, 0, 0, 0};
  SB_LOG(INFO) << "Created ACB video client " << acb_id_;
  return true;
}

void ApplicationSdl::DestroyAcbLocked() {
  if (!acb_id_) {
    return;
  }
  const AcbApi* acb = GetAcbApi();
  long task_id = 0;
  acb->set_state(acb_id_, APPSTATE_FOREGROUND, PLAYSTATE_UNLOADED, &task_id);
  acb->finalize(acb_id_);
  acb->destroy(acb_id_);
  SB_LOG(INFO) << "Destroyed ACB video client " << acb_id_;
  acb_id_ = 0;
  acb_loaded_ = false;
}

void ApplicationSdl::ApplyAcbWindowLocked() {
  if (!acb_id_ || !acb_loaded_ || acb_window_.w <= 0 || acb_window_.h <= 0 ||
      std::memcmp(&acb_window_, &acb_applied_window_, sizeof(acb_window_)) ==
          0) {
    return;
  }
  const bool full_screen = acb_window_.x == 0 && acb_window_.y == 0 &&
                           acb_window_.w >= 1920 && acb_window_.h >= 1080;
  long task_id = 0;
  GetAcbApi()->set_display_window(acb_id_, acb_window_.x, acb_window_.y,
                                  acb_window_.w, acb_window_.h, full_screen,
                                  &task_id);
  acb_applied_window_ = acb_window_;
  SB_LOG(INFO) << "ACB display window " << acb_window_.x << ","
               << acb_window_.y << " " << acb_window_.w << "x"
               << acb_window_.h << (full_screen ? " fullscreen" : "");
}

void ApplicationSdl::SetStarfishMediaId(const char* media_id) {
  ScopedLock lock(exported_geometry_mutex_);
  if (!acb_id_ || !media_id || !*media_id) {
    return;
  }
  acb_loaded_ = false;
  acb_play_state_ = -1;
  acb_applied_window_ = {0, 0, 0, 0};
  GetAcbApi()->set_media_id(acb_id_, media_id);
  SB_LOG(INFO) << "ACB media id " << media_id;
}

void ApplicationSdl::OnStarfishEvent(int type, const char* str_value) {
  ScopedLock lock(exported_geometry_mutex_);
  if (!acb_id_) {
    return;
  }
  const AcbApi* acb = GetAcbApi();
  long task_id = 0;
  if (type == PF_EVENT_TYPE_STR_VIDEO_INFO && str_value) {
    acb->set_media_video_data(acb_id_, str_value, &task_id);
  } else if (type == PF_EVENT_TYPE_STR_STATE_UPDATE__LOADCOMPLETED) {
    acb->set_sink_type(acb_id_, SINK_TYPE_MAIN);
    acb->set_state(acb_id_, APPSTATE_FOREGROUND, PLAYSTATE_LOADED, &task_id);
    acb_loaded_ = true;
    acb_play_state_ = PLAYSTATE_LOADED;
    ApplyAcbWindowLocked();
    ApplyAcbPlayStateLocked();
  } else if (type == PF_EVENT_TYPE_STR_STATE_UPDATE__UNLOADCOMPLETED) {
    acb->set_state(acb_id_, APPSTATE_FOREGROUND, PLAYSTATE_UNLOADED,
                   &task_id);
    acb_loaded_ = false;
    acb_applied_window_ = {0, 0, 0, 0};
  }
}

void ApplicationSdl::ApplyAcbPlayStateLocked() {
  if (!acb_id_ || !acb_loaded_) {
    return;
  }
  const int state = acb_paused_ ? PLAYSTATE_PAUSED : PLAYSTATE_PLAYING;
  if (state == acb_play_state_) {
    return;
  }
  long task_id = 0;
  GetAcbApi()->set_state(acb_id_, APPSTATE_FOREGROUND,
                         static_cast<AcbAPI_PlayState>(state), &task_id);
  acb_play_state_ = state;
}

bool ApplicationSdl::MayHaveSystemEvents() {
  return sdl_initialized_;
}

void ApplicationSdl::ClearPendingSyntheticEvents() {
  for (Event* event : pending_synthetic_events_) {
    delete event;
  }
  pending_synthetic_events_.clear();
}

void ApplicationSdl::EnqueueColorGestureEvent(ColorKey key,
                                              ColorGesture gesture) {
  const SbKey sb_key = ColorKeyToSbKey(key);
  const unsigned int modifiers = ColorGestureToSbModifiers(gesture);
  if (!SbWindowIsValid(window_) || sb_key == kSbKeyUnknown || modifiers == 0) {
    return;
  }
  const SbInputEventType types[2] = {
      kSbInputEventTypePress,
      kSbInputEventTypeUnpress,
  };
  for (SbInputEventType type : types) {
    SbInputData* data = new SbInputData();
    std::memset(data, 0, sizeof(*data));
    data->window = window_;
    data->type = type;
    data->device_type = kSbInputDeviceTypeRemote;
    data->device_id = 1;
    data->key = sb_key;
    data->character = 0;
    data->key_location = kSbKeyLocationUnspecified;
    data->key_modifiers = modifiers;
    pending_synthetic_events_.push_back(
        new Event(kSbEventTypeInput, data, &DeleteDestructor<SbInputData>));
  }
}

void ApplicationSdl::RequestVoiceImeFallback() {
  if (!sdl_initialized_ || voice_ime_event_type_ == static_cast<Uint32>(-1)) {
    return;
  }
  SDL_Event event;
  SDL_zero(event);
  event.type = voice_ime_event_type_;
  SDL_PushEvent(&event);
}

void ApplicationSdl::StartVoiceImeSession() {
  if (!sdl_initialized_ || !SbWindowIsValid(window_)) {
    SB_LOG(WARNING) << "Voice IME fallback skipped: no active SDL window.";
    return;
  }
  if (SDL_HasScreenKeyboardSupport() != SDL_TRUE) {
    SB_LOG(WARNING) << "Voice IME fallback skipped: SDL OSK unsupported.";
    return;
  }
#ifdef SDL_HINT_RETURN_KEY_HIDES_IME
  SDL_SetHint(SDL_HINT_RETURN_KEY_HIDES_IME, "0");
#else
  SDL_SetHint("SDL_RETURN_KEY_HIDES_IME", "0");
#endif
  SDL_StopTextInput();
  voice_ime_state.Start(SDL_GetTicks());
  SDL_StartTextInput();
  NotifyWebOsVoiceImeFallbackOpened();
  SB_LOG(INFO) << "Started webOS voice IME fallback session.";
}

void ApplicationSdl::StopVoiceImeSession(const char* reason) {
  if (!voice_ime_state.active()) return;
  const size_t buffered = voice_ime_state.buffer().size();
  voice_ime_state.Reset();
  if (sdl_initialized_) {
    SDL_StopTextInput();
  }
  SB_LOG(INFO) << "Stopped webOS voice IME fallback session (reason="
               << (reason ? reason : "reset") << ", discarded_bytes=" << buffered
               << ").";
}

void ApplicationSdl::DrainPendingTextInputEvents() {
  if (!voice_ime_state.active() || !sdl_initialized_) return;
  SDL_PumpEvents();
  SDL_Event queued[16];
  for (;;) {
    const int count = SDL_PeepEvents(queued, 16, SDL_GETEVENT, SDL_TEXTINPUT,
                                     SDL_TEXTINPUT);
    if (count <= 0) break;
    for (int i = 0; i < count; ++i) {
      voice_ime_state.AppendText(queued[i].text.text, SDL_GetTicks());
    }
  }
}

void ApplicationSdl::SubmitVoiceImeQuery(const std::string& query,
                                         const char* reason) {
  const std::string url = BuildVoiceSearchUrl(query);
  SB_LOG(INFO) << "Submitting webOS voice IME query (reason="
               << (reason ? reason : "unknown")
               << ", query_bytes=" << query.size() << ").";
  if (!url.empty()) {
    Link(url.c_str());
  }
}

void ApplicationSdl::PollVoiceImeDismissal() {
  if (!voice_ime_state.active() || !sdl_initialized_ ||
      !SbWindowIsValid(window_)) {
    return;
  }
  const bool panel_shown =
      SDL_IsScreenKeyboardShown(window_->sdl_window) == SDL_TRUE;
  const bool text_active = SDL_IsTextInputActive() == SDL_TRUE;
  if (!text_active || voice_ime_state.stt_auto_submit_armed()) {
    DrainPendingTextInputEvents();
  }
  const size_t buf_before = voice_ime_state.buffer().size();
  const auto poll_event =
      voice_ime_state.Poll(SDL_GetTicks(), panel_shown, text_active);
  if (poll_event.result.action == VoiceImeSession::Action::kNone) return;
  SDL_StopTextInput();
  if (poll_event.result.action == VoiceImeSession::Action::kSubmit) {
    SubmitVoiceImeQuery(poll_event.result.query, poll_event.result.reason);
  } else {
    SB_LOG(INFO) << "Cancelled webOS voice IME session (reason="
                 << poll_event.result.reason << ", buf_bytes=" << buf_before
                 << ").";
  }
}

ApplicationSdl::Event* ApplicationSdl::WaitForSystemEventWithTimeout(
    SbTime time) {
  auto pop_synthetic = [this]() -> Event* {
    if (pending_synthetic_events_.empty()) return nullptr;
    Event* queued = pending_synthetic_events_.front();
    pending_synthetic_events_.pop_front();
    return queued;
  };
  ProcessBackgroundDeadline();
  PollVoiceImeDismissal();
  if (Event* queued = pop_synthetic()) {
    return queued;
  }
  SDL_Event event;
  int timeout_ms = 0;
  if (time > 0) {
    const SbTime milliseconds = (time + kSbTimeMillisecond - 1) /
                                kSbTimeMillisecond;
    timeout_ms = static_cast<int>(std::min<SbTime>(milliseconds, 1000));
  }
  if (background_gesture.pending()) {
    timeout_ms = std::min(timeout_ms, static_cast<int>(
        background_gesture.Remaining(SDL_GetTicks())));
  }
  if (background_screen_off.pending()) {
    timeout_ms = std::min(timeout_ms, static_cast<int>(
        background_screen_off.Remaining(SDL_GetTicks())));
  }
  if (voice_ime_state.stt_auto_submit_armed()) {
    timeout_ms = std::min(timeout_ms, 50);
  } else if (voice_ime_state.active()) {
    timeout_ms = std::min(timeout_ms, 100);
  }
  if (!SDL_WaitEventTimeout(&event, timeout_ms)) {
    ProcessBackgroundDeadline();
    PollVoiceImeDismissal();
    return pop_synthetic();
  }
  if (Event* translated = TranslateEvent(event)) {
    return translated;
  }
  PollVoiceImeDismissal();
  return pop_synthetic();
}

void ApplicationSdl::WakeSystemEventWait() {
  if (!sdl_initialized_ || wake_event_type_ == static_cast<Uint32>(-1)) {
    return;
  }
  SDL_Event event;
  SDL_zero(event);
  event.type = wake_event_type_;
  SDL_PushEvent(&event);
}

ApplicationSdl::Event* ApplicationSdl::TranslateEvent(const SDL_Event& event) {
  if (event.type == SDL_USEREVENT && event.user.code == kWebosRelaunchEvent) {
    char* payload = static_cast<char*>(event.user.data1);
    std::string url = payload ? WebosLaunchUrl(payload) : "";
    SDL_free(payload);
    if (!url.empty()) {
      Link(url.c_str());
      SB_LOG(INFO) << "Forwarded webOS relaunch content target.";
    }
    return nullptr;
  }
  if (event.type == voice_ime_event_type_) {
    StartVoiceImeSession();
    return nullptr;
  }
  if (event.type == wake_event_type_) {
    ProcessBackgroundDeadline();
    return nullptr;
  }
  if (event.type == SDL_QUIT || event.type == SDL_APP_TERMINATING) {
    Stop(0);
    return nullptr;
  }
  if (event.type == SDL_APP_WILLENTERBACKGROUND) {
    StopVoiceImeSession("background");
    voice_ime_swallowed_keys.clear();
    StopBackgroundOverlays();
    CancelBackgroundGesture();
    ClearPendingSyntheticEvents();
    Blur(nullptr, nullptr);
    return nullptr;
  }
  if (event.type == SDL_APP_DIDENTERBACKGROUND) {
    Conceal(nullptr, nullptr);
    return nullptr;
  }
  if (event.type == SDL_APP_WILLENTERFOREGROUND) {
    Reveal(nullptr, nullptr);
    return nullptr;
  }
  if (event.type == SDL_APP_DIDENTERFOREGROUND) {
    visualizer_keys.clear();
    visualizer_mouse_buttons.clear();
    voice_ime_swallowed_keys.clear();
    Focus(nullptr, nullptr);
    return nullptr;
  }
  if (event.type == SDL_APP_LOWMEMORY) {
    InjectLowMemoryEvent();
    return nullptr;
  }

  if (event.type == SDL_TEXTINPUT) {
    if (voice_ime_state.active()) {
      voice_ime_state.AppendText(event.text.text, SDL_GetTicks());
    }
    return nullptr;
  }
  if (event.type == SDL_TEXTEDITING) {
    if (voice_ime_state.active()) {
      voice_ime_state.NoteTextEditing(SDL_GetTicks(),
                                      std::strlen(event.edit.text));
    }
    return nullptr;
  }

  if (event.type == SDL_KEYDOWN || event.type == SDL_KEYUP) {
    const auto scan = event.key.keysym.scancode;
    const auto sym = event.key.keysym.sym;
    const auto key = std::make_pair(static_cast<int>(scan),
                                    static_cast<int>(sym));
    if (voice_ime_state.active()) {
      const int raw_scan = static_cast<int>(scan);
      const bool is_nav_key =
          scan == SDL_SCANCODE_UP || scan == SDL_SCANCODE_DOWN ||
          scan == SDL_SCANCODE_LEFT || scan == SDL_SCANCODE_RIGHT;
      if (event.type == SDL_KEYDOWN &&
          voice_ime_state.panel_hidden_after_show() && is_nav_key) {
        const size_t buffered = voice_ime_state.buffer().size();
        const auto result = voice_ime_state.Cancel("hidden-nav-cancel");
        if (sdl_initialized_) SDL_StopTextInput();
        SB_LOG(INFO) << "Cancelled webOS voice IME session (reason="
                     << result.reason << ", buf_bytes=" << buffered << ").";
        // Fall through so YouTube receives this navigation press immediately.
      } else {
        if (event.type == SDL_KEYDOWN) {
          voice_ime_swallowed_keys.insert(key);
          if (scan == SDL_SCANCODE_BACKSPACE || sym == SDLK_BACKSPACE) {
            voice_ime_state.Backspace();
            voice_ime_state.NoteActivity(SDL_GetTicks());
          } else if (scan == SDL_SCANCODE_CLEAR) {
            voice_ime_state.Clear();
            voice_ime_state.NoteActivity(SDL_GetTicks());
          } else if (scan == SDL_SCANCODE_ESCAPE ||
                     scan == SDL_SCANCODE_AC_BACK ||
                     raw_scan == SDL_WEBOS_SCANCODE_BACK ||
                     raw_scan == SDL_WEBOS_SCANCODE_EXIT ||
                     sym == SDLK_ESCAPE) {
            const size_t buffered = voice_ime_state.buffer().size();
            const auto result = voice_ime_state.Cancel("back-key");
            if (sdl_initialized_) SDL_StopTextInput();
            SB_LOG(INFO) << "Cancelled webOS voice IME session (reason="
                         << result.reason << ", buf_bytes=" << buffered << ").";
          } else if (scan == SDL_SCANCODE_RETURN ||
                     scan == SDL_SCANCODE_KP_ENTER ||
                     sym == SDLK_RETURN || sym == SDLK_KP_ENTER) {
            DrainPendingTextInputEvents();
            const size_t buffered = voice_ime_state.buffer().size();
            const auto result = voice_ime_state.CommitOnReturn();
            if (sdl_initialized_) SDL_StopTextInput();
            if (result.action == VoiceImeSession::Action::kSubmit) {
              SubmitVoiceImeQuery(result.query, result.reason);
            } else if (result.action == VoiceImeSession::Action::kCancel) {
              SB_LOG(INFO) << "Cancelled webOS voice IME session (reason="
                           << result.reason << ", buf_bytes=" << buffered
                           << ").";
            }
          }
        } else {
          voice_ime_swallowed_keys.erase(key);
        }
        return nullptr;
      }
    }
    if (event.type == SDL_KEYUP && voice_ime_swallowed_keys.erase(key)) {
      return nullptr;
    }
    if (HandleColorKey(event.key)) return nullptr;
    if (event.type == SDL_KEYUP) {
      if (visualizer_keys.erase(key)) return nullptr;
    } else {
      CancelBackgroundGesture();
      if (visualizer_keys.count(key)) {
        if (event.key.repeat) return nullptr;
        visualizer_keys.erase(key);  // recover from a missing release
      }
      const bool passthrough_key =
          scan == SDL_SCANCODE_VOLUMEUP || scan == SDL_SCANCODE_VOLUMEDOWN ||
          scan == SDL_SCANCODE_MUTE || scan == SDL_SCANCODE_AUDIOMUTE ||
          scan == SDL_SCANCODE_POWER;
      if (!passthrough_key && background_screen_off.pending()) {
        background_screen_off.Reset();
        SyncActiveScreenOffId();
        if (!BackgroundAudioOverlayActive()) background_pointer.Reset();
      }
      const auto mapped = SdlKeyToSbKey(event.key.keysym);
      const BackgroundOverlayKey overlay_key =
          passthrough_key ? BackgroundOverlayKey::kPassthrough
          : mapped == kSbKeyLeft ? BackgroundOverlayKey::kLeft
          : mapped == kSbKeyRight ? BackgroundOverlayKey::kRight
                                  : BackgroundOverlayKey::kOther;
      switch (EvaluateBackgroundOverlayKeyDown(CurrentBackgroundOverlayMode(),
                                               overlay_key,
                                               event.key.repeat != 0)) {
        case BackgroundOverlayKeyResult::kConsume:
          visualizer_keys.insert(key);
          return nullptr;
        case BackgroundOverlayKeyResult::kCycleLeft:
          visualizer_keys.insert(key);
          CycleBackgroundAudioVisualizer(-1);
          return nullptr;
        case BackgroundOverlayKeyResult::kCycleRight:
          visualizer_keys.insert(key);
          CycleBackgroundAudioVisualizer(1);
          return nullptr;
        case BackgroundOverlayKeyResult::kExit:
          visualizer_keys.insert(key);
          StopBackgroundOverlays();
          return nullptr;
        case BackgroundOverlayKeyResult::kForward:
          break;
      }
    }
    // Native webOS wakes the panel for non-volume/power input. Always forward
    // delivered keys instead of consuming one on the basis of a stale flag.
    SbInputData* data = new SbInputData();
    std::memset(data, 0, sizeof(*data));
    data->window = window_;
    data->type = event.type == SDL_KEYDOWN ? kSbInputEventTypePress
                                           : kSbInputEventTypeUnpress;
    data->device_type = kSbInputDeviceTypeRemote;
    data->device_id = 1;
    data->key = SdlKeyToSbKey(event.key.keysym);
    data->character = event.key.keysym.sym >= 32 && event.key.keysym.sym < 127
                          ? event.key.keysym.sym
                          : 0;
    data->key_location = kSbKeyLocationUnspecified;
    data->key_modifiers = SdlModifiersToSbModifiers(
        static_cast<SDL_Keymod>(event.key.keysym.mod));
    return new Event(kSbEventTypeInput, data, &DeleteDestructor<SbInputData>);
  }

  if (event.type == SDL_MOUSEMOTION || event.type == SDL_MOUSEBUTTONDOWN ||
      event.type == SDL_MOUSEBUTTONUP || event.type == SDL_MOUSEWHEEL) {
    if (event.type == SDL_MOUSEBUTTONDOWN &&
        voice_ime_state.panel_hidden_after_show()) {
      const size_t buffered = voice_ime_state.buffer().size();
      const auto result = voice_ime_state.Cancel("hidden-pointer-cancel");
      if (sdl_initialized_) SDL_StopTextInput();
      SB_LOG(INFO) << "Cancelled webOS voice IME session (reason="
                   << result.reason << ", buf_bytes=" << buffered << ").";
    }
    // Magic Remote pointer jitter must not cancel a pending double click.
    // Deliberate pointer clicks/wheel actions still cancel it.
    if (event.type == SDL_MOUSEMOTION && background_gesture.in_progress())
      return nullptr;
    if (event.type == SDL_MOUSEBUTTONUP &&
        visualizer_mouse_buttons.erase(event.button.button)) return nullptr;
    if (event.type == SDL_MOUSEMOTION) {
      switch (EvaluateBackgroundOverlayPointerMotion(
          CurrentBackgroundOverlayMode(), &background_pointer, SDL_GetTicks(),
          event.motion.xrel, event.motion.yrel)) {
        case BackgroundOverlayPointerResult::kExit:
          StopBackgroundOverlays();
          return nullptr;
        case BackgroundOverlayPointerResult::kConsume:
          return nullptr;
        case BackgroundOverlayPointerResult::kForward:
          break;
      }
      if (event.motion.xrel || event.motion.yrel) CancelBackgroundGesture();
    } else if (event.type == SDL_MOUSEBUTTONDOWN ||
               event.type == SDL_MOUSEWHEEL) {
      CancelBackgroundGesture();
      if (background_screen_off.pending()) {
        background_screen_off.Reset();
        SyncActiveScreenOffId();
        if (!BackgroundAudioOverlayActive()) background_pointer.Reset();
      }
      if (event.type == SDL_MOUSEBUTTONDOWN)
        visualizer_mouse_buttons.erase(event.button.button);
      if (EvaluateBackgroundOverlayPointerButtonOrWheel(
              CurrentBackgroundOverlayMode()) ==
          BackgroundOverlayPointerResult::kExit) {
        if (event.type == SDL_MOUSEBUTTONDOWN)
          visualizer_mouse_buttons.insert(event.button.button);
        StopBackgroundOverlays();
        return nullptr;
      }
    }
    SbInputData* data = new SbInputData();
    std::memset(data, 0, sizeof(*data));
    data->window = window_;
    data->device_type = kSbInputDeviceTypeMouse;
    data->device_id = 2;
    data->pressure = std::numeric_limits<float>::quiet_NaN();
    data->size.x = data->size.y = data->pressure;
    data->tilt.x = data->tilt.y = data->pressure;
    if (event.type == SDL_MOUSEMOTION) {
      data->type = kSbInputEventTypeMove;
      data->position.x = event.motion.x;
      data->position.y = event.motion.y;
      data->delta.x = event.motion.xrel;
      data->delta.y = event.motion.yrel;
    } else if (event.type == SDL_MOUSEWHEEL) {
      const SdlWheelDelta delta = TranslateSdlWheelDelta(event.wheel);
      int mouse_x = 0;
      int mouse_y = 0;
      SDL_GetMouseState(&mouse_x, &mouse_y);
      data->type = kSbInputEventTypeWheel;
      data->position.x = mouse_x;
      data->position.y = mouse_y;
      data->delta.x = delta.x;
      data->delta.y = delta.y;
      data->key_modifiers = SdlModifiersToSbModifiers(SDL_GetModState());
    } else {
      data->type = event.type == SDL_MOUSEBUTTONDOWN ? kSbInputEventTypePress
                                                     : kSbInputEventTypeUnpress;
      data->key = static_cast<SbKey>(kSbKeyMouse1 + event.button.button - 1);
      data->position.x = event.button.x;
      data->position.y = event.button.y;
    }
    return new Event(kSbEventTypeInput, data, &DeleteDestructor<SbInputData>);
  }
  return nullptr;
}

bool QueryYtafBackgroundOverlayActive(int query) {
  if (query != 0) return false;
  return IsBackgroundOverlayOrScreenOffActive(
      BackgroundAudioActive(), BackgroundAudioBlackScreenActive(),
      background_panel.load() == PanelState::kOff,
      background_screen_off_pending.load());
}

bool RequestYtafStartVisualizer(int action) {
  if (action != 1) return false;
  auto* app = ApplicationSdl::Get();
  if (!app) return false;
  if (!CanAutoStartBackgroundVisualizer(
          BackgroundAudioSourceAvailable(), BackgroundAudioActive(),
          BackgroundAudioBlackScreenActive(),
          background_panel.load() == PanelState::kOff,
          background_screen_off_pending.load(), false)) {
    return false;
  }
  background_auto_visualizer_requested.store(true);
  app->WakeBackgroundAudio();
  return true;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard

extern "C" void* SbWebOSGetSdlEglSurface() {
  return starboard::shared::webos::ApplicationSdl::Get()->GetEglSurface();
}

extern "C" int SbWebOSGetSdlEglConfigId() {
  return starboard::shared::webos::ApplicationSdl::Get()->GetEglConfigId();
}
