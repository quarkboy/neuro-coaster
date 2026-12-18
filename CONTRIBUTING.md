# Contributing to Neuro Coaster

Use Linux and Node.js 24 for the same environment as CI. Open a branch from `master` and keep each pull request focused on one behaviour. Read the [development guide](docs/development-guide.md) for architecture, message style and engine conventions.

## Checks without game files

```sh
npm ci
npm run check:docs
npm run audit:source
npm run audit:exports
node_modules/.bin/tsc -p tsconfig.json
npm run build:plugin
npm run test:offline
```

The [CI workflow](.github/workflows/ci.yml) also downloads the pinned OpenRCT2 scripting declarations for the plugin type check, scans Git history with Gitleaks and checks dependencies with npm audit. Update the declaration checksum alongside an OpenRCT2 version change. The offline suite runs every test file and skips the tests marked with `needsGame()` from `tests/helpers/needs-game.ts`. Give that marker to any test that starts OpenRCT2 or reads the licensed game files. A test that needs the game without the marker fails in CI.

## Gameplay changes

Follow the [setup instructions](README.md#prerequisites) with your own licensed game data. Run `npm run check`, `npm run doctor` and `npm test`. For native controls, repeat the [graphical sweep](docs/ui-sweep.md). Update the relevant documentation and include regression tests.

Describe the symptom, expected behaviour, scenario and checks you ran. Mention any checks you could not run. Leave game files, exported designs, saves, private logs, credentials and local profiles out of commits and issue attachments. Check your Git author email before publishing.

Contribute only material you have permission to share under the [project licence](README.md#license). Follow the [security policy](SECURITY.md) for sensitive reports.
