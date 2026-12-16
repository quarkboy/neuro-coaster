# Crazy Castle retrospective

This is a record of the failed run and subsequent experiments. The [scenario survey](scenario-readiness.md) counts successful replays separately from this analysis. See [current actions](neuro-integration.md#42-park-management-park_director) for cleanup, service and path controls.

## What happened

The park met both winning conditions for 73 consecutive weekly samples, from week 29 through 101. It failed both at the deadline. The earliest actionable signal in Year 4 was a falling rating while attendance was still rising. I missed it. A plugin startup error disabled the daily event stream, and I treated the guest count as the primary measure of safety.

Crazy Castle requires at least 1,500 guests and a rating of at least 600 at the end of October, Year 4. Early completion was off. OpenRCT2 evaluates the objective monthly, but this objective stays undecided until the deadline. A normal-speed year takes about 54 minutes 37 seconds. My original estimate confused one year with the whole scenario.

| End of game week | Milestone | Guests | Rating | Cash less debt |
|---|---|---:|---:|---:|
| 29 | First weekly sample meeting both requirements | 1,509 | 943 | −$28,756 |
| 32 | Year 1 | 1,635 | 929 | −$28,512 |
| 64 | Year 2 | 1,671 | 902 | $2,301 |
| 96 | Year 3 | 1,740 | 751 | $19,505 |
| 100 | Year 4, end of March, highest weekly attendance | 1,867 | 687 | $20,894 |
| 102 | Mid-April, rating below target | 1,803 | 594 | $22,225 |
| 108 | End of May, two guests to spare | 1,502 | 260 | $26,034 |
| 109 | First June sample, both below target | 1,430 | 236 | $26,716 |
| 128 | Deadline | 903 | 186 | $28,516 |

These are weekly records, not continuous maxima. The SDK's highest observed attendance was 1,821. Its first failed-status poll returned 899 guests, $28,574.70 in cash, no debt and 237 litter items. The weekly record is the closest saved measurement to the objective check. OpenRCT2 updates guests between the objective check and writing the weekly history in the same tick.

## What worked

- All 42 site choices produced an open ride, stall or facility. The planner also correctly refused a Ladybird design with no available site. Escape the Moat and The Siege Tunnels were strong earners. Prices could come down later without threatening solvency.
- The park could attract a crowd and support repayment of the $32,000 outstanding loan. The west chip shop and southern grill gave guests alternatives to the northern cluster. The new southern toilets had 81 visits by the time the northern addition had 74.
- Themed scenery was affordable and memorable. The $59 gateway used a sign, fences and cannons. The giraffe and skull garden improved Chariot Chase from 0.31 to 0.32 excitement. That ride needed a better layout. Decoration alone could not solve it.

## What failed

### 1. The system stopped reporting changes

The plugin registers as `remote`. It calls `context.subscribe("map.changed", ...)` before subscribing to days, breakdowns and crashes. The pinned OpenRCT2 accepts that hook only for `intransient` plugins. The exception interrupts startup after the action and tick handlers are installed. This explains why building worked while the log contains a single park brief, on startup.

I verified that the running plugin file matched the built bundle. In two isolated headless sessions loading the same October Year 3 save, the original bundle logged the hook error and sent zero day events as the calendar advanced four days. A disposable copy omitting only the unsupported registration sent four and logged no hook error. This did not change the live game or the shipped code. Breakdown and crash subscriptions are downstream of the same exception. Their delivery still needs a separate test.

During this run the director used day events to check world triggers and attempted a brief every 14 days when idle. Current builds schedule briefs by estimated tokens sent. Even with the hook repaired, its generic low-rating threshold is 450, already 150 points below this scenario's requirement. The scenario report omitted the rating condition, current date and current rating. I should have investigated the missing briefs when the user had to tell me the date.

### 2. The cleaning report measured assignments, not service

The most useful measurements came from loading copies of the autosaves and sampling on the first available tick. An old item is at least 7,680 ticks old. OpenRCT2 deducts four rating points for each of the first 150 such items. It recalculates every 512 ticks, so penalty estimates from the snapshots need not line up exactly with the displayed rating.

| Snapshot | Guests | Rating | Total litter | Old litter | Implied penalty | Happy guests | Suggested guest maximum |
|---|---:|---:|---:|---:|---:|---:|---:|
| March Y2 | 1,640 | 930 | 43 | 29 | 116 | 97.6% | 1,000 |
| April Y3 | 1,610 | 870 | 47 | 40 | 160 | 89.6% | 920 |
| October Y3 | 1,690 | 806 | 74 | 57 | 228 | 91.4% | 845 |
| August Y4 | 1,150 | 232 | 203 | 188 | 600 | 57.7% | 870 |

The direct litter penalty grew by about 372 points between the last two snapshots. The happiness term lost about another 156 points using the game's threshold of happiness above 128. These can explain much of the 574-point fall. The evidence does not establish how much of the happiness decline came from litter versus cash exhaustion, crowding, needs, or other factors. The engine also scores guest count, lost leavers, ride uptime, ride ratings and incidents.

In October Y3, 55 of 57 old items were solely on Handyman 2's patrol. In August Y4, 124 of 188 were solely on his, and 57 solely on Handyman 3's. All 188 were assigned. Tile membership cannot tell us whether the assigned employee actually walked that stretch, could navigate it reliably, or was busy elsewhere.

The August concentrations were 67 in zone 19, 45 in zone 13 and 39 in zone 7. Together those western sectors held 80% of the old litter. Only two were in zone 21, the east sector I targeted. The east hire may have helped locally. The earlier October save already had 41 of 57 old items in the same three western sectors, so the geographic mismatch predates that hire.

The report ranks three areas by missing coverage and weighted workload. Traffic, bins, nearby rides and fresh litter all contribute. It cannot distinguish old rubbish because the plugin omits creation time. That made my use of the workload ranking as a cleanup priority especially costly. The planner also removes manual areas before splitting the graph. A small isolated component can get a full worker, and the rebalancing pass tries only one highest/lowest pair. The observed 438-tile versus 16-tile split deserves a replay test. Tile count alone does not prove the cause.

### 3. Operations took longer than the recovery window

The east hire was submitted at 09:16:43 UTC and reported complete at 09:19:14. At the measured 8× rate, 151 seconds is almost three game months. The 1,821 and 1,184 guest reports bracket that job, with additional time on either side. They are not an isolated measure of the hire's effect. The earlier patrol expansion took about 160 seconds. The final repair job fixed 36 path additions for $151, but the cleanup problem remained.

I agreed to monitor roughly every minute without accounting for the serial action queue. The job prevented timely follow-up. Accelerated simulation let the consequences accumulate while the motor was busy. The measured game clock advanced 17 August days in 28 seconds, consistent with 8×. There is no evidence of a VM speed limit in that sample.

### 4. A profitable park became dependent on advertising

The SDK log contains 153 campaign requests, including 30 entry discounts in a free-entry park. OpenRCT2 reduces the generation probability of those offers by a factor of eight at this admission price. The action reports generic completion and does not quantify incremental visitors. I also requested a ride voucher for #30, a hot dog stall. The generic acknowledgment does not establish that it attracted guests.

In the last two snapshots the park exceeded its suggested guest maximum. The engine reduces organic generation above that level. The measured organic probability fell from 205 to 15 per 65,535 per tick, a 93% drop. Campaigns can generate additional arrivals, but the fall in ordinary arrivals made guest turnover much harder to offset. I kept buying campaigns while complaints were rising. I also repaid debt while several cleanup routes were already overloaded. Cash was available throughout the collapse. The scarce resource was time to act.

## Decisions for the next attempt

| Order | Change | Acceptance test |
|---|---|---|
| 1 | Restore event delivery and expose both objective conditions, current date and rating on demand. Preserve map reset behavior through a supported lifecycle mechanism. | −$1,837 |
| 2 | Report old litter by sector and worker, unassigned items, recent sweeps and bin service. Show the worst locations even at full coverage. | −$6,229 |
| 3 | Balance connected routes using service demand, route length and actual progress. Preview the effect of a manual zone on the remaining workers. | −$10,826 |
| 4 | Keep read-only reports available during painting. Batch safe changes, report progress, and offer speed reduction during long jobs as an operator preference. | −$12,685 |
| 5 | Show the suggested guest maximum, recent arrivals and departures, campaign status and price suitability. | −$13,790 |

For a recovery experiment, branch from October Y3 before the collapse. Run the same save with the original policy, then change one factor at a time. Hold speed, staffing budget and advertising schedule constant for the patrol comparison. Repeat with different starts before claiming a causal fix. Track rating, old litter, guests and job duration weekly. As trial guardrails, intervene below 750 rating or above 40 old items and stop discretionary construction while either worsens. These are proposed warning thresholds, not game rules. The final test is a fresh Crazy Castle run through October Y4 using only the SDK, with both conditions met.

## Evidence and limits

The live run used Neuro actions for decisions and the stream console for requested speed changes and timing checks. The SDK log, isolated autosave reads and a disposable plugin comparison were used for the retrospective. The autosave inspection includes information that was unavailable to the live player. The 128 weekly records come from the rating, guest and net-cash histories in the saves, aligned by saved month and month ticks. Overlapping guest histories matched. No alternate strategy was played to victory in this review.

Code references in the checkout

- `packages/plugin/src/main.ts` and `packages/orchestrator/src/director/park-director.ts` for registration order, daily events, brief cadence and rating alerts.
- `packages/plugin/src/reader.ts`, `packages/orchestrator/src/world/handyman.ts` and `packages/orchestrator/src/director/live/patrols.ts` for litter, coverage and routing.
- Under `vendor/openrct2-src/src/openrct2/`, see `scripting/HookEngine.cpp`, `world/Park.cpp`, `management/Marketing.cpp`, `scenario/ScenarioObjective.cpp`, `GameState.cpp` and `park/ParkFile.cpp`.

## October Y3 recovery check

Two isolated headless runs started from the same October Y3 save with six handymen. One kept the existing routes. The other used `rebalance_cleaners` once on startup. Both ran at 8× for about 16,384 game ticks with no further interventions. Neither used emergency drops or changed advertising. The automatic patrol sizes changed from 16, 47, 438 and 37 tiles to 99, 155, 180 and 124. The manual routes stayed at 115 and 77 tiles. Both layouts covered 716 tiles.

| Week | Original old litter | Revised old litter | Original rating | Revised rating | Original guests | Revised guests |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Start | 57 | 57 | 806 | 806 | 1,690 | 1,690 |
| 1 | 64 | 44 | 783 | 855 | 1,680 | 1,679 |
| 2 | 72 | 47 | 745 | 846 | 1,659 | 1,671 |
| 3 | 76 | 31 | 725 | 906 | 1,653 | 1,666 |
| 4 | 84 | 28 | 695 | 917 | 1,633 | 1,652 |

This single comparison supports trying the new layout. Attendance declined in both runs. A full scenario win remains unverified. Separately, `node scripts/test-cleanup-motor.ts <recovery.park>` exercises a paid emergency hire and repeated pickup and placement in the graphical client with direct execution disabled.

## Ramparts and maintenance

At scenario start the survey found a western loop with four entrances. Four no-entry banners reduced guest-accessible in-park path tiles from 486 to 332 (32% fewer). Reopening restored 486. This measures the patrol footprint. Drag duration also depends on turns, slopes, camera moves and brush size. On the developed October Y3 save the largest suggestion was only 18 tiles because the planner preserved access to existing destinations.

The offscreen graphical checks use the patched OpenRCT2 client. Run `node scripts/test-path-motor.ts` to exercise the native banner controls. Run `node scripts/test-maintenance-motor.ts <October-Y3.park>` to inspect staff during real painting, interrupt through the SDK and verify the tool and simulation speed afterwards. No player save is required for the path test.

## Priority 5 follow-up

The [information access review](information-access-audit.md#priority-5-at-ipc-v17) revised the original request for a suggested guest maximum. Neuro now checks for a sustained attendance plateau using observations. She can inspect `attendance` for weekly flows and advertising, and `retention` for guest feedback and ride visits.

In an isolated four-week check from October Y3, the new reports identified 103 guests with price objections and 18 unable to afford a purchase at the initial reading. These groups can overlap. The Round Table accounted for 40 objections at a current price of $1.20. A two-week park campaign appeared immediately at $350 per week and the $700 expenditure carried into the previous-month column when March began.

One full observed week with ads had 29 entries and one without had 12. The two transition weeks were excluded from that comparison. Weather and rating also changed. This checks the reporting and does not isolate the effect of advertising. The latest full week showed 12 entries, about 21 exits and a net change of −9. With rating down 30 across three readings, the report recommended checking retention and staff before expanding. The deadline was outside this check.
