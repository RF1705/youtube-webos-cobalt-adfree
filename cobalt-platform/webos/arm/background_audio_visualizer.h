#ifndef STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_VISUALIZER_H_
#define STARBOARD_WEBOS_ARM_BACKGROUND_AUDIO_VISUALIZER_H_

#include <cstddef>
#include <cstdint>

namespace starboard {
namespace shared {
namespace webos {

// Single shared Starfish session owns the analysis source. No playback data
// is modified and no decoded PCM leaves this process.
void BackgroundAudioSource(bool available);
void BackgroundAudioReset();
void BackgroundAudioClock(int64_t pts_us, bool playing);
void BackgroundAudioPacket(bool opus, unsigned channels,
                           const uint8_t* config, size_t config_size,
                           const uint8_t* data, size_t size, int64_t pts_us);
bool BackgroundAudioSourceAvailable();
bool BackgroundAudioActive();
bool BackgroundAudioBlackScreenActive();
bool BackgroundAudioOverlayActive();
void CycleBackgroundAudioVisualizer(int direction);
uint32_t BackgroundAudioRevision();
bool StartBackgroundAudioVisualizer();
bool ToggleBackgroundAudioVisualizer();
void StopBackgroundAudioVisualizer();
void StartBackgroundAudioBlackScreen();
void StopBackgroundAudioBlackScreen();
bool RequestYtafStartVisualizer(int action);
bool QueryYtafBackgroundOverlayActive(int query);

}  // namespace webos
}  // namespace shared
}  // namespace starboard

// Called only by the Cobalt rasterizer thread with its display context current.
extern "C" bool SbWebOSBackgroundAudioNeedsFrame();
extern "C" bool SbWebOSDrawBackgroundAudio(int width, int height);

#endif
