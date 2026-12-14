"""Exercise a relocated, extracted package without any commercial RCT2 files."""
import json
import os
from pathlib import Path
import shutil
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request
from urllib.parse import urlsplit

WIN = sys.platform == "win32"
ROOT = Path(__file__).resolve().parents[2]
NAME = "NeuroCoaster-windows-x64" if WIN else "NeuroCoaster-linux-x64"


def smoke(base):
    archive = ROOT / "dist/portable" / (NAME + (".zip" if WIN else ".tar.gz"))
    shutil.unpack_archive(archive, base)
    root = base / NAME
    release = json.loads((ROOT / "package.json").read_text())["version"]
    assert (root / "BUILD.txt").read_text().startswith(f"Neuro Coaster v{release} (")
    assert not any((root / "rct2").iterdir())
    assert (root / ".env").read_bytes() == b"# RCT2_DATA_PATH=./rct2\n# DEFAULT_SCENARIO=\n"
    assert not any((root / d).exists() for d in ("profile", "run", "vendor", "node_modules"))
    assert (root / "game/data/g2.dat").stat().st_size > 0
    assert (root / "app/neuro-coaster.js").stat().st_size > 0
    launcher = root / ("NeuroCoaster.cmd" if WIN else "NeuroCoaster")
    node = root / "app" / ("node.exe" if WIN else "node")
    cli = root / "game" / ("openrct2.com" if WIN else "openrct2-cli")
    env = {k: v for k, v in os.environ.items() if k.upper() in
           ("SYSTEMROOT", "WINDIR", "COMSPEC", "PATHEXT", "HOME", "TEMP", "TMP", "USERPROFILE", "APPDATA", "LOCALAPPDATA")}
    env["PATH"] = str(Path(env["SYSTEMROOT"]) / "System32") if WIN else "/usr/bin:/bin"
    if not WIN:
        env["LD_LIBRARY_PATH"] = str(root / "game/lib")
    pin = (ROOT / "openrct2/PIN.txt").read_text().strip().lstrip("v")
    version = subprocess.check_output([cli, "--version"], cwd=base, env=env, timeout=20)
    assert pin.encode() in version, version
    help_text = subprocess.check_output([launcher, "help"], cwd=base, env=env, timeout=20)
    assert b"neuro-coaster CLI" in help_text, help_text
    # Use the bundled runtime directly so termination also stops the server on Windows.
    with (base / "setup.log").open("wb") as log:
        proc = subprocess.Popen([node, root / "app/cli.mjs", "setup", "--no-browser"],
                                cwd=base, env=env, stdout=log)
        try:
            for _ in range(100):
                lines = (base / "setup.log").read_text().splitlines()
                links = [line.split()[-1] for line in lines if line.startswith("Local setup ")]
                if links:
                    break
                if proc.poll() is not None:
                    raise RuntimeError("Launcher exited early")
                time.sleep(.1)
            else:
                raise RuntimeError("Setup did not start")
            url = links[0]
            assert urlsplit(url).hostname == "127.0.0.1"
            with urllib.request.urlopen(url, timeout=5) as page:
                assert b"Park setup" in page.read()
            request = urllib.request.Request(url, json.dumps({"action": "check", "assets": str(root / "rct2")}).encode(),
                                             {"Content-Type": "application/json", "Origin": url.rsplit("/", 1)[0]})
            with urllib.request.urlopen(request, timeout=5) as response:
                assert len(json.load(response)["errors"]) == 2
            assert not (root / "profile/launcher.json").exists()
        finally:
            proc.terminate()
            proc.wait(timeout=10)
    with socket.socket() as sock:
        sock.bind(("127.0.0.1", 0))
        port = sock.getsockname()[1]
    # A fresh install must resolve the bundled binary, copy the bundled plugin
    # and stop before launching when the user has supplied no licensed data.
    missing = subprocess.run([launcher, "headless", "--mock", f"--console-port={port}"],
                             cwd=base, env=env, capture_output=True, timeout=20)
    assert missing.returncode == 1 and b"RCT2_DATA_PATH" in missing.stderr, missing.stderr
    assert (root / "profile/plugin/neuro-coaster.js").read_bytes() == (root / "app/neuro-coaster.js").read_bytes()
    args = [node, root / "app/cli.mjs", "console", "--mock", f"--console-port={port}"]
    proc = subprocess.Popen(args, cwd=base, env=env)
    try:
        for _ in range(80):
            if proc.poll() is not None:
                raise RuntimeError("Console exited early")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/state", timeout=2) as r:
                    state = json.load(r)
                break
            except OSError:
                time.sleep(.1)
        else:
            raise RuntimeError("Console did not start")
        assert "motor" in state
    finally:
        proc.terminate()
        proc.wait(timeout=10)
    print("Portable CLI, OpenRCT2 and console passed", NAME)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="Neuro test ") as d:
        smoke(Path(d))
