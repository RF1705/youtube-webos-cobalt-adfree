#pragma once
#include <cstddef>
#include <cstdint>

namespace ytaf {
// Non-owning view. The input buffer stays in the queue until Feed accepts it.
struct StarfishPacket {
  const uint8_t* data;
  size_t size;
};

template <typename Input>
StarfishPacket SelectPacket(const Input& input, bool svp_session) {
#ifdef YTAF_WEBOS_SVP_INPUT
  const auto& packet = input.webos_svp();
  if (!packet.empty() || input.drm_info()) {
    if (!svp_session || packet.empty() || !input.drm_info()) return {nullptr, 0};
    return {packet.data(), packet.size()};
  }
#else
  if (svp_session || input.drm_info()) return {nullptr, 0};
#endif
  if (input.size() <= 0 || !input.data()) return {nullptr, 0};
  return {input.data(), static_cast<size_t>(input.size())};
}
}  // namespace ytaf
