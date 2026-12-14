"""Build desktop editions from the same fresh staging tree as the portable archive."""
import json
from pathlib import Path
import re
import shutil
import subprocess
import sys

HERE = Path(__file__).resolve().parent


def appimage(root, dest, upstream):
    # Only reuse the Type 2 loader from the SHA-256-verified OpenRCT2 AppImage.
    # Drop its original checksum, update URL and signature slots before repacking.
    offset = int(subprocess.check_output([upstream, "--appimage-offset"]))
    with upstream.open("rb") as image:
        runtime = bytearray(image.read(offset))
        if image.read(4) != b"hsqs":
            raise ValueError("Unexpected AppImage filesystem")
    sections = subprocess.check_output(["readelf", "-SW", upstream], text=True)
    for name in (".digest_md5", ".upd_info", ".sha256_sig", ".sig_key"):
        fields = re.search(r"\s" + re.escape(name) + r"\s+PROGBITS\s+\w+\s+(\w+)\s+(\w+)", sections)
        if not fields:
            raise ValueError(f"Missing AppImage metadata slot {name}")
        start, size = (int(v, 16) for v in fields.groups())
        if start + size > offset:
            raise ValueError("Invalid AppImage metadata")
        runtime[start:start + size] = bytes(size)
    for item in ("AppRun", "neuro-coaster.desktop", "neuro-coaster.svg"):
        shutil.copyfile(HERE / item, root / item)
    (root / "AppRun").chmod(0o755)
    (root / ".DirIcon").symlink_to("neuro-coaster.svg")
    shutil.copyfile(HERE / "AppImage-runtime-LICENSE.txt", root / "licenses/AppImage-runtime.txt")
    # FUSE may expose the original root UID. Never inherit a private build umask.
    for entry in [root, *root.rglob("*")]:
        if not entry.is_symlink():
            entry.chmod(0o755 if entry.is_dir() or entry.stat().st_mode & 0o111 else 0o644)
    filesystem = root.parent / "desktop.squashfs"
    subprocess.run(["mksquashfs", root, filesystem, "-noappend", "-all-root", "-no-progress",
                    "-comp", "zstd", "-processors", "3"], check=True)
    target = dest / "NeuroCoaster-linux-x64.AppImage"
    with target.open("wb") as out, filesystem.open("rb") as data:
        out.write(runtime)
        shutil.copyfileobj(data, out)
    target.chmod(0o755)
    return target


def windows(root, dest):
    compiler = shutil.which("makensis") or r"C:\Program Files (x86)\NSIS\makensis.exe"
    target = dest / "NeuroCoaster-windows-x64-Setup.exe"
    version = json.loads((HERE.parents[1] / "package.json").read_text())["version"]
    launcher = root / "NeuroCoaster.cmd"
    script = launcher.read_text().replace("setlocal DisableDelayedExpansion",
        "setlocal DisableDelayedExpansion\n" +
        r'if not defined OPENRCT2_USER_DATA_PATH set "OPENRCT2_USER_DATA_PATH=%LOCALAPPDATA%\NeuroCoaster\profile"')
    launcher.write_bytes(script.replace("\n", "\r\n").encode())
    # Delete only packaged files. Never recursively remove a user-specified path.
    manifest = root.parent / "remove.nsh"
    with manifest.open("w", encoding="utf-8-sig") as out:
        for entry in sorted(root.rglob("*"), reverse=True):
            relative = str(entry.relative_to(root)).replace("/", "\\").replace("$", "$$")
            command = "RMDir" if entry.is_dir() else "Delete"
            print(f'{command} "$INSTDIR\\{relative}"', file=out)
    flag = "/" if sys.platform == "win32" else "-"
    subprocess.run([compiler, flag + "V2", flag + "DSource=" + str(root),
                    flag + "DTarget=" + str(target), flag + "DVersion=" + version,
                    flag + "DManifest=" + str(manifest), HERE / "windows.nsi"], check=True)
    return target
