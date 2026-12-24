#pragma once
#include "starboard/shared/starboard/drm/drm_system_internal.h"
#include "widevine_cdm/svp_video.h"

namespace ytaf {
namespace svp {
// Renderer-only path. Keep protected CDM packets out of the generic decoder.
// Call synchronously from the player thread, with a fresh SVP output block.
// Stop the player before destroying this session.
struct SecureSession : SbDrmSystemPrivate {
  virtual DecryptStatus SubmitProtectedVideo(const cdm::InputBuffer_2& sample,
                                              cdm::DecryptedBlock& output) = 0;
};

SecureSession* CreateWidevineSession(void* context,
    SbDrmSessionUpdateRequestFunc request, SbDrmSessionUpdatedFunc updated,
    SbDrmSessionKeyStatusesChangedFunc keys, SbDrmServerCertificateUpdatedFunc cert,
    SbDrmSessionClosedFunc closed);
}  // namespace svp
}  // namespace ytaf
