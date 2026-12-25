// LG CDM10 protected A/V boundary. Only use with a hardware-secure
// session and a Starfish SVP sink. The caller owns the output block and
// must discard it on any non-success status, including kNoKey.
#pragma once

#ifndef USE_NEVA_MEDIA
#define USE_NEVA_MEDIA
#define YTAF_UNDEF_NEVA_MEDIA
#endif
#include "media/cdm/neva/webos/content_decryption_module_webos.h"
#ifdef YTAF_UNDEF_NEVA_MEDIA
#undef USE_NEVA_MEDIA
#undef YTAF_UNDEF_NEVA_MEDIA
#endif

namespace ytaf {
namespace svp {

// The input must already have the decoder's framing and matching subsamples.
// Keep the original timestamps and treat the entire CDM result as opaque.
inline cdm::Status SubmitSample(cdm::ContentDecryptionModule_10& module,
                               const cdm::InputBuffer_2& sample,
                               cdm::DecryptedBlock& block, cdm::StreamType stream) {
  if (stream != cdm::kStreamTypeVideo && stream != cdm::kStreamTypeAudio)
    return cdm::kDecryptError;
  using Scheme = cdm::EncryptionScheme;
  if (!sample.data || !sample.data_size || !sample.key_id ||
      sample.key_id_size != 16 || !sample.iv ||
      (sample.iv_size != 8 && sample.iv_size != 16) ||
      sample.encryption_scheme != Scheme::kCenc ||
      sample.pattern.crypt_byte_block || sample.pattern.skip_byte_block ||
      (sample.num_subsamples && !sample.subsamples))
    return cdm::kDecryptError;

  uint64_t covered = 0;
  for (uint32_t i = 0; i < sample.num_subsamples; ++i) {
    const auto& part = sample.subsamples[i];
    covered += static_cast<uint64_t>(part.clear_bytes) + part.cipher_bytes;
    if (covered > sample.data_size) return cdm::kDecryptError;
  }
  if (sample.num_subsamples && covered != sample.data_size)
    return cdm::kDecryptError;

  auto* output = block.DecryptedBuffer();
  if (!output || output->Size() != 0 || !output->Capacity())
    return cdm::kDecryptError;
  const auto status = module.Decrypt(sample, &block, stream);
  if (status != cdm::kSuccess) return status;
  output = block.DecryptedBuffer();
  if (!output || !output->Size() || output->Size() > output->Capacity())
    return cdm::kDecryptError;
  return cdm::kSuccess;
}

}  // namespace svp
}  // namespace ytaf
