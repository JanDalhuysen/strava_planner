const test = require("node:test");
const assert = require("node:assert/strict");
const { prepareRide, compareRides } = require("../services/ride-comparison");

const points = (n, offset = 0, latitude = 0) => Array.from({ length: n }, (_, i) => ({ lat: latitude, lon: (i * 0.004) / (n - 1), elevation: 100 + (i * 40) / (n - 1) + offset }));

test("ride comparison aligns geographic locations across different recording intervals", () => {
  const a = prepareRide([points(101)]);
  const b = prepareRide([points(11, 10)]);
  const result = compareRides(a, b);
  assert.equal(result.sameRoute, true);
  assert.equal(result.coverageA, 100);
  assert.equal(result.coverageB, 100);
  assert.ok(Math.abs(result.stats.meanDifferenceMeters + 10) < 1e-8);
  assert.ok(Math.abs(result.stats.meanAbsoluteDifferenceMeters - 10) < 1e-8);
  assert.ok(result.stats.offsetCorrectedRmseMeters < 1e-8);
  assert.ok(result.stats.correlation > 0.999999);
});

test("reverse direction can match the same route, but partial and unrelated routes cannot", () => {
  const a = prepareRide([points(101)]);
  assert.equal(compareRides(a, prepareRide([points(11).reverse()])).sameRoute, true);
  const half = compareRides(a, prepareRide([points(101).slice(0, 51)]));
  assert.equal(half.sameRoute, false);
  assert.ok(half.coverageA < 70);
  assert.equal(half.coverageB, 100);
  assert.equal(compareRides(a, prepareRide([points(11, 0, 0.001)])).stats.pairs, 0);
});

test("missing elevation and separate track sections are not bridged for matching", () => {
  const reference = prepareRide([[{ lat: 0, lon: 0.002, elevation: 120 }]]);
  const separated = prepareRide([
    [
      { lat: 0, lon: 0, elevation: 100 },
      { lat: 0, lon: 0.0001, elevation: 101 },
    ],
    [
      { lat: 0, lon: 0.0039, elevation: 139 },
      { lat: 0, lon: 0.004, elevation: 140 },
    ],
  ]);
  assert.equal(compareRides(reference, separated).stats.pairs, 0);
  const missing = points(3);
  missing[1].elevation = null;
  assert.equal(compareRides(reference, prepareRide([missing])).stats.pairs, 0);
});
