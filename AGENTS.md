# Neuro Coaster agent handoff

Neuro Coaster lets Neuro-sama run a RollerCoaster Tycoon 2 park through the Neuro SDK. The director translates choices into plans, and a visible cursor operates patched OpenRCT2. Give the player creative control while keeping the choices understandable and the consequences visible.

## First session on Fedora WSL2

This project was developed on WSL before the cloud playtests. Expect an existing checkout, game installation and toolchain. Start in the Linux checkout and inspect them before installing anything.

```bash
git status -sb
git log -3 --oneline
node --version
npm run doctor
```

- The cloud gameplay baseline is `530035f`, following `1ba04b6`. To sync an existing checkout, fetch `origin` and compare `git log --oneline --left-right HEAD...origin/master`. With a clean local `master` and a request to sync, use `git merge --ff-only origin/master`. Inspect divergence before reconciling histories. Preserve local commits, edits and untracked files.
- Node 24 matches CI. See [README](README.md#prerequisites) for setup. Keep the existing licensed game files. `RCT2_DATA_PATH` points at the parent of `Data`, `ObjData`, `Scenarios` and `Tracks`. Some tests use both expansions.
- Check which GUI and CLI binaries the doctor selected. Local overrides can mask a new build. The extracted AppImage supplies runtime data and declarations. The patched engine supplies the native motor and scratch simulator. If the old patched tree conflicts, inspect `git -C vendor/openrct2-src status` and preserve local edits before replacing it.
- For a first graphical check, confirm WSLg has a display, then use `npm run demo:coaster`. Verify rendering, cursor and sound locally. Cloud desktop settings, paths and secrets do not carry over.

## Where to work

Read the relevant parts of the [development guide](docs/development-guide.md) and [contribution guide](CONTRIBUTING.md). Check current code and tests when older surveys describe previous behavior.

- `packages/orchestrator/src/director/` owns action schemas, validation, queues, forced choices and feedback. Follow an action from registration through its handler to the live implementation and presenter. See [SDK integration](docs/neuro-integration.md).
- `world/`, `solver/` and `coaster/` under the orchestrator hold observations, planning and draft logic. Keep planning separate from execution. Respect the import boundaries tested in `tests/layering.test.ts`.
- `stage/` and `motor/` execute plans. `packages/plugin/src/` runs inside OpenRCT2. `packages/protocol/src/` defines shared wire types and engine constants. Keep [IPC documentation](docs/protocol.md) and both endpoints in sync.
- Native changes belong in `openrct2/patches/` against the version in `openrct2/PIN.txt`. Changes only in the ignored vendor checkout will be lost. Rebuild with `./scripts/build-openrct2.sh` after patch changes and `npm run build:plugin` after plugin changes.

## Design and debugging conventions

- Keep choices compact and stable within a mode. Re-registering actions can cost latency. Omit irrelevant advice, empty report sections and redundant zeros. Preserve meaningful zero values such as a depleted balance or zero progress toward a goal.
- Normalize unambiguous malformed inputs quietly. Protect stale menu and step IDs. Never guess a destructive target. Preserve successful work when a secondary operation fails, such as a name collision after construction.
- Separate acknowledgement, execution, confirmed game state, completion and the next prompt. Check queued successors, reconnects and duplicate forces. An agent with auto-act off depends on a reliable wake-up. Periodic briefs use estimated outgoing tokens. Pause reminders use real time. Respect operator-owned pauses.
- Prefer information a human player could observe. See the [information access audit](docs/information-access-audit.md). Engineering is the default coaster simulator exception. Assisted uses the same safety checks and offers qualitative feedback. Keep predicted ratings distinct from measured results.
- Use GameActions for mutations. Preserve agent attribution, map invalidation and multiplayer reservations. Money is in tenths of a dollar internally. Keep tile coordinates, world coordinates and height units distinct.
- Keep the code free of residue. Remove a guard or fallback in the change that removes its cause. Keep test needs in stubs and fixtures. Export only what another file imports. Comments say why, and history goes in the commit message. See the [code sweep retrospective](docs/code-sweep-retrospective.md).
- For visible actions, exercise the native windows, tools and cursor. Verify actual action arguments, costs, affected tiles, tool cleanup and any direct fallbacks. Check underground visibility and camera restoration. Use larger patrol brushes where they fit the exact mask. Leave human-like timing polish for a coordinated motor pass.

## Verification and playtests

- Start with a focused regression. Run `npm run check`, `npm run check:docs` and `npm run test:offline` as appropriate. The full `npm test` suite starts real games. Use separate ports and user directories. On constrained machines, rerun failing live tests serially and inspect the error before attributing it to startup time.
- Headless tests verify game behavior. Graphical tests verify native interactions. See [UI sweep](docs/ui-sweep.md). The motor helpers use an isolated SDL display by default. Pass `--visible` for a watched motor test. Use `npm start -- watch --mock` for an offline GUI run.
- Gary is an optional proxy for finding SDK and motor bugs. For an authorized paid test, check the local Gary release and private profile, start `./scripts/gary.sh`, then `npm start -- watch`. The helper targets OpenRouter GLM 5.3 on port 8000 with auto-act off. Confirm the active model, context and budget. Keep keys, profile databases and logs private.
- For autonomous tests, give the player only the SDK schema and messages. Keep observer diagnostics separate. Avoid nudges, speed changes or scripted decisions unless requested. Record scenario, date, objective, rating, decisions, failures and interventions. A Gary run cannot establish how Neuro herself will behave.
- Prioritize reproducible bugs over speculative agent evaluations. Report concrete examples, what was verified and what remains uncertain. For watched runs, provide progress and screenshots when requested. Preserve a useful save before restarting.

## Handoff snapshot at 530035f

- All 44 coaster families have a custom construction path. [Compatibility guide](docs/coaster-compatibility.md) lists remaining piece limits. Reverse Freefall and Air Powered Vertical use launch towers. Heartline Twister uses reversing transfers. These choices build one undoable section. Test with `node --test tests/coaster-compatibility.test.ts` and `node scripts/test-special-coaster-motor.ts`.
- [Lucky Lake](docs/lucky-lake-retrospective.md) ended its test window in progress at 1,647 of 2,100 guests and rating 990. The Year 5 save was exported separately. The later fixes added longer gentle descents, immediate drop measurement, clearer homeward guidance and less patrol repainting. A fresh sustained run can measure the effect. The old save retains the originally built rides.
- Useful follow-ups include checking stale mechanic dispatches, measuring live patrol time and reducing redundant progress messages while preserving wake-ups. Consult the [completion audit](docs/action-completion-audit.md), [report audit](docs/report-audit.md) and [scenario survey](docs/scenario-readiness.md). These are leads for future work, not instructions to launch a paid session.

## Public repository hygiene

Keep proprietary game data, saves, exported designs, private traces, credentials and local profiles outside Git. Review staged changes and author identity before committing. Keep local work, pushing and tagging releases separate. Update relevant guides and surveys when behavior changes.
