#!/usr/bin/env python3
"""Verify webOS-specific format, metadata, payload and both package variants."""
from __future__ import annotations

import io
import json
from pathlib import Path
import subprocess
import sys
import tarfile
import tempfile
import unittest

SCRIPTS = Path(__file__).resolve().parent
sys.path.insert(0, str(SCRIPTS))
import importlib
verifier = importlib.import_module("verify-ipk-container")
packager = importlib.import_module("create-ipk")
MTIME = 1797373502


class PackagerTest(unittest.TestCase):
    def stage(self, source, app_id):
        source.mkdir()
        (source / "appinfo.json").write_text(json.dumps({
            "id": app_id, "version": "3.0.0", "main": "cobalt", "type": "native"}))
        (source / "cobalt").write_bytes(b"fixture\0native")
        (source / "cobalt").chmod(0o755)
        (source / "storage").mkdir(mode=0o700)
        (source / "content").mkdir()
        (source / "content" / "payload").write_bytes(b"payload\0")
        (source / "link").symlink_to("content/payload")

    def test_variants(self):
        for app_id in ("youtube.leanback.v4", "youtube.leanback.v4-pjtr"):
            with self.subTest(app_id=app_id), tempfile.TemporaryDirectory() as tmp:
                root = Path(tmp)
                source = root / "app"
                self.stage(source, app_id)
                ipk = packager.create_ipk(source, root / "out", MTIME)
                self.assertEqual(ipk.name, f"{app_id}_3.0.0_arm.ipk")
                subprocess.run([sys.executable, str(SCRIPTS / "verify-ipk-container.py"),
                                str(ipk)], check=True)
                members = verifier.read_members(ipk)
                self.assertEqual({value[0] for value in members.values()}, {MTIME})
                with tarfile.open(fileobj=io.BytesIO(members["control.tar.gz"][1])) as control:
                    self.assertEqual(control.getnames(), ["control"])
                    fields = dict(line.split(": ", 1) for line in
                                  control.extractfile("control").read().decode().splitlines())
                    self.assertEqual(fields["Package"], app_id)
                    self.assertEqual(fields["Version"], "3.0.0")
                    self.assertEqual(fields["Architecture"], "arm")
                    self.assertEqual(fields["webOS-Package-Format-Version"], "2")
                with tarfile.open(fileobj=io.BytesIO(members["data.tar.gz"][1])) as data:
                    app = f"usr/palm/applications/{app_id}"
                    pkg = f"usr/palm/packages/{app_id}/packageinfo.json"
                    self.assertEqual(json.load(data.extractfile(pkg)),
                                     {"id": app_id, "version": "3.0.0", "app": app_id})
                    self.assertEqual(data.extractfile(app + "/appinfo.json").read(),
                                     (source / "appinfo.json").read_bytes())
                    self.assertEqual(data.extractfile(app + "/cobalt").read(), b"fixture\0native")
                    self.assertEqual(data.getmember(app + "/cobalt").mode, 0o755)
                    self.assertEqual(data.getmember(app + "/storage").mode, 0o775)
                    self.assertEqual(data.getmember(app + "/link").linkname, "content/payload")
                    self.assertTrue(all(m.mtime == MTIME for m in data))
                    self.assertEqual(int(fields["Installed-Size"]),
                                     sum(m.size if m.isfile() else 4096 if m.isdir() else 0
                                         for m in data) + 4096)
                original = ipk.read_bytes()
                self.assertEqual(packager.create_ipk(source, root / "out", MTIME).read_bytes(),
                                 original)

    def test_invalid_inputs_leave_no_package(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            self.stage(root / "app", "test.app")
            source, out = root / "app", root / "out"
            for mtime in (0, -1):
                with self.assertRaises(ValueError):
                    packager.create_ipk(source, out, mtime)
            with self.assertRaises(ValueError):
                packager.create_ipk(source, source / "out", MTIME)
            (source / "bad").symlink_to("/etc/passwd")
            with self.assertRaisesRegex(ValueError, "Symlink escapes"):
                packager.create_ipk(source, out, MTIME)
            self.assertFalse(list(out.glob("*.ipk")))
            (source / "bad").unlink()
            (source / "appinfo.json").write_text('{"id":"../evil","version":"1.0.0"}')
            with self.assertRaisesRegex(ValueError, "application id"):
                packager.create_ipk(source, out, MTIME)


if __name__ == "__main__":
    unittest.main()
