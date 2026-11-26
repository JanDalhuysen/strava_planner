const { test, before, after } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const app = require("../server");

let server;
let base;
const cityKey = `test_${process.pid}`;
const fixturePath = path.join(__dirname, "..", "data", `osm_${cityKey}.json`);

before(async () => {
  fs.writeFileSync(
    fixturePath,
    JSON.stringify({
      city: { osmType: "test", osmId: process.pid },
      nodes: { 1: { lat: 0, lon: 0 }, 2: { lat: 0, lon: 0.001 }, 3: { lat: 0, lon: 0.002 }, 4: { lat: 0, lon: 0.003 } },
      ways: [{ id: 1, nodeRefs: [1, 2, 3, 4], tags: { highway: "residential" } }],
    }),
  );
  server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  if (server) await new Promise((resolve) => server.close(resolve));
  fs.unlinkSync(fixturePath);
});

function post(endpoint, body) {
  return fetch(`${base}${endpoint}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
}

test("route generation preserves the submitted sidebar order", async () => {
  const response = await post("/api/planner/route", {
    cityKey,
    restDistanceMeters: 0,
    segments: [
      { name: "First", startNodeId: 1, endNodeId: 2 },
      { name: "Far second", startNodeId: 4, endNodeId: 3 },
      { name: "Nearby third", startNodeId: 2, endNodeId: 1 },
    ],
  });
  assert.equal(response.status, 200);
  const route = await response.json();
  assert.deepEqual(
    route.legs.filter((leg) => leg.type === "segment").map((leg) => leg.name),
    ["First", "Far second", "Nearby third"],
  );
});

test("planner endpoints share a single road-file read per city", async (t) => {
  const cacheCityKey = `${cityKey}_cache`;
  const cacheFixturePath = path.join(path.dirname(fixturePath), `osm_${cacheCityKey}.json`);
  fs.copyFileSync(fixturePath, cacheFixturePath);
  t.after(() => fs.unlinkSync(cacheFixturePath));

  const readFileSync = fs.readFileSync;
  let roadFileReads = 0;
  t.mock.method(fs, "readFileSync", (filename, ...args) => {
    if (filename === cacheFixturePath) roadFileReads++;
    return readFileSync(filename, ...args);
  });

  const body = {
    cityKey: cacheCityKey,
    lat: 0,
    lon: 0,
    startNodeId: 1,
    endNodeId: 2,
    segments: [{ name: "Test", startNodeId: 1, endNodeId: 2 }],
    restDistanceMeters: 0,
  };
  for (const endpoint of ["nearest", "nearest", "path", "route"]) {
    const response = await post(`/api/planner/${endpoint}`, body);
    assert.equal(response.status, 200, endpoint);
    await response.json();
  }

  assert.equal(roadFileReads, 1);
});

test("path logs malformed road files and can retry after repair", async (t) => {
  const repairCityKey = `${cityKey}_repair`;
  const repairFixturePath = path.join(path.dirname(fixturePath), `osm_${repairCityKey}.json`);
  t.after(() => fs.rmSync(repairFixturePath, { force: true }));
  const log = t.mock.method(console, "error", () => {});
  const body = { cityKey: repairCityKey, startNodeId: 1, endNodeId: 2 };

  const missing = await post("/api/planner/path", body);
  assert.equal(missing.status, 404);
  assert.deepEqual(await missing.json(), { error: "City road network not loaded" });
  assert.equal(log.mock.callCount(), 0);

  fs.writeFileSync(repairFixturePath, "{");
  const malformed = await post("/api/planner/path", body);
  assert.equal(malformed.status, 500);
  assert.equal(log.mock.callCount(), 1);
  const [label, error] = log.mock.calls[0].arguments;
  assert.equal(label, "[planner/path]");
  assert.ok(error instanceof SyntaxError);
  assert.deepEqual(await malformed.json(), { error: error.message });

  fs.copyFileSync(fixturePath, repairFixturePath);
  const repaired = await post("/api/planner/path", body);
  assert.equal(repaired.status, 200);
  assert.deepEqual((await repaired.json()).path, [1, 2]);
});

test("planner and SVG export reject unsafe city keys before filesystem access", async () => {
  for (const endpoint of ["/api/planner/nearest", "/api/planner/path", "/api/planner/route", "/api/exports/svg"]) {
    const response = await post(endpoint, {
      cityKey: "../../package",
      lat: 0,
      lon: 0,
      startNodeId: 1,
      endNodeId: 2,
      segments: [{ name: "Test", startNodeId: 1, endNodeId: 2 }],
      restDistanceMeters: 0,
    });
    assert.equal(response.status, 400, endpoint);
    assert.equal(typeof (await response.json()).error, "string");
  }
});

test("bad coordinates, nodes, distances and exports return JSON validation errors", async () => {
  for (const [endpoint, body] of [
    ["/api/planner/nearest", { cityKey, lat: "bad", lon: 0 }],
    ["/api/planner/path", { cityKey, startNode: { id: "virtual_0.0_0.0", isVirtual: true }, endNodeId: 2 }],
    ["/api/planner/route", { cityKey, segments: [{ name: "Test", startNodeId: 1, endNodeId: 2 }], restDistanceMeters: -1 }],
    ["/api/exports/gpx", { legs: [{ coords: [["bad", 0]] }] }],
    ["/api/exports/gpx", { legs: [{ coords: [[0, 0]], elevationProfile: [{ lat: 0, lon: 0, elevationMeters: "bad" }] }] }],
    ["/api/planner/route", { cityKey, segments: [{ name: "Test", startNodeId: 1, endNodeId: 2 }], restDistanceMeters: 0, elevationOnline: "yes" }],
    ["/api/exports/svg", { cityKey, width: "<script>" }],
    ["/api/segments", {}],
  ]) {
    const response = await post(endpoint, body);
    assert.equal(response.status, 400, endpoint);
    assert.equal(typeof (await response.json()).error, "string");
  }
});

test("malformed JSON is returned as a JSON error", async () => {
  const response = await fetch(`${base}/api/planner/path`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{" });
  assert.equal(response.status, 400);
  assert.ok((await response.json()).error);
});

test("city loading rejects invalid bounding boxes and repeated query fields", async () => {
  for (const query of [
    "osmType=R&osmId=1&south=bad&north=0&west=0&east=1",
    "osmType=R&osmId=1&south=1&north=0&west=0&east=0.1",
    "osmType=R&osmId=1&south=0&north=0.1&west=0&east=10",
  ]) {
    assert.equal((await fetch(`${base}/api/cities/load?${query}`)).status, 400);
  }
  assert.equal((await fetch(`${base}/api/cities/search?q=a&q=b`)).status, 400);
});
