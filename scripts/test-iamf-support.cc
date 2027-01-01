#undef NDEBUG
#include <cassert>
#include <cstdio>
#include <string>

#include "iamf_support.h"

using namespace starboard::shared::webos;

int main(int argc, char** argv) {
  assert(argc == 2);
  // Same spelling and trailing comma as on a webOS 11.2 G5.
  const std::string supported =
      "{\n  {\n      \"name\" : \"EAC3\",\n  },\n  {\n"
      "      \"name\" : \"IAMF\",\n      \"channels\" : 8,\n  },\n}\n";
  assert(CodecCapabilityListed(supported, "IAMF"));
  assert(CodecCapabilityListed("{\"name\":\"IAMF\"}", "IAMF"));
  assert(CodecCapabilityListed("\"name\"\t:\n\"IAMF\"", "IAMF"));
  // Older TVs, near matches and truncated files must not enable the codec.
  assert(!CodecCapabilityListed("", "IAMF"));
  assert(!CodecCapabilityListed("{ \"name\" : \"EAC3\", }", "IAMF"));
  assert(!CodecCapabilityListed("{ \"name\" : \"IAMF2\", }", "IAMF"));
  assert(!CodecCapabilityListed("{ \"mime\" : \"IAMF\", }", "IAMF"));
  assert(!CodecCapabilityListed("{ \"name\", \"IAMF\" }", "IAMF"));
  assert(!CodecCapabilityListed("\"name\"", "IAMF"));
  assert(!CodecCapabilityListed("\"name\" : ", "IAMF"));
  assert(!CodecCapabilityListed("\"name\" : \"IAM", "IAMF"));

  assert(!ReadCodecCapability("/nonexistent/codecs.json", "IAMF"));
  // The match may cross a read boundary.
  FILE* file = std::fopen(argv[1], "w");
  assert(file);
  std::fputs((std::string(4090, ' ') + supported).c_str(), file);
  std::fclose(file);
  assert(ReadCodecCapability(argv[1], "IAMF"));
  assert(!ReadCodecCapability(argv[1], "AC4"));

  const uint8_t sample[] = {0xf8, 6, 'i', 'a', 'm', 'f', 0, 0, 0};
  assert(IsIamfSampleWithDescriptors(sample, sizeof(sample)));
  assert(!IsIamfSampleWithDescriptors(sample, 8));
  assert(!IsIamfSampleWithDescriptors(nullptr, 9));
  const uint8_t other[] = {0x0b, 0x77, 'i', 'a', 'm', 'f', 0, 0, 0};
  assert(!IsIamfSampleWithDescriptors(other, sizeof(other)));

  // This host has no LG capability file, like an unsupported TV.
  assert(!IamfPlaybackAvailable());
  std::puts("IAMF capability gate and sample checks passed");
}
