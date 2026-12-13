#!/usr/bin/env python3
"""Regression test for starterless-cobalt/appinfo.json (no network needed)."""
import json
from pathlib import Path
import unittest

APPINFO = Path(__file__).resolve().parents[1] / "starterless-cobalt" / "appinfo.json"


class AppInfoTest(unittest.TestCase):
    def setUp(self):
        self.appinfo = json.loads(APPINFO.read_text(encoding="utf-8"))

    def test_launcher_icon_assets(self):
        self.assertEqual(self.appinfo["iconColor"], "#ff0000")
        for key in ("icon", "mediumLargeIcon", "largeIcon", "extraLargeIcon"):
            with self.subTest(key=key):
                self.assertEqual(self.appinfo[key], key + ".png")
                self.assertTrue((APPINFO.parents[1] / "assets" / self.appinfo[key]).is_file())

    def test_supports_gip_for_eim_autostart(self):
        # com.webos.service.eim/addDevice silently ignores apps without this key.
        self.assertIs(self.appinfo.get("supportGIP"), True)

    def test_keeps_original_application_id(self):
        self.assertEqual(self.appinfo["id"], "youtube.leanback.v4")

    def test_disables_check_update_on_launch(self):
        # webOS 4 defaults omitted checkUpdateOnLaunch to true and prompts to
        # overwrite the modded app with the LG Store version on launch.
        self.assertIs(self.appinfo.get("checkUpdateOnLaunch"), False)


if __name__ == "__main__":
    unittest.main()
