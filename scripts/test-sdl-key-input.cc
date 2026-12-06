#include <cassert>
#include <iostream>

#include "sdl_key_input.h"

using starboard::shared::webos::SdlKeyToSbKey;

namespace {

SDL_Keysym Keysym(int scancode, SDL_Keycode sym) {
  SDL_Keysym keysym = {};
  keysym.scancode = static_cast<SDL_Scancode>(scancode);
  keysym.sym = sym;
  return keysym;
}

void ExpectKey(int scancode, SDL_Keycode sym, SbKey expected) {
  assert(SdlKeyToSbKey(Keysym(scancode, sym)) == expected);
}

}  // namespace

int main() {
  // Dedicated Pause button (Linux KEY_PAUSE -> SDL_SCANCODE_PAUSE / SDLK_PAUSE).
  ExpectKey(SDL_SCANCODE_PAUSE, SDLK_PAUSE, kSbKeyPause);
  ExpectKey(SDL_SCANCODE_PAUSE, SDLK_UNKNOWN, kSbKeyPause);
  ExpectKey(SDL_SCANCODE_UNKNOWN, SDLK_PAUSE, kSbKeyPause);

  // Regression guard: Play / PlayPause must remain mapped to kSbKeyMediaPlayPause.
  ExpectKey(SDL_SCANCODE_AUDIOPLAY, SDLK_AUDIOPLAY, kSbKeyMediaPlayPause);
  ExpectKey(SDL_SCANCODE_AUDIOPLAY, SDLK_UNKNOWN, kSbKeyMediaPlayPause);

  // Other media transport and navigation keys remain unchanged.
  ExpectKey(SDL_SCANCODE_AUDIOREWIND, SDLK_AUDIOREWIND, kSbKeyMediaRewind);
  ExpectKey(SDL_SCANCODE_AUDIOFASTFORWARD, SDLK_AUDIOFASTFORWARD,
            kSbKeyMediaFastForward);
  ExpectKey(SDL_SCANCODE_RETURN, SDLK_RETURN, kSbKeyReturn);
  ExpectKey(SDL_SCANCODE_KP_ENTER, SDLK_KP_ENTER, kSbKeyReturn);
  ExpectKey(SDL_SCANCODE_ESCAPE, SDLK_ESCAPE, kSbKeyEscape);
  ExpectKey(SDL_SCANCODE_AC_BACK, SDLK_AC_BACK, kSbKeyEscape);
  ExpectKey(SDL_SCANCODE_LEFT, SDLK_LEFT, kSbKeyLeft);
  ExpectKey(SDL_SCANCODE_RIGHT, SDLK_RIGHT, kSbKeyRight);
  ExpectKey(SDL_SCANCODE_UP, SDLK_UP, kSbKeyUp);
  ExpectKey(SDL_SCANCODE_DOWN, SDLK_DOWN, kSbKeyDown);
  ExpectKey(SDL_SCANCODE_SPACE, SDLK_SPACE, kSbKeySpace);
  ExpectKey(SDL_SCANCODE_HOME, SDLK_HOME, kSbKeyHome);

  // webOS remote scancodes and legacy keysym fallbacks.
  ExpectKey(SDL_SCANCODE_WEBOS_RED, SDLK_UNKNOWN, kSbKeyRed);
  ExpectKey(SDL_SCANCODE_WEBOS_GREEN, SDLK_UNKNOWN, kSbKeyGreen);
  ExpectKey(SDL_SCANCODE_WEBOS_YELLOW, SDLK_UNKNOWN, kSbKeyYellow);
  ExpectKey(SDL_SCANCODE_WEBOS_BLUE, SDLK_UNKNOWN, kSbKeyBlue);
  ExpectKey(SDL_SCANCODE_WEBOS_CH_UP, SDLK_UNKNOWN, kSbKeyChannelUp);
  ExpectKey(SDL_SCANCODE_WEBOS_CH_DOWN, SDLK_UNKNOWN, kSbKeyChannelDown);
  ExpectKey(SDL_WEBOS_SCANCODE_BACK, SDLK_UNKNOWN, kSbKeyEscape);
  ExpectKey(SDL_WEBOS_SCANCODE_EXIT, SDLK_UNKNOWN, kSbKeyEscape);
  ExpectKey(SDL_SCANCODE_UNKNOWN, 0x200011, kSbKeyRed);
  ExpectKey(SDL_SCANCODE_UNKNOWN, 0x200012, kSbKeyGreen);
  ExpectKey(SDL_SCANCODE_UNKNOWN, 0x200013, kSbKeyYellow);
  ExpectKey(SDL_SCANCODE_UNKNOWN, 0x200014, kSbKeyBlue);
  ExpectKey(SDL_SCANCODE_UNKNOWN, 0x200021, kSbKeyChannelUp);
  ExpectKey(SDL_SCANCODE_UNKNOWN, 0x200022, kSbKeyChannelDown);

  // Digits, letters, and unknown keys.
  ExpectKey(SDL_SCANCODE_0, SDLK_0, kSbKey0);
  ExpectKey(SDL_SCANCODE_9, SDLK_9, static_cast<SbKey>(kSbKey0 + 9));
  ExpectKey(SDL_SCANCODE_A, SDLK_a, kSbKeyA);
  ExpectKey(SDL_SCANCODE_Z, SDLK_z, static_cast<SbKey>(kSbKeyA + 25));
  ExpectKey(SDL_SCANCODE_UNKNOWN, SDLK_UNKNOWN, kSbKeyUnknown);

  std::cout << "SDL key input translation tests passed\n";
  return 0;
}
