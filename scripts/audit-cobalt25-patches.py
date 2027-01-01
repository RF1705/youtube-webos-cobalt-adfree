#!/usr/bin/env python3
"""Stage and test the Cobalt 25 webOS port in a temporary Git index."""
import argparse
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]
VERSION = "25.lts.60"
REVISION = "da2dfd8b59d31d4540128dfcda67ce40404577eb"


def inventory():
    installer = (ROOT / "scripts/install-webos-starboard-platform.sh").read_text()
    patches = dict(re.findall(r'(\w+_patch)="\$repo_root/(cobalt-platform/[^"]+\.patch)"', installer))
    order = re.findall(r'git -C "\$cobalt_root" apply "\$(\w+_patch)"', installer)
    if not order or set(order) != set(patches) or len(order) != len(patches):
        sys.exit("Installer patch inventory changed. Inspect it before auditing.")
    yield ROOT / f"cobalt-patches/cobalt-{VERSION}.patch"
    yield ROOT / f"cobalt-platform/cobalt-{VERSION}-ytaf-preload.patch"
    yield ROOT / f"cobalt-platform/cobalt-{VERSION}-ytaf-audio-gain.patch"
    yield ROOT / f"cobalt-platform/cobalt-{VERSION}-ytaf-device-information.patch"
    yield ROOT / f"cobalt-platform/cobalt-{VERSION}-webos-quic-rfcv1.patch"
    yield ROOT / f"cobalt-platform/cobalt-{VERSION}-webos-udp-write-watch.patch"
    for key in order:
        if key == "demuxer_stop_race_patch":
            # 25.lts.60 checks stopped_ before looking up the stream.
            continue
        original = ROOT / patches[key]
        ported = original.with_name(original.name.replace("23.lts.6", VERSION, 1))
        yield ported if ported.is_file() else original
    yield ROOT / f"cobalt-platform/cobalt-{VERSION}-webos-iamf.patch"


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    parser.add_argument("--install", action="store_true",
                        help="Apply the checked changes to a fresh checkout")
    args = parser.parse_args()
    checkout = args.checkout.resolve()

    def git(*argv, **kwargs):
        return subprocess.check_output(["git", "-C", checkout, *argv], **kwargs)

    if Path(git("rev-parse", "--show-toplevel").decode().strip()).resolve() != checkout:
        parser.error("Provide the root of a Cobalt Git checkout")
    if git("rev-parse", "HEAD").decode().strip() != REVISION:
        parser.error(f"Expected Cobalt {VERSION} at {REVISION}")
    print("Target:", VERSION, REVISION, flush=True)
    with tempfile.TemporaryDirectory(prefix="cobalt25-audit-") as tmp:
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(tmp) / "index"))
        git("read-tree", "HEAD", env=env)
        errors = []
        for patch in inventory():
            try:
                git("apply", "--cached", patch, env=env)
                print("applies", patch.relative_to(ROOT), flush=True)
            except subprocess.CalledProcessError:
                errors.append(patch.name)
        if errors:
            sys.exit("Review failed patches and their dependencies: " + ", ".join(errors))

        # Exercise the generated edits and the version-specific overlay in
        # isolation. Only install after every step has succeeded.
        stage = Path(tmp) / "source"
        stage.mkdir()
        generated = ["starboard/linux/shared/system_get_path.cc",
                     "cobalt/renderer/backend/egl/graphics_context.cc",
                     "cobalt/renderer/pipeline.cc"]
        git("checkout-index", f"--prefix={stage}/", "--", *generated, env=env)
        for script in ("system-font-paths", "background-audio-renderer"):
            subprocess.run([sys.executable, ROOT / f"scripts/patch-webos-{script}.py",
                            stage], check=True)
        shutil.copytree(ROOT / "cobalt-platform/webos", stage / "starboard/webos")
        subprocess.run(["git", "apply", ROOT / f"cobalt-platform/cobalt-{VERSION}-overlay.patch"],
                       cwd=stage, check=True)
        git(f"--work-tree={stage}", "add", "-f", "--", *generated, "starboard/webos", env=env)
        if args.install:
            delta = git("diff", "--cached", "--binary", "--no-renames", "HEAD", env=env)
            git("apply", "--check", "-", input=delta)
            git("apply", "-", input=delta)
            print("Installed Cobalt 25 webOS sources. Web assets must be built separately.")
        print("Cobalt 25 source checks passed.")


if __name__ == "__main__":
    main()
