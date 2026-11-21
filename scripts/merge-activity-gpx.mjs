import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseGpx, distance } from "./repair-walk-gpx.mjs";

function chronological(points, label) {
  const result = [];
  for (const p of points) {
    if (!Number.isFinite(p.time) || (result.length && p.time < result.at(-1).time)) throw new Error(`${label} timestamps must be valid and chronological.`);
    for (const key of ["hr", "cad"]) if (p[key] !== null && (!Number.isFinite(p[key]) || p[key] < 0)) throw new Error(`Invalid ${label} ${key}.`);
    if (result.length && p.time === result.at(-1).time) result[result.length - 1] = p;
    else result.push(p);
  }
  if (result.length < 2) throw new Error(`${label} requires at least two distinct timestamps.`);
  return result;
}

const stamp = (time) => new Date(time).toISOString();
const percentile = (values, f) => (values.length ? [...values].sort((a, b) => a - b)[Math.floor((values.length - 1) * f)] : null);

export function mergeActivities(phoneInput, watchInput, { watchOffsetSeconds = 0, maxSensorGapSeconds = 10 } = {}) {
  if (!Number.isFinite(watchOffsetSeconds) || !Number.isFinite(maxSensorGapSeconds) || maxSensorGapSeconds <= 0)
    throw new Error("Offset must be finite and sensor gap must be positive.");
  const phone = chronological(phoneInput, "Phone");
  const watch = chronological(
    watchInput.map((p) => ({ ...p, time: p.time === null ? null : p.time + watchOffsetSeconds * 1000 })),
    "Watch",
  );
  if (phone[0].time > watch.at(-1).time || phone.at(-1).time < watch[0].time) throw new Error("Recordings do not overlap. Check the files or --watch-offset-seconds.");
  if (!watch.some((p) => p.hr !== null)) throw new Error("Watch recording has no heart-rate samples.");
  let wi = 0,
    exact = 0,
    interpolated = 0,
    missing = 0;
  const offsets = [],
    phoneGaps = [];
  let length = 0;
  const points = phone.map((p, i) => {
    if (i) {
      const seconds = (p.time - phone[i - 1].time) / 1000;
      length += distance(phone[i - 1], p);
      if (seconds > maxSensorGapSeconds) phoneGaps.push({ from: stamp(phone[i - 1].time), to: stamp(p.time), seconds, distanceMeters: distance(phone[i - 1], p) });
    }
    while (wi < watch.length - 1 && watch[wi + 1].time <= p.time) wi++;
    const a = watch[wi],
      b = watch[wi + 1];
    const isExact = p.time === a.time;
    const bounded = !isExact && b && p.time > a.time && p.time < b.time && b.time - a.time <= maxSensorGapSeconds * 1000;
    const fraction = bounded ? (p.time - a.time) / (b.time - a.time) : 0;
    const sensor = (key) => (isExact ? a[key] : bounded && a[key] !== null && b[key] !== null ? Math.round(a[key] + fraction * (b[key] - a[key])) : null);
    const hr = sensor("hr"),
      cad = sensor("cad");
    if (hr === null) missing++;
    else if (isExact) exact++;
    else interpolated++;
    if (isExact || bounded) {
      const location = isExact ? a : { lat: a.lat + fraction * (b.lat - a.lat), lon: a.lon + fraction * (b.lon - a.lon) };
      offsets.push(distance(p, location));
    }
    // The phone remains authoritative for position, time, elevation and speed.
    return { ...p, hr: hr ?? p.hr, cad: cad ?? p.cad };
  });
  const frozen = [];
  let frozenStart = 0;
  for (let i = 1; i <= watch.length; i++) {
    if (i < watch.length && watch[i].lat === watch[frozenStart].lat && watch[i].lon === watch[frozenStart].lon) continue;
    const durationSeconds = (watch[i - 1].time - watch[frozenStart].time) / 1000;
    if (durationSeconds >= 30) frozen.push({ from: stamp(watch[frozenStart].time), to: stamp(watch[i - 1].time), durationSeconds });
    frozenStart = i;
  }
  const warnings = [];
  if (missing) warnings.push(`${missing} phone point(s) have no matching watch heart rate; no extrapolation or long-gap filling was performed.`);
  if (phoneGaps.length)
    warnings.push(`${phoneGaps.length} phone timestamp gap(s) exceed ${maxSensorGapSeconds} seconds. Original GPS samples are retained; positions inside these gaps are unknown.`);
  if (frozen.length) warnings.push(`${frozen.length} watch GPS freeze(s) of at least 30 seconds found. Watch GPS was used only for diagnostics, not for output positions.`);
  const outside = watch.filter((p) => p.time < phone[0].time || p.time > phone.at(-1).time).length;
  if (outside) warnings.push(`${outside} unique watch sample(s) lie outside the phone recording and are not appended.`);
  const durationSeconds = (phone.at(-1).time - phone[0].time) / 1000;
  return {
    points,
    report: {
      phoneInputPoints: phoneInput.length,
      watchInputPoints: watchInput.length,
      phoneDuplicateTimesCoalesced: phoneInput.length - phone.length,
      watchDuplicateTimesCoalesced: watchInput.length - watch.length,
      outputPoints: points.length,
      start: stamp(phone[0].time),
      finish: stamp(phone.at(-1).time),
      distanceMeters: length,
      durationSeconds,
      averageSpeedMps: length / durationSeconds,
      watchOffsetSeconds,
      maxSensorGapSeconds,
      watchStartAfterPhoneSeconds: (watch[0].time - phone[0].time) / 1000,
      watchFinishAfterPhoneSeconds: (watch.at(-1).time - phone.at(-1).time) / 1000,
      exactHeartRatePoints: exact,
      interpolatedHeartRatePoints: interpolated,
      pointsWithoutWatchHeartRate: missing,
      pointsWithHeartRate: points.filter((p) => p.hr !== null).length,
      pointsWithCadence: points.filter((p) => p.cad !== null).length,
      watchSamplesOutsidePhone: outside,
      phoneGaps,
      frozenWatchGps: frozen,
      gpsSeparationMeters: { median: percentile(offsets, 0.5), p95: percentile(offsets, 0.95) },
      warnings,
    },
  };
}

export function serializeMergedGpx(points) {
  const rows = points.map((p) => {
    const sensors = `${p.hr === null ? "" : `<gpxtpx:hr>${Math.round(p.hr)}</gpxtpx:hr>`}${p.cad === null ? "" : `<gpxtpx:cad>${Math.round(p.cad)}</gpxtpx:cad>`}`;
    const extensions = `${sensors ? `<gpxtpx:TrackPointExtension>${sensors}</gpxtpx:TrackPointExtension>` : ""}${p.speed === null ? "" : `<merge:speed>${p.speed}</merge:speed>`}`;
    return `      <trkpt lat="${p.lat}" lon="${p.lon}">\n${p.ele === null ? "" : `        <ele>${p.ele}</ele>\n`}        <time>${stamp(p.time)}</time>${extensions ? `\n        <extensions>${extensions}</extensions>` : ""}\n      </trkpt>`;
  });
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="merge-activity-gpx" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1" xmlns:merge="urn:strava-planner:gpx-merge:1">\n  <metadata><desc>Phone GPS, timestamps and elevation; watch heart rate and cadence aligned by absolute timestamp. No sensor extrapolation. Speed extension, when present, is metres per second.</desc><time>${stamp(points[0].time)}</time></metadata>\n  <trk><name>Morning Run (phone GPS + watch heart rate)</name><type>running</type><trkseg>\n${rows.join("\n")}\n  </trkseg></trk>\n</gpx>\n`;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log(
      "Usage: node scripts/merge-activity-gpx.mjs [--phone phone_Morning_Run.gpx] [--watch watch_Morning_Run.gpx] [--out Morning_Run_merged.gpx] [--watch-offset-seconds 0] [--max-sensor-gap 10]\nPositive offset moves watch timestamps later. Phone geometry and times are retained. Writes GPX and adjacent .report.json; existing outputs are replaced.",
    );
    return;
  }
  const config = { phone: "phone_Morning_Run.gpx", watch: "watch_Morning_Run.gpx", out: "Morning_Run_merged.gpx", "watch-offset-seconds": 0, "max-sensor-gap": 10 };
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].replace(/^--/, "");
    if (!args[i].startsWith("--") || !Object.hasOwn(config, key) || args[i + 1] === undefined || args[i + 1].startsWith("--"))
      throw new Error(`Unknown or incomplete option: ${args[i]}`);
    config[key] = typeof config[key] === "number" ? Number(args[i + 1]) : args[i + 1];
  }
  const inputs = [config.phone, config.watch].map((f) => path.resolve(f).toLowerCase());
  const reportPath = `${config.out}.report.json`;
  if ([config.out, reportPath].some((f) => inputs.includes(path.resolve(f).toLowerCase()))) throw new Error("Output must not overwrite either input.");
  const [phone, watch] = await Promise.all([config.phone, config.watch].map(async (f) => parseGpx(await readFile(f, "utf8"))));
  const { points, report } = mergeActivities(phone, watch, { watchOffsetSeconds: config["watch-offset-seconds"], maxSensorGapSeconds: config["max-sensor-gap"] });
  await writeFile(config.out, serializeMergedGpx(points));
  await writeFile(reportPath, JSON.stringify({ ...report, inputs: { phone: config.phone, watch: config.watch } }, null, 2) + "\n");
  console.log(
    `Saved ${config.out}\n${(report.distanceMeters / 1000).toFixed(3)} km over ${report.durationSeconds} seconds; ${report.pointsWithHeartRate}/${points.length} points have heart rate.\nReport: ${reportPath}`,
  );
  for (const warning of report.warnings) console.log(`Note: ${warning}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
