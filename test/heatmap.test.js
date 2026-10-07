const test = require("node:test");
const assert = require("node:assert/strict");
const { buildHeatmap, heatmapColor } = require("../public/js/heatmap");

const ride = (paths) => ({ paths });
const line = [
  [0, 0],
  [0, 0.001],
];

test("heatmap counts different files rather than GPS samples, stops, or repeated laps", () => {
  const dense = Array.from({ length: 101 }, (_, i) => [0, i / 100000]);
  const repeated = [...line, line[0], line[1], line[1], line[1]];
  const result = buildHeatmap([ride([repeated]), ride([dense])]);
  assert.equal(result.usedFiles, 2);
  assert.equal(result.maxRides, 2);
  assert.ok(result.bands.every((band) => band.count === 2));
  assert.equal(buildHeatmap([ride([repeated, line])]).maxRides, 1);
});

test("heatmap tolerates small GPS drift but does not merge distant parallel roads", () => {
  const near = [
    [0.00004, 0],
    [0.00004, 0.001],
  ];
  const far = [
    [0.001, 0],
    [0.001, 0.001],
  ];
  const result = buildHeatmap([ride([line]), ride([near]), ride([far])]);
  assert.equal(result.maxRides, 2);
  assert.deepEqual(
    result.bands.map((band) => band.count),
    [1, 2],
  );
  assert.ok(result.bands.find((band) => band.count === 1).paths.every((path) => path.every((point) => point[0] === 0.001)));
});

test("heatmap preserves section gaps and excludes large GPS jumps", () => {
  const second = [
    [1, 1],
    [1, 1.001],
  ];
  const separated = buildHeatmap([ride([line, second])]);
  assert.equal(separated.maxRides, 1);
  assert.ok(separated.bands[0].paths.every((path) => path.every((p) => p[0] === path[0][0])));
  const jump = buildHeatmap([ride([[...line, ...second]])]);
  assert.equal(jump.ignoredGaps, 1);
  assert.ok(jump.bands[0].paths.every((path) => path.every((p) => p[0] === path[0][0])));
  assert.equal(
    buildHeatmap([
      ride([
        [
          [0, 0],
          [0, 0],
        ],
      ]),
    ]).bands.length,
    0,
  );
});

test("frequency colours get darker and one-file heatmaps remain light", () => {
  const brightness = (color) =>
    color
      .match(/\d+/g)
      .map(Number)
      .reduce((sum, n) => sum + n, 0);
  assert.ok(brightness(heatmapColor(1, 10)) > brightness(heatmapColor(2, 10)));
  assert.ok(brightness(heatmapColor(2, 10)) > brightness(heatmapColor(10, 10)));
  assert.equal(heatmapColor(1, 1), heatmapColor(1, 10));
});
