# OpenRCT2 UI and motor coverage

Reviewed 13 December 2026 on the patched OpenRCT2 v0.5.7 Linux client. This covers the interface Neuro actually runs. Original RCT2 assets provide the scenarios and graphics. This survey makes no claim about the original Windows executable.

- The [native inventory](ui-inventory.md) starts from every C++ source file in `src/openrct2-ui/windows`. Use its index to find a window, its named widgets, unmapped symbols and named menu entries.
- The [control registry](window-audit.md) starts from the patch and describes each binding, page, associated action and automatic use.
- The [click sample](motor-clicks.json) records unique named gestures per passing exercise. See the [SDK reference](neuro-integration.md) for the choices actually offered to Neuro.

## What a viewer sees

[MotorStage](../packages/orchestrator/src/motor/motor-stage.ts) routes management, construction and area work. [Choreographer](../packages/orchestrator/src/motor/choreographer.ts) moves to a widget and clicks. With capture, the game handles pointer input. Without capture the motor can animate a press and call a widget handler. [UiOperator](../packages/orchestrator/src/motor/ui-operator.ts) also handles dropdown rows, text prompts, spinners and coordinate clicks. A successful gesture alone does not prove that the intended game action happened.

A flow can use the window, show a target and issue a command, or execute directly. If the stage is instant or unavailable, the director uses direct commands where supported. A window that fails to open, an unusable tool or a mismatched preview can trigger fallback mid-operation. A returned game refusal counts as a result. Some ambiguous operations have special handling, including roster reconciliation on hire and no automatic replay of paid refurbishment.

## Workflow map

| Windows and tools | How the motor uses them | Limits and evidence |
| --- | --- | --- |
| Toolbar, main view, dropdown, text input, error | [World sight](../packages/orchestrator/src/motor/world-sight.ts) checks the world target, moves or closes obstructing windows and changes view as needed. [Construction view](../packages/orchestrator/src/motor/construction-view.ts) restores underground state. Lists and menus use located screen positions. | Rotation and confirmation appear in the sample. Individual menu choices, text entry, camera focus and error recovery require separate evidence. A visible camera move can be a viewport command. |
| New Ride, Track List, Track Design Place | [Ride placement](../packages/orchestrator/src/motor/build-rides.ts) picks a category and grid cell, can choose a saved design, turns the preview and places rides and huts. | The build exercise checks flat placement and both huts. The courses exercise places Jungle Racers from a TD6. Mirror placement, filters and alternative entrances still need dedicated checks. |
| Ride Construction and Maze Construction | [Track builder](../packages/orchestrator/src/motor/ui-coaster-builder.ts) selects straight and curved track, grades, banking, lift, special pieces and brake speed. It checks the preview before placing. Mazes switch to a second widget table with build, move, fill and four relative directions. | The tunnel exercise checks placement, undo and replacement. The courses exercise covers maze construction, mini golf and boat hire. Maze fill and undo, inversions, speed changes and rotated multi-station examples need more coverage. The seat rotation spinner lacks keys. |
| Custom coaster draft | The [live director](../packages/orchestrator/src/director/live/coaster-drafts.ts) takes the New Ride and custom design route for station construction. The [draft session](../packages/orchestrator/src/coaster/session.ts) uses the stage for initial settings, tuning and commissioning. | The draft exercise checks a four-tile station through opening. Hidden controls, unsupported settings and large spinner changes can still fall back. Draft rollback, recovery and scrapping include direct batches. |
| Footpaths, bridges, queues | [Path placement](../packages/orchestrator/src/motor/build-paths.ts) selects the path or queue surface, tries the ground or bridge tool, sets direction and slope, and checks the result. A pinned placement can supply the exact height. | A manual queue direction that the bridge tool cannot reach goes direct to prevent early connections. Railings and area dragging lack a general workflow. The tunnel exercise verifies both decks and queue edges. |
| Path closures and edits | [Closure management](../packages/orchestrator/src/director/live/paths.ts) places banners, toggles No Entry and verifies the resulting network. [Guarded edits](../packages/orchestrator/src/director/live/path-edits.ts) highlight the tile and call the plugin for removal and reconnection. | The path exercise closes and reopens four gates. Preserve occupancy, reservation and identity checks if replacing the direct edits. |
| Rides, ride list, demolition and refurbishment | [Ride management](../packages/orchestrator/src/motor/management-rides.ts) opens the ride, switches tabs, changes names, prices, status, inspection, dispatch or train counts, and confirms destructive work. | Build and service exercises cover a subset. Refurbish and demolish share a prompt. Test both separately. Drafts use colour, mode, dispatch, speed and train controls where available. Add live tests for launch settings, coupled dispatch options and multiple trains. Music lacks a general management flow. |
| Staff, staff list, fire prompt and patrol size | [People management](../packages/orchestrator/src/motor/management-people.ts) hires, checks orders, selects staff, fires, picks up and drops. [Patrol strokes](../packages/orchestrator/src/motor/patrol-strokes.ts) group changed tiles by brush size for adding and erasing. | Patrol tests check both staff types and interruption. Pickup waits for landing and checks which employee the tool holds. Staff naming, uniforms and costume selection lack general SDK controls. |
| Guests and guest list | The people workflow opens a guest in the park, types a name or picks up and drops through the world. These choices depend on chaos mode. | The guest exercise verifies the pickup and exact drop tile. There is no guest row locator. Crowds, cancellation and restoring a held guest still need graphical checks. |
| Park, land rights, finances, research and new campaign | [Park management](../packages/orchestrator/src/motor/management-park.ts) uses the park entrance and admission tabs, rights brush, loan spinner, funding dropdown, focus boxes, campaign buttons and ride selector. | The land exercise buys land and rights. The finance exercise covers loans, admission, mixed research and advertising including a targeted voucher. Blocked campaigns still need a graphical check. Pause and game speed use console or director commands. |
| Clear Scenery, Land and Water | [Landscaping](../packages/orchestrator/src/motor/ui-landscaping.ts) sets square tool sizes, clearing toggles and floor style, clicks or drags, and checks the action log. | The grounds exercise checks land and water height, painting and the refusal to raise a path with furniture. Non-square paint uses a direct edit. |
| Scenery grid, furniture, signs and banners | Landscaping locates a researched object, scrolls and clicks its cell, checks selection, rotates, picks colours, repaints and sends a guarded world gesture. Sign windows edit text and remove objects. | The scenery exercise covers stacks, signs, banners and a mixed plaza. Furniture removal uses a guarded right click. The grounds exercise places and removes a bench. Check resize, obstructions and wrong-height rejection separately. Object filters and the separate scatter dialog have no full workflow. |
| Map, news, bottom panels, ticker and notifications | Map and news have a few named widgets. Reports use world data. Idle presence moves the pointer without activating a control. | No general workflow for clicking through message subjects, locating lost guests from a list, map overlays or notification options. Do not count a report as menu navigation. |
| Title, scenario picker, load/save, design management, options, audio, shortcuts, themes, network, editor, debug and cheats | The launcher starts a scenario or save. Operator settings and tooling cover other setup tasks outside park play. | These screens appear in the inventory. Keep file operations, host settings, multiplayer, cheats and editing separate from gameplay choices. |

## Findings and fixes

1. **Handyman pickup.** Native input logging showed that a newly hired handyman could still be falling when the motor saw an enabled Pickup button. Landing temporarily disabled it during cursor travel. Both mouse events hit the right widget while disabled, so the handler never ran. The patched window snapshot now treats falling, held and otherwise ineligible staff as unavailable. The motor checks the active staff tool and employee ID before clicking and after a missing receipt. Three consecutive cleanup runs and a fourth in the full sweep cleared six targets each with direct execution blocked. The sweep verified alternating pickup and drop actions for the same employee.
2. **Custom coaster construction.** The [draft exercise](../scripts/test-draft-motor.ts) checks native ride creation, four station placements, naming, colour and lift changes, path work and status changes. Crosswind opened with one direct action for a third vehicle colour absent from this ride's window. The exercise rejects any other direct batch action.
3. **Banner identity.** The patch checks the live banner record. Only a path banner exposes `sign.no_entry` at index 5 and `sign.remove_banner` at index 6. Wall and large scenery signs expose `sign.remove_sign` at index 5. The path exercise closed and reopened four gates with direct execution blocked. The scenery exercise also covered ordinary signs.

## Additional graphical checks

The four exercises below run the patched graphical client offscreen. They block direct batch execution after fixture setup. Each checks pointer release and tool cleanup after settling the stage. Game receipts include internal actions. The tests compare the relevant arguments and use fresh state to verify the outcome where available.

| Exercise | Checks |
| --- | --- |
| [Grounds](../scripts/test-grounds-motor.ts) | Raise and lower one land tile and one water tile, check all eight neighbours, paint sand and compare the repeat quote with the neighbouring tile. A held brush can repeat on the same square at zero cost. Place a bench, query a prohibited land edit and remove the bench while preserving path edges. Compare actual costs with the game's quotes. |
| [Guest](../scripts/test-guest-motor.ts) | Pick up a guest and move them to a reachable zone. Compare the guest ID, free pickup and placement, exact planned tile and height, and subsequent position allowing for walking. The original motor added another half tile to an already centred guest destination. The fix centres both tile origins and positions within a tile. The staff cleanup exercise also passed after this change. |
| [Finance](../scripts/test-finance-motor.ts) | Change the loan and research budget while retaining a three-category selection. Check the admission fee in Factory Capers, a three-week park campaign in Crazy Castle and a two-week ride voucher in Infernal Views. Compare campaign prices with quotes and the voucher with the selected ride ID. |
| [Courses](../scripts/test-courses-motor.ts) | Open a maze, a mini golf course, a boat dock and the Jungle Racers TD6. Check piece positions for generated layouts, the design anchor for TD6, an occupied track tile, both huts and the path and queue layers. Reconcile the reported price with receipts, counting the TD6 placement once because it includes nested construction. TD6 train settings now use the ride window and skip values already selected. |

### Intentional direct edits

[Management tests](../tests/management.test.ts) isolate a rectangular paint request that cannot be expressed by a square brush. It must issue exactly one direct command with the original bounds. [Path access tests](../tests/path-access.test.ts) check the separate guarded plugin route for section removal and fence reconnection. They verify the presented target, retained banner and geometry checks, retry after occupancy refusal, reservation and cost rejection, edge protection and highlight cleanup. These use test doubles for the edits and do not contribute native click coverage.

## Optional control decisions

| Control | Decision |
| --- | --- |
| Ride appearance | Retain the existing `color_theme` on `choose_site` and `finish_coaster`. Ordinary builds now use the same colour controls as custom drafts. The motor selects the scheme-zero channels available for that ride. Missing channels can still use direct configuration. Keep individual swatches and per-car editing out of the SDK. |
| Music | Defer. The window has a toggle and style menu. A useful choice needs a list of styles supported by that ride and a way to check its current selection. Leave playback to the park and operator for now. |
| Railings | Keep automatic selection. The [style resolver](../packages/orchestrator/src/director/live/footpath-style.ts) uses the first loaded railing object for modern path plans. The motor does not select or verify the railing dropdown. Check agreement between the preview and plan before offering a style choice. |
| Map and recent messages | Retain park reports and camera focus. A position on the map or the subject of a news item needs a reliable target before the motor can follow it. The existing window keys provide neither a message-row locator nor a mapping from map pixels to park tiles. No additional navigation action. |

## Repeat the sweep

From a configured checkout with the pinned patched source and graphical build, supply a local save with reachable litter and large unbalanced automatic patrols. The recorded recovery tests used Crazy Castle in October of year 3. Use a separate profile from normal play. The runner uses its own test directories and SDL's dummy display.

```bash
bash scripts/sweep-motor.sh /path/to/recovery.park
npm run audit:ui -- --record
npm run audit:ui -- --check
npm run check:docs
```

The runner tries all fourteen cases and publishes a new local trace only if every case passes. Check its exit status before recording. Review changed samples before committing. The stored sample combines the previous passing sweep with the four new exercises and a fresh cleanup run. Use `npm run audit:ui` without recording to rescan native code against the stored sample. Run `npm run audit:windows` after editing registry entries.

The scanner checks named widget and menu symbols in the pinned window sources, including shared and numeric bindings. It does not enumerate every dynamic list row, generated tab, plugin window, shortcut, context menu, drawing primitive, locale or conditional state. The trace captures successful named widget gestures. It misses separate hover and press sequences, dropdown choices, world clicks and drags. Treat these counts as an inventory, never a percentage of gameplay completed.
