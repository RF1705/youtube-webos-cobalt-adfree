#ifndef STARBOARD_WEBOS_ARM_SDL_KEY_INPUT_H_
#define STARBOARD_WEBOS_ARM_SDL_KEY_INPUT_H_

#include <SDL2/SDL.h>
#include <SDL2/SDL_webOS.h>

#include "starboard/key.h"

namespace starboard {
namespace shared {
namespace webos {

inline SbKey SdlKeyToSbKey(const SDL_Keysym& keysym) {
  switch (keysym.scancode) {
    case SDL_SCANCODE_RETURN:
    case SDL_SCANCODE_KP_ENTER:
      return kSbKeyReturn;
    case SDL_SCANCODE_ESCAPE:
    case SDL_SCANCODE_AC_BACK:
      return kSbKeyEscape;
    case SDL_SCANCODE_LEFT:
      return kSbKeyLeft;
    case SDL_SCANCODE_RIGHT:
      return kSbKeyRight;
    case SDL_SCANCODE_UP:
      return kSbKeyUp;
    case SDL_SCANCODE_DOWN:
      return kSbKeyDown;
    case SDL_SCANCODE_SPACE:
      return kSbKeySpace;
    case SDL_SCANCODE_HOME:
      return kSbKeyHome;
    case SDL_SCANCODE_AUDIOPLAY:
      return kSbKeyMediaPlayPause;
    case SDL_SCANCODE_PAUSE:
      return kSbKeyPause;
    case SDL_SCANCODE_AUDIOREWIND:
      return kSbKeyMediaRewind;
    case SDL_SCANCODE_AUDIOFASTFORWARD:
      return kSbKeyMediaFastForward;
    default:
      break;
  }

  const int scancode = static_cast<int>(keysym.scancode);
  switch (scancode) {
    case SDL_SCANCODE_WEBOS_RED:
      return kSbKeyRed;
    case SDL_SCANCODE_WEBOS_GREEN:
      return kSbKeyGreen;
    case SDL_SCANCODE_WEBOS_YELLOW:
      return kSbKeyYellow;
    case SDL_SCANCODE_WEBOS_BLUE:
      return kSbKeyBlue;
    case SDL_SCANCODE_WEBOS_CH_UP:
      return kSbKeyChannelUp;
    case SDL_SCANCODE_WEBOS_CH_DOWN:
      return kSbKeyChannelDown;
    default:
      break;
  }
  if (scancode == SDL_WEBOS_SCANCODE_BACK ||
      scancode == SDL_WEBOS_SCANCODE_EXIT) {
    return kSbKeyEscape;
  }
  // These are the key symbols observed on LG webOS TV hardware by the
  // ScummVM port.  Keep them as a fallback because older SDL webOS builds do
  // not always populate the newer SDL_SCANCODE_WEBOS_* values above.
  switch (static_cast<int>(keysym.sym)) {
    case SDLK_PAUSE:
      return kSbKeyPause;
    case 0x200011:
      return kSbKeyRed;
    case 0x200012:
      return kSbKeyGreen;
    case 0x200013:
      return kSbKeyYellow;
    case 0x200014:
      return kSbKeyBlue;
    case 0x200021:
      return kSbKeyChannelUp;
    case 0x200022:
      return kSbKeyChannelDown;
    default:
      break;
  }
  if (keysym.sym >= SDLK_0 && keysym.sym <= SDLK_9) {
    return static_cast<SbKey>(kSbKey0 + keysym.sym - SDLK_0);
  }
  if (keysym.sym >= SDLK_a && keysym.sym <= SDLK_z) {
    return static_cast<SbKey>(kSbKeyA + keysym.sym - SDLK_a);
  }
  return kSbKeyUnknown;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_WEBOS_ARM_SDL_KEY_INPUT_H_
