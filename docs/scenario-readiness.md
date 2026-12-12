# RCT2 scenario readiness

**57 parks loaded, eight objective families, 20 closed gates.** The highest priority is giving Neuro a legal opening move in every park. A new ride type helps fewer starts than opening the gate, recognizing the economy and using the paths and rights already available.

This is an implementation survey of the installed English RCT2 collection at `6d0e66f`. It includes 15 original challenges, five operating Six Flags parks, six Build Your Own maps, 17 Wacky Worlds and 14 Time Twister scenarios. The observed Crazy Castle win demonstrates one timed, pay-per-ride run. Menu availability and this survey do not establish that the other parks can be won.

## Implementation order

| Priority | What works today | What is missing and how to verify it |
| --- | --- | --- |
| 0. Autonomous opening | The director reports whether the park is open. The native motor and console can open it. | Expose a narrowly scoped SDK gate action with confirmation from the next park report. Retain operator control as a setting. **Factory Capers** should start closed, build a core, set admission, open and receive guests with no console intervention. Of the 20 closed starts, nine have timed guest targets and one needs ticket revenue. Closed gates do not prevent every objective. |
| 1. Economy and restrictions | Loan, fee, item price, focus and campaign actions exist. Attendance reports flag forbidden marketing. | Report gate versus ticket pricing and no-money mode up front. Filter inapplicable actions, suppress cash alarms and cash checks where appropriate, and report every failure in mixed finance batches. Verify gate pricing in **Factory Capers**, ticket pricing in **Electric Fields**, no-money play in **Lucky Lake**, and no advertising in **Rainbow Summit**. |
| 2. Objective progress | Guest, rating, value and loan totals are visible. The director warns about thresholds and final months. | Add monthly ledgers, a low-rating countdown and a qualifying-coaster checklist. Report both actual and target values and a concise reason when a ride misses. See the objective table. Test on **Bumbly Bazaar**, **Sherwood Forest**, **Cliffside Castle** and **Infernal Views**. |
| 3. Buildable space | Paths can rise, cross rides and connect queues. Terraforming and water tools exist. The map distinguishes rights from ownership. | Expose purchasable tiles and prices. Offer small contiguous purchases with a cost cap and cancellation. Route above or below rights-only ground where legal. Apply local height, terrain and clearing checks to the whole ride, return, station, queue and exit before offering a site. Validate **Okinawa Coast**, **Canyon Calamities**, **Lucky Lake** and **Rainforest Romp**. |
| 4. Long and high-excitement coasters | Interactive track drafting, simulation, fixes, tuning, closure and saved designs exist. | Plan a length and excitement budget, reserve the return corridor, give multiple viable station lengths, and allow revising an existing layout after testing. Compare measured ratings and length with the selected objective. Prove one 1,000 m / 7.00 ride in **Rollercoaster Heaven**, then ten distinct entries, then **Ghost Town** under financial constraints. |
| 5. Inherited parks and throughput | Ride opening, closing, pricing, demolition, mechanic dispatch, patrols, path signs and cleanup exist. | Add an exceptions report for closed, unreachable, low-throughput or repeatedly failing rides. Offer inspection frequency, refurbishment, train and dispatch settings on operating rides, queue extension, and a route repair action. Preserve scenery and functioning exits. Test reopening **From the Ashes** and stabilizing **Six Flags Magic Mountain** without mass replacement. |
| 6. Research and catalog accuracy | Research focus and filtered build menus exist. | Make funding adjustable, expose the public research progress and alert on useful unlocks. Separate coasters from other saved designs. Close the three specialist coaster gaps and route water coasters to the correct builder. Test a limited start in **Park Maharaja** and a coaster-only economy in **Gravity Gardens**. |

A practical first release is priorities 0–2 plus rule-aware site rejection. Keep the action menu small by surfacing the current objective, the largest shortfall and one or two legal responses. Let Neuro choose what to build and whether to spend. Reserve hidden research lists and engine formulas for offline testing.

## Win conditions and reporting gaps

| Installed goal | Parks | What the game checks | Needed feedback |
| --- | ---: | --- | --- |
| Guests by deadline | 24 | Guest target and rating ≥600 at the end of October of the given year under default deadline checks | Net guests per remaining week, outflow and safety margin. Account for early completion if enabled. |
| Park value by deadline | 8 | Park value at the deadline | Monthly change, projected shortfall and recent changes after builds. Keep company value separate. |
| Guests and rating | 8 | Simultaneous guest target and rating ≥700. After the opening month, the 29th consecutive low-rating day fails the scenario. Recovery resets the counter. | Show the in-game warning stage and days left. Prioritize recovery over growth when the clock is running. |
| Repay loan and park value | 8 | Zero outstanding loan and at least the target park value together | Cash after repayment, safe operating reserve and value trend. In the operating Magic Mountain sample, value already exceeded 700,000 while 50,000 remained borrowed. |
| Monthly ride income | 4 | Previous completed month's ride tickets, before expenses | Current pace and last full month's ticket sales. Gate receipts and lifetime ride profit cannot substitute. |
| Monthly food income | 1 | Previous month's shop and food/drink sales less their stock costs | Show the four finance lines and their net. Bumbly Bazaar needs 1,000 in one month. |
| Ten coasters | 2 | Ten open coaster vehicle entries with excitement ≥6.00 each | Deduplicate by ride entry (vehicle object), including inherited rides. Two designs using the same entry count once. |
| Ten long coasters | 2 | Same distinct-entry rule, excitement ≥7.00 and each ride meeting its own length minimum | Show measured metres and excitement per entry, duplicate warnings and remaining slots. Rollercoaster Heaven needs 1,000 m and Ghost Town 1,200 m. |

No installed file uses the finish-five, build-the-best or sandbox objective. Editing unfinished protected track can wait for a pack that needs it. Completing new interactive drafts is a separate capability.

## Restrictions that change the plan

* **34 paid-gate parks, 18 pay-per-ride parks and five no-money parks.** Shop prices remain a separate decision in money parks. None starts with both price systems unlocked. No-money maps still carry nominal cash data. The existing build margin, landscaping budget and low-cash response need explicit checks.
* **Five terrain locks** affect Over the Edge, Great Wall of China, Ayers Adventure, Canyon Calamities and Rainforest Romp. Route around slopes and avoid illegal grading. No installed park sets the separate tree-removal ban. A wooded theme alone is not a ban.
* **Two height caps** affect Rainbow Summit and Okinawa Coast. OpenRCT2 checks clearance above local terrain, so the same track can pass over a hill and fail over a dip. A limit on lift height alone is insufficient. **Two marketing bans** affect Rainbow Summit and Great Wall of China.
* **Harder guest generation** affects Alpine Adventures and Rocky Rambles. **Harder rating** affects From the Ashes and Lost City Founder. **Higher intensity preference** affects Extreme Heights and Wacky Waikiki. Compare attendance, refusals and exit trends and adjust the ride mix. Treat preferences as demand signals, not construction bans.
* **22 parks sell land, four sell construction rights, 15 already hold some rights.** These sets overlap. The four selling rights are Dusty Greens, Canyon Calamities, Okinawa Coast and Schneider Shores. Lost City Founder starts with 5,931 rights tiles and 3,223 fully owned tiles. Lucky Lake has water on about 84% of fully owned tiles. Owned land alone overstates dry station space.
* **32 parks include existing rides or businesses.** Keep separate counts for rides, shops and staff. Prebuilt paths can remain even on empty maps. When an exit lies in a mechanic patrol, also verify the walk can stay in range. The Crazy Castle replay exposed this distinction.

## What the menus actually cover

Across 57 opening catalogs there were **2,840 park/object pairs**. A vehicle appearing in two parks contributes two observations. Of 680 entries researched in the rollercoaster category, 649 appeared in the custom menu. Of the 31 absent, 25 had a matching saved-design menu entry. The remaining six were Heartline Twister cars. A match does not prove a design will place, run or qualify.

* The 31 custom exclusions were 15 Heartline Twister entries, nine Air Powered Vertical and seven Reverse Freefall. Nine parks start with Heartline vehicles. None starts with Heartline as its only coaster. **Okinawa Coast** starts with Bullet Trains and **Park Maharaja** with Wooden Side-Friction Cars.
* In 56 parks the saved-coaster menu included at least one object from another research category. Ghost Town, for example, offers go-karts there. Match by actual ride category and compatible vehicle before counting a design. Thirteen Water Coaster (type 74) vehicle observations were absent from the dedicated non-coaster menus and available via saved designs. Check Water Coaster classification and drafting separately.
* Ghost Town starts with five custom entries and has 22 additional eligible entries in its offline research list. Infernal Views starts with 12 and an open wooden coaster rated 7.49. Alcatraz starts with 22 and Rollercoaster Heaven with 17 eligible custom entries. These numbers measure choice, not achievable ratings. The nine custom coasters in the Crazy Castle win topped out below 6.00 in the final report.
* Gravity Gardens starts with coaster and shop research only, including 19 eligible custom vehicles. Its actual goal is debt and value. That is a different test from building ten qualifying coasters.

## Suggested test sequence

1. **Factory Capers** for a closed start and paid admission, then **Bumbly Bazaar** for finance reconciliation.
2. **Lucky Lake** for no-money play and over-water routing, then **Rainbow Summit** for a height cap without advertising.
3. **Gravity Gardens** for the next full coaster-only run. Verify the gate economy and loan strategy before taking on long coasters.
4. **Infernal Views**, **Rollercoaster Heaven**, then **Ghost Town** to isolate excitement, length and finally research and cash pressure.
5. **From the Ashes** and **Six Flags Magic Mountain** for recovery and large-park operations. **Okinawa Coast** combines the most spatial constraints with an inherited park.

## All 57 starts

The gate column is the initial open state. Prices indicate the revenue model. Custom shows eligible opening vehicles out of researched rollercoaster entries. Year targets are end-of-October deadlines. All timed guest targets also require 600 rating. A dash means none of the additional rule flags listed above applies. Values use the SDK's displayed money units. The last column is a recommended implementation test, not an extra win condition.

### RCT2

| Scenario | Objective | Gate | Prices | Custom | Special rules | Recommended test |
| --- | --- | --- | --- | ---: | --- | --- |
| Electric Fields | 700 guests Y2 | Open | Tickets | 10 / 10 | — | Use as a short baseline for timed attendance, ticket prices and incremental expansion. |
| Factory Capers | 1,100 guests Y3 | Closed | Admission | 12 / 12 | — | Test the closed-gate start and paid admission. Preserve factory access and use granted rights. |
| Crazy Castle | 1,500 guests Y4 | Open | Tickets | 13 / 13 | — | Regression park for rampart detours, mechanic access and sustained late-game attendance. |
| Dusty Greens | 5,000 monthly ride revenue | Open | Tickets | 13 / 13 | — | Buy adjoining tiles if the small footprint blocks capacity. Track ticket income per operating hour. |
| Bumbly Bazaar | 1,000 monthly shop/food net | Open | Tickets | 9 / 9 | — | Count stock costs and separate prebuilt market sales from any gains after adding attractions. |
| Infernal Views | 10 distinct ≥6.00 | Open | Tickets | 12 / 12 | — | Check the starting wooden coaster for credit and design the remaining distinct entries around terrain. |
| Lucky Lake | 2,100 guests + 700 rating | Open | No money | 13 / 13 | — | Keep scarce dry station sites available and route elevated connections across the lake. |
| Botany Breakers | 10,000 monthly ride revenue | Closed | Tickets | 11 / 11 | — | Build short, high-throughput circuits on sloping islands. Watch ride receipts after each month. |
| Alpine Adventures | 7,000 monthly ride revenue | Open | Tickets | 19 / 19 | Harder arrivals | Use longer anchor rides and measure paid throughput on steep terrain with harder guest generation. |
| Gravity Gardens | 500,000 value + zero debt | Open | Admission | 19 / 21 | — | Use coaster-only attractions and shops. Protect operating cash while retiring the loan. |
| Extreme Heights | 4,500 guests + 700 rating | Open | No money | 6 / 8 | Higher intensity | Build for high intensity and throughput without prices. Keep the rating safe while growing to 4,500. |
| Amity Airfield | 3,000 guests Y4 | Closed | Admission | 7 / 7 | — | Start a compact paid-entry core. Isolate surplus airfield pavement before scaling to 3,000 guests. |
| Ghost Town | 10 distinct ≥7.00 and 1,200 m | Closed | Tickets | 5 / 5 | — | Research more vehicles immediately. Reserve ten long routes and verify each after testing. |
| Fungus Woods | 2,500 guests Y4 | Open | Admission | 6 / 6 | — | Meet demand with a narrow wooden catalog and no starting flat thrill option. |
| Rainbow Summit | 2,500 guests Y4 | Open | Admission | 21 / 21 | Height cap, No ads | Find low-clearance routes on a hillside and grow through attractions without advertising. |

### Six Flags

| Scenario | Objective | Gate | Prices | Custom | Special rules | Recommended test |
| --- | --- | --- | --- | ---: | --- | --- |
| Six Flags Belgium | 3,500 guests Y4 | Open | Admission | 18 / 20 | — | Avoid disrupting 18 existing rides while adding capacity for the timed target. |
| Six Flags Great Adventure | 3,500 guests + 700 rating | Open | Admission | 17 / 19 | — | Preserve the starting 700-plus rating while growing attendance around the lake. |
| Six Flags Holland | 3,500 guests Y4 | Open | Admission | 19 / 19 | — | Check inherited queues and mechanic routes before adding attractions for 3,500 guests. |
| Six Flags Magic Mountain | 700,000 value + zero debt | Open | Admission | 23 / 24 | — | Check whether value already clears the target before building. Repaying debt may suffice. |
| Six Flags Over Texas | 3,500 guests + 700 rating | Open | Admission | 20 / 20 | — | Protect the existing rating during expansion and monitor transport links across rights-only land. |

### Build Your Own

| Scenario | Objective | Gate | Prices | Custom | Special rules | Recommended test |
| --- | --- | --- | --- | ---: | --- | --- |
| Build your own Six Flags Belgium | 3,500 guests Y5 | Open | Admission | 17 / 19 | — | Budget for bridges and entrance capacity as the empty footprint grows to 3,500 guests. |
| Build your own Six Flags Great Adventure | 2,500 guests Y5 | Open | Admission | 17 / 19 | — | Use existing construction rights to link isolated sites. Reserve cash for the first anchor rides. |
| Build your own Six Flags Holland | 3,500 guests Y6 | Open | Admission | 19 / 19 | — | Use the longer deadline to stage expansion around water and avoid oversized empty paths. |
| Build your own Six Flags Magic Mountain | 700,000 value + zero debt | Open | Admission | 22 / 23 | — | Grow park value from scratch while servicing the initial 50,000 loan. |
| Build your own Six Flags Park | 1,500 guests Y4 | Closed | Admission | 20 / 20 | — | Use the empty map to test autonomous opening, gate pricing and a connected first district. |
| Build your own Six Flags Over Texas | 3,000 guests Y5 | Open | Admission | 20 / 20 | — | Route from owned land across the granted rights before extending the path network. |

### Wacky Worlds

| Scenario | Objective | Gate | Prices | Custom | Special rules | Recommended test |
| --- | --- | --- | --- | ---: | --- | --- |
| Canyon Calamities | 1,000 guests Y3 | Closed | Admission | 14 / 16 | Terrain locked | Connect the canyon sides using rights and elevated paths without changing terrain. |
| Great Wall of China | 800 guests + 700 rating | Open | No money | 11 / 11 | Terrain locked, No ads | Maintain 700 without marketing or landscaping. Route across the existing slopes with no cash checks. |
| Mines of Africa | 900 guests Y2 | Closed | Admission | 7 / 8 | — | Reopen the five inherited rides selectively. Audit 1,148 path tiles and add staff before expanding. |
| Ayers Adventure | 1,500 guests Y3 | Open | Tickets | 9 / 11 | Terrain locked | Serve the existing attractions without leveling the site. Price rides individually. |
| Rollercoaster Heaven | 10 distinct ≥7.00 and 1,000 m | Open | No money | 17 / 18 | — | Use unlimited funds to test long circuits. Check length and excitement after each opening. |
| Mirage Madness | 1,500 guests Y5 | Open | Tickets | 12 / 12 | — | Check the supplied transport and the transfer to the oasis before duplicating it. |
| Sugarloaf Shores | 115,000 value + zero debt | Open | Admission | 5 / 5 | — | Use the inherited income stream to rebuild cash from 1,000 before paying down debt. |
| Park Maharaja | 1,000 guests Y3 | Closed | Admission | 1 / 1 | — | Open with side-friction cars and supporting rides. Prioritize research before buying more land. |
| Over the Edge | 225,000 value Y4 | Closed | Admission | 6 / 6 | Terrain locked | Fit level platforms on the existing terrain. Track park value against the four-year deadline. |
| Wacky Waikiki | 1,100 guests Y5 | Closed | Admission | 8 / 8 | Higher intensity | Match the higher intensity preference on steep islands and test willingness to board. |
| Rainforest Romp | 275,000 value Y4 | Closed | Tickets | 8 / 8 | Terrain locked | Fit value-producing rides in the clearing without terraforming. Keep the gate and ride prices distinct. |
| From the Ashes | 150,000 value + zero debt | Closed | Admission | 8 / 8 | Harder rating | Triage 28 closed businesses and rides. Reopen viable ones and monitor the harder rating rule. |
| Icy Adventures | 200,000 value Y5 | Open | Admission | 3 / 3 | — | Borrow before the first build. Compare buying cheap land with clearing the refinery. |
| European Extravaganza | 2,000 guests Y4 | Open | Admission | 8 / 8 | — | Audit the seven inherited rides, crowd distribution and staffing before expanding the cultural sites. |
| Beach Barbecue Blast | 2,200 guests Y5 | Open | Admission | 9 / 11 | — | Connect the inherited attractions to new shoreline development before purchasing more space. |
| Lost City Founder | 1,500 guests + 700 rating | Open | Tickets | 14 / 14 | Harder rating | Find legal path connections across rights-only tiles and recover quickly under harder rating rules. |
| Okinawa Coast | 2,500 guests Y5 | Open | Admission | 1 / 1 | Height cap | Fit low rides above water and buy coastal rights. Only Bullet Trains start unlocked for coasters. |

### Time Twister

| Scenario | Objective | Gate | Prices | Custom | Special rules | Recommended test |
| --- | --- | --- | --- | ---: | --- | --- |
| Sherwood Forest | 1,000 monthly ride revenue | Open | Tickets | 10 / 10 | — | Benchmark last-month ticket receipts using the five existing rides before adding another. |
| Crater Carnage | 100,000 value Y2 | Closed | Admission | 10 / 10 | — | Use a two-year value budget and compare stations on slopes against leveling costs. |
| Alcatraz | 10 distinct ≥6.00 | Open | No money | 22 / 22 | — | Route ten distinct qualifying coasters around the water. Keep stations on viable dry sites. |
| Extraterrestrial Extravaganza | 240,000 value + zero debt | Closed | Admission | 6 / 8 | — | Recover revenue from the inherited park before borrowing for high-value additions. |
| Schneider Shores | 150,000 value Y3 | Closed | Admission | 6 / 7 | — | Price land and construction rights separately. Preserve cash under a 5,000 loan cap. |
| Rocky Rambles | 250,000 value + zero debt | Closed | Tickets | 12 / 12 | Harder arrivals | Protect cash under difficult guest generation and a 12,000 loan ceiling. Track debt separately. |
| Mythological Madness | 170,000 value Y4 | Closed | Tickets | 8 / 8 | — | With no borrowing capacity, fund new rides from operations and avoid unnecessary land purchases. |
| Rock ‘n’ Roll Revival | 265,000 value + zero debt | Open | Tickets | 3 / 4 | — | Rehabilitate the seven inherited rides and decide when buying adjacent land pays off. |
| Gemini City | 300,000 value Y5 | Closed | Tickets | 5 / 7 | — | Compare monthly value gains with existing ride upkeep. Reuse the long prebuilt path network. |
| Metropolis | 1,100 guests + 700 rating | Open | Admission | 7 / 7 | — | Use compact layouts, vertical separation and short queues while watching the rating countdown. |
| Woodstock | 1,500 guests Y2 | Closed | Admission | 5 / 7 | — | Front-load paid admissions for the short deadline. Open the gate as soon as the core works. |
| Cliffside Castle | 1,500 guests + 700 rating | Open | Admission | 8 / 8 | — | Trim inherited path detours and build a small operating core before rating warnings accumulate. |
| Animatronic Antics | 320,000 value Y3 | Open | Admission | 11 / 12 | — | Audit 45 inherited rides and businesses. Grow value quickly with limited borrowing headroom. |
| Coastersaurus | 2,700 guests Y4 | Closed | Tickets | 7 / 7 | — | Maintain the supplied park with only two initial staff. Check rights before crossing the exhibits. |

## Evidence and limits

The survey loaded each local SC6 in a separate headless OpenRCT2 session. The first pass sampled March 1 of Year 1, reading scenario objectives, park flags, land ownership, path layers, finances, rides and available research. A temporary diagnostic plugin collected the additional fields only in isolated survey sessions. The second pass compared starting ride objects with the eight ride and shop catalogs from the live director. Future research was checked offline only. The survey issued no build orders. Counts are local to this installation and its track library. Guests, cash and rating can change during the first few ticks. Water and slope percentages use fully owned tiles and can overlap. A sale listing says nothing about whether a purchase is necessary or affordable.

**Code references** (paths under this checkout)

* [Director actions](../packages/orchestrator/src/director/schemas.ts), [operator controls](../packages/orchestrator/src/console/controller.ts), [finance execution](../packages/orchestrator/src/director/live/management.ts), [objective text](../packages/orchestrator/src/director/presenter.ts) and [alerts](../packages/orchestrator/src/director/park-director.ts).
* [Catalog filters](../packages/orchestrator/src/director/live/proposals.ts), [vehicle matching](../packages/orchestrator/src/solver/td6-placement.ts), [station sites](../packages/orchestrator/src/coaster/station-sites.ts), [path routing](../packages/orchestrator/src/solver/pathfinder.ts) and [flat ride placement](../packages/orchestrator/src/solver/flat-rides.ts).
* [Builder compatibility](coaster-compatibility.md), [information access](information-access-audit.md) and [Crazy Castle retrospective](crazy-castle-retrospective.md).
* Pinned OpenRCT2 source under `vendor/openrct2-src/src/openrct2/` includes `scenario/ScenarioSources.cpp`, `scenario/ScenarioObjective.cpp`, `scenario/Scenario.cpp`, `world/Park.cpp`, `world/MapOwnership.h` and `world/ConstructionClearance.cpp`. The SDK reports money in tenths internally. Tables divide those values by ten.
