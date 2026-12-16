# RCT2 scenario readiness

**57 installed parks. Nine verified wins across all eight objective families.** The remaining 48 parks have no verified win in this survey. A successful opening or an available vehicle establishes only that part of the run.

The original survey at `6669813` covered 15 original challenges, five operating Six Flags parks, six Build Your Own maps, 17 Wacky Worlds and 14 Time Twister scenarios. A fresh headless check loaded all 57 starts. Every gate state, pricing model and opening custom vehicle count matched the table below. The objective family totals also matched.

The initial check also reloaded six saved games in isolated headless sessions. All six reported completed. Two were copies of the Crazy Castle run. The later Sherwood Forest, Crater Carnage and Rollercoaster Heaven saves also reported completed after reloading. The Bumbly Bazaar SDK log also records completion of its monthly food objective. From the Ashes continued from a Year 3 recovery save. These are operator-directed runs using Neuro’s controls.

## Coverage by objective

| Objective | Verified wins / parks | Completed parks | Next useful test |
| --- | ---: | --- | --- |
| Guests by deadline | 1 / 24 | Crazy Castle | Rainbow Summit combines a height cap with an advertising ban. |
| Value by deadline | 1 / 8 | Crater Carnage | Try Over the Edge with locked terrain and a longer deadline. |
| Guests and rating | 1 / 8 | Great Wall of China | Lost City Founder combines a harder rating with construction rights and 1,500 guests. |
| Repay loan and reach value | 2 / 8 | Gravity Gardens, From the Ashes | Six Flags Magic Mountain tests keeping an operating park profitable while repaying debt. |
| Monthly ride income | 1 / 4 | Sherwood Forest | Dusty Greens raises the target to $5,000 and tests expansion on a small footprint. |
| Monthly shop and food income | 1 / 1 | Bumbly Bazaar | Check how much the inherited market earned before crediting additions. |
| Ten distinct coasters | 1 / 2 | Infernal Views | Alcatraz tests a second set of vehicles. |
| Ten distinct long coasters | 1 / 2 | Rollercoaster Heaven | Ghost Town adds research, money constraints and a 1,200 m minimum. |

Four wins are original challenges, three are in Wacky Worlds and two are in Time Twister. Great Wall of China and Rollercoaster Heaven have no money. Both Six Flags groups remain unverified.

## Progress since the survey

* **0. Opening.** Neuro can call `open_park` without arguments. The director checks the gate again after the action. The operator can disable opening in the console during play and retains control of closing.
* **1. Economy.** The initial brief lists the pricing model and applicable restrictions. Action schemas filter prices, campaigns and terrain operations. Shop and facility pricing remains separate from ride tickets. Failed finance batches identify the failed operations. Inspect finances before retrying because the game can apply the other changes.
* **2. Objectives.** Inspect the scenario for target pace, the remaining loan and value gap, rating countdown, monthly income or qualifying coasters. Inspect finances for the current and prior month. The coaster checklist uses measured ratings, open status, vehicle entry and measured length. Two layouts using the same vehicle entry can only count once. The estimates during drafting are provisional.

[Scenario tests](../tests/scenario.test.ts) cover Factory Capers, Electric Fields, Lucky Lake, Rainbow Summit, Bumbly Bazaar and Infernal Views. With Time Twister installed they also check Sherwood Forest and Cliffside Castle. The live tests check the initial reports and opening controls. They do not play through the parks.

## Great Wall of China — guests and rating

**Completed August 21, Year 1, with 807 guests and a 927 rating.** The targets were 800 guests and a rating of 700. A separate session reloaded the later autosave and confirmed completed status with 849 guests and a 947 rating. The headless run used Neuro’s director controls from the original open park with zero guests, no staff and 17 accessible path tiles. Money was disabled. The run used no advertising, terrain edits or saved ride designs. Some site plans removed vegetation. The ride report still displayed nominal prices in this no-money scenario.

| Year 1 checkpoint | Guests | Rating | Scenario report |
| --- | ---: | ---: | --- |
| March 20 | 61 | 605 | Opening month grace period |
| April 4 | 116 | 691 | Three days below 700, 26 days left |
| April 13 | 155 | 742 | Countdown cleared |
| June 2 | 389 | 764 | No active countdown |
| July 25 | 672 | 895 | No active countdown |
| August 20 | 803 | 929 | Both thresholds met, still in progress |
| August 21 | 807 | 927 | Completed |

Open a mix of gentle and thrill rides during the grace period. The first five were a swinging junk, dragonhead dodgems, fighting kites, merry-go-round and firecrackers. When guests asked for more thrills, the park gained a second firecracker ride and swinging junk alongside a circus. The rating recovered as attendance grew. This run does not isolate the effect of any one ride.

| Custom coaster | Vehicle | Measured excitement | Intensity | Nausea |
| --- | --- | ---: | ---: | ---: |
| Thunder Gate | Dragon Trains | 4.78 | 5.32 | 2.15 |
| Pine Ridge | Wooden Roller Coaster Trains (6 seater) | 5.38 | 6.87 | 3.84 |
| Lantern Chase | Mouse Cars | 2.87 | 3.32 | 1.90 |

The finished park had 14 rides and 13 stalls or facilities. Expand cleaning staff and food service as crowds grow. Near completion the survey recorded 13 litter items and zero navigation complaints, though 202 guests were hungry. Check the scenario status again after crossing the target before declaring victory.

## Rollercoaster Heaven — ten long coasters

**Completed in Year 5.** The game requires ten different open coaster entries, each at least 1,000 m long with excitement of 7.00 or higher. This headless run began from the original no-money scenario with zero qualifiers. An operator used scripts to select sites and individual elements through Neuro’s director controls. All eleven coasters were custom builds. No saved designs were used.

The completion flag persisted during retesting, even when the current count dropped to nine. The exact moment the tenth coaster first qualified was missed. After further tuning and one more build, the March 29, Year 6 report showed all eleven qualifying at once. A separate session reloaded the winning save and verified completion and 11/10 on April 3, Year 6 with 1,454 guests and a 796 rating.

| Coaster | Vehicle | Measured length (m) | Excitement |
| --- | --- | ---: | ---: |
| High Sierra | Giga | 1,159 | 7.82 |
| Yellow Lightning | Yellow Taxi | 1,066 | 7.94 |
| Cloudbreak | Floorless Twister | 1,394 | 8.22 |
| Redwood Run | Wooden | 1,082 | 7.59 |
| Skyline | Hyper-Twister | 1,112 | 7.83 |
| Sunset Spiral | Corkscrew | 1,074 | 7.03 |
| Gold Rush | Stage Coaches | 1,320 | 7.53 |
| Night Drive | Limousine | 1,131 | 7.00 |
| Pacific Swell | Surfing | 1,346 | 7.75 |
| Northwind | 4-across Inverted | 1,368 | 7.92 |
| Solar Flare | Multi-Dimension | 1,055 | 7.73 |

* **Check trains after opening.** Northwind measured 4.45 excitement and 11.02 intensity with one eight-car train. Closing it and switching to two five-car trains yielded 7.92 and 9.33 on the same track. Night Drive measured 6.73 with five cars, 6.72 with three and 7.00 with four. Nearby track also changed during these tests.
* **Leave room for the return.** The abandoned compact inverted draft ran into its own track. Solar Flare’s early returns gave 979 m and 996 m. A wider banked turn brought the estimate to 1,046 m. The simulator used four cars and predicted 7.44 excitement. The game opened it with six cars and measured 7.73.
* **Allow a margin.** Sunset Spiral improved from 6.79 to 7.03 after planting. Even a small change could put it or Night Drive below target. For Ghost Town, only four of these layouts would clear 1,200 m.

### Repeat runs through the SDK

These trials started from the scenario file on different revisions. They measure agent behavior and builder limitations. The verified win count above counts parks once.

| Run | Result | Evidence |
|---|---|---|
| GPT-6.1 Terra | Won, 10/10 | Seven of 23 custom stations had no first move. Two suggested turn changes hit redwoods. |
| GPT-6 Luna | In progress, 7/10 | Six qualifying custom rides plus Touchwood. All 41 custom stations had an initial option. One of 11 suggested edits hit the draft’s own track. |

Luna stopped at 0/10 after 13 actions and resumed with a request to persist, without strategy advice. Its last report on May 12, Year 3 showed 1,064 guests and rating 476. Of 3,459 actions, 2,492 were park inspections. Polling while waiting for ratings inflated that count. The run ended when the agent stopped trying sites. This does not establish that the remaining types could not fit. The operating-mode fallback observed during this run has since been corrected.

## Crater Carnage — timed park value

The closed, empty park starts with $10,000 cash, paid admission and a $100,000 park value target at the end of October, Year 2. The original path menu had no extensions. The last path tile inside the gate is a descending ramp. The only level tile inside was flanked by scenery. After changing the path planner, the headless playthrough restarted from the original scenario and used Neuro’s director controls.

* **Access.** Extend along the open edge of the ramp at (72,39). The 11-tile route to a level landing at (67,41) cost $247. The construction regression checks that every tile joins the reachable network and that a ride can open.
* **Opening.** Build a pirate ship, dodgems, motion simulator, haunted house and Dinosaur Egg Ride, plus drinks, food and toilets. Open at $20, then raise admission to $35 and eventually $40 as attractions open. Use ride advertising and half-price entry. Temporary loans funded construction.
* **Space.** A proposed station at (54,69) failed because a Meteor Crater Inverted Corner occupied the site. Leveling the south sector for $445 added 17 flat buildable tiles. The next Corkscrew menu offered five sites. Recheck actual placement after any terrain work.
* **Custom coasters.** Impact opened first. Aftershock used a steep drop and two corkscrews. Bedrock used mine trains, a helix, two lifts and a near pass over the midway. All three were drafted in the park. No saved designs were placed.
* **Timing.** Value fell from $97,073 on August 31 to $90,198 on September 1 of Year 1. Bedrock brought the park above target that October. The scenario remained in progress with $106,891 value and no debt on October 23. More rides, including the newly researched Magic Carpet, and additional food and drink stalls helped maintain the park through Year 2.

**Deadline result.** The first check after October of Year 2 (March 1, Year 3) reported completed with $136,550 park value, $17,636.70 cash, no loan, 1,196 guests and an 801 rating. October operating income before construction and land was $2,962.80. The later autosave reopened with $132,029 value and completed status.

| Year 2 checkpoint | Park value | Action |
| --- | ---: | --- |
| July 1 | $128,652 | Monitor the reserve above target. |
| August 1 | $111,775 | Inspect reliability and downtime. |
| September 3 | $126,702 | Extinction, Horn Clash, Meteor and Hatchery had been refurbished for $743.10 total. |
| October 2 | $122,553 | Renew Rift Raft, Fossil House and Orbital later in October for another $358.70. |
| First completion report | $136,550 | Check the scenario status after the deadline. |

The seven refurbishments cost $1,101.80. Attendance, ride use and age also changed between checks. This run shows a workable reserve strategy but cannot establish the value gained from each refurbishment.

## Sherwood Forest — monthly ride income

Sherwood Forest opened with 220 guests and five operating rides. In isolated headless runs we used Neuro’s ride price controls and inspected the scenario, finances, rides and retention reports. We kept the original rides and staff, with no ads, loans or construction. The objective checks the previous full month's gross ride tickets at the month boundary. Read the **Last full month** line even when the new month shows a shortfall.

| Run | March tickets | April tickets | First completion check |
| --- | ---: | ---: | --- |
| Original prices | $444 | $421 | Still in progress May 1 |
| Only junior coaster at $6.50 and Trebuchet at $4 | $909 | $1,001 | May 1, Year 1 |
| Adjust in March, revise in April | $831 | $1,078 | May 1, Year 1 |
| Revised fares from opening | $1,094.50 | — | April 1, Year 1 |

| Ride | Original | March adjustment | Revised |
| --- | ---: | ---: | ---: |
| Log Train Junior Coaster | $2 | $5 | $6.50 |
| Trebuchet Ride 1 | $2 | $3 | $4 |
| Crazy Golf | $1 | $2.50 | $3 |
| Sherwood Circus | $1.50 | $1.50 | $0.50 |
| Ferris Wheel | $1 | $1 | $1 |

The first adjustment left the circus with zero new riders and 12 price objections. Crazy Golf had 30 long-wait complaints. The junior coaster and Trebuchet each recorded 98 additional riders by the April 1 check. On the fresh run with revised fares, the circus gained 22 riders and the retention report showed zero price objections. March operating income before construction and land was $453.80. The park still had 31 long-wait complaints about golf.

The run with two fare changes cleared the target by just $1. The run with a second round of adjustments had 304 guests and a rating of 838 at the May 1 check. The control had 302 guests and a rating of 814. Its junior coaster was down at the check. These are individual runs and downtime can affect the comparison. Start with the busiest rides, check price objections on idle rides and verify the monthly ledger before paying for new capacity.

## Gravity Gardens and Infernal Views on the desktop

Both parks were played through the Neuro SDK on the desktop using engineering guidance and variable game speed. No saved design was placed. Both winning saves were reopened in isolated sessions and reported completed.

* **Gravity Gardens** completed on June 30 of Year 3 with a zero loan and $513,135 in park value. The park inherited Treetop Flyer. We opened 29 custom coasters, including one that finished construction just after the completion notice. The same run resumed from a Year 3 autosave after a station planner fix. The reopened winning save showed $507,812. Budget for depreciation while waiting to repay debt.
* **Infernal Views** completed on July 17 of Year 5. The inherited wooden coaster and nine custom coasters counted. Ignition measured 5.94 before $477 of sci-fi scenery raised it to 6.10. Twin Embers measured 7.01. Brimstone reached 1,074 m but only 6.62 excitement at completion. These results still leave the combined length and excitement challenge open.

## Current coverage and next tests

**3. Buildable space.** [Construction tests](../tests/construction-rules.test.ts) exercise the opening moves below. They check path connectivity and ride opening. They do not establish sustained attendance or scenario wins.

| Area | Scenarios | Observations |
| --- | --- | --- |
| 3A. Local rules | Rainbow Summit, Canyon Calamities, Rainforest Romp | Opened a Spiral Slide under a height cap and a Merry-Go-Round on locked terrain. Rainforest Romp also passed the path and ride test. The offline test checks clearance over a dip. |
| 3B. Existing rights | Lost City Founder | All 60 starting paths are outside. Built three tiles inward from the centre gate and opened a Merry-Go-Round. Engine queries accepted a walkway above and beneath a rights tile and rejected ground level. |
| 3C. Purchases | Dusty Greens, Okinawa Coast | Checked cancellation, a spending cap and expired quotes. On Okinawa Coast the graphical motor bought 3×3 land and rights parcels through the native tool. |
| 3D. Combined planning | Lucky Lake, Okinawa Coast | Connected a five-tile water crossing and opened a Merry-Go-Round with a queue crossing water at Lucky Lake. Opened Flying Saucers at Okinawa Coast. |

[Land survey and purchase controls](neuro-integration.md) compare existing space with adjoining square parcels. The search offers one candidate per size and ownership type. It estimates proximity and relief. It cannot guarantee that a particular layout will fit after purchase. The builder checks again on the updated map. Stations and huts still use owned surface sites. [Tunnels](coaster-compatibility.md#watching-underground-construction) and bridges can carry connecting routes. Path expansion tries one longer crossing alongside short extensions.

Run `node scripts/test-land-motor.ts` with the rebuilt graphical client and plugin to check both purchase modes. Append `--visible` to watch the isolated run. The test fails if a purchase falls back to direct execution.

**4. Long coasters.** Rollercoaster Heaven passed with ten distinct qualifying custom entries. Check actual trains and ratings after opening. The next test is Ghost Town, which starts with only five eligible vehicles. Prioritize research controls from priority 6 before that run.

**5. Inherited parks and throughput.** Neuro can [inspect operations and service rides](neuro-integration.md) individually. The [scenario tests](../tests/ride-service.test.ts) cover two opening interventions.

- **From the Ashes** — A nine-tile connection restored access to eight inherited rides. The test checks the existing paths, queues and fence, refurbishes a ride, changes its inspection interval and reopens it. It also exercises train and dispatch requests.
- **Six Flags Magic Mountain** — Extended Crooked House’s queue from one tile to two, checked both walking routes and reopened it. A crowded park may have room for only a partial extension.

Run `node scripts/test-service-motor.ts` to check the graphical inspection, refurbishment, dispatch and path repair controls in From the Ashes. Append `--visible` to watch. From the Ashes has since passed the full objective on a recovery branch. Magic Mountain still needs a full run.

**From the Ashes, graphical run.** Repaired both monorail exits and one queue, opened the monorail and refurbished Flying Saucers. A sector sweep in Central Park cleared 11 obstructions for $342 and unlocked 18 tiles. Second Spring opened with a connected 17-tile queue after five vegetation removals ($258) and $664 of construction. The mini coaster now has a path to its exit but the game reports an incomplete track circuit. Space Rings 1 still needs a connection. This run has not met the value and repayment objective.

**From the Ashes, recovery test.** The Year 2 June restore predates Second Spring. On this branch, Fairground Cakes opened at (35,62). The looping coaster search went from zero candidates to five with vegetation clearance. A station at (44,31) had a proposed 11-tile queue and two vegetation removals for $28. This quote covers clearance only. The full layout and its cost remain untested.

| Month | Operating balance before construction and land |
|---|---:|
| June Y2 | −$1,423.50 |
| July Y2 | −$523.20 |
| August Y2 | +$49.50 |
| September Y2 | +$463.40 |
| October Y2 | +$1,796.80 |
| March Y3 | −$551.20 |

Marketing is paid up front. September included $1,500 for six weeks of coaster ads and half-price admission. October benefited from those campaigns and rainy-day umbrella sales. Staff reductions and paused research brought monthly wages from $1,170 to $930 and research from $200 to zero. A $2,000 repayment cut interest from $610 to $549.20 per full month. Changing several settings together prevents attributing the turnaround to a single intervention.

**April 10, Year 3.** The park has $1,963.20 cash, $18,000 debt and $73,490 of the required $150,000 value. The rating hit zero despite clearing all isolated litter. There were still 38 items on connected paths. Of 985 guests, 208 reported navigation trouble, 156 were thinking of leaving, 448 had low food bars and 260 had low drink bars. These groups overlap. Two neighboring cells near (28,60) and (36,60) accounted for 97 navigation complaints and 125 low food bars. Exits continued at an estimated 3–9 per week over the last four complete weeks. A nine-tile detour closure and reopening the old sign at (44,72) did not resolve the concentration. The monorail returned to service with 46 visits in one week despite high historical downtime.

**Path simplification experiment.** Three headless copies of the April 10 save started with 208 navigation complaints among 985 guests. The survey found 435 junctions and 80 dead ends on regular paths. A three-sign closure near (32,55), (31,63) and (33,60) excluded 39 tiles and removed 14 junctions from guest routes. A second optional sign at (31,70) excluded 28 more tiles.

| May 3, Year 3 | Accessible tiles | Navigation complaints | Guests | Complaint rate |
|---|---:|---:|---:|---:|
| Existing paths | 1,120 | 226 | 1,027 | 22.0% |
| Southwest district closed | 1,081 | 179 | 1,012 | 17.7% |
| District and second branch closed | 1,053 | 199 | 1,014 | 19.6% |

The district alone performed best in this short comparison. Nearby complaints fell from 97 to 17. The rating stayed at zero in every run. This was one trial per configuration with slightly different timing, so repeat over longer periods before removing any paths. Reopening the district as a group restored all 39 tiles. An independent nine-sign test closed and reopened an 86-tile district. No permanent path edits were made.

**Follow-up tests on separate copies.** A mesh fence at (33,33) separated Space Rings 1 from the midway. Removing the fence alone left the path edges unchanged. Reapplying the existing surface at (33,34) restored the queue and exit, bringing 19 tiles into service without building a new path. With this repair and the southwest closure, the ride served 16 guests by May 3. Navigation complaints ended at 191 among 1,003 guests. Park rating remained zero.

In a separate removal trial, sections of 18, 6 and 7 tiles were closed for a week and then removed. All 1,108 guest-accessible tiles stayed accessible. A reserved site and a worker placed inside a closed section each blocked a removal query. The southwest district itself contains protected tiles and remains a signs-only option.

### From the Ashes — exit access experiment

**Open the mesh fence at (33,52) first.** Inspect paths for the current reconnect ID. The fence separates two regular dead ends. Reapplying the same path surface after removing the fence joins them without adding a tile or intersection. The estimated shortest walk from the farther end to the gate approach drops from 102 to 32 steps. These distances describe the path network, not a prediction of a particular guest's choices.

The April 10, Year 3 save had 985 guests and a rating of zero. Of 178 guests with low happiness, 158 were hungry and 155 wanted to go home. Of 208 reporting navigation trouble, 94 felt lost, 84 could not find the exit and 86 could not find a destination. These are overlapping counts from visible thoughts. Hunger alone did not explain the problem.

Eight separate headless runs began from that save, with the same existing campaigns. Results below are after approximately four game weeks. Estimated exits equal admissions minus the change in park population. Low happiness means the displayed bar is at or below 25%. Each row is one run, with varying arrivals, breakdowns and timing.

| Intervention | Estimated exits | Cannot find exit | All navigation complaints | Low happiness | Rating |
|---|---:|---:|---:|---:|---:|
| No change | 15 | 110 | 223 | 188 | 0 |
| All ten food and drink stalls at $1 | 15 | 99 | 228 | 185 | 0 |
| Close southwest district using three signs | 31 | 65 | 153 | 173 | 0 |
| Southwest closure and $1 stalls | 31 | 72 | 144 | 179 | 0 |
| Open fence at (23,60) | 154 | 6 | 18 | 19 | 794 |
| Open fence at (33,52) | 172 | 3 | 26 | 9 | 729 |
| Open fences at (23,60) and (29,33) | 172 | 6 | 12 | 17 | 782 |
| Open northern fence at (29,33) alone | 12 | 94 | 208 | 187 | 0 |

The $1 trial reduced price objections from 45 in the unchanged run to eight, with almost no change in the number of unhappy guests. Opening either southern fence allowed many more departures. The northern fence saved more walking steps locally but did little on its own. The paths report now ranks openings by nearby navigation complaints. Review the new network after each edit before opening another fence.

**Longer check.** Two more copies opened only (33,52). Both inherited the existing campaigns. At the end of week two one copy spent $1,200 on six weeks of advertising for the suspended coaster. The following figures are from June 10 after eight game weeks. No construction or loan changes were made.

| New advertising | Admissions | Estimated exits | Exit complaints | Rating | Cash | Park value |
|---|---:|---:|---:|---:|---:|---:|
| None | 109 | 181 | 3 | 732 | $3,343.70 | $67,463 |
| Coaster campaign | 165 | 192 | 2 | 659 | $4,767.30 | $69,573 |

May operating income was $879.20 and $2,607.30 respectively. April accounts include the upfront campaign charge. The final cash difference was $1,423.60, but shop sales and arrivals varied between runs. Only two guests entered the first copy over the last two weeks. Litter ended at 49 and 75 items respectively, so watch sanitation while bringing in more guests.

### From the Ashes — refurbish or build?

Three headless runs started from the same April 10, Year 3 save. Each opened the fence at (33,52), borrowed $6,000 to fund either option and kept the existing campaigns unchanged for four weeks. All started with $73,518 park value, $7,963.20 cash after borrowing and $24,000 debt. Each row is a single observation on May 11. Shop sales, admissions and maintenance varied.

| Action | Park value | Difference from control | Cash | Guests | Rating |
|---|---:|---:|---:|---:|---:|
| No ride work | $68,544 | — | $8,348.90 | 887 | 734 |
| Refurbish Suspended Swinging Coaster 1 | $93,224 | +$24,680 | $4,837.40 | 893 | 717 |
| Build Firecrest, a custom looping coaster | $86,276 | +$17,732 | $5,635.20 | 910 | 809 |

The suspended coaster cost $4,902.40 to refurbish. Close twice to empty it, refurbish and reopen. It carried 60 more riders by May 11. In the construction run the original coaster carried 144 more and Firecrest carried 12. Both interventions showed 0% downtime on the affected ride at the checkpoint. Refurbishment resets that statistic. Four weeks is too short to establish a difference in breakdown rates.

Firecrest used a four-tile station at (48,31) facing west, a tall lift, banked turnaround, gentle drop, climb, two wide banked turns, a headchopper and a small airtime hill before closing the circuit. The resulting 273 m ride scored 2.50 excitement and 2.01 intensity. Cash fell $4,050.70 from the start through opening, including operating receipts and expenses, an abandoned Mouse Cars station and $70 in vegetation clearance. The first station fit but offered no outgoing track. Clearing near (50,30) opened up the second site. Check the first track choices before committing to a layout.

**Timing matters.** A later test on the refurbishment branch spent $279.90 to refurbish Enterprise 1 and $944 to build another Enterprise. Then $1,318 in eight smaller refurbishments (#1, #5, #6, #16, #17, #28, #29 and #32) coincided with a rise from $90,258 to $127,751 over one week. Plan enough cash to renew several rides together as the loan approaches zero. Demolishing the closed mini coaster freed about $5,100 but cost around $20,000 in displayed park value on two branches.

### From the Ashes — completed from the Year 3 recovery save

**June 28, Year 4.** The scenario report confirmed completion with $158,062 park value, $0 loan, $5,212.80 cash, 1,736 guests and a 671 rating. This continued the Firecrest run through Neuro's director in headless OpenRCT2. The $150,000 target uses park value. There is no requirement to sell inherited rides or clear the debt by a particular year.

1. Keep the original suspended coaster open while paying down the loan. Run ride advertising for it alongside park advertising and half-price admission. Renew as the campaigns expire while cash permits. The gate fee was $50 after the four-week comparison, $40 during the middle of the recovery, then $50 again. Repay in $1,000 increments while reserving roughly $4,300 for the next campaigns and operations. Five extra handymen joined in March of Year 4. Debt reached zero in May.
2. Recheck paths as crowds shift. At 1,792 guests the park had 140 navigation complaints, including 85 about finding the exit. A mesh fence at (29,33) had 57 nearby complaints. Removing it joined two dead ends and shortened the estimated gate walk from 145 to 23 steps. By June 12 there were three navigation complaints, none about the exit. Rating rose from 284 to 725. This northern connection had done little by itself in the earlier trial.
3. With $9,969.50 in cash, renew the two Enterprises, two Fabergé Egg rides, two cinemas, Circus, Space Rings, The Ash House and Flying Saucers. These ten cost $1,793.80. The Crooked House (#14) declined refurbishment and reopened. Value went from $82,664 to $136,269 by June 20.
4. Refurbish and reopen the suspended coaster for $4,902.40. Let ratings recalculate and check the scenario report. Firecrest had carried 918 riders with 0% displayed downtime by the completion check. The combined strategy won. The comparison does not establish whether either strategy alone would have won.

**6. Research and catalog accuracy.** Neuro can already set funding from 0 to 3 and select a research focus with `manage_finances`. The research report lists funding, priorities and invented rides. A focus-only change defaults funding to normal. Verify that behavior when switching priorities. Remaining work includes reporting the public development stage and expected date, flagging newly available rides and checking that the right build menu updates after each unlock.

## How to judge a run

* **Timed guests** require the target and at least 600 rating at the end of October in the specified year under default deadline checks. **Timed value** uses park value at the deadline. The report gives required net guests per week or average monthly value gain. Compare actual gains with the required pace after each month.
* **Guests and rating** requires both targets together. After the opening month the 29th consecutive day below 700 fails the scenario. The report shows the countdown. Recovering resets it.
* **Debt and value** requires a zero loan and sufficient park value simultaneously. Check cash after repayment and allow for recurring expenses.
* **Monthly income** uses the previous completed month. Ride objectives use gross ticket receipts. Food objectives combine shop and food/drink sales less both stock costs. Gate revenue does not count.
* **Coaster objectives** count open, distinct vehicle entries. The short challenge needs 6.00 excitement. The long challenge needs 7.00 plus the minimum length on each qualifying ride. Check the measured figures after opening.

No installed file uses the finish-five, build-the-best or sandbox objective. Editing unfinished protected track can wait for a pack that needs it.

## Restrictions that change the plan

* **34 paid-gate parks, 18 pay-per-ride parks and five no-money parks.** Shop prices remain a separate decision in money parks. None starts with both price systems unlocked. No-money maps still carry nominal cash data. Check build margins, landscaping budgets and low-cash responses during a sustained no-money run.
* **Five terrain locks** affect Over the Edge, Great Wall of China, Ayers Adventure, Canyon Calamities and Rainforest Romp. Route around slopes and avoid illegal grading. No installed park sets the separate tree-removal ban. A wooded theme alone is not a ban.
* **Two height caps** affect Rainbow Summit and Okinawa Coast. OpenRCT2 checks clearance above local terrain, so the same track can pass over a hill and fail over a dip. A limit on lift height alone is insufficient. **Two marketing bans** affect Rainbow Summit and Great Wall of China.
* **Harder guest generation** affects Alpine Adventures and Rocky Rambles. **Harder rating** affects From the Ashes and Lost City Founder. **Higher intensity preference** affects Extreme Heights and Wacky Waikiki. Compare attendance, refusals and exit trends and adjust the ride mix. Treat preferences as demand signals, not construction bans.
* **22 parks sell land, four sell construction rights, 15 already hold some rights.** These sets overlap. The four selling rights are Dusty Greens, Canyon Calamities, Okinawa Coast and Schneider Shores. Lost City Founder starts with 5,931 rights tiles and 3,223 fully owned tiles. Lucky Lake has water on about 84% of fully owned tiles. Station capacity over water depends on support limits and access to shore.
* **32 parks include existing rides or businesses.** Keep separate counts for rides, shops and staff. Prebuilt paths can remain even on empty maps. When an exit lies in a mechanic patrol, also verify the walk can stay in range. The Crazy Castle replay exposed this distinction.

## What the menus actually cover

The following counts predate the launch tower and Heartline layouts. All three previously excluded families now have custom builders. The 57 opening catalogs have not been recounted.

Across 57 opening catalogs there were **2,840 park/object pairs**. A vehicle appearing in two parks contributes two observations. Of 680 entries researched in the rollercoaster category, 649 appeared in the custom menu. Of the 31 absent, 25 had a matching saved-design menu entry. The remaining six were Heartline Twister cars. A match does not prove a design will place, run or qualify.

* The 31 custom exclusions were 15 Heartline Twister entries, nine Air Powered Vertical and seven Reverse Freefall. Nine parks start with Heartline vehicles. None starts with Heartline as its only coaster. **Okinawa Coast** starts with Bullet Trains and **Park Maharaja** with Wooden Side-Friction Cars.
* In 56 parks the saved-coaster menu included at least one object from another research category. Ghost Town, for example, offers go-karts there. Match by actual ride category and compatible vehicle before counting a design. Thirteen Water Coaster (type 74) vehicle observations were absent from the dedicated non-coaster menus and available via saved designs. Check Water Coaster classification and drafting separately.
* Ghost Town starts with five custom entries and has 22 additional eligible entries in its offline research list. Infernal Views starts with 12 and an open wooden coaster rated 7.49. Alcatraz starts with 22 and Rollercoaster Heaven with 17 eligible custom entries. These numbers measure choice, not achievable ratings. The nine custom coasters in the Crazy Castle win topped out below 6.00 in the final report.
* Gravity Gardens starts with coaster and shop research only, including 19 eligible custom vehicles. Its actual goal is debt and value. That is a different test from building ten qualifying coasters.

## Recommended next steps

1. **Ghost Town, priorities 4 and 6.** Check research controls first. Start research early, fund construction through ticket sales and reserve room for ten long circuits. Compare the simulated and measured train configurations and ratings before abandoning a marginal design. Reworking a tested layout remains a gap.
2. **Priority 6, research and catalog.** Start with Park Maharaja’s single coaster vehicle. Track an unlock through the research report, build menu and actual opening. Check saved-design category filtering, water coaster routing and the three specialist designs separately. Ghost Town starts with only five custom entries and needs ten, each at least 1,200 m and 7.00 excitement.
3. **Stress-test restrictions** with Rainbow Summit, Lucky Lake and Okinawa Coast. Track whether scarce station space, cash checks in no-money mode or path connectivity actually stop expansion. Keep inherited-park recovery as a regression test.

## All 57 starts

The gate column is the initial open state. Prices indicate the revenue model. Custom shows eligible opening vehicles out of researched rollercoaster entries. Year targets are end-of-October deadlines. All timed guest targets also require 600 rating. A dash means none of the additional rule flags listed above applies. Values use the SDK's displayed money units. The last column suggests a test for each park.

### RCT2

| Scenario | Objective | Gate | Prices | Custom | Special rules | Recommended test |
| --- | --- | --- | --- | ---: | --- | --- |
| Electric Fields | 700 guests Y2 | Open | Tickets | 10 / 10 | — | Use as a short baseline for timed attendance, ticket prices and incremental expansion. |
| Factory Capers | 1,100 guests Y3 | Closed | Admission | 12 / 12 | — | Test the closed-gate start and paid admission. Preserve factory access and use granted rights. |
| Crazy Castle | 1,500 guests Y4 | Open | Tickets | 13 / 13 | — | Regression park for rampart detours, mechanic access and sustained late-game attendance. |
| Dusty Greens | 5,000 monthly ride revenue | Open | Tickets | 13 / 13 | — | Buy adjoining tiles if the small footprint blocks capacity. Track ticket income per operating hour. |
| Bumbly Bazaar | 1,000 monthly shop/food net | Open | Tickets | 9 / 9 | — | Count stock costs and separate prebuilt market sales from any gains after adding attractions. |
| Infernal Views | 10 distinct ≥6.00 | Open | Tickets | 12 / 12 | — | Check the starting wooden coaster for credit and design the remaining distinct entries around terrain. |
| Lucky Lake | 2,100 guests + 700 rating | Open | No money | 13 / 13 | — | Verified a custom Mouse Cars station, both huts and connected paths over the lake. |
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
| Great Wall of China | 800 guests + 700 rating | Open | No money | 11 / 11 | Terrain locked, No ads | Won in August of Year 1. Verify the countdown resets on recovery and wait for completion after both targets are met. |
| Mines of Africa | 900 guests Y2 | Closed | Admission | 7 / 8 | — | Reopen the five inherited rides selectively. Audit 1,148 path tiles and add staff before expanding. |
| Ayers Adventure | 1,500 guests Y3 | Open | Tickets | 9 / 11 | Terrain locked | Serve the existing attractions without leveling the site. Price rides individually. |
| Rollercoaster Heaven | 10 distinct ≥7.00 and 1,000 m | Open | No money | 17 / 18 | — | Won with custom designs. Retest train length when measured intensity is too high. |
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
| Sherwood Forest | 1,000 monthly ride revenue | Open | Tickets | 10 / 10 | — | Won with the five inherited rides. Check monthly receipts after repricing. |
| Crater Carnage | 100,000 value Y2 | Closed | Admission | 10 / 10 | — | Won with three custom coasters. Track value across month boundaries and test the ramp at the gate. |
| Alcatraz | 10 distinct ≥6.00 | Open | No money | 22 / 22 | — | Route ten distinct qualifying coasters around the water. Consider supported stations where the lakebed is shallow enough. |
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
