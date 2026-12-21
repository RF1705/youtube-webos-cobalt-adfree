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
    assert(path == BackgroundAudioVisualizerPrefs::SelectStorageDirectory(home, exe));
    assert(candidate == app_storage);
    return path;
  };
  const std::string home_save = app_dir + "/.starboard.123.storage";
  const std::string storage_save = app_storage + "/.starboard.storage";
  const std::string marker = PackagedStorageMarker(app_storage);
  assert(selected(home_rw) == home_rw && !fell_back);
  // Fresh install uses packaged storage, including aliases of the app dir.
  assert(selected(app_dir) == app_storage && fell_back);
  assert(reason == WebosStorageReason::kFreshInstall);
  const std::string alias = root + "/alias";
  assert(symlink(app_dir.c_str(), alias.c_str()) == 0);
  assert(selected(alias) == app_storage && fell_back);
  assert(unlink(alias.c_str()) == 0);

  // Existing rooted savegame takes precedence over empty cache, zero-length
  // savegame, and incomplete temporary writes in packaged storage.
  WriteRaw(home_save, "rooted profile");
  assert(mkdir((app_storage + "/.cache").c_str(), 0755) == 0);
  assert(mkdir((app_storage + "/.cache/cobalt").c_str(), 0755) == 0);
  WriteRaw(storage_save, "");
  WriteRaw(storage_save + ".tmp", "partial write");
  assert(selected(app_dir) == app_dir && !fell_back);
  assert(reason == WebosStorageReason::kHome);
  assert(selected(home_rw) == home_rw && !fell_back);

  // An early Developer Mode launch must prefer the established packaged state.
  assert(unlink(home_save.c_str()) == 0);
  WriteRaw(storage_save, "developer profile");
  assert(selected(app_dir) == app_storage && fell_back);
  assert(reason == WebosStorageReason::kPackagedState);

  // Two nonempty savegames cannot be classified by size/date. Keep the prior
  // HOME precedence until the normal storage path is established.
  WriteRaw(home_save, "stale or rooted profile");
  assert(selected(app_dir) == app_dir && !fell_back);
  assert(reason == WebosStorageReason::kAmbiguousHome);
  if (geteuid() != 0) {
    assert(selected(home_ro) == app_storage && fell_back);
    assert(reason == WebosStorageReason::kHomeNotWritable);
  }
  RememberPackagedStorage(app_storage);
  RememberPackagedStorage(app_storage);  // idempotent
  assert(HasPackagedStorageMarker(app_storage));
  assert(selected(app_dir) == app_storage && fell_back);
  assert(reason == WebosStorageReason::kRememberedStorage);
  assert(selected(home_rw) == home_rw && !fell_back);
  // A marker alone cannot redirect a populated HOME into empty storage.
  assert(unlink(storage_save.c_str()) == 0);
  assert(selected(app_dir) == app_dir && !fell_back);
  assert(unlink(marker.c_str()) == 0);
  assert(unlink(home_save.c_str()) == 0);
  assert(unlink((storage_save + ".tmp").c_str()) == 0);
  assert(rmdir((app_storage + "/.cache/cobalt").c_str()) == 0);
  assert(rmdir((app_storage + "/.cache").c_str()) == 0);

  // Unavailable storage (even an executable/writable regular file) doesn't
  // prevent using a writable HOME.
  assert(rmdir(app_storage.c_str()) == 0);
  assert(selected(app_dir) == app_dir && !fell_back);
  assert(reason == WebosStorageReason::kStorageUnavailable);
  WriteRaw(app_storage, "not a directory");
  assert(chmod(app_storage.c_str(), 0755) == 0);
  assert(selected(app_dir) == app_dir && !fell_back);
  assert(reason == WebosStorageReason::kStorageUnavailable);
  assert(unlink(app_storage.c_str()) == 0);
  assert(mkdir(app_storage.c_str(), 0755) == 0);
  if (geteuid() != 0) {
    assert(chmod(app_storage.c_str(), 0555) == 0);
    assert(selected(app_dir) == app_dir && !fell_back);
    assert(reason == WebosStorageReason::kStorageUnavailable);
    assert(chmod(app_storage.c_str(), 0755) == 0);
  }
  if (geteuid() != 0) {
    fell_back = false;
    assert(starboard::shared::webos::SelectWebosStorageDirectory(
               home_ro, exe, &fell_back, &candidate) == app_storage);
    assert(fell_back && candidate == app_storage);
    assert(BackgroundAudioVisualizerPrefs::SelectStorageDirectory(home_ro, exe) ==
           app_storage);
    const std::string no_storage_exe = home_ro + "/cobalt";
    fell_back = true;
    assert(starboard::shared::webos::SelectWebosStorageDirectory(
               home_ro, no_storage_exe, &fell_back, &candidate)
               .empty());
    assert(!fell_back && candidate == home_ro + "/storage");
    assert(BackgroundAudioVisualizerPrefs::SelectStorageDirectory(
               home_ro, no_storage_exe)
               .empty());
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
