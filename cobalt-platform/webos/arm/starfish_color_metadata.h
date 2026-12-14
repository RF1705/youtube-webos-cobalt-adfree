#ifndef STARBOARD_WEBOS_ARM_STARFISH_COLOR_METADATA_H_
#define STARBOARD_WEBOS_ARM_STARFISH_COLOR_METADATA_H_

#include <cmath>

namespace starboard {
namespace shared {
namespace webos {

namespace color_metadata_detail {

// ITU-T H.273 / Starboard media.h enum numeric values (identical in SB 13/14).
// Zero-initialized SbMediaColorMetadata{} produces 0 for primaries (Reserved0),
// transfer (Reserved0), matrix (Rgb), range (Unspecified), and bits_per_channel.
constexpr int kPrimaryReserved0 = 0;
constexpr int kPrimaryUnspecified = 2;
constexpr int kPrimaryReserved = 3;
constexpr int kPrimaryUnknown = 1000;

constexpr int kTransferReserved0 = 0;
constexpr int kTransferUnspecified = 2;
constexpr int kTransferReserved = 3;
constexpr int kTransferSmpteSt2084 = 16;
constexpr int kTransferAribStdB67 = 18;
constexpr int kTransferUnknown = 1000;

constexpr int kMatrixRgb = 0;
constexpr int kMatrixUnspecified = 2;
constexpr int kMatrixReserved = 3;
constexpr int kMatrixInvalid = 255;
constexpr int kMatrixUnknown = 1000;

constexpr int kRangeUnspecified = 0;

inline bool IsPositiveFinite(float value) {
  return std::isfinite(value) && value > 0.0f;
}

template <typename Mastering>
bool HasMasteringPrimaries(const Mastering& mastering) {
  return IsPositiveFinite(mastering.primary_r_chromaticity_x) &&
         IsPositiveFinite(mastering.primary_r_chromaticity_y) &&
         IsPositiveFinite(mastering.primary_g_chromaticity_x) &&
         IsPositiveFinite(mastering.primary_g_chromaticity_y) &&
         IsPositiveFinite(mastering.primary_b_chromaticity_x) &&
         IsPositiveFinite(mastering.primary_b_chromaticity_y) &&
         IsPositiveFinite(mastering.white_point_chromaticity_x) &&
         IsPositiveFinite(mastering.white_point_chromaticity_y);
}

template <typename Mastering>
bool HasMasteringLuminance(const Mastering& mastering) {
  return std::isfinite(mastering.luminance_min) &&
         mastering.luminance_min >= 0.0f &&
         IsPositiveFinite(mastering.luminance_max);
}

template <typename Primary>
bool HasSpecifiedPrimary(Primary primaries) {
  const int value = static_cast<int>(primaries);
  return value != kPrimaryReserved0 && value != kPrimaryUnspecified &&
         value != kPrimaryReserved && value != kPrimaryUnknown;
}

template <typename Transfer>
bool HasSpecifiedTransfer(Transfer transfer) {
  const int value = static_cast<int>(transfer);
  return value != kTransferReserved0 && value != kTransferUnspecified &&
         value != kTransferReserved && value != kTransferUnknown;
}

template <typename Matrix>
bool HasSpecifiedMatrix(Matrix matrix) {
  const int value = static_cast<int>(matrix);
  return value != kMatrixRgb && value != kMatrixUnspecified &&
         value != kMatrixReserved && value != kMatrixInvalid &&
         value != kMatrixUnknown;
}

template <typename Transfer>
bool IsHdrTransferValue(Transfer transfer) {
  const int value = static_cast<int>(transfer);
  return value == kTransferSmpteSt2084 || value == kTransferAribStdB67;
}

}  // namespace color_metadata_detail

// Returns true when |metadata| carries explicit bit depth or color-space IDs
// rather than zeroed/unspecified defaults (e.g. Cobalt 25 / Starboard 14
// InputBuffers whose enhanced-audio sample conversion leaves color_metadata
// zero-initialized).
template <typename ColorMetadata>
bool HasColorMetadata(const ColorMetadata& metadata) {
  return metadata.bits_per_channel > 0 ||
         color_metadata_detail::HasSpecifiedTransfer(metadata.transfer) ||
         color_metadata_detail::HasSpecifiedPrimary(metadata.primaries) ||
         color_metadata_detail::HasSpecifiedMatrix(metadata.matrix);
}

// Resolves per-sample color metadata against |fallback| (typically creation-
// time or last-known stream color metadata):
// - If |sample| has no color metadata, falls back to |fallback| when present.
// - If |sample| carries the same HDR transfer as |fallback| but omits bit
//   depth, color-space IDs, or static HDR mastering/MaxCLL/MaxFALL metadata
//   present in |fallback|, fills only those missing fields.
// - Genuine SDR <-> HDR or PQ <-> HLG transitions are returned untouched so
//   callers can detect and handle configuration changes.
template <typename ColorMetadata>
ColorMetadata ResolveColorMetadata(const ColorMetadata& sample,
                                   const ColorMetadata& fallback) {
  if (!HasColorMetadata(sample)) {
    return HasColorMetadata(fallback) ? fallback : sample;
  }
  ColorMetadata resolved = sample;
  if (color_metadata_detail::IsHdrTransferValue(sample.transfer) &&
      sample.transfer == fallback.transfer) {
    if (resolved.bits_per_channel == 0 && fallback.bits_per_channel > 0) {
      resolved.bits_per_channel = fallback.bits_per_channel;
    }
    if (!color_metadata_detail::HasSpecifiedPrimary(resolved.primaries) &&
        color_metadata_detail::HasSpecifiedPrimary(fallback.primaries)) {
      resolved.primaries = fallback.primaries;
    }
    if (!color_metadata_detail::HasSpecifiedMatrix(resolved.matrix) &&
        color_metadata_detail::HasSpecifiedMatrix(fallback.matrix)) {
      resolved.matrix = fallback.matrix;
    }
    if (static_cast<int>(resolved.range) ==
            color_metadata_detail::kRangeUnspecified &&
        static_cast<int>(fallback.range) !=
            color_metadata_detail::kRangeUnspecified) {
      resolved.range = fallback.range;
    }
    if (!color_metadata_detail::HasMasteringPrimaries(
            resolved.mastering_metadata) &&
        color_metadata_detail::HasMasteringPrimaries(
            fallback.mastering_metadata)) {
      resolved.mastering_metadata.primary_r_chromaticity_x =
          fallback.mastering_metadata.primary_r_chromaticity_x;
      resolved.mastering_metadata.primary_r_chromaticity_y =
          fallback.mastering_metadata.primary_r_chromaticity_y;
      resolved.mastering_metadata.primary_g_chromaticity_x =
          fallback.mastering_metadata.primary_g_chromaticity_x;
      resolved.mastering_metadata.primary_g_chromaticity_y =
          fallback.mastering_metadata.primary_g_chromaticity_y;
      resolved.mastering_metadata.primary_b_chromaticity_x =
          fallback.mastering_metadata.primary_b_chromaticity_x;
      resolved.mastering_metadata.primary_b_chromaticity_y =
          fallback.mastering_metadata.primary_b_chromaticity_y;
      resolved.mastering_metadata.white_point_chromaticity_x =
          fallback.mastering_metadata.white_point_chromaticity_x;
      resolved.mastering_metadata.white_point_chromaticity_y =
          fallback.mastering_metadata.white_point_chromaticity_y;
    }
    if (!color_metadata_detail::HasMasteringLuminance(
            resolved.mastering_metadata) &&
        color_metadata_detail::HasMasteringLuminance(
            fallback.mastering_metadata)) {
      resolved.mastering_metadata.luminance_min =
          fallback.mastering_metadata.luminance_min;
      resolved.mastering_metadata.luminance_max =
          fallback.mastering_metadata.luminance_max;
    }
    if (resolved.max_cll == 0 && fallback.max_cll > 0) {
      resolved.max_cll = fallback.max_cll;
    }
    if (resolved.max_fall == 0 && fallback.max_fall > 0) {
      resolved.max_fall = fallback.max_fall;
    }
  }
  return resolved;
}

}  // namespace webos
}  // namespace shared
}  // namespace starboard

#endif  // STARBOARD_WEBOS_ARM_STARFISH_COLOR_METADATA_H_
