"""Test the AppImage, or install and remove Windows Setup on a fresh CI runner."""
import hashlib
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import time

DIST = Path(__file__).resolve().parents[2] / "dist/portable"


def check_artifact(name):
    artifact = DIST / name
    digest = hashlib.sha256(artifact.read_bytes()).hexdigest()
    assert (DIST / (name + ".sha256")).read_text() == f"{digest}  {name}\n"
    return artifact


def check_launcher(command, base, env, profile):
    help_text = subprocess.check_output([*command, "help"], cwd=base, env=env, timeout=60)
    assert b"neuro-coaster CLI" in help_text
    # No game assets required. Creating the plugin verifies the writable profile.
    result = subprocess.run([*command, "headless", "--mock", "--console-port=0"],
                            cwd=base, env=env, capture_output=True, timeout=60)
    assert b"RCT2_DATA_PATH" in result.stderr, result.stderr
    assert (profile / "plugin/neuro-coaster.js").stat().st_size > 0


def linux(base):
    check_artifact("NeuroCoaster-linux-x64.tar.gz")
    image = base / "Neuro Coaster.AppImage"
    shutil.copy2(check_artifact("NeuroCoaster-linux-x64.AppImage"), image)
    env = {"HOME": str(base), "PATH": "/usr/bin:/bin", "XDG_DATA_HOME": str(base / "data")}
    subprocess.run([image, "--appimage-extract"], cwd=base, env=env,
                   stdout=subprocess.DEVNULL, check=True, timeout=60)
    root = base / "squashfs-root"
    assert (root / "neuro-coaster.desktop").is_file() and (root / ".DirIcon").is_file()
    assert not any((root / "rct2").iterdir()) and not (root / "profile").exists()
    check_launcher([image, "--appimage-extract-and-run"], base, env, base / "data/neuro-coaster/profile")
    env["OPENRCT2_USER_DATA_PATH"] = str(base / "custom")
    check_launcher([root / "AppRun"], base, env, base / "custom")
    assert not (root / "profile").exists()


def windows(base):
    import winreg
    check_artifact("NeuroCoaster-windows-x64.zip")
    installer = check_artifact("NeuroCoaster-windows-x64-Setup.exe")
    local = Path(os.environ["LOCALAPPDATA"])
    root = local / "Programs/NeuroCoaster"
    profile = local / "NeuroCoaster/profile"
    shortcut = Path(os.environ["APPDATA"]) / "Microsoft/Windows/Start Menu/Programs/Neuro Coaster.lnk"
    key = r"Software\Microsoft\Windows\CurrentVersion\Uninstall\NeuroCoaster"
    if os.environ.get("GITHUB_ACTIONS") != "true" or any(p.exists() for p in (root, profile, shortcut)):
        raise RuntimeError("Use a clean disposable Windows Actions runner")
    env = {k: v for k, v in os.environ.items() if k.upper() not in
           ("OPENRCT2_USER_DATA_PATH", "RCT2_DATA_PATH", "DEFAULT_SCENARIO")}
    for attempt in range(2):
        subprocess.run([installer, "/S"], check=True, timeout=180)
        assert shortcut.is_file() and (root / "Uninstall.exe").is_file()
        with winreg.OpenKey(winreg.HKEY_CURRENT_USER, key) as handle:
            assert Path(winreg.QueryValueEx(handle, "InstallLocation")[0]) == root
        check_launcher([root / "NeuroCoaster.cmd"], base, env, profile)
        marker = profile / "keep.txt"
        if attempt == 0:
            marker.write_text("save")
            (root / "personal.txt").write_text("keep")
        assert marker.read_text() == "save"
    subprocess.run([root / "Uninstall.exe", "/S"], cwd=base, check=True, timeout=60)
    for _ in range(300):
        if not (root / "Uninstall.exe").exists():
            break
        time.sleep(.2)
    assert not shortcut.exists() and not (root / "Uninstall.exe").exists()
    assert not (root / "app/node.exe").exists() and not (root / "game/openrct2.exe").exists()
    assert (root / "personal.txt").read_text() == "keep" and marker.read_text() == "save"
    try:
        winreg.OpenKey(winreg.HKEY_CURRENT_USER, key)
    except FileNotFoundError:
        return
    raise AssertionError("Uninstall registration remains")


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="Desktop test ") as folder:
        (windows if sys.platform == "win32" else linux)(Path(folder))
    print("Desktop package checks passed")
