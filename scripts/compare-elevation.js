// Compare recorded GPX elevations with raw SRTM heights at the same locations.
const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { parseGPX, median } = require("../services/ride-elevation");
const { haversine } = require("../services/haversine");
const { createElevationService } = require("../services/elevation");
const ROOT = path.join(__dirname, "..");

function sampleRide(tracks, requested = 100) {
  let distanceMeters = 0;
  let trackPoints = 0;
  const known = [];
  for (const [segmentIndex, points] of tracks.entries()) {
    for (let i = 0; i < points.length; i++) {
      if (i) distanceMeters += haversine(points[i - 1], points[i]);
      trackPoints++;
      if (Number.isFinite(points[i].elevation)) known.push({ ...points[i], distanceMeters, segmentIndex });
    }
  }
  const samples = [];
  const chosen = new Set();
  const count = Math.min(requested, known.length);
  let index = 0;
  for (let i = 0; i < count; i++) {
    const target = known[0].distanceMeters + (known.at(-1).distanceMeters - known[0].distanceMeters) * (count > 1 ? i / (count - 1) : 0);
    while (index + 1 < known.length && Math.abs(known[index + 1].distanceMeters - target) <= Math.abs(known[index].distanceMeters - target)) index++;
    if (!chosen.has(index)) {
      chosen.add(index);
      samples.push(known[index]);
    }
  }
  return { samples, distanceMeters, trackPoints, elevationPoints: known.length };
}

function comparisonStats(rows) {
  const pairs = rows.filter((p) => Number.isFinite(p.gpxElevationMeters) && Number.isFinite(p.topoElevationMeters));
  if (!pairs.length) return { pairs: 0, missingTerrain: rows.length };
  const average = (values) => values.reduce((a, b) => a + b, 0) / values.length;
  const differences = pairs.map((p) => p.gpxElevationMeters - p.topoElevationMeters);
  const absolute = differences.map(Math.abs).sort((a, b) => a - b);
  const bias = average(differences);
  const meanGpx = average(pairs.map((p) => p.gpxElevationMeters));
  const meanTopo = average(pairs.map((p) => p.topoElevationMeters));
  let covariance = 0,
    varianceGpx = 0,
    varianceTopo = 0;
  for (const p of pairs) {
    const a = p.gpxElevationMeters - meanGpx,
      b = p.topoElevationMeters - meanTopo;
    covariance += a * b;
    varianceGpx += a * a;
    varianceTopo += b * b;
  }
  return {
    pairs: pairs.length,
    missingTerrain: rows.length - pairs.length,
    meanDifferenceMeters: bias,
    medianDifferenceMeters: median(differences),
    meanAbsoluteDifferenceMeters: average(absolute),
    rmseMeters: Math.sqrt(average(differences.map((d) => d * d))),
    offsetCorrectedRmseMeters: Math.sqrt(average(differences.map((d) => (d - bias) ** 2))),
    p95AbsoluteDifferenceMeters: absolute[Math.ceil(absolute.length * 0.95) - 1],
    maxAbsoluteDifferenceMeters: absolute.at(-1),
    within10MetersPercent: (100 * absolute.filter((d) => d <= 10).length) / pairs.length,
    correlation: pairs.length > 1 && varianceGpx > 0 && varianceTopo > 0 ? Math.max(-1, Math.min(1, covariance / Math.sqrt(varianceGpx * varianceTopo))) : null,
  };
}

async function latestRideFiles(folder, count) {
  const entries = await fs.readdir(folder, { withFileTypes: true });
  const files = await Promise.all(
    entries
      .filter((e) => e.isFile() && /\.gpx$/i.test(e.name))
      .map(async (e) => {
        const filename = path.join(folder, e.name);
        const date = e.name.match(/^(\d{4}-\d{2}-\d{2})_/)?.[1];
        return { filename, time: date ? Date.parse(date) : (await fs.stat(filename)).mtimeMs };
      }),
  );
  return files
    .sort((a, b) => b.time - a.time || b.filename.localeCompare(a.filename))
    .slice(0, count)
    .map((f) => f.filename);
}

function positive(value, option, maximum) {
  if (!/^[1-9]\d*$/.test(value) || Number(value) > maximum) throw new Error(`${option} must be an integer from 1 to ${maximum}.`);
  return Number(value);
}

const format = (value, digits = 1) => (Number.isFinite(value) ? value.toFixed(digits) : "—");
const csvValue = (value) => `"${String(value ?? "").replace(/"/g, '""')}"`;

async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      rides: { type: "string", default: "4" },
      samples: { type: "string", default: "100" },
      folder: { type: "string", default: path.join(ROOT, "ride_exports") },
      out: { type: "string", default: path.join(ROOT, "data/elevation/comparisons") },
      offline: { type: "boolean" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Compare your latest GPX rides with Open Topo Data SRTM30m.\n\n  npm run compare:elevation -- --rides 4\n\n--rides N     Latest rides (default 4; maximum 50)\n--samples N   Distance-spaced samples per ride (default 100; maximum 1000)\n--folder PATH GPX folder (default ride_exports)\n--out PATH    Report folder (default data/elevation/comparisons)\n--offline     Use previously cached terrain only\n\nDownloads are ordered by their YYYY-MM-DD filename, then name; other filenames use modification time.\nOnline runs send sampled coordinates to Open Topo Data and reuse the app elevation cache.",
    );
    return;
  }
  const count = positive(values.rides, "--rides", 50);
  const samples = positive(values.samples, "--samples", 1000);
  const files = await latestRideFiles(path.resolve(values.folder), count);
  if (!files.length) throw new Error("No GPX files found. Download rides or supply --folder PATH.");
  const service = createElevationService();
  const report = {
    created: new Date().toISOString(),
    provider: "https://api.opentopodata.org/v1/srtm30m",
    offline: !!values.offline,
    samplesPerRide: samples,
    difference: "GPX minus Open Topo Data (metres)",
    rides: [],
  };
  console.log(
    `Comparing ${files.length} latest rides at up to ${samples} distance-spaced locations each.\n${values.offline ? "Using cached terrain only." : "Using cached terrain and Open Topo Data SRTM30m."}`,
  );
  for (const file of files) {
    const result = { file: path.basename(file) };
    report.rides.push(result);
    try {
      const sampled = sampleRide(parseGPX(await fs.readFile(file, "utf8")), samples);
      const { samples: locations, ...details } = sampled;
      Object.assign(result, details);
      if (!locations.length) throw new Error("No recorded elevations were found in this GPX file.");
      console.log(`${result.file}: looking up ${locations.length} samples...`);
      const terrain = await service.lookupTerrain(locations, !values.offline);
      result.warnings = terrain.warnings;
      result.samples = locations.map((p, i) => ({
        lat: p.lat,
        lon: p.lon,
        segmentIndex: p.segmentIndex,
        distanceMeters: p.distanceMeters,
        gpxElevationMeters: p.elevation,
        topoElevationMeters: terrain.points[i].elevationMeters,
        differenceMeters: Number.isFinite(terrain.points[i].elevationMeters) ? p.elevation - terrain.points[i].elevationMeters : null,
      }));
      result.stats = comparisonStats(result.samples);
      if (!result.stats.pairs) result.error = "No terrain heights available for comparison. Check warnings or run online.";
    } catch (error) {
      result.error = error.message;
    }
  }
  console.table(
    report.rides.map((r) => ({
      Ride: r.file,
      Pairs: r.stats?.pairs || 0,
      "GPX minus topo (m)": format(r.stats?.meanDifferenceMeters),
      "Mean absolute difference (m)": format(r.stats?.meanAbsoluteDifferenceMeters),
      "RMSE (m)": format(r.stats?.rmseMeters),
      "After offset (m)": format(r.stats?.offsetCorrectedRmseMeters),
      Correlation: format(r.stats?.correlation, 3),
    })),
  );
  const explanation =
    "Positive mean difference means the GPX is higher. MAE is the average absolute difference; RMSE gives more weight to larger differences. After-offset RMSE removes each ride's mean difference. Correlation measures how similarly the elevations rise and fall (1 = perfect positive correlation); it is undefined for flat profiles. These are distance-spaced samples of original GPX heights at the same coordinates, without smoothing. Differences can reflect device calibration, GPS position, terrain resolution, and height reference systems. This measures agreement between estimates. Climbing totals are not compared because sparse samples miss smaller climbs.";
  const safeCell = (value) =>
    String(value)
      .replace(/\|/g, "\\|")
      .replace(/[\r\n]/g, " ");
  const markdown = `# GPX / Open Topo Data elevation comparison\n\nCreated: ${report.created}\n\nDataset: [Open Topo Data SRTM30m](https://www.opentopodata.org/datasets/srtm/). Requested samples per ride: ${samples}. Mode: ${values.offline ? "cached only" : "cached + online"}.\n\n| Ride | Paired samples | Mean GPX minus topo (m) | MAE (m) | RMSE (m) | After-offset RMSE (m) | Correlation | Within 10 m |\n| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |\n${report.rides.map((r) => `| ${safeCell(r.file)} | ${r.stats?.pairs || 0} | ${format(r.stats?.meanDifferenceMeters)} | ${format(r.stats?.meanAbsoluteDifferenceMeters)} | ${format(r.stats?.rmseMeters)} | ${format(r.stats?.offsetCorrectedRmseMeters)} | ${format(r.stats?.correlation, 3)} | ${format(r.stats?.within10MetersPercent)}% |`).join("\n")}\n\n${explanation}\n\n## Per-ride notes\n\n${report.rides.map((r) => `- ${safeCell(r.file)}: ${r.stats?.pairs || 0} paired samples; ${r.stats?.missingTerrain || 0} samples without terrain.${r.error ? ` ${safeCell(r.error)}` : ""} ${(r.warnings || []).map(safeCell).join(" ")}`).join("\n")}\n`;
  const csv =
    [
      "file,segment,distance_m,latitude,longitude,gpx_elevation_m,topo_elevation_m,gpx_minus_topo_m",
      ...report.rides.flatMap((r) =>
        (r.samples || []).map((p) =>
          [r.file, p.segmentIndex, p.distanceMeters, p.lat, p.lon, p.gpxElevationMeters, p.topoElevationMeters, p.differenceMeters].map(csvValue).join(","),
        ),
      ),
    ].join("\n") + "\n";
  const out = path.resolve(values.out);
  await fs.mkdir(out, { recursive: true });
  const base = path.join(out, `comparison-${report.created.replace(/[:.]/g, "-")}`);
  await Promise.all([fs.writeFile(`${base}.json`, JSON.stringify(report, null, 2)), fs.writeFile(`${base}.csv`, csv), fs.writeFile(`${base}.md`, markdown)]);
  for (const r of report.rides) {
    if (r.error) console.error(`${r.file}: ${r.error}`);
    for (const warning of r.warnings || []) console.warn(`${r.file}: ${warning}`);
  }
  console.log(`\n${explanation}\n\nReport: ${base}.md\nSamples: ${base}.csv\nFull data: ${base}.json`);
  if (report.rides.some((r) => r.error || r.stats?.missingTerrain)) process.exitCode = 1;
  return report;
}

module.exports = { sampleRide, comparisonStats, latestRideFiles, main };
if (require.main === module)
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
