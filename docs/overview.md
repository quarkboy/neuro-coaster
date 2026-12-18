# How Neuro-Coaster Works

A plain-language tour of the project: what it does, how the pieces fit, and why it is built the way it is. No programming knowledge is assumed. For the technical detail, see [neuro-integration.md](neuro-integration.md) (how the AI is talked to) and [development-guide.md](development-guide.md) (how the code is laid out).

---

## What it is

Neuro-Coaster lets an AI run a theme park in *RollerCoaster Tycoon 2*, live on stream. The AI, usually Neuro-sama, decides what to build, what to charge, whom to hire, and how to react when a ride breaks down. Viewers watch it happen in the real game window, with a cursor moving and windows opening as if someone were playing.

The game is [OpenRCT2](https://openrct2.io), the open-source version of RollerCoaster Tycoon 2. The AI connects through the Neuro SDK, the standard way games are hooked up to Neuro. Anything that speaks the SDK can take her place, which is how the project is tested without her.

---

## The main idea: the AI decides, the software does the fiddly part

Playing RollerCoaster Tycoon by hand means thousands of precise clicks. Place a ride one tile off and the game says "object in the way". Build a queue that does not reach a path and no guest ever arrives. An AI that had to click individual tiles would spend its whole time fighting the map.

So the work is split in two:

- **The AI makes the choices a park owner makes.** Which ride? Which of these spots? What is it called, what colour, what does a ticket cost? Do we borrow money? Do we close the broken ride or send a mechanic?
- **The software does the surveying and the building.** It finds spots where the ride really fits, works out where the entrance and exit go, and lays the queue and exit paths so guests can reach it.

The AI is never shown a blank map. It is shown a short numbered list of options that have passed preliminary checks, and it picks a number.

---

## The three parts

```
   Neuro  (or a stand-in)
     │   "build a Twist at site 2"
     ▼
   The orchestrator          a program running beside the game
     │   the exact steps to place it
     ▼
   The game  (OpenRCT2, with a small plugin inside)
```

1. **The AI.** It receives short text descriptions of the park and a list of things it is allowed to do, and answers by choosing one.
2. **The orchestrator.** The middle layer, and most of the project. It keeps a map of the park in memory, plans every build, turns the AI's choices into game steps, and reports back what happened.
3. **The game with a plugin.** A small add-on inside the game reads the state of the park and carries out the steps it is given. It also tells the orchestrator whenever anything on the map changes, whoever changed it.

The cursor and simulation patches add what a plugin cannot: an on-screen cursor the software can drive, and a way to test-ride a coaster instantly without building it in the park.

---

## What the AI can do

**Run the park**

- Look things up: money, guests and what they are thinking, rides, staff, research, the scenario's goal, and areas of the park.
- **Build rides, stalls, facilities,** ready-made coasters, transport rides, and new paths.
- Open, close, test, rename, reprice or demolish a ride.
- Hire and fire handymen, mechanics, security guards and entertainers, set patrols, send a mechanic to a broken ride, and call for a litter clean-up.
- Service a ride: inspections, queue and exit access, trains and dispatch, refurbishment.
- Close, reopen, reconnect or remove stretches of path, and buy land or construction rights.
- Take or repay loans, set the entry fee, steer research, run advertising.
- Put out benches, bins and lamps, and repair vandalism.
- Plant scenery around a ride or area.
- Reshape land: flatten it, clear trees, dig or fill a lake, raise a hill, repaint the ground.
- Point the camera at something for the viewers.

**Draft other rides** with the interactive ride builder. Mini Golf, mazes and boats have different pieces and rules. The [development guide](development-guide.md#building-non-coaster-rides) lists supported designs.

**Design a coaster from scratch**, piece by piece (described below).

**Cause mischief**, only if the streamer switches it on: rename a guest after someone in chat, move them to another area, or drop them in a lake.

---

## A build, step by step

Suppose the AI wants a thrill ride.

1. **It asks what is available.** The software replies with a numbered list of the thrill rides unlocked in this park.
2. **It picks one.** The software scans the park for places the ride fits near an existing path, and checks each with the game itself. It comes back with up to five sites.
3. **It may preview a site.** The camera pans there so the AI and the viewers can see it.
4. **It chooses a site**, optionally giving a name, a price and a colour theme.
5. **The software builds it.** The ride goes down, then the entrance and exit, then the queue and the exit path, joined to the park's paths. The ride is opened.
6. **The AI is told the result**: what was built, its number, and what it cost.

Two rules protect this:

- **A build is never moved.** If something changed at that site since the list was shown, for example another player built there, the software tries to fit the same ride at the same site. If it cannot, it says so. It does not quietly build somewhere else.
- **A failed build leaves nothing behind.** Whatever was placed before the failure is removed.

---

## Designing a coaster

This is the most elaborate part. The AI does not place individual track pieces. It adds **elements**: a lift hill, a drop, a banked turn, a loop.

After each element the software does three things:

- **It test-rides the track so far**, using the game's real physics, in a hidden copy of the park. This takes a fraction of a second and tells it the train's speed, height and forces at every point.
- **It works out what could come next.** For each candidate element it runs the test again with that element added, and shows what would happen: "exit at 46 mph, 30 feet lower". Elements that would stall the train or throw riders sideways are marked with a warning.
- **It makes sure the track can still get home.** An element is only offered if there is still a route from its end back to the station. The AI cannot build itself into a corner.

When something is wrong, the AI is told in plain terms, such as a train taking a turn too fast, and offered a fix it can apply with one choice, such as banking the turn.

Once the track is a complete circuit the game's real ratings appear: Excitement, Intensity and Nausea. The AI can then tune the trains, apply fixes, undo and try again, or finish. Finishing adds the entrance, exit and paths, names and prices the ride, and opens it. A coaster that would crash is not opened unless the streamer has allowed it.

Elements that pass close to something exciting — or plot a short verified approach into one — are marked with a star: threading or interlocking vertical loops, swooping over a busy path, or skimming a lake.

---

## What viewers see

- **The real game.** Everything happens in the game's own window, so the stream captures one window.
- **A cursor that plays the game.** With the cursor add-on, the software opens the game's own windows and clicks through them: New Ride, the ride's settings, the staff list, the finances window. It moves at a human pace, and the streamer can speed it up or turn it off.
- **A camera that follows the action.** It pans to whatever is being built, and wanders the park when nothing is.
- **An on-screen panel** inside the game showing what the AI is doing, the open menu, and recent events.

---

## What the streamer controls

A web page running on the streamer's machine shows what the AI is being told and what it is doing, and offers:

- **Switches:** mischief on or off, the on-screen panel, the automatic camera, pausing the game while the AI chooses a site.
- **Speed:** of the game, and of the cursor.
- **Overrides:** pick a site for the AI, cancel what it is doing, scrap its coaster, open or close a ride, hire staff, pause.
- **A note to the AI**, typed in and passed along.
- **Twin-AI mode ("Neuro vs. Evil"):** run two AIs side-by-side in the same park (`--versus`), track who owns each ride on a live scoreboard, steer camera spotlight focus, and keep them from building over each other's open menus with soft site reservations and per-actor map attribution.

An optional overlay page can be added to the stream layout.

---

## When things go wrong in the park

Some events interrupt the AI with a question and two answers: a ride breaks down, a vehicle crashes, it starts to rain, the park's rating falls, money runs low. If the AI does not answer within fifteen seconds, a sensible default is applied and it is told so. These interruptions only happen when the AI is not in the middle of something.

---

## Why it can share a park

The game checks construction through its own actions. The integration notices edits, rechecks changed sites and tracks ride ownership. Two agents can share a game with `--versus`. A shared cursor follows the agent holding the spotlight. Automated coverage uses two clients in one server. Separate human multiplayer sessions still need verification.

---

## How it is tested

- **A stand-in for the AI** is built in. It plays a fixed routine: build a few rides, hire staff, borrow money, tidy up, decorate. It talks to the software exactly as Neuro would.
- **A benchmark** runs that stand-in against a real park for a few game days with no window, then scores the result: were rides built, do they all connect to paths, was staff hired, did anything get refused?
- **Automated tests** check the planning logic on small made-up maps and run whole builds in the real game without a window.
- **Gary**, an open stand-in for Neuro driven by a language model, is used for a more realistic rehearsal.

---

## What is finished and what is not

**Working:** park management, building rides, stalls, facilities and saved coaster designs, automatic paths, the cursor and camera, designing coasters from scratch, transport rides (Monorail, Miniature Railway, and point-to-point Chairlifts), verified attractor approaches and mirrored twin circuits, benches and bins, track-hugging scenery, land shaping, colour themes.

**Partly working:** dueling coasters simulate each ride separately (using exact C++ piece entry ticks) rather than stepping both trains concurrently in one C++ simulation.

**Tested in one game.** Two AI clients can build alongside each other. The console can follow either agent.

---

## Words used in this project

| Word | Meaning |
|---|---|
| **OpenRCT2** | The open-source version of RollerCoaster Tycoon 2 that the project runs on. The original game's files are still needed. |
| **Neuro SDK** | The standard connection between a game and Neuro. |
| **Orchestrator** | The program between the AI and the game. |
| **Plugin** | The small add-on inside the game that reads the park and carries out steps. |
| **Patch** | A change to the game itself. The patches cover the cursor, coaster simulation, scenery and marketing data. |
| **Action** | One thing the AI can ask for, such as "start a build" or "hire a mechanic". |
| **Mode** | What the AI is in the middle of: running the park, choosing a site, or drafting a ride or coaster. Only the actions that make sense are accepted. |
| **Site** | A spot where a ride has been checked to fit. |
| **Element** | A chunk of coaster track, such as a drop or a turn, made of several pieces. |
| **Headless** | Running the game with no window, for tests and benchmarks. |
| **Mock director** | The built-in stand-in for the AI. |
| **HUD** | The panel inside the game window showing what the AI is doing. |
