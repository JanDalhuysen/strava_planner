const fs = require("node:fs");
const path = require("node:path");
const { haversine } = require("./haversine");

const CELL = 0.001;
const MATCH_METERS = 15;
const BIN_METERS = 20;
const MAX_SUPPORT_METERS = 40;

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
}

function edgeKey(a, b) {
  return String(a) < String(b) ? `${a}:${b}` : `${b}:${a}`;
}

// Read the numeric subset of GPX needed here, without resolving XML entities.
// Default and prefixed GPX namespaces and either attribute quote style are accepted.
function parseGPX(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("GPX files with DTDs/entities are not supported");
  xml = xml.replace(/<!--[\s\S]*?-->/g, "");
  const tracks = [];

  for (const segment of xml.matchAll(/<(?:[\w.-]+:)?trkseg\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?trkseg\s*>/g)) {
    const points = [];

    for (const match of segment[1].matchAll(/<(?:[\w.-]+:)?trkpt\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?trkpt\s*>)/g)) {
      const attrs = Object.fromEntries([...match[1].matchAll(/\b(lat|lon)\s*=\s*["']([^"']+)["']/g)].map((a) => [a[1], a[2]]));
      const numeric = (s) => (typeof s === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(s.trim()) ? Number(s) : NaN);
      const lat = numeric(attrs.lat),
        lon = numeric(attrs.lon);

      if (!Number.isFinite(lat) || !Number.isFinite(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) continue;

      const value = match[2]?.match(/<(?:[\w.-]+:)?ele\b[^>]*>([^<]*)<\/(?:[\w.-]+:)?ele\s*>/)?.[1];
      const elevation = numeric(value);

      points.push({ lat, lon, elevation: Number.isFinite(elevation) && elevation >= -500 && elevation <= 9000 ? elevation : null });
    }
    if (points.length) tracks.push(points);
  }

  if (!tracks.length) throw new Error("No GPX track points found");

  return tracks;
}

function project(point, a, b) {
  const cos = Math.cos(((a.lat + b.lat) * Math.PI) / 360);
  const dx = (b.lon - a.lon) * cos,
    dy = b.lat - a.lat;
  const lengthSq = dx * dx + dy * dy;
  const fraction = lengthSq ? Math.max(0, Math.min(1, ((point.lon - a.lon) * cos * dx + (point.lat - a.lat) * dy) / lengthSq)) : 0;
  const location = { lat: a.lat + fraction * (b.lat - a.lat), lon: a.lon + fraction * (b.lon - a.lon) };

  return { fraction, distance: haversine(point, location) };
}

function roadIndex(data) {
  const edges = new Map(),
    grid = new Map();

  for (const way of data.ways) {
    for (let i = 1; i < way.nodeRefs.length; i++) {
      let u = String(way.nodeRefs[i - 1]),
        v = String(way.nodeRefs[i]);

      if (u > v) [u, v] = [v, u];

      const key = edgeKey(u, v),
        a = data.nodes[u],
        b = data.nodes[v];

      if (!a || !b || edges.has(key)) continue;

      const length = haversine(a, b);

      if (!length) continue;

      const edge = { key, u, v, a: { lat: a.lat, lon: a.lon }, b: { lat: b.lat, lon: b.lon }, length, name: way.tags?.name || "", wayId: way.id };
      edges.set(key, edge);
      const pad = 0.0003;

      for (let x = Math.floor((Math.min(a.lat, b.lat) - pad) / CELL); x <= Math.floor((Math.max(a.lat, b.lat) + pad) / CELL); x++) {
        for (let y = Math.floor((Math.min(a.lon, b.lon) - pad) / CELL); y <= Math.floor((Math.max(a.lon, b.lon) + pad) / CELL); y++) {
          const cell = `${x},${y}`;

          if (!grid.has(cell)) grid.set(cell, []);

          grid.get(cell).push(edge);
        }
      }
    }
  }
  return { edges, grid };
}

function matchRoad(index, point, headingPoint) {
  const nearby = index.grid.get(`${Math.floor(point.lat / CELL)},${Math.floor(point.lon / CELL)}`) || [];
  let best = null;

  for (const edge of nearby) {
    const projection = project(point, edge.a, edge.b);

    if (projection.distance > MATCH_METERS || (best && projection.distance >= best.distance)) continue;

    if (headingPoint && haversine(point, headingPoint) >= 5) {
      const cos = Math.cos((point.lat * Math.PI) / 180);
      const hx = (headingPoint.lon - point.lon) * cos,
        hy = headingPoint.lat - point.lat;
      const ex = (edge.b.lon - edge.a.lon) * cos,
        ey = edge.b.lat - edge.a.lat;
      const alignment = Math.abs(hx * ex + hy * ey) / (Math.hypot(hx, hy) * Math.hypot(ex, ey));

      if (alignment < Math.SQRT1_2) continue;
    }
    best = { ...projection, edge };
  }
  return best;
}

function importRides(data, files) {
  const index = roadIndex(data),
    observations = new Map(),
    sources = [];

  let totalPoints = 0,
    elevationPoints = 0,
    matchedPoints = 0;

  for (const file of files) {
    const tracks = parseGPX(fs.readFileSync(file, "utf8"));
    const bins = new Map();
    let filePoints = 0,
      fileElevations = 0,
      fileMatches = 0;

    for (const points of tracks) {
      for (let i = 0; i < points.length; i++) {
        const point = points[i];
        filePoints++;

        if (point.elevation === null) continue;

        fileElevations++;

        const headingPoint = points[Math.min(i + 3, points.length - 1)];
        const match = matchRoad(index, point, headingPoint);

        if (!match) continue;

        fileMatches++;

        const bin = Math.floor((match.fraction * match.edge.length) / BIN_METERS);
        const key = `${match.edge.key}/${bin}`;

        if (!bins.has(key)) bins.set(key, { edge: match.edge, fractions: [], elevations: [], bin });

        bins.get(key).fractions.push(match.fraction);
        bins.get(key).elevations.push(point.elevation);
      }
    }
    // One vote per ride and spatial bin; stationary/dense recordings cannot dominate.
    for (const [key, bin] of bins) {
      if (!observations.has(key)) observations.set(key, { edge: bin.edge, fractions: [], elevations: [], rides: [] });

      const observation = observations.get(key);

      observation.fractions.push(median(bin.fractions));
      observation.elevations.push(median(bin.elevations));
      observation.rides.push(path.basename(file));
    }

    sources.push({ file: path.basename(file), points: filePoints, elevationPoints: fileElevations, matchedPoints: fileMatches });

    totalPoints += filePoints;
    elevationPoints += fileElevations;
    matchedPoints += fileMatches;
  }
  const edges = {};
  let rejectedBins = 0;

  for (const observation of observations.values()) {
    const elevation = median(observation.elevations);
    const spread = Math.max(...observation.elevations) - Math.min(...observation.elevations);
    if (spread > 15) {
      rejectedBins++;
      continue;
    }

    const edge = observation.edge;

    if (!edges[edge.key]) edges[edge.key] = { ...edge, samples: [] };

    edges[edge.key].samples.push({
      fraction: median(observation.fractions),
      elevation: Math.round(elevation * 10) / 10,
      rideCount: observation.rides.length,
      spreadMeters: Math.round(spread * 10) / 10,
      rides: observation.rides,
    });
  }

  for (const edge of Object.values(edges)) edge.samples.sort((a, b) => a.fraction - b.fraction);
  return {
    version: 1,
    importedAt: new Date().toISOString(),
    city: data.city,
    source: "recorded-gpx",
    verticalDatum: "unknown (Strava GPX export)",
    settings: { matchMeters: MATCH_METERS, binMeters: BIN_METERS, maxSupportMeters: MAX_SUPPORT_METERS, maxRideSpreadMeters: 15 },
    summary: {
      rides: files.length,
      totalPoints,
      elevationPoints,
      matchedPoints,
      matchedEdges: Object.keys(edges).length,
      totalRoadEdges: index.edges.size,
      namedStreets: new Set(
        Object.values(edges)
          .map((e) => e.name)
          .filter(Boolean),
      ).size,
      rejectedBins,
    },
    sources,
    edges,
  };
}

function lookupRideElevation(database, key, point) {
  const edge = database?.edges?.[key];

  if (!edge) return null;

  const projection = project(point, edge.a, edge.b);

  if (projection.distance > MATCH_METERS) return null;

  const samples = edge.samples;
  const upper = samples.findIndex((s) => s.fraction >= projection.fraction);
  const left = upper < 0 ? samples[samples.length - 1] : samples[Math.max(0, upper - 1)];
  const right = upper < 0 ? left : samples[upper];

  if (!left || !right) return null;

  const dl = Math.abs(projection.fraction - left.fraction) * edge.length;
  const dr = Math.abs(right.fraction - projection.fraction) * edge.length;

  if (Math.min(dl, dr) > MAX_SUPPORT_METERS) return null;

  const canInterpolate = left !== right && dl <= MAX_SUPPORT_METERS && dr <= MAX_SUPPORT_METERS;
  const fraction = canInterpolate ? (projection.fraction - left.fraction) / (right.fraction - left.fraction) : 0;
  const nearest = dl < dr ? left : right;

  return {
    elevationMeters: canInterpolate ? left.elevation + fraction * (right.elevation - left.elevation) : nearest.elevation,
    source: "recorded-gpx",
    rideCount: canInterpolate ? Math.min(left.rideCount, right.rideCount) : nearest.rideCount,
  };
}

module.exports = { parseGPX, median, edgeKey, importRides, lookupRideElevation };
