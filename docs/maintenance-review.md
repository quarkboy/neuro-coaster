# Maintenance and publication review

Reviewed 13 December 2026 against OpenRCT2 v0.5.7 and IPC v19. This is a snapshot of the working tree, including new files still awaiting commit. Recheck the release commit before changing repository visibility.

## Before making the repository public

1. **Decide on licensing.** The root has no license file. Choose terms for the project's own code and document third-party notices. The patches modify GPLv3 OpenRCT2 source. Review the upstream licence and preserve applicable notices and source obligations, especially if distributing binaries. Keep commercial game data out of releases.
2. **Review history and identity.** The 15 reachable commits contained two author email addresses outside GitHub's private noreply service. Decide whether both are intended to be public. Changing future Git settings leaves old commits unchanged. A filename scan found no commercial game archives, saves or local `.env` in reachable history. A limited search for common private key and provider token patterns found no matches. Run a dedicated secret scan over all refs and the final staged files. Review release attachments and logs separately.
3. **Check the proposed tree.** Use `git status --short`, `git diff --cached --stat` and `git diff --cached --check`. Include new source modules, helpers, documentation and tests. Exclude `vendor/`, `run/`, profiles, credentials, saves, screenshots containing private information and split uploads. Ignore rules have no effect on files already tracked.
4. **Keep service access private.** Leave game IPC and the console on loopback. A remote console without `CONSOLE_TOKEN` only warns and allows unauthenticated control. Use encrypted transport and keep token-bearing OBS URLs private. The CLI prints a placeholder. The optional Gary helper copies a complete preferences database on first launch. Check `GARY_DIR` and `GARY_SEED_STORE` before using it.
5. **Verify from a fresh checkout.** Start with the offline checks below. Then follow the [setup instructions](../README.md) with a licensed local installation, run the full suite and exercise the patched graphical client before distributing a build.

## What changed

The initial inventory covered 206 TypeScript files across the packages, scripts and tests. After the initial splits and new tooling the scanner found 5,186 function bodies in 216 files. The follow-up below brought the inventory to 221 files and 5,248 function bodies. The review also covered the shell launchers, native patch series, self-test, package configuration and Markdown documentation. The function sizes below count nested functions and template strings. They measure how much code a reader has to navigate, not execution cost.

| Entry point | Lines before → after | Responsibility moved |
| --- | ---: | --- |
| `renderConsoleHtml` | 916 → 173 | Styles, client setup, panels, rendering and OBS overlay. Compared both rendered pages byte for byte. |
| `planDecorateArea` | 449 → 303 | Site survey and composition planning. Preserve deterministic choices across budget queries. |
| `createMultiAgentSession` | 377 → 286 | Single and shared sessions now share IPC setup, registration, stage selection and motor status. Spotlight changes use one ownership path. |
| `findPath` | 353 → 239 | Initial and subsequent search steps share flat and sloped transitions. |
| Coaster `finish` | 232 → 62 | Closure, safety, access and opening. Manual and automatic track placement share rollback handling. Operating mode validation has its own module. |
| `formatInspectReport` | 232 → 50 | Topic-specific formatters. |

The live tunnel test and graphical motor exercise share a terrain fixture. The mock SDK server removes timed-out waiters and reports recent message types. The test command uses two workers to limit competition between game instances.

## Follow-up on the first two priorities

| Entry point | Lines before → after | Responsibility moved |
| --- | ---: | --- |
| `coaster/session.ts` | 1,572 → 1,125 | [Draft history](../packages/orchestrator/src/coaster/draft-history.ts) builds the next state without changing the current one. [Draft options](../packages/orchestrator/src/coaster/draft-options.ts) plans against one revision. The session retains live edits and commits the new revision only after placement succeeds. |
| `director/park-director.ts` | 1,263 → 1,017 | [Menus](../packages/orchestrator/src/director/menus.ts) owns mode changes, forced decisions and the pause it requested. [ActionQueue](../packages/orchestrator/src/director/action-queue.ts) separates acknowledgement order from game writes and tracks concurrent reports. |

The [draft tests](../tests/polish.test.ts) inject partial placement, undo and automatic closure failures, verify the retained track and retry. The [director lifecycle tests](../tests/director-lifecycle.test.ts) cover failed writers, reports during construction, cancellation during auto-pause and cleanup with a pre-existing pause. The SDK tests still exercise stale IDs and reconnects through the public director API.

Both entry points remain large. Keep live mutation and recovery together. If more work accumulates, consider separating ride opening from drafting and park event detection from reporting.

## UI motor follow-up

The source audit now covers 231 TypeScript files and 5,270 function bodies. These figures measure the size of each entry point. The extracted workflows still contribute to total source size.

| Entry point | Lines before → after | Responsibility moved |
| --- | ---: | --- |
| [ui-management.ts](../packages/orchestrator/src/motor/ui-management.ts) | 1,035 → 219 | Ride, people and park windows each own their interaction sequences. Management keeps ordered batches, fallback and cancellation. |
| [ui-builder.ts](../packages/orchestrator/src/motor/ui-builder.ts) | 1,020 → 258 | Ride placement and footpath construction own separate tool state. The builder keeps capture, dispatch and cleanup. |

Both workflows share list targeting. Flat rides now reuse ride window controls for the supplied name, price and opening. Newly hired staff wait for the pickup control to become available. The [lifecycle tests](../tests/management.test.ts) check early fallback and repeated cleanup after a new build takes control.

Thirteen graphical exercises share a [launcher](../tests/helpers/motor-session.ts). The [build check](../scripts/test-build-motor.ts) rejects direct fallback throughout a flat ride build. The maintenance check keeps a separate SDK session to test interruption. See the [development guide](development-guide.md) for fixtures. These exercises sample specific tools and parks. Review cursor movement on a visible desktop when changing gesture timing.

## Scenery, routing and simulation follow-up

| Function | Lines before → after | Responsibility moved |
| --- | ---: | --- |
| `planDecorateArea` | 303 → 218 | [Site survey and layout](../packages/orchestrator/src/solver/scenery-sites.ts), existing decoration edits and bounded pose selection. [Live quotes](../packages/orchestrator/src/director/live/decoration-budget.ts) recheck the same proposals under a spending cap. |
| `findPath` | 239 → 150 | Doorstep connections and start ramps have a separate initializer. [Path scoring](../packages/orchestrator/src/solver/path-scoring.ts) owns the distance field and costs. |
| `findReturnToStationPath` | 197 → 167 | [Return routing](../packages/orchestrator/src/coaster/router.ts) separates buried track costs and final reconstruction from search expansion. |
| `analyzeCoasterSimulation` | 226 → 36 | [Diagnostics](../packages/orchestrator/src/coaster/diagnostics.ts) run in fixed order and share trim eligibility and vertical force reporting. |

A one-time comparison of 568 serialised results from five suites matched byte for byte across the split. This covered 109 scenery plans, 227 paths, 100 queues, 126 return routes and six analyses. The [solver tests](../tests/coaster-solver.test.ts) also check simultaneous force warnings, fix numbering and filtered recommendations. The native simulator itself is unchanged.

The [UI sweep](ui-sweep.md) documents the staff landing race, custom coaster commissioning, banner controls and remaining direct actions.

## Remaining work in priority order

| Area | Next change | Regression checks |
| --- | --- | --- |
| Action registry and wording | Keep the handler table searchable. Move repeated validation replies and diagnostics to named formatters as those actions change. | Check exact wording and the SDK schema together. |

The remaining exact duplicate of at least 150 characters at review time was the short timer startup in the camera and presence directors. Both have independent lifetimes. Share a scheduler if retry, error handling or cancellation policy grows. The scanner compares complete body text, so renamed, reformatted or partially repeated blocks still need review.

## Guide and survey checks

- The [development guide](development-guide.md) describes the layer boundaries, four modes, coordinate and money units, stage cleanup and rollback limitations. Strict compilation and the layering test enforce part of this. Successful tests cannot prove every failure path restores state.
- The [SDK reference](neuro-integration.md) and [IPC reference](protocol.md) track the runtime tables. Automated checks cover names, top-level SDK argument presence, IPC version, local Markdown links and the generated [window audit](window-audit.md). Check nested payloads, defaults, conditional permissions and actual UI behavior manually.
- The [coaster survey](coaster-compatibility.md) covers 44 pinned type definitions. The [scenario survey](scenario-readiness.md) separates opening checks for 57 parks from nine verified wins. Neither a type definition nor an opening check establishes a complete playthrough. Refresh the evidence after changes to vehicle eligibility or objectives.
- Phase plans, the [information audit](information-access-audit.md) and [retrospective](crazy-castle-retrospective.md) preserve historical observations. Follow their status notes and the current references when extending the code.
- The AppImage installer checks the release SHA-256 before extraction. A clean copy passed the offline checks, rejected a damaged cache entry and extracted the verified v0.5.7 AppImage. All seven native patches applied in order to a temporary index at the pinned source revision. `doctor` checks the local tree and binary timestamps. GUI-only changes do not require relinking the headless CLI.

## Repeatable offline checks

After `npm ci`, these checks need no game installation. The full `npm run check` additionally needs the AppImage's plugin declarations.

```bash
npm run check:docs
npm run audit:source
node_modules/.bin/tsc -p tsconfig.json
npm run build:plugin
node --test tests/layering.test.ts tests/wording.test.ts
```
