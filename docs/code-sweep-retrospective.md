# Code sweep retrospective

In December 2026 the whole repository was read file by file, from the wire protocol up to the documentation, looking for dead code, leftovers of fixed bugs, comments that no longer helped and repeated work. This page records what turned up, why it had built up, and what now keeps it from building up again. The sweep was about forty commits on the `code-sweep` branch. The packages lost about 580 lines net while some ten real bugs were fixed and two things were added for the player: her saved designs appear in the prebuilt menu, and a draft coaster's report says where it crashes or is blocked.

## How the sweep ran

1. A baseline: every check and the full live suite, so later failures could be blamed on the sweep.
2. A mechanical pass for exports nothing used.
3. Eight reading passes in dependency order: protocol and plugin, world, solver, coaster, motor, director, session and console, native patches and scripts, then tests.
4. The guides, checked against the code.

Clean-up commits did not change behaviour. A bug found on the way got its own commit and a regression test. Anything that changed what Neuro reads was put to the maintainer first.

## What turned up

### Code that was never reached

- **Unused exports and helpers** in every layer: session and client accessors, motor methods, coaster and solver helpers, a launcher option and a shutdown flag.
- **Wire fields nobody read.** The plugin sent duplicate and unread fields and the protocol declared some that were never sent. Protocol v21 carries only what is read.
- **Guards for a game that no longer exists.** The plugin accepts exactly one native motor version, so the orchestrator's version comparisons were always true, and the fallbacks behind them could not run. The live engine checked whether its client had methods that every client has. An old save record format was still parsed.
- **Production code that existed for a test.** A cancel path, a planner entry point and a mock option were reachable only from tests. One guard in the construction view existed because a test stub lacked a method.

### Bugs hiding behind the clutter

Reading every line found faults that no test had exercised:

| Fault | Effect |
|---|---|
| Launch speed was sent in mph, and the game counts in units of 9/4 mph | 25 mph launched at 56, and 50 was refused on most rides |
| The design parser looked for block brakes under another piece's number | Block brakes were built at speed 30 where the game uses 2 |
| A timed-out map read had already cleared the list of changed areas | The cached map stayed stale until something else touched those tiles |
| Socket readers decoded each chunk separately | Multi-byte text split across chunks was corrupted |
| A design built piece by piece skipped departure rules, waiting times, lift speed and circuits | Those settings applied only when the game placed the design itself |
| The parallel station menu multiplied the runway length by twenty | The menu showed a wrong count of clear tiles |
| An unchanged ride price was still sent | A needless game action |
| The benchmark kept its own rule for a connected ride | It failed a valid point-to-point ride |
| The console's cursor-speed slider stopped at 3 | The configured maximum of 4 was out of reach |

Two of these came from a number with no name or unit attached: a track piece number and a speed.

### The same thing written several times

- Area scanning, scenery footprints, paint flags, map and path helpers and timing helpers each had several copies across the world and solver code.
- Seven live tests launched the game by hand with the same twenty lines. They now share `withHeadlessGame`.
- The native patches carried duplicate helper functions.
- The live engine's sentences to Neuro were spread over sixteen files. They are now in `director/messages.ts` beside the rest, with the wording unchanged.
- Track pieces, heights and engine constants appeared as bare numbers. They now have names.

### Comments and documents that told the project's story

- Comments described how a line came to be: which phase added it, what it replaced, which bug it answered. Where the reason still held, the comment now states the reason. The rest went.
- Guides carried phase tags, version-history paragraphs, items marked as planned and names of designs that were never built.
- Four phase plans described intentions, not results. [How the project was built](history.md) replaces them.
- Test files were named for the session that wrote them, such as `polish` and `tactics`. They are now named for what they test.

### Documents and lists that had drifted

- The SDK reference described a breakdown choice the code no longer offered, and the development guide described an older terraform report.
- The offline test list in `package.json` was written by hand and named 18 of 54 test files, so most tests that need no game never ran in CI.
- Two scripts used the same port.

## Why it built up

Most of the code was written by AI agents in long sessions, each one aimed at the next failing test or playtest. That way of working leaves a recognisable residue:

1. **Fixes were added and never taken back.** Each bug got a guard or a fallback. When the cause was later removed, the guard stayed, because nothing fails when a guard is unnecessary.
2. **Source bent to fit a test.** When a stub lacked a method or a test needed a shortcut, the production code grew a branch for it.
3. **Everything was exported.** An export costs nothing when it is written, and afterwards nobody can tell whether it is in use.
4. **Writing a helper was quicker than finding one.** A session that did not know a helper existed wrote another.
5. **The session's own history went into comments and guides.** "Now", "previously" and "phase 3" mean something to the session that wrote them and nothing to the next reader.
6. **Numbers went in bare.** An engine constant typed as a literal carries no unit and no name to search for.
7. **A document was written once.** Nothing connected a guide's sentence to the behaviour it described, so the two moved apart.
8. **Passing tests ended the session.** Nobody read the code that the tests did not reach.

## What stops it coming back

Checks that run in CI:

| Check | Catches |
|---|---|
| `npm run audit:exports` (new) | A function, class, constant or enum exported from a package and used by no other file |
| `npm run test:offline` (changed) | Runs every test file and skips only tests marked `needsGame()`. 354 tests run without the game, up from 165. A new offline test is included without anyone listing it |
| `npm run check` | Unused locals, parameters and imports, through the strict compiler settings |
| `npm run check:docs` | Broken links and headings, SDK actions and arguments, IPC rows and the protocol version in the guides |
| `tests/layering.test.ts` | Imports that cross the layer boundaries |
| `npm run audit:source` | Reports the largest functions and exact duplicate bodies for review. It fails nothing |

Habits that no check enforces, for people and agents alike:

- When a fix removes a cause, remove the guards that answered it in the same change.
- Keep test needs in the test: extend the stub or the fixture, and leave the source alone.
- Search for a helper before writing one, and export a name only when another file imports it.
- A comment says why the code is the way it is. How it got there belongs in the commit message.
- Give an engine number a name and a unit where it enters the code.
- When behaviour changes, change the guide in the same commit. A guide describes the present. Dated findings go in an audit or a retrospective.
- A sentence Neuro reads goes in `director/messages.ts`.

## What nothing checks yet

- The export check compares names, so a same-named identifier elsewhere hides a finding, and it ignores types.
- `check:docs` covers names and top-level arguments. Nested payloads, defaults, quoted numbers and prose about behaviour still need a reader.
- `docs/ui-inventory.md` is generated, and its `--check` needs the patched source tree, which CI does not have.
- The dated audits ([reports](report-audit.md), [information access](information-access-audit.md), [action completion](action-completion-audit.md), [scenarios](scenario-readiness.md)) and the two playtest retrospectives were not verified line by line. Read them as observations from their dates.
- The test pass read the helpers and the flagged files closely and swept the rest by title, setup and ports.
- Two live tests fail now and then on a loaded machine and pass when rerun alone: the Twin-Neuro session in `tests/multiplayer.test.ts` and the daily brief in `tests/park-awareness.test.ts`. The cause is not known. The second has 55 seconds for 15 game days, which may be too little under load.

## Left as it is

These were looked at and kept, with the reason:

- **Validation replies still inline** in `director/action-handlers.ts` (about 72) and `director/park-director.ts` (about 11), along with the planners' reasons for a missing site. Move them to `messages.ts` as each action is next changed, and check the exact wording against the SDK schema when doing so.
- **Three copies of the dropdown gesture** in the motor and a second `pieceKey`. Each copy differs in what it waits for. Merging them belongs with the planned pass over motor timing.
- **The identical timer start** in the camera and presence directors. They have separate lifetimes. Share a scheduler if either grows retries or cancellation.
- **Native API that the orchestrator does not use**: the `moveId`, `panId` and `widgetPressed` fields of the motor state, the `left` and `top` form of `panTo`, and several simulator fields. Removing them means a native rebuild for no change in behaviour.
- **`scripts/sweep-motor.sh` omits** the mechanic and special-coaster exercises. Run those two by hand.
- **Large entry points**: the coaster draft session and the park director remain the biggest files. They keep live mutation and recovery together on purpose. If they grow, separate ride opening from drafting and event detection from reporting.
