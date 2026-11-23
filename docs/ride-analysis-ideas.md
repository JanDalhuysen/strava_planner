# Four ideas for your downloaded rides

The existing heatmap answers “where do I ride most?” The three-device script answers “how do recordings disagree at the same location?” These ideas ask different questions using
the GPX collection already on disk. They can all begin as standalone scripts.

## 1. Exploration Atlas — implemented

**Which rides actually expanded my cycling world?**

Divide your recorded territory into small tiles and track the first and last visit to each one. Rank discovery days, score each ride's novelty, and replay territory growth. A
forgotten-territory view shows places worth revisiting rather than repeating the usual loop.

The result is a fully offline interactive HTML atlas, a Markdown summary, JSON data, and GeoJSON tiles. You can choose a ride to see its new tiles in green, drag/zoom the map,
click tiles for history, or use a date slider to reveal discoveries over time. Your own tracks provide geographic context, without requiring online map tiles.

This is the best first addition because it works without elevation, device labels, external APIs, or a city road download. It gives every ordinary ride a new story. The
forgotten-territory view is included as a second useful lens on the same analysis.

```bash
npm run analyse:atlas
npm run analyse:atlas -- --tile-meters 100 --stale-days 21
npm run analyse:atlas -- --as-of 2026-10-08
```

Open `data/ride-atlas/atlas.html` in a browser. Defaults: all GPX files in `ride_exports`, 250 m tiles, forgotten after 30 days, measured at the latest ride date. `--folder` and
`--out` accept alternative directories. Reports are overwritten on rerun.

Limits: tiles are approximate territory units, not completed streets or kilometres of new road. Your first imported day necessarily has 100% novelty; earlier missing rides make
other territory look new too. GPS drift around a tile boundary can add a tile. Smaller tiles are more sensitive. Same-day recordings share discovery credit and distinct visit-day
counts avoid counting three devices as three riding days. Use separate folders for different regions (300 km projection limit).

## 2. Repeat-route Ghost Racer

**Where did I gain or lose time on the route I ride every week?**

Group repeated routes by geometry, then compare two rides in the same direction. Generate an offline distance-versus-time chart and a map showing time gained or lost along the
course. Highlight the decisive climb, stop, or final stretch rather than just comparing whole-ride average speed. Pick a historical ride as your ghost.

Build on `services/ride-comparison.js`, but add timestamp parsing and an ordered match along the route. Repeated laps, reversed rides, and out-and-back routes must not match the
wrong passage. Report elapsed time and moving-time estimates separately; ignore missing or non-monotonic timestamps and identify recording gaps. Wind, traffic and equipment changes
mean faster time alone does not establish better fitness.

**Why next:** your repeated-route comparisons already show that spatial matching is useful. This would turn that groundwork into a personal performance story. It needs more careful
sequence matching than the elevation comparison, so it follows the atlas.

## 3. Personal Climb Passport

**Which climbs have I collected, and which is my signature climb?**

Detect sustained rises in your recorded elevation profiles and group repeated climbs by location and direction. Produce cards with length, gain, average gradient, number of visits,
first/last dates and, when timestamps exist, elapsed-time trends. Create a climb collection map with a “rarely revisited” shortlist.

Reuse the elevation service's smoothing and ascent conventions. Require continuous elevation coverage, reasonable minimum gain and distance, and geographic agreement before
combining climbs. Device offsets and Strava processing should be visible in the report; avoid treating GPS height spikes as steep ramps. Start with personal unnamed climbs rather
than inventing official Strava segments or rankings.

**Why cool:** an ordinary ride becomes part of a growing collection, and the same hill can be compared over months rather than only by total ascent per ride.

## 4. Ride DNA and the Remix Finder

**What kinds of rides do I actually do, and what forgotten ride fits today's mood?**

Describe rides by distance, elevation coverage/gain, loop versus out-and-back shape, shared-route overlap, and novelty. Group them into recognisable families: short local loops,
climbing days, exploratory outings, and long familiar routes. Generate a visual catalogue and a shortlist such as “a 30–45 km loop I haven't ridden for six weeks” with a link to
the existing GPX file.

Start with explainable filters and spatial similarity, with no machine learning dependency. Treat missing elevation as unknown, not flat. Do not count simultaneous device
recordings as separate outings, and flag a historical route as needing a current access check rather than automatically presenting it as a safe new route.

**Why cool:** your archive becomes a practical ride picker instead of a folder you only browse when you already remember a filename.

## Suggested order

Exploration Atlas first (implemented), Ghost Racer second, Climb Passport third, Ride DNA fourth. Keep all derived reports local: they include personal track locations.
