#!/usr/bin/env python3
"""Package one staged webOS application (no services or minification).

The webOS layout and metadata follow the existing ares-package IPKs, not
opkg's generic package layout. Only Python's standard library is needed.
"""
from __future__ import annotations

import argparse
import gzip
import io
import json
import os
from pathlib import Path
import re
import shutil
import stat
import tarfile
import tempfile
import time


def tar_member(name: str, mtime: int, mode: int = 0o644,
               *, directory: bool = False, gid: int = 5000) -> tarfile.TarInfo:
    member = tarfile.TarInfo(name)
    member.mtime = mtime
    member.uid, member.gid = 0, gid
    member.mode = mode
    if directory:
        member.type = tarfile.DIRTYPE
    return member


def add_bytes(archive: tarfile.TarFile, name: str, data: bytes, mtime: int,
              mode: int = 0o644, gid: int = 5000) -> None:
    member = tar_member(name, mtime, mode, gid=gid)
    member.size = len(data)
    archive.addfile(member, io.BytesIO(data))


def write_data(path: Path, source: Path, app_id: str, version: str,
               mtime: int) -> int:
    app = f"usr/palm/applications/{app_id}"
    package = f"usr/palm/packages/{app_id}"
    package_info = json.dumps({"id": app_id, "version": version, "app": app_id},
                              indent=2).encode() + b"\n"
    # ares counts installed bytes, including directory blocks and staging root.
    size = 4096
    with path.open("wb") as stream, gzip.GzipFile(
            filename="", fileobj=stream, mode="wb", compresslevel=9, mtime=0) as compressed, \
            tarfile.open(fileobj=compressed, mode="w|", format=tarfile.USTAR_FORMAT) as archive:
        for directory in ("usr", "usr/palm", "usr/palm/applications",
                          "usr/palm/packages", app, package):
            archive.addfile(tar_member(directory, mtime, 0o775, directory=True))
            size += 4096
        for entry in sorted(source.rglob("*")):
            relative = entry.relative_to(source).as_posix()
            name = f"{app}/{relative}"
            info = entry.lstat()
            if stat.S_ISDIR(info.st_mode):
                archive.addfile(tar_member(name, mtime, 0o775, directory=True))
                size += 4096
            elif stat.S_ISREG(info.st_mode):
                member = tar_member(name, mtime, stat.S_IMODE(info.st_mode) & 0o777)
                member.size = info.st_size
                with entry.open("rb") as payload:
                    archive.addfile(member, payload)
                size += member.size
            elif stat.S_ISLNK(info.st_mode):
                link = os.readlink(entry)
                if Path(link).is_absolute() or not entry.resolve().is_relative_to(source):
                    raise ValueError(f"Symlink escapes application: {relative}")
                member = tar_member(name, mtime, 0o777)
                member.type = tarfile.SYMTYPE
                member.linkname = link
                archive.addfile(member)
            else:
                raise ValueError(f"Unsupported file type: {relative}")
        add_bytes(archive, f"{package}/packageinfo.json", package_info, mtime, 0o666)
        size += len(package_info)
    return size


def write_control(path: Path, app_id: str, version: str, size: int, mtime: int) -> None:
    control = (
        f"Package: {app_id}\nVersion: {version}\n"
        "Section: misc\nPriority: optional\nArchitecture: arm\n"
        f"Installed-Size: {size}\n"
        "Maintainer: N/A <nobody@example.com>\n"
        "Description: This is a webOS application.\n"
        "webOS-Package-Format-Version: 2\nwebOS-Packager-Version: x.y.x\n"
    ).encode()
    with path.open("wb") as stream, gzip.GzipFile(
            filename="", fileobj=stream, mode="wb", mtime=0) as compressed, \
            tarfile.open(fileobj=compressed, mode="w|", format=tarfile.USTAR_FORMAT) as archive:
        add_bytes(archive, "control", control, mtime, 0o666, gid=0)


def write_ar_member(output, name: str, source: Path, mtime: int) -> None:
    size = source.stat().st_size
    # webOS 5.5 needs nonzero timestamps and rejects GNU ar names ending in '/'.
    header = f"{name:<16}{mtime:<12}{0:<6}{0:<6}{100644:<8}{size:<10}`\n".encode("ascii")
    if len(header) != 60:
        raise ValueError(f"Member cannot be represented in webOS ar: {name}")
    output.write(header)
    with source.open("rb") as stream:
        shutil.copyfileobj(stream, output)
    if size % 2:
        output.write(b"\n")


def create_ipk(source: Path, outdir: Path, mtime: int) -> Path:
    source, outdir = source.resolve(), outdir.resolve()
    if not source.is_dir():
        raise ValueError(f"Application directory does not exist: {source}")
    if outdir.is_relative_to(source):
        raise ValueError("Output directory must not be inside the staged application")
    if not 0 < mtime <= 0o77777777777:
        raise ValueError("IPK timestamp must be positive and fit in a USTAR header")
    info = json.loads((source / "appinfo.json").read_text(encoding="utf-8"))
    app_id, version = info.get("id"), info.get("version")
    if not isinstance(app_id, str) or not re.fullmatch(r"[a-z0-9][a-z0-9.-]*", app_id):
        raise ValueError("Invalid webOS application id")
    if not isinstance(version, str) or not re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+", version):
        raise ValueError("Invalid webOS version (expected major.minor.patch)")
    main = info.get("main")
    if not isinstance(main, str) or not main or not (
            (source / main).resolve().is_relative_to(source) and
            (source / main).is_file() and not Path(main).is_absolute()):
        raise ValueError("appinfo.json main must point to a file inside the application")
    outdir.mkdir(parents=True, exist_ok=True)
    target = outdir / f"{app_id}_{version}_arm.ipk"
    # Stream payload compression and ar concatenation via temporary files;
    # do not hold Cobalt's entire binary and fonts in memory.
    with tempfile.TemporaryDirectory(prefix=".ipk-", dir=outdir) as temporary:
        root = Path(temporary)
        data, control, debian = (root / name for name in
                                 ("data.tar.gz", "control.tar.gz", "debian-binary"))
        size = write_data(data, source, app_id, version, mtime)
        write_control(control, app_id, version, size, mtime)
        debian.write_bytes(b"2.0\n")
        pending = root / target.name
        with pending.open("wb") as output:
            output.write(b"!<arch>\n")
            for member in (debian, control, data):
                write_ar_member(output, member.name, member, mtime)
        os.replace(pending, target)
    return target


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("application", type=Path)
    parser.add_argument("--outdir", type=Path, required=True)
    parser.add_argument("--mtime", type=int, default=int(time.time()))
    args = parser.parse_args()
    try:
        print(create_ipk(args.application, args.outdir, args.mtime))
    except (OSError, ValueError, RuntimeError, tarfile.TarError) as error:
        parser.error(str(error))


if __name__ == "__main__":
    main()
