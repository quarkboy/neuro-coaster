# Lucky Lake playtest retrospective

Gary played through the Neuro SDK using GLM 5.3 with auto-act off. The test window ended on 18 July, Year 5, with **1,647 of 2,100 guests**, a park rating of **990**, and the scenario still in progress. The park was paused 453 guests short. The test clock expired before we saw a scenario result.

**Recommendation** — keep the save. First reproduce the coaster menu and patrol costs in focused tests. A longer run could answer whether attendance eventually reaches the goal, but it would tell us little about why these actions behaved as they did.

## 1. Why Lake Venom scored 2.45

Gary finished and opened ride #23. The preview was close to the measured result.

| Source | Length | Peak speed | Excitement | Intensity | Nausea |
| --- | ---: | ---: | ---: | ---: | ---: |
| Final preview | 564 m | 32 mph | 2.42 | 2.40 | 1.01 |
| Saved ride | 564 m | 31 mph | 2.45 | 2.40 | 1.00 |

The Corkscrew Roller Coaster has **no minimum length or compulsory inversion** in the pinned engine. With zero inversions it needs a highest drop of at least 12 internal height units. Lake Venom reached 10. It passed the speed, drop count (six) and negative vertical G checks. Missing the drop threshold halves all three ratings. An inversion would relax the height, count and negative G checks. A single deeper descent could also address the penalty. Neither change guarantees a particular final score.

Gary never received a loop or corkscrew option in 24 builder prompts. The fastest displayed track end on an open draft was 28 mph. The catalog requires 30 mph entering a corkscrew and 32 entering a loop. The ride's historical top speed doesn't qualify the current track end.

At step 12, closing directly from the second lift previewed **4.53 excitement** over 410 m. That option also warned about 2.7 lateral G and 16 consecutive straight flat tiles, and suggested adding another element. Gary chose the larger of the two offered drops. The next closure preview fell to 2.28. Gary undid two trial closures during the draft. The final automatic return still included 14 straight flat tiles. The flat return is a design concern, but the measured penalty has a separate cause.

## 2. What the builder could have offered

Both lift crests offered only short and medium gentle descents alongside six turns. At the second crest the station return was available as a ninth choice. No prompt showed **Back toward station**. The current implementation considers that suggestion only once the existing open draft meets requirements and the train reaches its end. A promising closure preview doesn't enable it. Lake Venom never solved the drop problem on its built track.

### Replay of the second crest

I reconstructed the 44-piece prefix in an isolated copy of the final park. The station began at world coordinates (1120, 2272, 112), direction 2. After station pieces 2, 3, 3, 1, the sequence was medium lift, medium gentle drop, banked left U-turn, medium camelback, banked right U-turn, three brakes and tall lift. The resulting head was (1760, 2464, 240), direction 2. I used one four-car train, a 4 mph lift, terrain and clearance checks enabled, and excluded the completed ride #23 from collisions.

| Descent | Speed at end | Requirements at end | With one extra flat |
| --- | ---: | --- | --- |
| Offered medium gentle | 26.8 mph | Fail | Fail |
| Gentle with one more 25° downhill piece | 29.8 mph | Fail | Pass |
| Gentle with two more downhill pieces | 32.4 mph | Fail | Pass |
| Existing medium steep | 36.9 mph | Fail | Pass |
| Existing tall steep | — | Rejected at water surface | Rejected |

**One flat piece was enough** for the simulator to register the larger drops. For the medium steep descent, the reported highest drop changed from 7 to 13 metres. The same delay occurred on the extended gentle descents. This can delay the homeward suggestion by a decision even when the train has reached the end. It doesn't explain the finished ride's low rating.

These are open-track placement and physics results. They do not establish a complete return route. The ranker already prefers medium steep at a slow, high crest. The builder also checks footprint and whether it can find a return within a node budget before simulation. The original trace does not identify which check excluded it. The saved park may differ from the park at step 12.

### Changes to test

1. Record candidate rejection reasons in developer diagnostics, including clearance, route search budget, simulation and menu capacity. Replay step 12 with the actual menu pipeline before changing ranking.
2. Test the end-of-drop measurement against a completed ride. Resolve pending measurements in the simulator or validate a legal continuation before using the result for guidance. Keep hypothetical track out of actual ride stats.
3. Try extended gentle descents when height permits. Reserve one existing menu slot for a materially different, feasible descent if the normal choices all leave the ride underpowered. Verify a route home and safe forces. Keep the choice optional.
4. Derive labels and relative heights from the same geometry and units. A lift labelled +54 ft produced a +80 ft head, then a −36 ft drop left +30 ft. Suppress identical scenery badges across a menu. All eight initial choices advertised the same water bonus.
5. Keep the long-flat warning descriptive. Avoid recommending another element unconditionally when the closure has useful qualities. Give a qualitative cue such as “Room for a bigger drop” only when a verified option exists.

Relevant code lives in `packages/orchestrator/src/coaster/{catalog,ranking,draft-options}.ts`, `openrct2/patches/0002-neuro-coaster-sim.patch`, and the pinned engine's `ride/rtd/coaster/CorkscrewRollerCoaster.h` and `ride/RideRatings.cpp`.

## 3. Where the actions went

| Requests | Count | Recorded action minutes |
| --- | ---: | ---: |
| Staff management | 94 | 62.1 |
| Build starts, sites, drafting, fixes, tuning and finishing | 116 | 53.8 |
| Ride service and updates | 75 | 5.3 |
| Park inspection | 68 | 0.3 |
| Other actions | 48 | 8.5 |

Staffing consumed **48% of measured action time**. Inspections were frequent but cheap in elapsed time. Dispatching mechanics accounted for 39 requests. On 16 occasions the SDK replied “No confirmed breakdown for this ride.” A breakdown can clear between observation and execution. Review the age of the alert and whether a mechanic is already assigned before attributing these to Gary.

Test a brief that distinguishes a current breakdown from historical downtime and low reliability. Resolve stale targets at execution with the current status and suppress repeat recommendations until the status changes. Measure dispatches with no active target alongside missed real breakdowns.

## 4. Motor cost

- Eleven cleaner rebalances had nine complete timings totalling **33.7 minutes**. The slowest took 446 seconds. Four took more than four minutes each. The 38 targeted litter cleanups added 18.2 minutes.
- The site selection that built and opened Chairlift Cars took 295 seconds. A single undo took 152 seconds and an element selection took 140 seconds. These durations include planning, game operations and waiting. The trace cannot assign all of that time to cursor movement.
- Benchmark an unchanged rebalance, one extra hire and a small path extension on a copy of this park. Count changed patrol tiles, staff touched, brush strokes, retries and time spent verifying. An unchanged allocation should require zero painting. Preserve useful existing zones and batch changes before painting.
- For the chairlift and coaster undo, separate planning time from visible construction and acknowledgement waits. Verify the world state after each test. Preserve native interactions.

## 5. SDK feedback

Of 1,198 context messages, 323 were the identical queue-empty notification, 214 were work updates (167 painting), and 208 contained a separate action completion marker. Together these are about 62% by message count. Message count alone cannot establish token cost or whether a wake-up was redundant.

With auto-act off, a reliable wake-up matters. Combine outcome, completion and readiness when they coincide. Retain action IDs for matching, report progress at meaningful milestones, and send a separate alert when work stalls or needs a decision. Test both an empty queue and a queued successor, including failure and reconnect. Require one terminal result per accepted action, no false idle signal while work remains, and no silent idle state. Compare actual tokens, latency and time to the next action before and after.

## Evidence and limits

Local traces in `run/lucky6` and `run/lucky6r` cover three stretches of roughly 38, 69 and 59 minutes. Two processes ended with SIGKILL. The source is unknown. Autosave resumes replayed portions of the calendar. Counts describe observed requests across attempts, including replayed time. Of 401 requests, 392 had both start and completion timestamps in the sampled history. Durations sum those intervals, excluding missing records. They are neither unique park time nor a direct measure of model latency. The motor reported working in 5,285 of 6,325 samples.

The final save was inspected separately from the live session. Logs, saves and game assets remain outside the document. This review did not change gameplay or run a new model session.

## Follow-up verification

The reconstructed step 12 menu on a copy of the final save rejected the medium steep descent during the footprint check, before route search. The original live rejection reason was not logged. The revised menu offered one 39 ft gentle descent, keeping eight choices. It passed footprint and return search, exited at 35 mph and registered a 12 m drop immediately. The following menu offered **Back toward station** on a banked U-turn and a viable right corkscrew. Both vertical loops stalled in simulation. The builder now withholds scenery stars from stalled options. This was a draft replay, with no completed alternative ride rating.

On the saved park's 539 reachable tiles, the patrol planner proposed 97 tile membership changes on the first pass. Feeding those masks back into the same snapshot yielded zero changes. Adding a simulated automatic hire then transferred 20 tiles from one existing worker to the newcomer, for 40 membership changes. These are planned edits. Live motor time savings remain unmeasured.
