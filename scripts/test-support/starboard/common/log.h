#ifndef TEST_SUPPORT_STARBOARD_COMMON_LOG_H_
#define TEST_SUPPORT_STARBOARD_COMMON_LOG_H_

#include <sstream>

// Minimal host test stub matching Starboard SB_LOG() stream syntax.
#define SB_LOG(severity) ::std::ostringstream()

#endif  // TEST_SUPPORT_STARBOARD_COMMON_LOG_H_
