const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { parseGPX } = require("../services/ride-elevation");
const { latestRideFiles } = require("./compare-elevation");
const { prepareRide, compareRides } = require("../services/ride-comparison");
const ROOT = path.join(__dirname, "..");
const format = (n, digits = 2) => (Number.isFinite(n) ? n.toFixed(digits) : "—");

async function loadRides(folder, limit) {
  const metadata = new Map();
  const entries = await fs.readdir(folder);
  for (const filename of entries.filter((f) => /^batch-.*\.json$/.test(f)).sort()) {
    const report = JSON.parse(await fs.readFile(path.join(folder, filename), "utf8"));
    for (const item of report.activities || []) if (item.file && item.device) metadata.set(item.file, item);
  }
  const rides = [],
    skipped = [];
  for (const file of await latestRideFiles(folder, limit)) {
    const filename = path.basename(file);
    const item = metadata.get(filename);
    if (!item) {
      skipped.push(`${filename}: no verified device metadata in batch reports`);
      continue;
    }
    try {
      rides.push({
        file: filename,
        date: item.date,
        device: item.deviceFamily || (/wahoo/i.test(item.device) ? "wahoo" : /xoss/i.test(item.device) ? "xoss" : /samsung/i.test(item.device) ? "samsung" : item.device),
        recordedDevice: item.device,
        prepared: prepareRide(parseGPX(await fs.readFile(file, "utf8"))),
      });
    } catch (error) {
      skipped.push(`${filename}: ${error.message}`);
    }
  }
  return { rides, skipped };
}

async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      folder: { type: "string", default: path.join(ROOT, "device_exports") },
      history: { type: "string", default: path.join(ROOT, "ride_exports") },
      out: { type: "string", default: path.join(ROOT, "data/elevation/comparisons") },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Compare same-day devices and repeated routes.\n\n npm run compare:devices\n\n--folder PATH  Three-device GPX files and downloader batch reports (default device_exports)\n--history PATH Existing ride history, latest 12 files (default ride_exports)\n--out PATH     Report directory\n\nDevice labels come from verified downloader metadata. Comparison uses 200 distance-spaced points, 20 m spatial tolerance, and interpolation on the other track.",
    );
    return;
  }
  const current = await loadRides(path.resolve(values.folder), 100);
  const history = await loadRides(path.resolve(values.history), 12);
  const rides = [...new Map([...history.rides, ...current.rides].map((r) => [r.file, r])).values()].sort(
    (a, b) => b.date.localeCompare(a.date) || a.device.localeCompare(b.device),
  );
  const pairs = [];
  for (let i = 0; i < rides.length; i++)
    for (let j = i + 1; j < rides.length; j++) {
      const a = rides[i],
        b = rides[j];
      const result = compareRides(a.prepared, b.prepared);
      if (Math.min(result.coverageA, result.coverageB) < 70) continue;
      pairs.push({ a: a.file, b: b.file, dateA: a.date, dateB: b.date, deviceA: a.device, deviceB: b.device, ...result });
    }
  const sameDay = pairs.filter((p) => p.dateA === p.dateB && p.deviceA !== p.deviceB);
  const repeats = pairs.filter((p) => p.deviceA === p.deviceB && p.dateA !== p.dateB && p.sameRoute);
  const table = (rows) =>
    `| Date / pair | Devices (A minus B) | Route | Matched A / B | Mean difference (m) | MAE (m) | After-offset RMSE (m) | Correlation |\n| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |\n${rows.map((p) => `| ${p.dateA}${p.dateA === p.dateB ? "" : ` / ${p.dateB}`} | ${p.deviceA} − ${p.deviceB} | ${p.sameRoute ? "Comparable full route" : "Shared stretches only"} | ${format(p.coverageA)}% / ${format(p.coverageB)}% | ${format(p.stats.meanDifferenceMeters)} | ${format(p.stats.meanAbsoluteDifferenceMeters)} | ${format(p.stats.offsetCorrectedRmseMeters)} | ${format(p.stats.correlation, 3)} |`).join("\n")}`;
  const explanation =
    "These are Strava GPX exports, so elevation may already have been processed by Strava. Heights are compared at matching geographic locations, interpolating the other recording between neighboring points. Each ride supplies up to 200 distance-spaced reference samples. Full-route classification requires at least 90% spatial overlap in BOTH directions within 20 m and distance agreement within 12%. Partial routes are labelled shared stretches, and pairs with under 70% overlap in either direction are excluded. Repeated loops and closely spaced parallel roads can cause ambiguous matches. Different dates are compared by location, not elapsed time. Positive difference means A is higher. MAE is the average absolute height difference; after-offset RMSE measures residual disagreement after removing the mean offset. Correlation measures agreement of rises and falls, not sensor accuracy. No total-climbing comparison is inferred from these sparse samples.";
  const report = {
    created: new Date().toISOString(),
    method: explanation,
    rides: rides.map(({ prepared, ...r }) => ({ ...r, distanceMeters: prepared.distanceMeters, trackPoints: prepared.trackPoints, elevationPoints: prepared.elevationPoints })),
    sameDay,
    repeats,
    pairs,
    skipped: [...current.skipped, ...history.skipped],
  };
  const markdown = `# Elevation across devices and repeat rides\n\n${explanation}\n\n## Same-day device comparisons\n\n${table(sameDay)}\n\n## Same-device repeat routes\n\n${table(repeats)}\n\n## Recordings\n\n| File | Device | Distance (km) | Points with height |\n| --- | --- | ---: | ---: |\n${report.rides.map((r) => `| ${r.file} | ${r.recordedDevice} | ${format(r.distanceMeters / 1000, 2)} | ${r.elevationPoints} / ${r.trackPoints} |`).join("\n")}\n\n${report.skipped.join("\n")}\n`;
  await fs.mkdir(path.resolve(values.out), { recursive: true });
  const base = path.join(path.resolve(values.out), `devices-${report.created.replace(/[:.]/g, "-")}`);
  await Promise.all([fs.writeFile(`${base}.md`, markdown), fs.writeFile(`${base}.json`, JSON.stringify(report, null, 2))]);
  console.table(
    sameDay.map((p) => ({
      Date: p.dateA,
      Pair: `${p.deviceA} - ${p.deviceB}`,
      Route: p.sameRoute ? "full" : "shared",
      "MAE m": format(p.stats.meanAbsoluteDifferenceMeters),
      "Mean difference m": format(p.stats.meanDifferenceMeters),
      "After offset m": format(p.stats.offsetCorrectedRmseMeters),
      Correlation: format(p.stats.correlation, 3),
    })),
  );
  console.table(
    repeats
      .filter((p) => p.deviceA === "wahoo")
      .map((p) => ({
        Dates: `${p.dateA} / ${p.dateB}`,
        "MAE m": format(p.stats.meanAbsoluteDifferenceMeters),
        "Mean difference m": format(p.stats.meanDifferenceMeters),
        Correlation: format(p.stats.correlation, 3),
      })),
  );
  console.log(
    `${rides.length} recordings, ${sameDay.length} same-day device pairs, ${repeats.length} same-device full-route repeat pairs.\nReport: ${base}.md\nData: ${base}.json`,
  );
  if (!sameDay.length) process.exitCode = 1;
  return report;
}

module.exports = { main, loadRides };
if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
