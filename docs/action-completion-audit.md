# SDK action completion and Lucky Lake

## Current implementation

The original trace below predates deferred upkeep. The SDK still uses the same actions. [Request timing](../packages/orchestrator/src/director/action-timing.ts) is keyed by action ID and measured in wall-clock milliseconds since the Unix epoch. The director retains the latest 128 requests and includes the latest 16 per agent in console state under `actionTimings`. These fields stay out of the model context.

| Field | Meaning |
|---|---|
| `received`, `acknowledged`, `accepted` | Receipt, SDK response and whether preparation succeeded. |
| `started`, `confirmed` | Execution began, then a successful result was observed where available. A request can fail or be skipped after acceptance. |
| `reported` | The director handed the outcome or choices to the SDK client. Offline delivery can occur later. |
| `completed` | The action handler finished, including required cleanup and follow-up reads. |
| `motorIdle` | The director observed the shared motor and queue idle for this group of actions. |
| `prompted` | The next forced choice or ordinary decision prompt was issued. A menu can carry the result and next choice together. |

Some actions only acknowledge a request or supply information. Unobserved stages remain absent. These timestamps cannot measure when the model read a message.

[Maintenance](../packages/orchestrator/src/director/maintenance.ts) combines automatic patrol requests after construction, access work and demolition. After a 1.5 second grace period it shares the ordinary writer lane. Each pass reads current paths and masks, grows connected patrols into adjacent gaps and falls back to workload planning when the old assignments cannot cover the graph. A 12 second time budget is checked between gestures, so a long gesture or tool release can exceed it. Pending writers take priority. Explicit staff assignments, hires and redistribution still report their own results.

A rating emergency or more than 40 persistent items interrupts eligible work at a checkpoint. Background painting waits for recovery. In a later Lucky Lake run, the rating rose to 700 and then fell to 692, cancelling a new handyman’s assignment. A second swing from 704 to 688 interrupted the retry. Requested handyman patrols now continue through both rating and litter alerts. Explicit stops and urgent requests still work. An interrupted explicit job retains its completed edits and requires a fresh request to continue. A pickup and its drop or cancellation finish together. The director can issue a decision after a silent alert without waiting for another day or an auto-act timer.

Sector history survives assignment changes. The staff report distinguishes vanished observations from recorded sweeps. Temporary relief can move one free roaming sweeper to an accessible recurring or undiminished backlog of six or more persistent items. It skips roamers already in the reported hotspots, checks the live target again and limits attempts across the park to one per game week. The worker remains free to walk away. There is no hire or permanent reassignment.

[Queue regressions](../tests/action-queue.test.ts) exercise a blocked paint pass, emergency release, dispatch, replanning and the relief cooldown. [Handyman tests](../tests/handyman.test.ts) check mask stability, location history and the actual pickup arguments. These checks do not establish how much faster a future Gary playthrough will be.

## Original playtest

This review covers all 27 action definitions by code inspection and 37 requests from one Gary playtest with GLM 5.3. Auto-act, modal auto-pause and slow maintenance were off. The simulation ran at 4× with normal motor speed. No operator nudges were sent. Times come from Gary's event log and sampled console state. The original logs and saves are local test material.

## What happened to Lake Line Mine

| Seconds from request | Observation |
|---:|---|
| 0.00 | Gary requests `finish_coaster` with immediate opening. |
| 0.01 | Gary receives “Finishing coaster”. This accepts the request. |
| 36.72 | First warning of the final below-700 streak. |
| 47.96 | First sampled open status, September 28. |
| ~52 | Console briefly shows the motor ready. The director still holds the exclusive action. |
| 57.38 | First patrol progress message. Work had already begun. |
| 133.50 | Scenario fails on October 24 with 491 guests and rating 675. |
| 147.22 | Patrol painting is still in progress. |
| 161.84 | Gary receives the successful opening outcome, marked silent. |
| 162.58 | Refreshed brief and non-silent motor-ready prompt arrive. Gary was muted after failure. |

The key delay was about 114 seconds from first observed opening to outcome. Only 0.75 seconds separated outcome and readiness. The game had already served customers. An earlier success message alone would still have left the actor unable to dispatch a cleaner.

The sampled motor flag can briefly become idle between operations. There is no precise per-request timestamp in this trace for the last construction gesture, final tool cleanup or writer release. The ready message establishes when the director invited the next decision. It does not measure inference latency.

| Action | First open (s) | Outcome (s) | Next prompt (s) |
|---|---:|---:|---:|
| Motion Simulator | 42.53 | 123.80 | 123.80 |
| Burger Bar | 10.83 | 11.04 | 11.05 |
| Snow Cups | 34.99 | 84.83 | 84.89 |
| Ice Cream Cone Stall | 20.29 | 66.33 | 66.38 |
| Lake Line Mine | 47.96 | 161.84 | 162.58 |

Times are relative to each build selection or finish. World samples were typically two seconds apart, then half a second in October. The gaps include every follow-up operation, so they are not exact durations of painting. All 37 calls had an action result, with a median of 31 ms and a maximum of 374 ms. One build request was rejected while cleanup was in progress. No evidence suggests a lost acknowledgement or a large delivery delay after reporting.

## Completion contract during the original run

[Action handlers](../packages/orchestrator/src/director/action-handlers.ts) prepare requests. [ParkDirector](../packages/orchestrator/src/director/park-director.ts) sends the result after preparation, usually before execution. [ActionQueue](../packages/orchestrator/src/director/action-queue.ts) serializes game writers. Independent groups may queue, but an exclusive writer blocks other writes. A queued receipt and matching silent `done #id` mark the end of a tracked task, including failures. They do not assert success. The outcome itself is generally untagged. Readiness waits for outstanding writers, reports and motor cleanup. A menu or repair choice can replace the ordinary ready message.

| Actions | What the actor receives and when |
|---|---|
| `inspect_park` | Can run during writing. Reads fresh state and sends a report. It can observe a partly completed action. |
| `stop_work` | Immediate acceptance or refusal of a cooperative stop. The current job still has to reach a checkpoint. |
| `start_build` | Catalog, search failure or a placement force after search. No numbered completion. |
| `preview_site`, `cancel_build` | Camera outcome and renewed placement choice, or menu cleanup and return to park mode. |
| `choose_site` | Opens a draft or reports the committed plan. Finished builds and paths await automatic patrol work, focus and cleanup. Some failures that retain a detour also wait. |
| `edit_ride` | Intermediate outcome travels in the next ride-builder force. Successful opening awaits patrol updates. |
| `add_element`, `undo_elements`, `tune_coaster`, `apply_fix` | Draft feedback and a new coaster choice after the edit. The menu itself can prompt before the writer has fully unwound. |
| `finish_coaster`, `scrap_coaster` | Successful finish awaits patrols, stage settlement and world refresh. Refused finish can return to the draft. Scrap follows removal and draft cleanup. Neither gets a numbered completion. |
| `resolve_event` | A valid pending reply can reserve a place even behind exclusive work. It cannot preempt the motor. The result depends on the chosen action and can open another menu. |
| `update_ride`, `service_ride`, `open_park`, `manage_finances`, `guest_action` | Grouped writers. Engine result, refresh, outcome and numbered completion. Check the outcome for refused or partial changes. |
| `focus_camera` | Grouped writer. Reports the camera result before the HUD toast and numbered completion. |
| `manage_staff` | Grouped writer. Hiring, firing or changing patrols can await redistribution. Pickup and cleanup wait for their checks. Four hires plus painting took 200.45 seconds here. |
| `demolish_ride`, `manage_paths`, `manage_land` | Exclusive with numbered completion. Demolition and access repairs can await patrols. Ordinary path restrictions can leave an explicit cleaner rebalance to the actor. Land purchases verify ownership. |
| `furnish_area`, `decorate_area`, `terraform_zone` | Exclusive with numbered completion. Batched area work can stop at checkpoints. Individual successful edits can precede the final report. |

See [menus](../packages/orchestrator/src/director/menus.ts), [scene settlement](../packages/orchestrator/src/director/live/context.ts), [build commit](../packages/orchestrator/src/director/live/commit.ts), [coaster finish](../packages/orchestrator/src/director/live/coaster-drafts.ts) and [patrol work](../packages/orchestrator/src/director/live/patrols.ts). The ordinary report path refreshes the world before sending a silent outcome, then synchronizes the HUD. A fresh inspection or alert can interleave with these messages.

## Why coverage failed to predict cleanliness

The August 24 autosave had 422 of 422 path tiles assigned, with 48 litter items. Worker 379 had 17 on a 76-tile route. Near the prebuilt Mine Train Coaster 1 exit, tiles (102,58) and (102,60) already had multiple items. The final repaint therefore followed an existing problem.

The October 23 warning reported 67 items, 46 persistent. A separate read of the paused October 26 park found 66 items, 44 persistent. Five automatic patrols covered all 441 guest-accessible path tiles exactly once. All five workers were inside their assigned masks and had sweeping enabled. The sixth was a roaming cleaner. The counts below are geographical attribution to the final masks, not evidence that each worker had that route for the entire week.

| Worker | Tiles | Litter | Persistent | Lifetime sweeps |
|---|---:|---:|---:|---:|
| 27 | 72 | 13 | 8 | 69 |
| 379 | 25 | 29 | 25 | 59 |
| 380 | 134 | 11 | 5 | 68 |
| 383 | 85 | 11 | 5 | 62 |
| 384 | 125 | 2 | 1 | 43 |
| 213 | Roaming | — | — | 41 |

[Allocation](../packages/orchestrator/src/world/handyman.ts) already weights traffic, litter, bins and ride exits. Its stability check requires the previous territories to span the new partition. Adding a few path tiles can invalidate that test across the entire park. A worker's [recent workload history](../packages/orchestrator/src/world/cleaning-history.ts) also resets on a mask change. The normal low-rating event only offers another hire when there is both persistent litter above threshold and unassigned persistent litter. It misses overload on fully assigned paths.

### Separate headless comparison

Two copies of the August 24 save ran to approximately tick 128000 at speed setting 4, without Gary, subsequent construction or automatic redistribution. Both retained six workers. In one copy the roaming worker was assigned to help on 23 tiles of worker 379's route around the existing exit. Reloading resets litter observation age, so persistent counts are only comparable between the copies after enough observation time. Each cell lists litter in those 23 tiles, total park litter and park rating.

| Approximate tick | Original assignments | Roamer assigned to hotspot |
|---|---|---|
| 98000 | 19 / 50 / 724 | 4 / 41 / 772 |
| 101000 | 19 / 55 / 704 | 1 / 42 / 768 |
| 113000 | 0 / 36 / 744 | 0 / 46 / 771 |
| 128000 | 4 / 46 / 751 | 0 / 54 / 714 |

Dedicated help cleared the local backlog sooner. By the end, persistent litter across the park was 25 in the original copy and 35 in the reassigned copy. Both scenarios remained in progress. This single pair supports testing temporary relief with a release condition. Neither copy reproduces the full original sequence, so it cannot establish that construction, reassignment or any one worker caused the loss.

## Original interruption findings and priorities

Four persistent-litter crossing alerts arrived September 9–22. The first preceded the finish request. Gary could have chosen staffing between coaster edits. Once finishing started, the exclusive writer rejected new staff work. All six countdown notices during the final streak were silent. Busy crisis handling suppresses new decision prompts and does not reserve a low-rating response for later. Auto-act was off, and no model call followed the finish request before closure.

[ParkWork](../packages/orchestrator/src/director/live/work.ts) already supports cooperative cancellation during patrols and area maintenance. Its progress hint is silent. An unsolicited `stop_work` can bypass the writer, but it only sets a flag for the next checkpoint. It cannot abort arbitrary construction or pick a relief worker. The optional slowdown runs at maintenance entry and was disabled. A low-level motor-ready sample is insufficient to decide that another UI writer may proceed.

1. **Separate outcome from readiness.** Record receipt, verified game change, release of the relevant motor tools, outcome delivery and next decision by request ID. Report the verified result before optional upkeep. Preserve one final outcome even on interruption or reconnect. Do not announce an empty queue early.
2. **Defer automatic redistribution.** Keep essential access verification and cleanup inside the build. Merge pending maintenance requests and extend adjacent territories first. Run bounded work on the same serialized motor with fresh reads, yielding to player decisions. Keep explicitly requested patrol jobs traceable.
3. **Detect overload.** Track persistent counts and sweep progress by location across mask changes. Test temporary assistance from a roamer with a stop condition and check the rest of the park before retaining it.
4. **Provide a safe emergency turn.** On sustained danger, yield optional work at a checkpoint, release active tools and offer one current decision. Revalidate the danger and interrupted job before resuming. Do not start simultaneous UI gestures.

Regression checks should hold patrol completion behind a test barrier, verify that the confirmed build is reported once, trigger a countdown during painting, exercise pickup and dispatch, then check that resuming produces no duplicate builds, stale prompts or overlapping tool use.
