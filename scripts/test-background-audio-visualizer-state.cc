#include "background_audio_visualizer_state.h"

#include <sys/stat.h>
#include <unistd.h>

#include <cassert>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <limits>
#include <string>

using starboard::shared::webos::BackgroundAudioLevelSmoother;
using starboard::shared::webos::BackgroundAudioVisualizerPrefs;
using Levels = BackgroundAudioLevelSmoother::Levels;
using Mesh = BackgroundAudioLevelSmoother::Mesh;

namespace {

void WriteRaw(const std::string& path, const std::string& content) {
  FILE* file = std::fopen(path.c_str(), "wb");
  assert(file != nullptr);
  assert(std::fwrite(content.data(), 1, content.size(), file) == content.size());
  assert(std::fclose(file) == 0);
}

void TestSmoother() {
  BackgroundAudioLevelSmoother smoother;
  Levels loud{};
  loud.fill(0.9f);
  Levels silence{};
  Levels invalid{};
  invalid.fill(std::numeric_limits<float>::quiet_NaN());

  // Initial silent frame stays pure zero.
  assert(Mesh::Silent(smoother.Step(100, 1, true, silence)));

  // Active audio rises promptly.
  uint32_t t = 133;
  auto level = smoother.Step(t, 1, true, loud);
  assert(level[0] > 0.5f);
  for (int i = 0; i < 10; ++i) {
    t += 33;
    level = smoother.Step(t, 1, true, loud);
  }
  assert(level[0] > 0.85f);

  // Brief speech pause (250 ms) during playback stays clearly visible.
  const uint32_t pause_start = t + 33;
  level = smoother.Step(pause_start, 1, true, silence);
  const float at_pause_start = level[0];
  assert(at_pause_start > 0.8f);
  level = smoother.Step(pause_start + 250, 1, true, silence);
  assert(level[0] > at_pause_start * 0.8f);

  // Snappy recovery when audio resumes mid-hold.
  level = smoother.Step(pause_start + 283, 1, true, loud);
  assert(level[0] > 0.84f);

  // Sustained silence fades smoothly and clears to exact 0.0f at ~2000 ms.
  const uint32_t sil0 = 2000;
  float prev = smoother.Step(sil0, 1, true, silence)[0];
  assert(prev > 0.7f);
  level = smoother.Step(sil0 + 299, 1, true, silence);
  assert(level[0] > 0.5f && level[0] <= prev);
  prev = level[0];
  for (uint32_t dt = 400; dt < 2000; dt += 100) {
    level = smoother.Step(sil0 + dt, 1, true, silence);
    assert(level[0] >= 0.0f && level[0] <= prev);
    prev = level[0];
  }
  assert(level[0] < 0.1f);
  // Mid-fade recovery is snappy.
  level = smoother.Step(sil0 + 1100, 1, true, loud);
  assert(level[0] > 0.5f);

  // Run full fade-out to exact zero.
  const uint32_t sil1 = 5000;
  for (uint32_t dt = 0; dt <= 1500; dt += 100) {
    level = smoother.Step(sil1 + dt, 1, true, silence);
  }
  assert(!Mesh::Silent(level));
  for (uint32_t dt = 1600; dt <= 1900; dt += 100) {
    level = smoother.Step(sil1 + dt, 1, true, silence);
  }
  level = smoother.Step(sil1 + 2000, 1, true, silence);
  for (float v : level) assert(v == 0.0f);

  // Pause clears promptly (<= 180 ms) to exact zero.
  for (int i = 0; i < 6; ++i) {
    level = smoother.Step(8000 + i * 33, 1, true, loud);
  }
  assert(level[0] > 0.7f);
  level = smoother.Step(8300, 1, false, loud);
  assert(level[0] > 0.6f);
  level = smoother.Step(8390, 1, false, loud);
  assert(level[0] > 0.0f && level[0] < 0.5f);
  level = smoother.Step(8480, 1, false, loud);
  for (float v : level) assert(v == 0.0f);

  // Revision change clears immediately even if input is silent or noisy later.
  for (int i = 0; i < 6; ++i) {
    level = smoother.Step(9000 + i * 33, 1, true, loud);
  }
  assert(level[0] > 0.7f);
  level = smoother.Step(9250, 2, true, silence);
  for (float v : level) assert(v == 0.0f);

  // NaN/Inf sanitization never leaks invalid values.
  level = smoother.Step(9300, 2, true, invalid);
  for (float v : level) assert(v == 0.0f);

  // Wrap-around across UINT32_MAX behaves identically.
  const uint32_t base = std::numeric_limits<uint32_t>::max() - 100;
  level = smoother.Step(base, 3, true, loud);
  assert(level[0] > 0.5f);
  level = smoother.Step(base + 33, 3, true, silence);
  assert(level[0] > 0.3f);
  level = smoother.Step(base + 2033, 3, true, silence);
  for (float v : level) assert(v == 0.0f);
}

void TestPrefs() {
  char tmpl[] = "/tmp/ytaf-vis-prefs-XXXXXX";
  char* root_c = mkdtemp(tmpl);
  assert(root_c != nullptr);
  const std::string root(root_c);

  const std::string home_rw = root + "/home-rw";
  const std::string home_ro = root + "/home-ro";
  const std::string app_dir = root + "/app";
  const std::string app_storage = app_dir + "/storage";
  const std::string exe = app_dir + "/cobalt";

  assert(mkdir(home_rw.c_str(), 0755) == 0);
  assert(mkdir(home_ro.c_str(), 0555) == 0);
  assert(mkdir(app_dir.c_str(), 0755) == 0);
  assert(mkdir(app_storage.c_str(), 0755) == 0);

  using namespace starboard::shared::webos;
  bool fell_back = false;
  std::string candidate;
  WebosStorageReason reason;
  auto selected = [&](const std::string& home) {
    const auto path = SelectWebosStorageDirectory(home, exe, &fell_back,
                                                 &candidate, &reason);
    assert(candidate == app_storage);
    return path;
  };
  auto exists = [](const std::string& path) {
    return access(path.c_str(), F_OK) == 0;
  };
  auto read = [](const std::string& path) {
    FILE* file = std::fopen(path.c_str(), "rb");
    assert(file != nullptr);
    char data[256];
    const size_t size = std::fread(data, 1, sizeof(data), file);
    assert(std::fclose(file) == 0);
    return std::string(data, size);
  };
  const std::string home_save = app_dir + "/.starboard.123.storage";
  const std::string storage_save = app_storage + "/.starboard.123.storage";
  const std::string other_home_save = app_dir + "/.starboard.storage";
  const std::string other_storage_save = app_storage + "/.starboard.storage";
  const std::string home_prefs = app_dir + "/.ytaf-visualizer-mode";
  const std::string storage_prefs = app_storage + "/.ytaf-visualizer-mode";

  // Existing app-root profile wins once even if storage/ already has a profile.
  WriteRaw(home_save, "rooted profile");
  WriteRaw(storage_save, "old packaged profile");
  WriteRaw(other_home_save, "other rooted profile");
  WriteRaw(other_storage_save, "");
  WriteRaw(home_prefs, "3");
  WriteRaw(storage_prefs, "1");
  const std::string temporary = app_dir + "/.starboard.999.storage.tmp";
  const std::string empty_save = app_dir + "/.starboard.777.storage";
  WriteRaw(temporary, "unfinished");
  WriteRaw(empty_save, "");

  // A conflicting directory is not a savegame. Reject before moving anything.
  assert(unlink(other_storage_save.c_str()) == 0);
  assert(mkdir(other_storage_save.c_str(), 0755) == 0);
  assert(selected(app_dir).empty());
  assert(reason == WebosStorageReason::kMigrationFailed);
  assert(read(home_save) == "rooted profile");
  assert(read(storage_save) == "old packaged profile");
  assert(rmdir(other_storage_save.c_str()) == 0);
  WriteRaw(other_storage_save, "");

  assert(selected(app_dir) == app_storage && fell_back);
  assert(reason == WebosStorageReason::kMigrated);
  assert(!exists(home_save) && !exists(other_home_save) && !exists(home_prefs));
  assert(read(storage_save) == "rooted profile");
  assert(read(other_storage_save) == "other rooted profile");
  assert(read(storage_prefs) == "3");
  assert(exists(temporary) && exists(empty_save));

  // Subsequent launches always select storage/ regardless of HOME. With no
  // legacy savegame, the updated packaged profile is left untouched.
  WriteRaw(storage_save, "updated packaged profile");
  assert(selected(app_dir) == app_storage && fell_back);
  assert(reason == WebosStorageReason::kPackagedState);
  assert(selected(home_rw) == app_storage && fell_back);
  assert(selected(home_ro) == app_storage && fell_back);
  assert(selected(app_storage) == app_storage && !fell_back);
  assert(BackgroundAudioVisualizerPrefs::SelectStorageDirectory(app_dir, exe) ==
         app_storage);
  assert(read(storage_save) == "updated packaged profile");
  assert(!exists(home_save));

  // A downgrade may recreate an APPDIR profile. On re-upgrade that profile
  // deliberately replaces the packaged profile again, with no marker needed.
  WriteRaw(home_save, "profile after downgrade");
  assert(selected(app_dir) == app_storage && fell_back);
  assert(reason == WebosStorageReason::kMigrated);
  assert(read(storage_save) == "profile after downgrade");
  assert(!exists(home_save));
  assert(selected(app_dir) == app_storage);
  assert(reason == WebosStorageReason::kPackagedState);
  assert(read(storage_save) == "profile after downgrade");
  assert(unlink(storage_save.c_str()) == 0);
  assert(unlink(other_storage_save.c_str()) == 0);
  assert(unlink(storage_prefs.c_str()) == 0);
  assert(unlink(temporary.c_str()) == 0);
  assert(unlink(empty_save.c_str()) == 0);

  // A normal Developer Mode installation with only a packaged profile keeps
  // that profile and a fresh install also selects storage/ with no migration.
  WriteRaw(storage_save, "developer profile");
  assert(selected(home_ro) == app_storage);
  assert(read(storage_save) == "developer profile");
  assert(unlink(storage_save.c_str()) == 0);
  assert(selected(app_dir) == app_storage);
  assert(reason == WebosStorageReason::kPackagedState);

  // Unavailable storage never silently reverts to a different HOME.
  assert(rmdir(app_storage.c_str()) == 0);
  assert(selected(app_dir).empty() && !fell_back);
  assert(reason == WebosStorageReason::kStorageUnavailable);
  WriteRaw(app_storage, "not a directory");
  assert(chmod(app_storage.c_str(), 0755) == 0);
  assert(selected(app_dir).empty() && !fell_back);
  assert(reason == WebosStorageReason::kStorageUnavailable);
  assert(unlink(app_storage.c_str()) == 0);
  assert(mkdir(app_storage.c_str(), 0755) == 0);
  if (geteuid() != 0) {
    assert(chmod(app_storage.c_str(), 0555) == 0);
    assert(selected(app_dir).empty() && !fell_back);
    assert(reason == WebosStorageReason::kStorageUnavailable);
    assert(chmod(app_storage.c_str(), 0755) == 0);
  }

  const std::string path = home_rw + "/.ytaf-visualizer-mode";
  assert(BackgroundAudioVisualizerPrefs::LoadMode(path, 5) == 0);
  for (unsigned mode = 0; mode < 5; ++mode) {
    assert(BackgroundAudioVisualizerPrefs::SaveMode(path, mode, 5));
    assert(BackgroundAudioVisualizerPrefs::LoadMode(path, 5) == mode);
    assert(access((path + ".tmp").c_str(), F_OK) != 0);
  }
  assert(!BackgroundAudioVisualizerPrefs::SaveMode(path, 5, 5));
  assert(!BackgroundAudioVisualizerPrefs::SaveMode("", 2, 5));

  // Corrupt / empty / out-of-range files fall back gracefully to 0.
  for (const char* bad : {"", "   \n", "-1\n", "5\n", "99\n", "abc\n", "2x\n",
                          "99999999999999999999\n"}) {
    WriteRaw(path, bad);
    assert(BackgroundAudioVisualizerPrefs::LoadMode(path, 5) == 0);
  }
  WriteRaw(path, "  3\r\n");
  assert(BackgroundAudioVisualizerPrefs::LoadMode(path, 5) == 3);

  if (geteuid() != 0) {
    assert(!BackgroundAudioVisualizerPrefs::SaveMode(
        home_ro + "/.ytaf-visualizer-mode", 1, 5));
  }

  unlink(path.c_str());
  unlink((path + ".tmp").c_str());
  assert(chmod(home_ro.c_str(), 0755) == 0);
  assert(rmdir(app_storage.c_str()) == 0);
  assert(rmdir(app_dir.c_str()) == 0);
  assert(rmdir(home_ro.c_str()) == 0);
  assert(rmdir(home_rw.c_str()) == 0);
  assert(rmdir(root.c_str()) == 0);
}

}  // namespace

int main() {
  TestSmoother();
  TestPrefs();
  return 0;
}
