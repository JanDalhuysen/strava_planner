const { haversine } = require("./haversine");
const { sampleRide, comparisonStats } = require("../scripts/compare-elevation");

const CELL = 0.001;

function prepareRide(tracks, samples = 200) {
  const sampled = sampleRide(tracks, samples);
  const grid = new Map();

  for (const points of tracks) {
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1],
        b = points[i];

      if (!Number.isFinite(a.elevation) || !Number.isFinite(b.elevation) || haversine(a, b) > 1000) continue;

      const segment = { a, b };

      for (let x = Math.floor((Math.min(a.lat, b.lat) - 0.0003) / CELL); x <= Math.floor((Math.max(a.lat, b.lat) + 0.0003) / CELL); x++) {
        for (let y = Math.floor((Math.min(a.lon, b.lon) - 0.0003) / CELL); y <= Math.floor((Math.max(a.lon, b.lon) + 0.0003) / CELL); y++) {
          const key = `${x},${y}`;

          if (!grid.has(key)) grid.set(key, []);

          grid.get(key).push(segment);
        }
      }
    }
  }
  return { ...sampled, grid };
}

function matchPoint(point, target, tolerance = 20) {
  let best;

  for (const { a, b } of target.grid.get(`${Math.floor(point.lat / CELL)},${Math.floor(point.lon / CELL)}`) || []) {
    const cos = Math.cos((point.lat * Math.PI) / 180);
    const dx = (b.lon - a.lon) * cos,
      dy = b.lat - a.lat;
    const fraction = dx * dx + dy * dy ? Math.max(0, Math.min(1, ((point.lon - a.lon) * cos * dx + (point.lat - a.lat) * dy) / (dx * dx + dy * dy))) : 0;
    const location = { lat: a.lat + fraction * (b.lat - a.lat), lon: a.lon + fraction * (b.lon - a.lon) };
    const separation = haversine(point, location);

    if (separation <= tolerance && (!best || separation < best.separation)) best = { separation, elevation: a.elevation + fraction * (b.elevation - a.elevation) };
  }
  return best;
}

function compareRides(a, b, tolerance = 20) {
  const rows = a.samples.map((p) => {
    const matched = matchPoint(p, b, tolerance);
    return { gpxElevationMeters: p.elevation, topoElevationMeters: matched?.elevation ?? null, separationMeters: matched?.separation ?? null };
  });

  const stats = comparisonStats(rows);
  const coverageA = a.samples.length ? (100 * stats.pairs) / a.samples.length : 0;
  const coverageB = b.samples.length ? (100 * b.samples.filter((p) => matchPoint(p, a, tolerance)).length) / b.samples.length : 0;
  const lengthDifference = Math.abs(a.distanceMeters - b.distanceMeters) / Math.max(1, a.distanceMeters, b.distanceMeters);

  return {
    stats,
    coverageA,
    coverageB,
    sameRoute: Math.min(coverageA, coverageB) >= 90 && lengthDifference <= 0.12,
    meanSeparationMeters: stats.pairs ? rows.filter((r) => r.separationMeters !== null).reduce((sum, r) => sum + r.separationMeters, 0) / stats.pairs : null,
  };
}

module.exports = { prepareRide, compareRides };
