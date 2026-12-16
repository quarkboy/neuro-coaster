# SDK report relevance audit

A report should answer the question asked. A suggestion needs an observed problem, an available response and a reason that response fits. Show uncertainty when the evidence is incomplete. Keep identifiers, costs, constraints and recovery instructions the player needs for the next step.

## What prompted this review

In Infernal Views, two requested staff reports showed 76 visible items with 61 persistent, then 29 with 13 persistent. Both ended their litter summary with “Use manage_staff clean_litter or hire_cleanup.” The old condition was any visible litter. One new item could trigger that sentence in staff, guests, rating advice and brief text. A separate director warning fires when the observed persistent count crosses from at most 40 to above 40. The warning count alone understates the number of cleanup prompts. This trace cannot establish why the model chose a particular action.

The revised reports give counts and locations. The crossing warning still points to staff inspection. Hiring adds an ongoing wage. Counts alone cannot tell us whether hiring would help. A gap in a patrol mask also says nothing about a roaming worker, and complete assignment cannot guarantee effective service.

The historical second observation read as follows. Current reports also distinguish vomit from rubbish and compare the persistent backlog over time.

```text
Litter: 29 (13 observed for at least a week).
```

A zone with all paths assigned has no gap row. It can still appear as a litter hotspot. The park total counts each item once even if two sweepers share a patrol. On a new observation history, items may already be old. Only items seen for 4,096 ticks qualify as persistent.

## Evidence and scope

The first 293 logged events of the Infernal Views playtest contained 55 incoming actor events and the following outbound text. Estimates round up UTF-8 bytes divided by four per message, state or query. This excludes protocol metadata, catalog registration, model replies, prompt caching and repeated inference inputs. It does not measure OpenRouter billing.

| Channel | Events | Estimated tokens |
| --- | ---: | ---: |
| Context including reports and motor status | 171 | 5,367 |
| Action results | 55 | 1,194 |
| Forced decisions, state and query | 12 | 1,678 |

For a repeatable inspection pass, run `node scripts/audit-information.ts /path/to/copy.park` with the headless game installed. Keep private captures outside Git. The table uses two independent runs from the same April, Year 2 save with 536 guests at startup, 8 rides or businesses and 3 staff. Each requested topic appears once on page one. The simulation runs during capture, so small differences can reflect changing counts or prices. Reloading resets attendance and observation history. The trace above supplies the long-running litter example.

| Output | Before | After | Decision |
| --- | ---: | ---: | --- |
| Startup brief | 362 | 314 | Keep objective, rules, controls and styles on startup and reconnect. Periodic refreshes keep park state and deltas, omitting the static catalog. Alerts report needs without choosing a business or ride. |
| Finances | 174 | 175 | Keep comparable ledger rows including zero revenue and costs. A free gate and zero remaining credit change decisions. Suppress money in no-money parks. |
| Attendance | 47 | 36 | During warmup say what is missing. Compare campaigns only after observing advertising. Remove routine ad-buying advice and generic staff referrals. |
| Retention | 250 | 169 | Show positive needs, overlaps and ride-specific feedback. Keep the survey size, happiness and cash distributions, price versus affordability and limits on inferring why guests left. |
| Guests | 192 | 147 | Skip empty needs and cleanup commands. Keep thought counts, named samples, navigation and locations for targeted actions. |
| Operations | 7 | 7 | Retain the explicit all-clear. For exceptions remove blanket repair and reopen instructions. Preserve incident-specific evidence and construction state. |
| Rides | 181 | 181 | Preserve customer counts, measured zero excitement, breakdowns and exit coverage. Omit unknown prices, and omit financial fields in no-money parks. |
| Staff | 275 | 115 | Report gaps only where positive, omit empty overlap and workload scores, keep assignment totals, positive service counts and zero recent sweeps with a persistent patrol backlog. Identify isolated layers and unmatched heights. |
| Paths | 113 | 105 | Skip empty sign counts and blanket action hints. Retain complaint baselines, including zero, for closure comparisons. |
| Research | 149 | 149 | Keep funding, priorities and unlocked types. Repeated categories could be grouped if the list grows. Preserve type identifiers. |
| Scenario | 178 | 178 | Keep targets, deadlines, warning countdowns, qualifying entries and reasons for exclusion. Zero progress and unknown ratings have different meanings. |
| Scenery | 202 | 202 | Empty searches report the result directly. Keep object IDs and paging instructions when relevant. |
| Zones | 265 | 253 | Omit empty ride lists and zero drainable tiles. Keep zero buildable tiles, location and relative traffic for evaluating sites. |
| All 12 inspections | 2,033 | 1,717 | About 16% smaller on this save, excluding startup. |

## Other channels

- **Alerts and objective reminders.** Keep threshold crossings, recovery notices, deadlines, breakdowns and changed conditions. A warning is useful even when its remedy is uncertain. A low rating does not establish a sanitation problem. Rating summaries now give observed thoughts and litter without an unconditional staff referral.
- **Action acknowledgements and outcomes.** Keep queued versus complete, request IDs, failure causes, partial edits, prices, worker IDs and before/after evidence. Cleanup failures no longer propose hiring for an empty patrol or invalid worker. A request combining a new hire with an existing worker ID still explains the incompatible arguments.
- **Motor updates.** In this sample 59 updates repeated “Use stop_work to interrupt.” The 43 queue-ready messages cost about 559 estimated tokens. They provide a decision opportunity with auto-act disabled. Preserve completion and readiness separately. The mock now recognizes the progress prefix independently of the interruption hint.
- **Catalogs, site choices and quotes.** Keep legal options, prices, location, terrain, expiry, cancellation and IDs. Distinguish catalog ratings from subsequent measured ratings. The land survey suggests starting at the gate only when it finds no usable reachable path and has a gate to start from. Keep recovery instructions for expired quotes and blocked sites.
- **Builders.** The coaster state no longer repeats unrelated park cleanup or overdue testing advice per piece. Closed circuits only advertise a fix when one exists. The ride builder describes automatic return only when offered. Keep step IDs, geometry, diagnostics, available choices and consequences of finishing or scrapping. The ride edit outcome travels once in the replayable force state. The prompt refers to the choices in that state.
- **Registration.** The unfiltered park and placement catalog costs about 3,148 estimated tokens for 19 definitions. Use `npm run audit:tokens` to examine each mode. Keep field constraints, units and examples that disambiguate arguments. Registration has a separate cost from appended history. Avoid changing schemas on every change in park state.

## Follow-up changes

1. **Forced decisions.** The low-rating event offers a hire only when more than 40 items have persisted and at least one lies outside assigned sweeping patrols. This uses the existing warning threshold. The director checks both rating and sanitation again before spending. A weak signal leaves the choice between continuing and inspecting guests, with inspection still the default. No change in circumstances can convert a previously offered skip into a hire. Umbrella increases require a kiosk below $20 in a money park. Optional transport prompts require an open ride in a distant low-traffic zone. The director offers transport at most once per session and waits at least 15 seconds after a motor-ready signal.
2. **Motor updates.** The first progress message in each interruptible job includes the stop command. Later messages report progress. The director drops offline checkpoints and refreshes the current checkpoint on reconnect. A pending stop suppresses the reminder. Tests cover nested jobs, reconnect during a patrol with queued work and one final ready message.
3. **Repeated information.** Later staff and retention pages keep worker and ride details and refer to the page-one survey. Zone styles, research priorities and the custom ride instructions appear on the first page. Adjacent weeks with identical campaign summaries share a range. Menu, event and builder queries rely on the state for identifiers and options. TD6 ratings are marked as saved.

The measurement table covers the first pass only. To measure behavioral impact, compare staff inspections, hires, cleanup attempts without targets and backlog recovery across matched playtests. A smaller report alone cannot establish better decisions.
