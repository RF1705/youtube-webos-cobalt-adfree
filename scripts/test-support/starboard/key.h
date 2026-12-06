#ifndef TEST_SUPPORT_STARBOARD_KEY_H_
#define TEST_SUPPORT_STARBOARD_KEY_H_

// Minimal host test stub matching Cobalt 23.lts.6 starboard/key.h values.
typedef enum SbKey {
  kSbKeyUnknown = 0,
  kSbKeyReturn = 0x0D,
  kSbKeyPause = 0x13,
  kSbKeyEscape = 0x1B,
  kSbKeySpace = 0x20,
  kSbKeyHome = 0x24,
  kSbKeyLeft = 0x25,
  kSbKeyUp = 0x26,
  kSbKeyRight = 0x27,
  kSbKeyDown = 0x28,
  kSbKey0 = 0x30,
  kSbKeyA = 0x41,
  kSbKeyMediaPlayPause = 0xB3,
  kSbKeyMediaRewind = 0xE3,
  kSbKeyMediaFastForward = 0xE4,
  kSbKeyRed = 0x193,
  kSbKeyGreen = 0x194,
  kSbKeyYellow = 0x195,
  kSbKeyBlue = 0x196,
  kSbKeyChannelUp = 0x1AB,
  kSbKeyChannelDown = 0x1AC,
} SbKey;

#endif  // TEST_SUPPORT_STARBOARD_KEY_H_
