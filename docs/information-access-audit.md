# What Neuro can know

The evidence and recommendations below describe the December 12, 2026 working tree before the changes, based on `cf1a51d` plus local changes at IPC v15.

## Current scope

The current [IPC reference](protocol.md) covers the patrol policy, guarded path edits and aggregate navigation reports. The latter expose counts and named destinations. Path removal checks occupancy locally. Engineering remains the default simulator setting. Both modes share safety and placement checks. Assisted feedback does not remove information already sent. The historical file positions below refer to the original review.

## Implemented policy at IPC v16

- **Coasters.** Engineering is the default gameplay exception. Assisted shares the solver, choices, fixes and safety checks and gives qualitative feedback. Change the setting live in **Stream Controls → Coaster simulator**. It changes future feedback, including the current choice on reconnect. It cannot erase past observations.
- **Cleaning.** Report all visible litter right away. Track persistence from the first observation with a 4,096-tick window chosen for this planner. The plugin uses the creation tick only to detect recycled entity IDs. It exports an opaque identifier and observed duration. Ties in emergency cleanup favor busier 8×8 patches. Unobserved age and the rating penalty stay private.
- **Guests.** Count each guest mentioning lost, unable to find a ride or unable to find the exit once. Use the displayed bars for approximate need bands. Hunger and thirst start at 70%, toilet at 60%, nausea at 55% and low energy at or below 25%. These thresholds are planner choices. A low bar does not establish a cause.
- **Park.** Keep tested ratings, current weather, the four-week closure warning and ordinary breakdown and crash announcements. Omit hidden scenery scores from planning and feedback. Site fit and traffic are planner indices. Keep route search, construction queries, ID-based targeting and patrol calculations.
- **Verification.** A repeat headless survey of the October Y3 save captured 21 SDK frames. The reports showed 74 visible items and zone 19 as the worst cluster on first observation. The rides report retained The Royal Mutiny’s published excitement of 2.17. No raw scenery bonus, exact litter age or penalty appeared.

## Decision rule

Allow anything a player can see in normal OpenRCT2 play, including information available by opening windows or changing the view. Allow aggregation, memory, arithmetic and hypotheses based on those observations. A player can use a spreadsheet and remember previous visits. Treat an internal flag, hidden formula or advance simulation as an exception even if it is exposed by the plugin API.

Apply that rule to **what Neuro is told and what her helpers choose**. If two parks look identical to a player but a hidden field changes the ranked menu, highlighted target, warning or automated action, the helper uses privileged information. An internal ID used solely to click the right object has a much smaller gameplay effect.

## Evidence

I launched a disposable headless copy of Crazy Castle from October Y3 and recorded the frames sent to a local mock Neuro server. The director registered 23 actions with chaos disabled. The opening brief and first page of all nine report topics were captured. Examples from that run include:

| SDK observation | Assessment |
| --- | --- |
| 1,690 guests, rating 806, targets 1,500 and 600 by October Y4 | Visible objective and park data, plus arithmetic |
| 74 pieces of litter, 57 old, penalty 228, worst zone 19 | A visible mess plus privileged timing and scoring |
| 4 lost, 485 hungry, 25 tired | A hidden state test mixed with thresholds on guest bars |
| The Royal Mutiny had excitement 2.17 and a scenery bonus of 0.12 at 10/47 | Displayed ride rating plus a hidden component |
| 716/716 guest-accessible tiles covered, 14 shared | Computed from paths, signs and patrol masks |
| 18 tiles behind a proposed pair of signs | A graph prediction about access. Actual guest choices may differ |

I also reviewed the earlier Crazy Castle SDK log. Among 487 context frames, 45 forced prompts and 545 action results, 22 frames contained “scenery bonus” and 34 contained “score=”. The earlier capture predates the litter-age changes. The current run did not build rides or trigger every event. Findings about other modes come from source review. This audit covers the normal interface, without debug tools, the scenario editor or opening a save in an external inspector.

To reproduce, run `npm run build:plugin`, then `node scripts/audit-information.ts /path/to/recovery.park > run/audit.jsonl`. The script sends only inspection requests, records the outbound frames and closes the isolated session. The game may continue ticking between reports. Omit the path to use the configured default scenario. Keep raw captures local.

## Original recommendations

| Priority | Behavior at the time of review | Recommended treatment |
| --- | --- | --- |
| 1. Litter | `reader.ts:458` reads creation ticks. `world/cleaning-history.ts`, `world/handyman.ts` and `director/live/cleanup.ts` use the engine's exact 7,680-tick boundary for reports, route weights, eligibility and oldest-first drops. `director/presenter.ts:105` calculates the penalty. The director also warns above 40 old items. | Keep the map of messes, sweeps, bins and emergency pickup. Record when each item was first observed and rank persistent clusters. On loading an unfamiliar save, report unknown age and permit urgent cleanup immediately. Keep entity identity for verification. Hide the penalty, exact age and cutoff. An optional recovery aid could use true age internally on load. |
| 2. Guest state | `reader.ts:367–373` combines flags with `isLost`, which tests an internal countdown in `ScGuest.cpp:507`. This affects the count, sample order, labels, alerts and potential camera or pickup targets. Raw hunger, thirst, toilet, energy and nausea thresholds also affect heat maps, furnishing and transport prompts. | Use actual navigation complaints and repeated observed wandering. Label the result “reported lost” or “possibly lost”. Reconstruct the visible guest bars before grouping them, or explicitly allow the current thresholds as approximations. Avoid claiming walking caused low energy. |
| 3. Scenery | `0004-scenery-rating.patch` exposes the exact rating contribution, cap, underground rule and scoring location. `director/presenter.ts:249` and `director/live/landscaping.ts:349` disclose it. `solver/scenery.ts:576` gives favored positions 100 extra priority points. | Keep visual composition, sight lines, crowds, watering access and changes in published total excitement. Remove the hidden score from recommendations and results. Other changes can affect excitement during the same interval. |
| 4. Coaster design | `0002-neuro-coaster-sim.patch` simulates candidate track before commitment. `coaster/session.ts:573–603,696,851` and `coaster/diagnostics.ts` use simulation to filter choices, find fixes and preview performance. `director/presenter.ts:427` shows speed, forces and sometimes complete simulated ratings. | **Proposed gameplay exception.** Keep sensible track choices, return routing and broad warnings about stalls or dangerous forces. Reserve exact predicted ratings and per-piece telemetry for an optional engineering mode. Show measured ratings after testing. Even qualitative simulation guidance remains an assist. |
| 5. Events and deadlines | `director/park-director.ts:902–927` sends breakdown and collision details from immediate plugin events. `director/presenter.ts:60–85` includes an exact closure rule. | Keep observed weather, accidents, breakdowns, objective targets and player warnings. Reveal a fault when visible in the maintenance window. Omit internal collision codes and use the game's four-week warning instead of the precise April/29-day rule. |

## What to keep, and where to draw exceptions

| Surface | Recommendation |
| --- | --- |
| Finances, rides, research, scenario and scenery catalog | Keep cash, loans, prices, profit, customers, tested ratings, funding, research priorities and unlocked objects. The 600 and 700 targets appear in ordinary objective text. Keep IDs as references. Suppress untested ratings, unreleased research and exact private valuation formulas. |
| Guest reports and staff | Keep visible guest thoughts, staff orders, masks, work counters, historical differences and patrol previews. The scripting thought getter skips zero-freshness entries like the individual window. The report counts one thought per guest. Treat the eight priority guests as a selected sample. Only resolve a thought's item as a ride when that thought type refers to a ride. |
| Paths, zones and construction | Keep connected-route analysis, signs, footprints, ownership, contours, visible queues, staff coverage and congestion estimates. Traffic and site scores are planner heuristics. Label their units or use relative descriptions. Preserve separate guest and staff reachability. Automatic closures remain player-selected. |
| Exact geometry and construction queries | **Proposed gameplay exception.** Keep collision checks, legal placement queries, cost previews, rollback, drafting and camera targeting for motor reliability. Bulk searches can find sites a person would miss. Keep search bounded and offer a short list with observable tradeoffs. Do not use trial execution to probe hidden demand, prices or future guest decisions. |
| Multiplay, motor and diagnostics | Keep reservations, object identity, revision guards, cursor positions, step IDs and task progress as coordination data. Disclose claimed sites in versus rules. Check operator notes, failure strings and shared HUD content before forwarding. Developer telemetry can remain in private logs. |
| Future data | `reader.ts:102` collects future weather. I found current weather in the SDK and rain decisions, with no use of the future field there. Limit forecasts to what the toolbar currently reveals. I found no current player report exposing the suggested guest maximum, generation probability, hidden willingness to pay or campaign-attributed arrivals. |

## Priority 5 at IPC v17

Implemented in the `attendance` and `retention` reports. Patch 0007 reads the campaign type, applicable ride, weeks left and weekly price displayed by the marketing window. Spending comes from the financial ledger. The plugin compares park observations every 128 game ticks and visit counters once a week. Short changes between observations can be missed. The reports never read the guest generation probability, suggested maximum, individual willingness to pay or campaign attribution. See [the report guide](neuro-integration.md#52-inspect-reports) for thresholds and caveats.

### Design decisions

1. **Attendance.** Record guest count and the park statistics window's total admissions at matching game dates. The increase in admissions gives entries. Estimate net removals as entries minus the change in attendance. Deaths, scenario changes, edits and timing can affect this residual. Reset on a load or counter discontinuity. Avoid calling all removals voluntary departures.
2. **Retention.** Track visible thoughts, cash distributions, guest bar bands, ride queues and recent visits. Distinguish “guests mentioning price” from “guests who left because of price”. Avoid reliable-looking forecasts until enough time has been observed.
3. **Marketing.** Use campaign type, cost and weeks remaining from the marketing window. Compare attendance before, during and after campaigns. Flag concurrent changes in weather, prices, rides or rating. Show associations and uncertainty.
4. **Capacity.** Infer a possible plateau from repeated attendance observations. Never state a hidden maximum, internal generation roll or the exact marginal contribution of a ride as a player observation.

## Verification and source guide

- Trace registration, validation and immediate replies, context and reconnect buffering, forced choices and operator messages in `packages/orchestrator/src/neuro/client.ts`, `director/{schemas,action-handlers,park-director,presenter,messages}.ts`. Inspect `director/live/{proposals,ride-draft,paths,patrols,cleanup,landscaping}.ts` and `director/build-executor.ts` for indirect effects. The plugin reader is `packages/plugin/src/reader.ts`.
- In the pinned engine under `vendor/openrct2-src/src/openrct2-ui/windows/`, see `Guest.cpp:1122–1138,1429–1440,1581`, `Staff.cpp:961–972`, `Ride.cpp:4212–4217,7019,7211`, `Park.cpp:968–973` and `Finances.cpp:742–747`. Objective strings are `STR_2386`, `STR_2391` and `STR_3073–3076` in `data/language/en-GB.txt`. Admissions already have a scripting getter in `openrct2/scripting/bindings/world/ScPark.cpp:231`.
- For enforcement, give planners and presenters the same player-facing observations. Keep execution-only handles and developer measurements separate. Test pairs of otherwise identical parks with altered hidden fields. Check reports, menus, warnings, actions, errors and replayed contexts. Require identical behavior unless a named exception authorizes a difference.
