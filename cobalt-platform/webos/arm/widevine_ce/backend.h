#pragma once
#include "starboard/drm.h"
#include "starboard/media.h"

namespace ytaf_ce {
bool Supports(SbMediaVideoCodec video, SbMediaAudioCodec audio, const char* key_system);
SbDrmSystem Create(const char* key_system, void* context,
    SbDrmSessionUpdateRequestFunc request, SbDrmSessionUpdatedFunc updated,
    SbDrmSessionKeyStatusesChangedFunc keys, SbDrmServerCertificateUpdatedFunc cert,
    SbDrmSessionClosedFunc closed);
}
