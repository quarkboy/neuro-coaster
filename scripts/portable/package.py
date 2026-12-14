"""Stage a private x64 test build from explicit inputs. Run from the checkout root."""
import argparse
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import zipfile

import installers

ROOT = Path(__file__).resolve().parents[2]
VENDOR = ROOT / "vendor"
HERE = ROOT / "scripts/portable"
WIN = sys.platform == "win32"
PLATFORM = "windows" if WIN else "linux"
PIN = (ROOT / "openrct2/PIN.txt").read_text().strip()
WIN_SHA = "c8759848d0035a5de41985c5c6b8adb69aa197731f28a6f7e7441830912b0300"
DATA = ("assetpack", "fonts.dat", "g2.dat", "language", "object", "palettes.dat",
        "scenario_patches", "sequence", "shaders", "tracks.dat")


def output(*cmd):
    return subprocess.check_output(cmd, text=True).strip()


def verified(file, digest):
    if hashlib.sha256(file.read_bytes()).hexdigest() != digest:
        raise ValueError(f"SHA-256 mismatch for {file}")
    return file


def resources(temp):
    # Only extract from a verified upstream archive, never a player's data directory.
    if WIN:
        archive = verified(VENDOR / f"OpenRCT2-{PIN}-windows-portable-x64.zip", WIN_SHA)
        with zipfile.ZipFile(archive) as z:
            z.extractall(temp)
        return temp / "data"
    archive = linux_image()
    subprocess.run([archive, "--appimage-extract"], cwd=temp, stdout=subprocess.DEVNULL, check=True)
    return temp / "squashfs-root/usr/share/openrct2"


def linux_image():
    setup = (ROOT / "scripts/setup-openrct2.sh").read_text()
    digest = re.search(r'expected="([0-9a-f]{64})"', setup)[1]
    return verified(VENDOR / f"OpenRCT2-{PIN}-linux-x86_64.AppImage", digest)


def linux_libraries(game, notices):
    # Resolve both ELF dependency trees. Leave the loader and glibc to the host.
    lib = game / "lib"
    lib.mkdir()
    owners = {}
    for listing in Path("/var/lib/dpkg/info").glob("*.list"):
        for entry in listing.read_text(errors="replace").splitlines():
            if ".so" in entry:
                owners[entry.removeprefix("/usr")] = listing.stem.split(":")[0]
    libs = {}
    for binary in ("openrct2", "openrct2-cli"):
        lines = output("ldd", game / binary)
        if "not found" in lines:
            raise RuntimeError(lines)
        for name, source in re.findall(r"(\S+) => (/\S+)", lines):
            path = Path(source).resolve()
            package = owners[str(path).removeprefix("/usr")]
            if package == "libc6":
                continue
            shutil.copy2(path, lib / name)
            libs[package] = Path("/usr/share/doc") / package / "copyright"
    for package, notice in libs.items():
        shutil.copyfile(notice, notices / (package + ".txt"))
    return output("dpkg-query", "-W", "-f=${Package} ${Version}\\n", *sorted(libs))


def stage(out, temp):
    game, app, notices = out / "game", out / "app", out / "licenses"
    for directory in (game / "data", app, notices, out / "rct2"):
        directory.mkdir(parents=True)
    source = resources(temp)
    for name in DATA:
        item = source / name
        dest = game / "data" / name
        if item.is_dir():
            shutil.copytree(item, dest)
        else:
            shutil.copyfile(item, dest)
    for binary in (("openrct2.exe", "openrct2.com") if WIN else ("openrct2", "openrct2-cli")):
        src = VENDOR / "openrct2-build" / binary
        data = src.read_bytes()
        if b"neuroCoaster" not in data or (binary != "openrct2-cli" and b"neuroMotor" not in data):
            raise ValueError(f"Missing native patch markers in {binary}")
        shutil.copy2(src, game / binary)
    libraries = "" if WIN else output("getconf", "GNU_LIBC_VERSION") + "\n" + linux_libraries(game, notices)
    node = Path(output("node", "-p", "process.execPath"))
    version = output(node, "-v")
    if output(node, "-p", "process.arch") != "x64" or not version.startswith("v24."):
        raise ValueError("Use official Node 24 x64")
    shutil.copy2(node, app / ("node.exe" if WIN else "node"))
    subprocess.run(["curl.exe" if WIN else "curl", "-fsSL", "--retry", "3",
                    f"https://raw.githubusercontent.com/nodejs/node/{version}/LICENSE",
                    "-o", notices / "Node.txt"], check=True)
    shutil.copyfile(ROOT / "node_modules/ws/LICENSE", notices / "ws.txt")
    shutil.copyfile(ROOT / "LICENSE", notices / "Neuro-Coaster.txt")
    shutil.copyfile(VENDOR / "openrct2-src/licence.txt", notices / "OpenRCT2.txt")
    subprocess.run([node, HERE / "bundle.ts", out], check=True)
    shutil.copyfile(ROOT / "dist/plugin/neuro-coaster.js", app / "neuro-coaster.js")
    launcher = "NeuroCoaster.cmd" if WIN else "NeuroCoaster"
    shutil.copyfile(HERE / launcher, out / launcher)
    (out / launcher).chmod(0o755)
    shutil.copyfile(HERE / "START-HERE.txt", out / "START-HERE.txt")
    (out / ".env").write_bytes(b"# RCT2_DATA_PATH=./rct2\n# DEFAULT_SCENARIO=\n")
    release = json.loads((ROOT / "package.json").read_text())["version"]
    revision = output("git", "rev-parse", "HEAD")
    upstream = output("git", "-C", VENDOR / "openrct2-src", "rev-parse", "HEAD")
    (out / "BUILD.txt").write_text(
        f"Neuro Coaster v{release} ({revision})\nOpenRCT2 {PIN} {upstream} + Neuro Coaster patches\n"
        f"Node.js {version} {PLATFORM}-x64\n{libraries}\n")


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--installers", action="store_true", help="also build AppImage or Windows Setup")
    args = parser.parse_args()
    os.chdir(ROOT)
    if sys.platform not in ("linux", "win32"):
        raise SystemExit("Expected Linux or Windows")
    dest = ROOT / "dist/portable"
    dest.mkdir(parents=True, exist_ok=True)
    name = f"NeuroCoaster-{PLATFORM}-x64"
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        stage(root / name, root)
        archive = Path(shutil.make_archive(str(dest / name), "zip" if WIN else "gztar", root, name))
        artifacts = [archive]
        if args.installers:
            # Only the portable archive owns a writable, in-place .env.
            (root / name / ".env").unlink()
            shutil.copyfile(HERE / "DESKTOP.txt", root / name / "START-HERE.txt")
            artifacts.append(installers.windows(root / name, dest) if WIN else
                             installers.appimage(root / name, dest, linux_image()))
        for artifact in artifacts:
            digest = hashlib.sha256(artifact.read_bytes()).hexdigest()
            artifact.with_name(artifact.name + ".sha256").write_bytes(f"{digest}  {artifact.name}\n".encode())
            print(artifact, digest)


if __name__ == "__main__":
    main()
