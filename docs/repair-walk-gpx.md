# Reconstruct a walk using a corrected route

Run from the project root with Node.js 22 or newer. No dependencies or network access are required:

```powershell
node scripts/repair-walk-gpx.mjs
```

The defaults read `Afternoon_Walk.gpx` for timestamps and watch sensors, and `stellenbosch_route_walk_fixed.gpx` for the route geometry. The script writes:

- `Afternoon_Walk_repaired.gpx`: reconstructed activity, ready to inspect or import.
- `Afternoon_Walk_repaired.gpx.report.json`: distances, timing, anchor matches, settings, and warnings.

The inputs are preserved. Running the command again replaces the outputs.

For other files or settings:

```powershell
node scripts/repair-walk-gpx.mjs --watch Afternoon_Walk.gpx --route stellenbosch_route_walk_fixed.gpx --out Afternoon_Walk_repaired.gpx --tolerance 8 --max-offset 30 --max-speed 4
```

The route must be in walking order, starting and ending where you intend the reconstructed activity to start and finish. Each input must contain one continuous track segment (or
route). Multiple segments are rejected to avoid bridging gaps silently. Watch timestamps must be chronological. Duplicate timestamps keep the last sample, which handles this watch
file's GPS reacquisition at 13:36:45 UTC.

## How timing is estimated

1. Simplify the watch's GPS trace with an 8 metre tolerance to identify changes in direction. The thousands of samples along straight GPS chords are not treated as independent
   location fixes. These corners are candidate anchors, not proof of GPS accuracy.
2. Project candidates onto corrected route segments within 30 metres. Choose an ordered sequence globally, accounting for distance, elapsed time, and pace. This allows separate
   visits to an overlapping route section. Poor matches can be skipped. Anchor-to-anchor average speed cannot exceed 4 m/s by default.
3. Fit the entire corrected route to the original start and finish times. Within each anchor interval, allocate distance using recorded speed when every sample has it. Otherwise
   use cadence averaged over up to 15 samples, with its effect limited to 0.75–1.25 of baseline pace. If cadence is missing, use baseline pace. Normalize each interval to reach its
   matched endpoint at the recorded time.
4. Keep the original sensor timestamps and add route vertices between them so the output follows bends. Interpolate heart rate and cadence only at added timestamps. Output times
   have millisecond resolution; coincident events are coalesced. Original timestamps and sensor samples otherwise stay intact.

Speed is recalculated from distance along the corrected route and elapsed time. It is written as `repair:speed` in metres per second in the custom namespace
`urn:strava-planner:gpx-repair:1`. Importers may ignore this extension and calculate speed from positions and timestamps. Heart rate and cadence use Garmin's familiar
`gpxtpx:TrackPointExtension` format. Elevation comes from the corrected route if available; watch elevation is not transplanted onto changed locations.

The reconstruction estimates missing movement. Cadence cannot establish exact stride length or stops, and repeated GPS coordinates during signal loss do not prove that you stopped.
No random pace variation is added. A complete explicit speed stream can represent stops; an incomplete stream falls back to cadence. Inspect warnings and accepted anchor
locations/times before uploading the result.

## Result for these files

The supplied files produce 4.821 km over 53 minutes 13 seconds, averaging about 5.44 km/h (11:02 per km). Seven interior anchors match within about 6 metres; the estimated peak
speed is about 6.47 km/h. The output contains 3,463 points.

The watch GPX contains heart rate and cadence, but **no explicit recorded speed**. Its GPS coordinates therefore cannot recover the original speed through signal loss. The
corrected route begins 123 metres from the watch's first location and ends 83 metres from its last location. The script uses the entire corrected route over the original duration
and reports those mismatches. It does not trim the route to the watch endpoints. This corrected route has no elevation, so the result omits it.

## Verification

```powershell
node --test test/repair-walk-gpx.test.mjs
```

Tests cover route bends, sensor interpolation, explicit stops, repeated route locations, duplicate/invalid timestamps, and disconnected input rejection. When the personal input
files are present, they also verify every unique watch sample, every corrected route vertex, the full route distance, and timestamp order.
