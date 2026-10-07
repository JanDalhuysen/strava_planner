const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const os = require("node:os");
const { sampleRide, comparisonStats, latestRideFiles } = require("../scripts/compare-elevation");
const { createElevationService } = require("../services/elevation");

test("comparison separates a constant height offset from profile disagreement", () => {
  const rows = [0, 20, 50, 90].map((elevation) => ({ gpxElevationMeters: elevation + 10, topoElevationMeters: elevation }));
  const stats = comparisonStats(rows);
  assert.equal(stats.pairs, 4);
  assert.equal(stats.meanDifferenceMeters, 10);
  assert.equal(stats.meanAbsoluteDifferenceMeters, 10);
  assert.equal(stats.rmseMeters, 10);
  assert.equal(stats.offsetCorrectedRmseMeters, 0);
  assert.equal(stats.correlation, 1);
  assert.equal(stats.within10MetersPercent, 100);
  const noisy = comparisonStats([
    { gpxElevationMeters: 10, topoElevationMeters: 0 },
    { gpxElevationMeters: 0, topoElevationMeters: 10 },
  ]);
  assert.equal(noisy.meanDifferenceMeters, 0);
  assert.equal(noisy.meanAbsoluteDifferenceMeters, 10);
  assert.equal(noisy.offsetCorrectedRmseMeters, 10);
  assert.equal(noisy.correlation, -1);
});

test("comparison preserves zero elevations, excludes missing terrain, and handles flat profiles", () => {
  const rows = [
    { gpxElevationMeters: 0, topoElevationMeters: 0 },
    { gpxElevationMeters: 5, topoElevationMeters: null },
  ];
  const stats = comparisonStats(rows);
  assert.equal(stats.pairs, 1);
  assert.equal(stats.missingTerrain, 1);
  assert.equal(stats.rmseMeters, 0);
  assert.equal(stats.correlation, null);
  assert.deepEqual(comparisonStats([rows[1]]), { pairs: 0, missingTerrain: 1 });
});

test("ride sampling uses distance, original heights, and separate track sections", () => {
  const dense = Array.from({ length: 100 }, (_, i) => ({ lat: 0, lon: i / 1000000, elevation: i }));
  const tracks = [
    [...dense, { lat: 0, lon: 0.001, elevation: 100 }, { lat: 0, lon: 0.002, elevation: null }, { lat: 0, lon: 0.003, elevation: 200 }],
    [{ lat: 40, lon: 40, elevation: 5 }],
  ];
  const result = sampleRide(tracks, 3);
  assert.equal(result.samples.length, 3);
  assert.ok(result.samples[1].lon >= 0.001);
  assert.ok(result.distanceMeters > 330 && result.distanceMeters < 335);
  assert.ok(result.samples.every((p) => Number.isFinite(p.elevation)));
  assert.equal(result.elevationPoints, result.trackPoints - 1);
  assert.equal(sampleRide([[{ lat: 0, lon: 0, elevation: null }]], 100).samples.length, 0);
});

test("latest rides use downloader dates rather than the date files were copied", async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "elevation-compare-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  for (const file of ["2026-10-05_1.gpx", "2026-10-07_3.gpx", "2026-10-06_2.gpx", "report.json"]) await fs.writeFile(path.join(folder, file), "fixture");
  assert.deepEqual(
    (await latestRideFiles(folder, 2)).map((file) => path.basename(file)),
    ["2026-10-07_3.gpx", "2026-10-06_2.gpx"],
  );
});

test("raw terrain lookup preserves the exact locations and heights without smoothing", async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "elevation-raw-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const calls = [];
  const service = createElevationService({
    dataDir: folder,
    intervalMs: 0,
    fetchImpl: async (url) => {
      const points = new URL(url).searchParams
        .get("locations")
        .split("|")
        .map((p) => p.split(",").map(Number));
      calls.push(points);
      return { ok: true, json: async () => ({ status: "OK", results: points.map(([lat, lng], i) => ({ location: { lat, lng }, elevation: [0, 100, null][i] })) }) };
    },
  });
  const input = [0, 0.001, 0.002].map((lon) => ({ lat: 0, lon, elevation: 999 }));
  const result = await service.lookupTerrain(input, true);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    result.points.map((p) => p.elevationMeters),
    [0, 100, null],
  );
  assert.deepEqual(
    result.points.map((p) => p.lon),
    input.map((p) => p.lon),
  );
  assert.ok(input.every((p) => p.elevation === 999 && !Object.hasOwn(p, "elevationMeters")));
  const cached = await service.lookupTerrain(input, false);
  assert.equal(calls.length, 1);
  assert.deepEqual(
    cached.points.map((p) => p.elevationMeters),
    [0, 100, null],
  );
  await assert.rejects(service.lookupTerrain([{ lat: "bad", lon: 0 }], true), /Invalid terrain/);
});
