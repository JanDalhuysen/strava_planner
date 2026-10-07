const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { parseGPX, importRides, lookupRideElevation, edgeKey } = require("../services/ride-elevation");
const { createElevationService, sampleLeg, analyseProfile } = require("../services/elevation");
const { Graph } = require("../services/graph");
const { generateGPX } = require("../services/export");
const { validElevationProfiles } = require("../services/validation");

function temporary(t) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "planner-elevation-"));
  t.after(() => fs.rmSync(folder, { recursive: true, force: true }));
  return folder;
}

function roadData() {
  return {
    city: { displayName: "Test" },
    nodes: { 1: { lat: 0, lon: 0 }, 2: { lat: 0, lon: 0.002 }, 3: { lat: 0.0004, lon: 0 }, 4: { lat: 0.0004, lon: 0.002 } },
    ways: [
      { id: 1, nodeRefs: [1, 2], tags: { name: "Ridden Road" } },
      { id: 2, nodeRefs: [3, 4], tags: { name: "Parallel Road" } },
    ],
  };
}

function leg() {
  return {
    type: "segment",
    name: "Test climb",
    path: [1, 2],
    distance: 222.39,
    coords: [
      [0, 0],
      [0, 0.002],
    ],
  };
}

function gpx(height, repeat = 1) {
  const points = [];
  for (let i = 0; i <= 20; i++) for (let j = 0; j < repeat; j++) points.push(`<trkpt lon='${i * 0.0001}' lat='0'><ele>${height + i}</ele></trkpt>`);
  return `<gpx><trk><trkseg>${points.join("")}</trkseg></trk></gpx>`;
}

function fakeProvider(calls, heights = ([lat, lon]) => 100 + lon * 10000) {
  return async (url) => {
    const coords = new URL(url).searchParams
      .get("locations")
      .split("|")
      .map((s) => s.split(",").map(Number));
    calls.push(coords);
    return { ok: true, json: async () => ({ status: "OK", results: coords.map((p) => ({ location: { lat: p[0], lng: p[1] }, elevation: heights(p), dataset: "srtm30m" })) }) };
  };
}

test("GPX parsing preserves missing/zero/negative heights and track boundaries", () => {
  const tracks = parseGPX(
    `<g:gpx><g:trk><g:trkseg><g:trkpt lon='1' lat='2'><g:ele>0</g:ele></g:trkpt><g:trkpt lat='2' lon='1.1'/><g:trkpt lat='2' lon='1.2'><g:ele>-12.5</g:ele></g:trkpt><g:trkpt lat='bad' lon='2'><g:ele>5</g:ele></g:trkpt></g:trkseg><g:trkseg><g:trkpt lat='3' lon='4'><g:ele>NaN</g:ele></g:trkpt></g:trkseg></g:trk></g:gpx>`,
  );
  assert.deepEqual(
    tracks.map((points) => points.map((p) => p.elevation)),
    [[0, null, -12.5], [null]],
  );
  assert.throws(() => parseGPX('<!DOCTYPE gpx [<!ENTITY x SYSTEM "file:///secret">]><gpx/>'), /DTDs/);
});

test("ride matching keeps parallel streets separate and weights rides equally", (t) => {
  const folder = temporary(t);
  const files = [path.join(folder, "dense.gpx"), path.join(folder, "sparse.gpx")];
  fs.writeFileSync(files[0], gpx(100, 15));
  fs.writeFileSync(files[1], gpx(110));
  const imported = importRides(roadData(), files);
  assert.equal(imported.summary.rides, 2);
  assert.equal(imported.summary.matchedEdges, 1);
  assert.equal(imported.edges[edgeKey(3, 4)], undefined);
  const estimate = lookupRideElevation(imported, edgeKey(1, 2), { lat: 0, lon: 0.001 });
  assert.equal(estimate.rideCount, 2);
  assert.ok(estimate.elevationMeters > 113 && estimate.elevationMeters < 117);
  assert.equal(lookupRideElevation(imported, edgeKey(1, 2), { lat: 0.0004, lon: 0.001 }), null);
  const edge = imported.edges[edgeKey(1, 2)];
  edge.samples = [edge.samples[0]];
  assert.equal(lookupRideElevation(imported, edgeKey(1, 2), { lat: 0, lon: 0.002 }), null);
});

test("inconsistent elevations between rides are rejected instead of averaged", (t) => {
  const folder = temporary(t);
  const files = [path.join(folder, "a.gpx"), path.join(folder, "b.gpx")];
  fs.writeFileSync(files[0], gpx(100));
  fs.writeFileSync(files[1], gpx(200));
  const imported = importRides(roadData(), files);
  assert.equal(imported.summary.matchedEdges, 0);
  assert.ok(imported.summary.rejectedBins > 0);
});

test("sampling supports virtual endpoints, long edges and reverse traversal", () => {
  const graph = new Graph(roadData());
  const from = graph.findNearestNodeOrSnappedPoint(0, 0.0002),
    to = graph.findNearestNodeOrSnappedPoint(0, 0.0018);
  const overlay = graph.buildVirtualOverlay([from, to]);
  const route = graph.aStar(from.id, to.id, overlay);
  const points = sampleLeg({ ...route }, overlay);
  assert.ok(points.length >= 5);
  assert.ok(points.every((p) => p.edgeKey === "1:2"));
  assert.deepEqual([points[0].lat, points[0].lon], route.coords[0]);
  assert.deepEqual([points.at(-1).lat, points.at(-1).lon], route.coords.at(-1));
  for (let i = 1; i < points.length; i++) assert.ok(points[i].legDistanceMeters - points[i - 1].legDistanceMeters <= 40.01);
  const backwards = sampleLeg({ ...leg(), coords: [...leg().coords].reverse(), path: [2, 1] });
  assert.ok(backwards.every((p) => p.edgeKey === "1:2"));
});

test("climbing totals and sustained gradients stop at gaps and source changes", () => {
  const points = [100, 105, 110, null, 500, 505, 900, 905].map((elevationMeters, i) => ({
    elevationMeters,
    legDistanceMeters: i * 100,
    source: i < 6 ? "recorded-gpx" : "srtm30m",
    gradePercent: null,
  }));
  const stats = analyseProfile(points);
  assert.equal(stats.ascentMeters, 20);
  assert.equal(stats.descentMeters, 0);
  assert.equal(stats.steepestClimbPercent, 5);
  assert.equal(stats.partial, true);
  assert.equal(points[4].gradePercent, null);
  assert.equal(points[6].gradePercent, null);
  assert.equal(analyseProfile([{ elevationMeters: null, legDistanceMeters: 0 }]).ascentMeters, null);
  const reverse = analyseProfile([120, 115, 110, 105, 100].map((elevationMeters, i) => ({ elevationMeters, legDistanceMeters: i * 100, source: "recorded-gpx" })));
  assert.equal(reverse.ascentMeters, 0);
  assert.equal(reverse.descentMeters, 20);
});

test("provider batches at most 100 unique points, serialises calls and persists offline results", async (t) => {
  const folder = temporary(t),
    calls = [],
    waits = [];
  let time = 100000;
  const service = createElevationService({
    dataDir: folder,
    fetchImpl: fakeProvider(calls),
    now: () => time,
    wait: async (ms) => {
      waits.push(ms);
      time += ms;
    },
  });
  const longLeg = {
    ...leg(),
    coords: [
      [0, 0],
      [0, 0.05],
    ],
    distance: 5560,
  };
  const first = [structuredClone(longLeg), structuredClone(longLeg)];
  const summary = await service.enrich(first, "test", null, true);
  assert.equal(summary.coveragePercent, 100);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((batch) => batch.length <= 100));
  assert.equal(
    calls.reduce((sum, batch) => sum + batch.length, 0),
    first[0].elevationProfile.length,
  );
  assert.deepEqual(waits, [1100]);
  assert.ok(first[1].elevationProfile[0].distanceMeters > 5500);
  let fetched = false;
  const offline = createElevationService({
    dataDir: folder,
    fetchImpl: async () => {
      fetched = true;
      throw new Error("offline");
    },
  });
  const restored = await offline.enrich([structuredClone(longLeg)], "test", null, false);
  assert.equal(restored.coveragePercent, 100);
  assert.equal(fetched, false);
  assert.equal(JSON.parse(fs.readFileSync(path.join(folder, "opentopodata_srtm30m.json"))).calls, 2);
});

test("recorded road data takes precedence and provider failure retains a usable partial route", async (t) => {
  const folder = temporary(t),
    file = path.join(folder, "ride.gpx");
  fs.writeFileSync(file, gpx(100));
  const imported = importRides(roadData(), [file]);
  fs.writeFileSync(path.join(folder, "rides_test.json"), JSON.stringify(imported));
  let requests = 0;
  const service = createElevationService({
    dataDir: folder,
    fetchImpl: async () => {
      requests++;
      throw new Error("network unavailable");
    },
  });
  const legs = [
    leg(),
    {
      ...leg(),
      type: "rest",
      path: [3, 4],
      coords: [
        [0.0004, 0],
        [0.0004, 0.002],
      ],
    },
  ];
  const summary = await service.enrich(legs, "test", null, true);
  assert.equal(summary.available, true);
  assert.ok(summary.partial);
  assert.ok(legs[0].elevationProfile.every((p) => p.source === "recorded-gpx"));
  assert.ok(legs[1].elevationProfile.every((p) => p.elevationMeters === null));
  assert.equal(summary.recoveryAscentMeters, 0);
  assert.equal(requests, 1);
  assert.ok(summary.warnings.some((s) => s.includes("unavailable")));
  assert.equal(validElevationProfiles(legs), true);
});

test("no-data responses remain null and the daily request budget survives restarts", async (t) => {
  const folder = temporary(t),
    calls = [];
  const service = createElevationService({ dataDir: folder, fetchImpl: fakeProvider(calls, () => null) });
  const legs = [leg()];
  const summary = await service.enrich(legs, "test", null, true);
  assert.equal(summary.available, false);
  assert.ok(legs[0].elevationProfile.every((p) => p.elevationMeters === null));
  const file = path.join(folder, "opentopodata_srtm30m.json");
  const saved = JSON.parse(fs.readFileSync(file));
  saved.calls = 1000;
  fs.writeFileSync(file, JSON.stringify(saved));
  const blocked = createElevationService({ dataDir: folder, fetchImpl: fakeProvider(calls) });
  const different = {
    ...leg(),
    coords: [
      [0.0004, 0],
      [0.0004, 0.002],
    ],
    path: [3, 4],
  };
  const limited = await blocked.enrich([different], "test", null, true);
  assert.equal(calls.length, 1);
  assert.ok(limited.warnings.some((s) => s.includes("daily limit")));
});

test("malformed provider data cannot poison the persistent cache", async (t) => {
  const folder = temporary(t);
  const service = createElevationService({ dataDir: folder, fetchImpl: async () => ({ ok: true, json: async () => ({ status: "OK", results: [] }) }) });
  const summary = await service.enrich([leg()], "test", null, true);
  assert.equal(summary.available, false);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(folder, "opentopodata_srtm30m.json"))).entries, {});
});

test("GPX exports sampled heights without fabricating missing elevation", () => {
  const legs = [leg()];
  legs[0].elevationProfile = [
    { lat: 0, lon: 0, elevationMeters: 0 },
    { lat: 0, lon: 0.001, elevationMeters: null },
    { lat: 0, lon: 0.002, elevationMeters: -10 },
  ];
  const xml = generateGPX(legs);
  assert.equal((xml.match(/<trkpt /g) || []).length, 3);
  assert.equal((xml.match(/<ele>/g) || []).length, 2);
  assert.match(xml, /<ele>0.0<\/ele>/);
  assert.match(xml, /<ele>-10.0<\/ele>/);
  assert.equal(validElevationProfiles(legs), true);
  legs[0].elevationProfile[1].elevationMeters = "<script>";
  assert.equal(validElevationProfiles(legs), false);
});
