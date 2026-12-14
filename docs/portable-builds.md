# Portable test builds

These x86-64 test packages contain a patched OpenRCT2, Node 24, the bundled orchestrator and Stream Console, and the compiled plugin. No Node installation or compiler is required to run one. Gary and the commercial game files are separate.

## Try a package

Extract the whole archive into a writable folder. If downloaded as a GitHub Actions artifact, extract the outer ZIP first. On Linux, use `tar -xzf NeuroCoaster-linux-x64.tar.gz` to preserve executable permissions.

Edit the included `.env` to set `RCT2_DATA_PATH` to the folder containing your licensed Data, ObjData, Scenarios and Tracks directories. Alternatively, place those directories in the extracted `rct2` folder. Use `DEFAULT_SCENARIO` for an alternate scenario if Crazy Castle is unavailable.

Run `./NeuroCoaster` on Linux or double-click `NeuroCoaster.cmd` on Windows. Both start the offline demo and print a local Stream Console URL. For an external SDK server pass `watch` explicitly. Run the launcher with `help` for other commands. Windows uses the upstream GUI subsystem executable and console subsystem .com executable. Linux bundles shared game dependencies from the Debian or Ubuntu build host. The host still supplies glibc, graphics drivers, desktop services and a shell. Check BUILD.txt for the build baseline.

Keep `profile/`, `.env` and any benchmark output private. Extract upgrades separately and back up your saves first. Editing the portable profile has no effect on the checkout's default game profile.

## Build

On GitHub, once the workflow is on the default branch, choose **Actions → Portable test builds → Run workflow**. The manual workflow builds both platforms from the same pinned upstream commit and ordered patches. Each successful job uploads a test archive for seven days. It creates no tag or GitHub Release. People with read access to the repository may download artifacts. Review the [distribution checklist](maintenance-review.md#release-checklist) before sharing builds, including corresponding source, notices and dependency licenses.

For a local build use a fresh checkout, official Node 24 x64, npm, Git, curl and Python 3.10+ with its standard library. Install the native toolchain and dependencies listed in [the workflow](../.github/workflows/portable.yml). Run these commands at the project root.

```bash
npm ci
npm run build:plugin
```

- **Debian or Ubuntu x64** — run `bash scripts/setup-openrct2.sh`, then `bash scripts/build-openrct2.sh`. The packager resolves the native dependency tree with ldd and records package versions and notices using dpkg.
- **Windows x64** — use Git Bash and Visual Studio 2026 with the C++ desktop workload and Windows SDK. Run `bash scripts/portable/build-windows.sh`. The pinned upstream scripts invoke MSBuild and editbin. Use the matching Windows runner for validation.

Then run the following with Python 3.

```bash
python scripts/portable/package.py
python scripts/portable/smoke.py
```

The staging directory is new for every build. The packager verifies the upstream resource archive, copies selected resource directories and checks for native scripting markers. The bundled CLI resolves paths from its own location. The smoke test extracts the resulting archive under a path with spaces, runs the launcher, checks the native version, tests missing assets and plugin installation, and queries the local console. No licensed assets are required in CI. Test the real game and motor separately on a trusted desktop before release. Output goes under `dist/portable/`.

When updating OpenRCT2, review the tag, source commit in `scripts/prepare-openrct2.sh`, platform asset hashes, Visual Studio project entries, plugin declarations and patch series together. See [patch maintenance](development-guide.md#58-change-the-c-patch).
