// Local end-to-end check using the imported Somerset West data. No external
// requests unless --online is explicitly supplied.
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert/strict");
const app = require("../server");
const { Graph } = require("../services/graph");
const root = path.join(__dirname, "..");

async function main() {
  const cityKey = "W_761712072";
  const imported = JSON.parse(fs.readFileSync(path.join(root, "data", "elevation", `rides_${cityKey}.json`)));
  const graph = new Graph(JSON.parse(fs.readFileSync(path.join(root, "data", `osm_${cityKey}.json`))));
  const edges = Object.values(imported.edges).sort((a, b) => b.samples.length - a.samples.length);
  const edge = edges.find((e) => e.length > 200 && (graph.adjacency[e.u]?.some((a) => a.targetId === e.v) || graph.adjacency[e.v]?.some((a) => a.targetId === e.u)));
  assert.ok(edge, "Expected a ridden edge with enough profile samples");
  const forwards = graph.adjacency[edge.u].some((a) => a.targetId === edge.v);
  const start = forwards ? edge.u : edge.v,
    end = forwards ? edge.v : edge.u;
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const post = (endpoint, body) => fetch(`${base}${endpoint}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  try {
    const response = await post("/api/planner/route", { cityKey, segments: [{ name: "Recorded street check", startNodeId: start, endNodeId: end }], restDistanceMeters: 0 });
    assert.equal(response.status, 200);
    const route = await response.json();
    assert.ok(route.elevation.recordedPoints > 0);
    const exported = await post("/api/exports/gpx", { legs: route.legs, routeName: "Elevation check" });
    assert.equal(exported.status, 200);
    const gpx = await exported.text();
    assert.match(gpx, /<ele>/);
    console.log(
      JSON.stringify(
        { imported: imported.summary, route: { distanceMeters: Math.round(route.totalDistance), ...route.elevation }, exportedElevationPoints: (gpx.match(/<ele>/g) || []).length },
        null,
        2,
      ),
    );
    if (process.argv.includes("--online")) {
      const { createElevationService } = require("../services/elevation");
      const service = createElevationService({ maxBatches: 1 });
      // A public terrain lookup at the first imported edge, independent of the
      // recorded cache, verifies the real provider and stores reusable SRTM data.
      const testLeg = {
        type: "segment",
        name: "Terrain check",
        coords: [
          [edge.a.lat, edge.a.lon],
          [edge.b.lat, edge.b.lon],
        ],
        path: [edge.u, edge.v],
        distance: edge.length,
      };
      const terrain = await service.enrich([testLeg], "terrain_check", null, true);
      console.log(JSON.stringify({ liveTerrainCheck: terrain }, null, 2));
      assert.ok(terrain.terrainPoints > 0, "No live terrain result; inspect the warning above");
    }
  } finally {
    await new Promise((resolve) => server.close(resolve));
  }
}
main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
