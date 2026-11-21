# Merge phone GPS with watch heart rate

From the project root, run:

```powershell
node scripts/merge-activity-gpx.mjs
```

Requires Node.js 22 or newer. No additional dependencies or network access are needed. The script uses `phone_Morning_Run.gpx` for position, timestamps and elevation, and
`watch_Morning_Run.gpx` for heart rate and cadence. It produces `Morning_Run_merged.gpx` and `Morning_Run_merged.gpx.report.json`. Input files are preserved; existing outputs are
replaced on rerun.

For other files:

```powershell
node scripts/merge-activity-gpx.mjs --phone phone_Morning_Run.gpx --watch watch_Morning_Run.gpx --out Morning_Run_merged.gpx
```

The output keeps the phone's entire track. Watch sensors are matched by absolute timestamp, independently of watch GPS accuracy. This is suitable when two devices record the same
activity with synchronized clocks. Different recording start times do not imply a clock error: do not shift the records just to align starts.

At exact timestamp matches, sensor values are copied. Between watch samples, sensors are linearly interpolated and rounded only if the enclosing gap is at most 10 seconds. Heart
rate and cadence are never extrapolated outside watch coverage or filled across longer gaps. Existing phone sensors are retained where watch data is unavailable. Phone positions
are never resampled or replaced by watch GPS; timestamp gaps in the phone remain gaps. GPS distance and timing let importers calculate speed normally. Any explicit phone speed is
retained in the custom `merge:speed` extension, in metres per second.

Both inputs must contain a single continuous GPX track segment or route with chronological timestamps. Duplicate timestamps keep the last sample. Unknown XML extensions are not
copied; the script supports position, elevation, time, heart rate, cadence and explicit speed. Output activity type is running.

Optional settings:

- `--watch-offset-seconds 0`: explicitly shift watch timestamps. Positive values move them later; negative values move them earlier. Default is no shift.
- `--max-sensor-gap 10`: largest watch interval, in seconds, across which sensor interpolation is allowed. This also sets the phone-gap reporting threshold.

## Result for the supplied morning run

- Phone distance: **6.116 km**, duration **25 minutes 57 seconds**.
- All **1,539 phone points** retain their coordinates, time and elevation.
- **1,502 points** receive watch heart rate and cadence: 1,501 exact timestamp matches and one interpolation across a two-second watch sampling interval.
- The first **37 seconds** precede the watch recording, so heart rate is absent.
- Three duplicate watch timestamps are coalesced, keeping the last sample.
- The watch continues **18 seconds** after the phone stops; those samples are not appended because the phone does not provide GPS coverage for them.
- The phone has a **20-second gap**, from 08:10:45 to 08:11:05 UTC. No positions are invented inside it.
- Watch GPS remains identical for the last **133 seconds**, starting at 08:09:39 UTC. This does not affect sensor transfer, which uses time alone.

The report records these coverage limits and GPS separation diagnostics. Location agreement by timestamp supports using the existing device clocks; no automatic time shifting or
distance-based pace reconstruction is performed.

Run regression checks with:

```powershell
node --test test/merge-activity-gpx.test.mjs test/repair-walk-gpx.test.mjs
```

Tests verify geometry and sensor preservation, bounded interpolation, missing coverage, clock offsets, duplicate timestamps, GPS freezes, and XML round trips. Checks against
personal GPX inputs are skipped when those files are absent.
