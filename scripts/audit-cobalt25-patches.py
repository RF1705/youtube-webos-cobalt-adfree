#!/usr/bin/env python3
"""Check existing Cobalt 23 patches against a clean Cobalt 25 checkout.

The target checkout is never modified. Patches are tested in installer order
in a temporary Git index, so dependent patches see earlier successful changes.
"""
import argparse
import os
from pathlib import Path
import re
import subprocess
import tempfile

ROOT = Path(__file__).resolve().parents[1]

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("checkout", type=Path)
    args = parser.parse_args()
    checkout = args.checkout.resolve()
    def git(*argv, **kwargs):
        return subprocess.run(["git", "-C", str(checkout), *argv],
                              text=True, capture_output=True, **kwargs)
    top = git("rev-parse", "--show-toplevel")
    if top.returncode or Path(top.stdout.strip()).resolve() != checkout:
        parser.error("Provide the root of a Cobalt Git checkout")
    version = git("describe", "--tags", "--always").stdout.strip()
    if not version.startswith("25.lts."):
        parser.error("Expected a Cobalt 25 LTS checkout, got " + version)
    installer = (ROOT / "scripts/install-webos-starboard-platform.sh").read_text()
    patches = dict(re.findall(r'(\w+_patch)="\$repo_root/(cobalt-platform/[^"]+\.patch)"', installer))
    order = re.findall(r'git -C "\$cobalt_root" apply "\$(\w+_patch)"', installer)
    if not order or set(order) != set(patches):
        parser.error("Installer patch inventory changed; inspect it before auditing")
    counts = {"applies": 0, "reverse": 0, "needs review": 0}
    with tempfile.TemporaryDirectory(prefix="cobalt25-audit-") as tmp:
        env = dict(os.environ, GIT_INDEX_FILE=str(Path(tmp) / "index"))
        def indexed(*argv):
            return git(*argv, env=env)
        result = indexed("read-tree", "HEAD")
        if result.returncode:
            parser.error(result.stderr)
        print("Target:", version)
        for key in order:
            original = ROOT / patches[key]
            ported = original.with_name(original.name.replace("23.lts.6", version, 1))
            selected = ported if ported.is_file() else original
            patch = str(selected)
            result = indexed("apply", "--cached", patch)
            if result.returncode == 0:
                status = "applies"
            elif indexed("apply", "--cached", "--reverse", "--check", patch).returncode == 0:
                status = "reverse"
            else:
                status = "needs review"
            counts[status] += 1
            print(f"{status:12} {selected.relative_to(ROOT)}")
            if status == "needs review":
                print(result.stderr.strip())
    print(counts)
    print("Reverse applicability is not proof of an upstream fix.")
    print("Failures may depend on earlier failed patches; inspect manually.")
    print("Overlay files and generated font-path edits are not included.")
    return int(counts["needs review"] > 0)

if __name__ == "__main__":
    raise SystemExit(main())
