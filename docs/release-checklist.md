# Release checklist

Work through this before changing the repository's visibility or publishing a build. The local checks cannot see the hosted repository, so step 3 has to be done there.

1. **Review attribution before distribution.** Neuro Coaster uses [GPLv3 or later](../README.md#license). Confirm the rights to all contributions. [OpenRCT2's licence statement](https://github.com/OpenRCT2/OpenRCT2/blob/v0.5.7/readme.md#6-licence) specifies GPLv3 or later. Preserve applicable notices and review obligations for the patches and any binary distribution, including corresponding source. Keep commercial game files out of releases.
2. **Check contributor identities.** Check the author and committer fields privately with `git log --all --format='%an <%ae>%n%cn <%ce>' | sort -u`. Decide whether those identities should be public before publishing. Future Git settings leave old commits intact. Coordinate any history changes with collaborators.
3. **Review the hosted repository.** Verify the intended default branch contains the reviewed work. Inspect remote-only branches and tags, release attachments, issues, pull requests, Actions logs and artifacts for private information or assets. Check repository permissions and enable available secret scanning and push protection.
4. **Harden remote control.** The [console](../packages/orchestrator/src/console/server.ts) defaults to loopback, requires a token for remote binds and checks browser origins on HTTP and WebSocket requests. Repeat the [console tests](../tests/console-camera.test.ts) after changing these boundaries. Keep IPC local, use encrypted transport for remote access and protect token-bearing OBS URLs. The optional Gary helper copies a complete preferences database. Review `GARY_DIR` and `GARY_SEED_STORE` before use.

## Checks to repeat on the release candidate

- Review the tracked file names for commercial game data, saves, split uploads and a local `.env`. Run Gitleaks over the whole history with `--log-opts="--all" --redact`, and `npm audit`.
- In a fresh clone without game files, run the [checks without game files](../CONTRIBUTING.md#checks-without-game-files). CI runs the same list.
- Apply the native patches in order to the tag in `openrct2/PIN.txt` and compare the result with the tree the binaries were built from. `npm run doctor` checks the local tree and binary timestamps.
- Before packaging a binary, rebuild from clean sources on a machine with a licensed installation, then run the full `npm test` suite and the [graphical sweep](ui-sweep.md).

See the [contribution guidelines](../CONTRIBUTING.md) and [private reporting](../SECURITY.md).
