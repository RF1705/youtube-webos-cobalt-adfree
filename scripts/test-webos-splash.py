#!/usr/bin/env python3
"""Host tests for webOS starterless launch splash configuration and staging."""
import hashlib
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import textwrap
import unittest

ROOT = Path(__file__).resolve().parents[1]
PNG_SIGNATURE = b'\x89PNG\r\n\x1a\n'


class WebosSplashTests(unittest.TestCase):
    def test_appinfo_configures_existing_splash_background_png(self):
        appinfo = json.loads(
            (ROOT / 'starterless-cobalt/appinfo.json').read_text(encoding='utf-8')
        )
        splash_name = appinfo.get('splashBackground')
        self.assertEqual(splash_name, 'splashBackground.png')

        splash_asset = ROOT / 'assets' / splash_name
        self.assertTrue(splash_asset.is_file(), f'Missing asset: {splash_asset}')
        header = splash_asset.read_bytes()[:len(PNG_SIGNATURE)]
        self.assertEqual(header, PNG_SIGNATURE)

    def test_starterless_package_stages_splash_background(self):
        with tempfile.TemporaryDirectory() as temporary:
            root = Path(temporary)
            build, runtime, commands, assets = (
                root / name for name in ('build', 'runtime', 'bin', 'assets')
            )
            for path in (build / 'content', runtime, commands, assets):
                path.mkdir(parents=True)

            binary = build / 'cobalt'
            binary.write_text('/web/adblock/adblockPreload.js\0', encoding='utf-8')
            binary.chmod(0o755)
            for name in ('libstdc++.so.6', 'libgcc_s.so.1'):
                (runtime / name).write_text('fixture runtime', encoding='utf-8')
            for name, text in (
                ('adblockMain.js', '__shorts'),
                ('adblockMain.css', 'body {}'),
                ('adblockPreload.js', '__ytafPreloadExecuted'),
            ):
                (assets / name).write_text(text, encoding='utf-8')

            packager = commands / 'ares-package'
            packager.write_text(
                '#!' + sys.executable + '\n' + textwrap.dedent('''
                    import hashlib, json, os, sys
                    from pathlib import Path

                    stage = Path(sys.argv[-1])
                    appinfo = json.loads((stage / 'appinfo.json').read_text(encoding='utf-8'))
                    splash_path = stage / appinfo.get('splashBackground', '')
                    report = {
                        'splashBackground': appinfo.get('splashBackground'),
                        'splash_exists': splash_path.is_file(),
                        'splash_sha256': hashlib.sha256(splash_path.read_bytes()).hexdigest()
                        if splash_path.is_file() else None,
                    }
                    Path(os.environ['STAGE_REPORT']).write_text(
                        json.dumps(report), encoding='utf-8'
                    )
                    sys.exit(91)
                '''),
                encoding='utf-8',
            )
            packager.chmod(0o755)

            report = root / 'stage.json'
            result = subprocess.run(
                ['bash', str(ROOT / 'scripts/package-starterless-cobalt.sh')],
                env=dict(
                    os.environ,
                    PATH=str(commands) + os.pathsep + os.environ['PATH'],
                    COBALT_BUILD_DIR=str(build),
                    COBALT_RUNTIME_DIR=str(runtime),
                    COBALT_PACKAGE_OUTPUT_DIR=str(root / 'output'),
                    WEBAPP_OUTPUT_DIR=str(assets),
                    STAGE_REPORT=str(report),
                ),
                capture_output=True,
                text=True,
            )
            self.assertEqual(result.returncode, 91, result.stdout + result.stderr)

            expected_sha256 = hashlib.sha256(
                (ROOT / 'assets/splashBackground.png').read_bytes()
            ).hexdigest()
            self.assertEqual(
                json.loads(report.read_text(encoding='utf-8')),
                {
                    'splashBackground': 'splashBackground.png',
                    'splash_exists': True,
                    'splash_sha256': expected_sha256,
                },
            )


if __name__ == '__main__':
    unittest.main()
