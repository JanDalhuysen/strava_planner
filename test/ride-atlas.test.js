const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { buildAtlas, crossedTiles, rideDate, validDate } = require("../services/ride-atlas");
const { main } = require("../scripts/ride-atlas");

const line = [
  { lat: 0, lon: 0 },
  { lat: 0, lon: 0.004 },
];
const ride = (date, tracks = [line], file = `${date}_1.gpx`) => ({ file, date, tracks });

test("tile traversal catches brief crossings, negative coordinates and stationary edges", () => {
  assert.deepEqual([...crossedTiles([1, 1], [299, 101], 100)].sort(), ["0,0", "1,0", "2,0", "2,1"]);
  assert.deepEqual([...crossedTiles([-150, 25], [50, 25], 100)].sort(), ["-1,0", "-2,0", "0,0"]);
  assert.deepEqual([...crossedTiles([25, 25], [25, 25], 100)], ["0,0"]);
});

test("repeats, reverse direction and dense recordings do not inflate territory or visit days", () => {
  const dense = Array.from({ length: 101 }, (_, i) => ({ lat: 0, lon: (0.004 * i) / 100 }));
  const report = buildAtlas([ride("2026-01-02", [dense]), ride("2026-01-01", [[...line, ...line.toReversed()]]), ride("2026-01-02", [line.toReversed()], "2026-01-02_2.gpx")]);
  assert.equal(report.days.length, 2);
  assert.equal(report.rides[0].noveltyPercent, 100);
  assert.equal(report.rides[1].newTiles, 0);
  assert.equal(report.days[1].newTiles, 0);
  assert.ok(report.tiles.every((t) => t.files === 3 && t.visitDays === 2));
  assert.equal(report.days.at(-1).totalTiles, report.tiles.length);
});

test("same-day devices share discovery credit and growth counts each tile once", () => {
  const report = buildAtlas([ride("2026-01-01"), ride("2026-01-01", [line], "2026-01-01_2.gpx")]);
  assert.ok(report.rides.every((r) => r.noveltyPercent === 100));
  assert.equal(report.days[0].newTiles, report.tiles.length);
  assert.ok(report.tiles.every((t) => t.visitDays === 1));
});

test("separate sections and GPS jumps never claim intermediate territory", () => {
  const far = line.map((p) => ({ ...p, lat: 0.02 }));
  const separate = buildAtlas([ride("2026-01-01", [line, far])]);
  const jumped = buildAtlas([ride("2026-01-01", [[...line, ...far]])]);
  assert.deepEqual(
    jumped.tiles.map((t) => t.key),
    separate.tiles.map((t) => t.key),
  );
  assert.equal(jumped.ignoredGaps, 1);
  assert.equal(jumped.rides[0].paths.length, 2);
  assert.equal(jumped.rides[0].distanceMeters, separate.rides[0].distanceMeters);
});

test("forgotten tiles use the latest ride by default or an explicit reference date", () => {
  const shifted = line.map((p) => ({ ...p, lat: 0.01 }));
  const input = [ride("2026-01-01"), ride("2026-02-01", [shifted])];
  const report = buildAtlas(input);
  assert.equal(report.referenceDate, "2026-02-01");
  assert.ok(report.tiles.filter((t) => t.lastDate === "2026-01-01").every((t) => t.daysSinceVisit === 31));
  assert.ok(buildAtlas(input, { asOf: "2026-03-01" }).tiles.every((t) => t.daysSinceVisit >= 28));
  assert.throws(() => buildAtlas(input, { asOf: "2026-01-31" }), /as-of/);
  const polygon = report.geojson.features[0].geometry.coordinates[0];
  assert.deepEqual(polygon[0], polygon.at(-1));
  assert.equal(polygon.length, 5);
});

test("dates and regional/option limits are checked", () => {
  assert.equal(validDate("2026-02-30"), false);
  assert.equal(rideDate("2026-01-03_1.gpx", "<time>2026-01-02T23:00:00Z</time>"), "2026-01-03");
  assert.equal(rideDate("ride.gpx", "<time>2026-01-02T23:00:00-02:00</time>"), "2026-01-03");
  assert.equal(rideDate("ride.gpx", "<time>2026-01-02T23:00:00</time>"), null);
  assert.throws(() => buildAtlas([ride("2026-01-01")], { tileMeters: 0 }), /Tile size/);
  assert.throws(() => buildAtlas([ride("2026-01-01")], { staleDays: NaN }), /Stale days/);
  assert.throws(() => buildAtlas([ride("2026-01-01", [[line[0]]])]), /No connected/);
  assert.throws(() => buildAtlas([ride("2026-01-01"), ride("2026-01-02", [line.map((p) => ({ ...p, lat: 4 }))])]), /300 km/);
});

test("CLI writes standalone reports, skips malformed files, and safely embeds filenames", async (t) => {
  const folder = await fs.mkdtemp(path.join(os.tmpdir(), "ride-atlas-test-"));
  t.after(() => fs.rm(folder, { recursive: true, force: true }));
  const xml = '<gpx><trk><trkseg><trkpt lat="0" lon="0"/><trkpt lat="0" lon="0.004"/></trkseg></trk></gpx>';
  const filename = process.platform === "win32" ? "2026-01-01_$&.gpx" : "2026-01-01_$&<script>.gpx";
  await fs.writeFile(path.join(folder, filename), xml);
  await fs.writeFile(path.join(folder, "invalid.gpx"), "not GPX");
  await fs.writeFile(path.join(folder, "undated.gpx"), xml);
  const out = path.join(folder, "out");
  const report = await main(["--folder", folder, "--out", out]);
  assert.equal(report.skipped.length, 2);
  assert.equal(report.rides.length, 1);
  const html = await fs.readFile(path.join(out, "atlas.html"), "utf8");
  assert.ok(html.includes(filename.replace(/</g, "\\u003c")));
  assert.ok(!html.includes("/* ATLAS_DATA */"));
  assert.ok(!html.includes("/* ATLAS_BROWSER */"));
  assert.equal(JSON.parse(await fs.readFile(path.join(out, "atlas.geojson"), "utf8")).features.length, report.tiles.length);
  assert.ok((await fs.readFile(path.join(out, "atlas.md"), "utf8")).includes("Skipped files"));
});
