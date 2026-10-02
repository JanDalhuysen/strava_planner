const test = require("node:test");
const assert = require("node:assert/strict");
const { Graph } = require("../services/graph");
const { buildSegmentPaths, stitchRoute } = require("../services/routing");
const { generateGPX } = require("../services/export");

function lineGraph(tags = {}) {
  return new Graph({
    nodes: { 1: { lat: 0, lon: 0 }, 2: { lat: 0, lon: 0.001 }, 3: { lat: 0, lon: 0.002 } },
    ways: [{ id: 1, nodeRefs: [1, 2, 3], tags: { highway: "residential", ...tags } }],
  });
}

test("snapped points respect one-way direction and split the same edge", () => {
  const graph = lineGraph({ oneway: "yes" });
  const start = graph.findNearestNodeOrSnappedPoint(0, 0.0002);
  const end = graph.findNearestNodeOrSnappedPoint(0, 0.0008);
  const overlay = graph.buildVirtualOverlay([start, end]);
  const path = graph.aStar(start.id, end.id, overlay);
  assert.deepEqual(path.path, [start.id, end.id]);
  assert.ok(path.distance > 60 && path.distance < 70);
  assert.equal(graph.aStar(end.id, start.id, overlay), null);
});

test("rest routing fails explicitly when the minimum distance cannot be met", async () => {
  const graph = lineGraph();
  const { segmentPaths, segmentEdges } = await buildSegmentPaths(graph, [
    { name: "First", startNodeId: 1, endNodeId: 2 },
    { name: "Second", startNodeId: 2, endNodeId: 3 },
  ]);
  assert.throws(() => stitchRoute(graph, segmentPaths, 10000, segmentEdges), /at least 10.00 km/);
  assert.equal(stitchRoute(graph, segmentPaths, 0, segmentEdges)[1].distance, 0);
});

test("GPX keeps distinct leg starts and only removes shared boundary points", () => {
  const xml = generateGPX(
    [
      {
        coords: [
          [0, 0],
          [0, 1],
        ],
      },
      {
        coords: [
          [0, 1],
          [0, 2],
        ],
      },
      {
        coords: [
          [0, 3],
          [0, 4],
        ],
      },
    ],
    'Ride <&> "name"',
  );
  assert.equal((xml.match(/<trkpt /g) || []).length, 5);
  assert.match(xml, /lon="3.000000"/);
  assert.match(xml, /Ride &lt;&amp;&gt; &quot;name&quot;/);
});

test("SVG coordinates remain finite for a straight road", () => {
  const svg = lineGraph().generateSVG();
  assert.doesNotMatch(svg, /NaN|Infinity/);
});

test("clicking far away from a road returns no point without crashing", () => {
  assert.equal(lineGraph().findNearestNodeOrSnappedPoint(20, 20), null);
});
