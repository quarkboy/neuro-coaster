# Desktop and portable test builds

These x86-64 test packages contain a patched OpenRCT2, Node 24, the bundled orchestrator and Stream Console, and the compiled plugin. No Node installation or compiler is required to run one. Gary and the commercial game files are separate.

## Choose a package

Extract the outer GitHub Actions ZIP first. Each platform includes a desktop build, a separate portable archive and matching SHA-256 files. Choose one format. These are unsigned test builds. Obtain them from a trusted workflow run. A checksum from the same download can detect file damage but cannot authenticate its publisher.

### Linux AppImage

In the download folder, check the file and run it from a terminal.

```bash
sha256sum -c NeuroCoaster-linux-x64.AppImage.sha256
chmod +x NeuroCoaster-linux-x64.AppImage
./NeuroCoaster-linux-x64.AppImage
```

On systems without FUSE, run `./NeuroCoaster-linux-x64.AppImage --appimage-extract-and-run`. This needs temporary disk space and an executable temporary filesystem. The AppImage uses the same glibc baseline as the portable archive. It stores settings, saves and the plugin in `$XDG_DATA_HOME/neuro-coaster/profile`, defaulting to `~/.local/share/neuro-coaster/profile`. Quit before replacing or deleting the AppImage. The profile stays in place.

### Windows Setup

Compare `Get-FileHash .\NeuroCoaster-windows-x64-Setup.exe` in PowerShell with the accompanying SHA-256 file. Run Setup under your own account. Windows may warn about the unsigned publisher. Setup installs to `%LOCALAPPDATA%\Programs\NeuroCoaster`, adds a Start menu entry and offers a desktop shortcut. No administrator rights are required. Open **Neuro Coaster** from Start.

Quit both the launcher and game before running a newer installer. Use Windows Settings → Apps to uninstall. Your profile in `%LOCALAPPDATA%\NeuroCoaster\profile` remains available after upgrading or uninstalling.

### Portable archives

Extract the whole archive into a writable folder. On Linux, use `tar -xzf NeuroCoaster-linux-x64.tar.gz` to preserve executable permissions.

Run `./NeuroCoaster` on Linux or double-click `NeuroCoaster.cmd` on Windows.

### First launch

Keep the terminal open. If the browser does not open, use the printed setup link on the same computer. Use `setup --no-browser` to print the link without opening it.

1. Confirm the detected RCT2 folder or browse to the folder containing Data and ObjData. The launcher looks in existing OpenRCT2 settings, Steam libraries, common GOG, Wine and Proton locations and the package’s own `rct2/` folder. It checks the sprite archive header and size, looks for object files, and reports track counts and markers for Wacky Worlds and Time Twister. These checks cannot verify every object or park.
2. Choose Demo for the offline MockDirector. Gary needs a separately running local server. Neuro-sama and Custom require an existing Neuro SDK endpoint. Live providers may charge for use. Enter only a WebSocket address without credentials. Configure keys in your provider separately.
3. Choose a scenario or save from Scenarios or the profile’s save folder, or browse for a trusted `.SC6`, `.park` or `.SV6` file. Click Start to launch OpenRCT2 and switch to the Stream Console. Press Ctrl+C in the terminal to shut down.

The launcher remembers choices in `profile/launcher.json` and asks before starting again. Paths inside the package move with it. Delete this file to reset the choices. Explicit commands bypass setup. For example, `watch --mock` runs the demo directly and `watch` connects to an SDK. For direct commands, flags and environment settings such as `RCT2_DATA_PATH` and `DEFAULT_SCENARIO` override saved paths. Run the launcher with `help` for other commands.

Windows uses the upstream GUI subsystem executable and console subsystem .com executable. Linux bundles shared game dependencies from the Debian or Ubuntu build host. The host still supplies glibc, graphics drivers, desktop services and a shell. Check BUILD.txt for the build baseline.

Keep profiles, `.env` and any benchmark output private. Back up saves before upgrades. Extract portable upgrades separately. Desktop builds use the profile locations above. To override the profile, set `OPENRCT2_USER_DATA_PATH` to an absolute path before starting. Editing the portable profile has no effect on the checkout's default game profile.

## Build

Push an annotated `vMAJOR.MINOR.PATCH` tag on a tested commit to trigger **Desktop and portable builds**. The tag must match the root `package.json` version. Update the package versions and lockfile together before tagging a new version. From the intended commit, run the following once per version.

```bash
tag="v$(node -p "require('./package.json').version")"
git tag -a "$tag" -m "Neuro Coaster $tag"
git push origin "refs/tags/$tag"
```

Each successful platform job uploads a versioned artifact containing both formats and their checksums. Tagged builds are retained for 30 days. For a seven-day test build without a new tag, choose **Actions → Desktop and portable builds → Run workflow**. Neither trigger publishes a GitHub Release. People with read access to the repository may download artifacts. Review the [distribution checklist](maintenance-review.md#release-checklist) before sharing builds, including corresponding source, notices and dependency licenses.

For a local build use a fresh checkout, official Node 24 x64, npm, Git, curl and Python 3.10+ with its standard library. Install the native toolchain and dependencies listed in [the workflow](../.github/workflows/portable.yml). Run these commands at the project root.

```bash
npm ci
npm run build:plugin
```

- **Debian or Ubuntu x64** — run `bash scripts/setup-openrct2.sh`, then `bash scripts/build-openrct2.sh`. The packager resolves the native dependency tree with ldd and records package versions and notices using dpkg.
- **Windows x64** — use Git Bash and Visual Studio 2026 with the C++ desktop workload and Windows SDK. Run `bash scripts/portable/build-windows.sh`. The pinned upstream scripts invoke MSBuild and editbin. Use the matching Windows runner for validation.

Then run the following with Python 3.

```bash
python scripts/portable/package.py --installers
python scripts/portable/smoke.py
```

Omit `--installers` to build just the portable archive. Building the desktop editions also requires squashfs-tools and binutils on Linux, or NSIS 3 on Windows. Linux reuses the Type 2 runtime from the verified OpenRCT2 AppImage, clears its original digest and signing metadata, and packs a new filesystem. The workflow runs `python scripts/portable/test-desktop.py` after the portable smoke test. On Linux this exercises extraction, startup and external profiles. The Windows test performs a silent install, reinstall and removal and checks that the profile and unrelated files survive. Run that test only on a disposable Windows Actions runner.

The staging directory is new for every build. The packager verifies the upstream resource archive, copies selected resource directories and checks for native scripting markers. The bundled CLI resolves paths from its own location. The smoke test extracts the resulting archive under a path with spaces, runs the launcher, checks the native version, checks the local setup page, tests missing assets and plugin installation, and queries the local console. No licensed assets are required in CI. Test the real game and motor separately on a trusted desktop before release. Output goes under `dist/portable/`.

When updating OpenRCT2, review the tag, source commit in `scripts/prepare-openrct2.sh`, platform asset hashes, Visual Studio project entries, plugin declarations and patch series together. See [patch maintenance](development-guide.md#58-change-the-c-patch).
