const fs = require("node:fs");
const path = require("node:path");
const { haversine } = require("./haversine");
const { edgeKey, lookupRideElevation, median } = require("./ride-elevation");

const DATASET = "srtm30m";
const PROVIDER_URL = `https://api.opentopodata.org/v1/${DATASET}`;
const validHeight = (value) => Number.isFinite(value) && value >= -500 && value <= 9000;
const locationKey = (p) => `${p.lat.toFixed(6)},${p.lon.toFixed(6)}`;

function baseEdge(from, to, overlay) {
  const a = overlay?.nodes?.[from],
    b = overlay?.nodes?.[to];
  if (a?.u && a?.v) return edgeKey(a.u, a.v);
  if (b?.u && b?.v) return edgeKey(b.u, b.v);
  return edgeKey(from, to);
}

function sampleLeg(leg, overlay, spacing = 40) {
  const points = [];
  let distance = 0;
  for (let i = 1; i < leg.coords.length; i++) {
    const a = { lat: leg.coords[i - 1][0], lon: leg.coords[i - 1][1] };
    const b = { lat: leg.coords[i][0], lon: leg.coords[i][1] };
    const length = haversine(a, b);
    const steps = Math.max(1, Math.ceil(length / spacing));
    const key = baseEdge(leg.path[i - 1], leg.path[i], overlay);
    for (let j = 0; j < steps; j++) {
      const fraction = j / steps;
      // Keep a boundary once; it belongs to the following edge for ride lookup.
      points.push({ lat: a.lat + (b.lat - a.lat) * fraction, lon: a.lon + (b.lon - a.lon) * fraction, legDistanceMeters: distance + length * fraction, edgeKey: key });
    }
    distance += length;
  }
  const last = leg.coords[leg.coords.length - 1];
  points.push({ lat: last[0], lon: last[1], legDistanceMeters: distance, edgeKey: leg.path.length > 1 ? baseEdge(leg.path.at(-2), leg.path.at(-1), overlay) : null });
  return points;
}

// Runs stop at missing values or source changes: never smooth across unknown
// datum offsets, or count a transition from a ride to SRTM as elevation gain.
function comparableRuns(points) {
  const runs = [];
  let run = [];
  for (const point of points) {
    if (!validHeight(point.elevationMeters) || (run.length && run.at(-1).source !== point.source)) {
      if (run.length) runs.push(run);
      run = [];
    }
    if (validHeight(point.elevationMeters)) run.push(point);
  }
  if (run.length) runs.push(run);
  return runs;
}

function analyseProfile(points) {
  let ascentMeters = 0,
    descentMeters = 0,
    comparableDistanceMeters = 0;
  let steepestClimbPercent = null,
    steepestDescentPercent = null;
  for (const run of comparableRuns(points)) {
    const raw = run.map((p) => p.elevationMeters);
    // A distance window avoids making the smoothing depend on OSM node density.
    for (let i = 0; i < run.length; i++) {
      const neighbors = [];
      for (let j = Math.max(0, i - 15); j < Math.min(run.length, i + 16); j++) {
        if (Math.abs(run[j].legDistanceMeters - run[i].legDistanceMeters) <= 40) neighbors.push(raw[j]);
      }
      run[i].rawElevationMeters = raw[i];
      run[i].elevationMeters = i === 0 || i === run.length - 1 ? raw[i] : median(neighbors);
    }
    let anchor = run[0].elevationMeters;
    for (let i = 1; i < run.length; i++) {
      const delta = run[i].elevationMeters - anchor;
      // Cumulative 3 m deadband suppresses small oscillations, not small steps
      // of a sustained climb. Include the final net remainder of each run.
      if (Math.abs(delta) >= 3 || i === run.length - 1) {
        if (delta > 0) ascentMeters += delta;
        else descentMeters -= delta;
        anchor = run[i].elevationMeters;
      }
      comparableDistanceMeters += Math.max(0, run[i].legDistanceMeters - run[i - 1].legDistanceMeters);
      let previous = i - 1;
      while (previous > 0 && run[i].legDistanceMeters - run[previous].legDistanceMeters < 100) previous--;
      const distance = run[i].legDistanceMeters - run[previous].legDistanceMeters;
      if (distance >= 80) {
        const grade = (100 * (run[i].elevationMeters - run[previous].elevationMeters)) / distance;
        run[i].gradePercent = Math.round(grade * 10) / 10;
        steepestClimbPercent = Math.max(steepestClimbPercent ?? 0, grade);
        steepestDescentPercent = Math.min(steepestDescentPercent ?? 0, grade);
      }
    }
  }
  const distance = points.at(-1)?.legDistanceMeters || 0;
  const knownPoints = points.filter((p) => validHeight(p.elevationMeters)).length;
  const any = knownPoints > 0;
  return {
    ascentMeters: any ? Math.round(ascentMeters) : null,
    descentMeters: any ? Math.round(descentMeters) : null,
    steepestClimbPercent: steepestClimbPercent === null ? null : Math.round(steepestClimbPercent * 10) / 10,
    steepestDescentPercent: steepestDescentPercent === null ? null : Math.round(steepestDescentPercent * 10) / 10,
    coveragePercent: Math.round((100 * knownPoints) / Math.max(1, points.length)),
    comparablePercent: distance ? Math.round((100 * comparableDistanceMeters) / distance) : any ? 100 : 0,
    comparableDistanceMeters,
    partial: knownPoints !== points.length || comparableDistanceMeters < distance - 1,
  };
}

function createElevationService(options = {}) {
  const dataDir = options.dataDir || path.join(__dirname, "..", "data", "elevation");
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const intervalMs = options.intervalMs ?? 1100;
  const now = options.now || Date.now;
  const wait = options.wait || ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  const maxBatches = options.maxBatches ?? 10;
  const rideCache = new Map();
  let queue = Promise.resolve(),
    lastRequest = -Infinity,
    demCache;

  function rideData(cityKey, warnings) {
    if (!/^[A-Za-z0-9_-]{1,160}$/.test(cityKey)) throw new Error("Invalid city key");
    const file = path.join(dataDir, `rides_${cityKey}.json`);
    if (!fs.existsSync(file)) return null;
    try {
      const stamp = fs.statSync(file).mtimeMs;
      if (rideCache.get(cityKey)?.stamp !== stamp) {
        const data = JSON.parse(fs.readFileSync(file, "utf8"));
        if (data.version !== 1 || !data.edges) throw new Error("Invalid ride cache");
        rideCache.set(cityKey, { stamp, data });
      }
      return rideCache.get(cityKey).data;
    } catch {
      warnings.push("Recorded elevation could not be loaded. Reimport your GPX files.");
      return null;
    }
  }

  function loadDEM() {
    if (demCache) return demCache;
    try {
      const saved = JSON.parse(fs.readFileSync(path.join(dataDir, `opentopodata_${DATASET}.json`), "utf8"));
      if (saved.version === 1 && saved.provider === PROVIDER_URL && saved.entries) demCache = saved;
    } catch {
      /* A missing/corrupt cache can be rebuilt. */
    }
    demCache ||= { version: 1, provider: PROVIDER_URL, entries: {}, day: "", calls: 0 };
    return demCache;
  }

  function persist(warnings) {
    try {
      fs.mkdirSync(dataDir, { recursive: true });
      const target = path.join(dataDir, `opentopodata_${DATASET}.json`);
      fs.writeFileSync(`${target}.tmp`, JSON.stringify(demCache));
      fs.renameSync(`${target}.tmp`, target);
    } catch {
      warnings.push("Elevation cache could not be saved; values are available for this session.");
    }
  }

  async function resolveDEM(points, online, warnings) {
    const cache = loadDEM();
    const missing = [...new Map(points.filter((p) => !Object.hasOwn(cache.entries, locationKey(p))).map((p) => [locationKey(p), p])).values()];
    if (online) {
      let batches = 0;
      for (let i = 0; i < missing.length && batches < maxBatches; i += 100) {
        const day = new Date(now()).toISOString().slice(0, 10);
        if (cache.day !== day) {
          cache.day = day;
          cache.calls = 0;
        }
        if (cache.calls >= 1000) {
          warnings.push("Open Topo Data daily limit reached. Cached and recorded elevations are still available.");
          break;
        }
        const delay = intervalMs - (now() - Math.max(lastRequest, cache.lastRequestAt || -Infinity));
        if (delay > 0) await wait(delay);
        const batch = missing.slice(i, i + 100);
        cache.calls++;
        batches++;
        lastRequest = now();
        cache.lastRequestAt = lastRequest;
        persist(warnings); // Count attempts too, including failures and application restarts.
        try {
          const url = new URL(PROVIDER_URL);
          url.searchParams.set("locations", batch.map(locationKey).join("|"));
          const response = await fetchImpl(url, { signal: AbortSignal.timeout(12000) });
          if (!response.ok) throw new Error(`HTTP ${response.status}`);
          const body = await response.json();
          if (body.status !== "OK" || !Array.isArray(body.results) || body.results.length !== batch.length) throw new Error("Invalid elevation response");
          const values = body.results.map((r, j) => {
            if (
              !r.location ||
              Math.abs(r.location.lat - batch[j].lat) > 0.00001 ||
              Math.abs(r.location.lng - batch[j].lon) > 0.00001 ||
              (r.elevation !== null && !validHeight(r.elevation))
            )
              throw new Error("Invalid elevation response");
            return r.elevation;
          });
          values.forEach((value, j) => {
            cache.entries[locationKey(batch[j])] = value;
          });
          persist(warnings);
        } catch {
          warnings.push("Open Topo Data is unavailable. Your route still uses recorded and cached elevations.");
          break;
        }
      }
      if (missing.length > maxBatches * 100) warnings.push("Online lookups are limited to 1,000 new points per route. Generate again to fill remaining gaps.");
    }
    for (const point of points) {
      const elevation = cache.entries[locationKey(point)];
      if (validHeight(elevation)) {
        point.elevationMeters = elevation;
        point.source = "srtm30m";
      }
    }
  }

  async function enrich(legs, cityKey, overlay, online = false) {
    const warnings = [],
      rides = rideData(cityKey, warnings);
    const onlineAllowed = process.env.ELEVATION_ONLINE !== "false";
    let distanceOffset = 0;
    const allPoints = [];
    const spacing = Math.max(40, legs.reduce((sum, leg) => sum + leg.distance, 0) / 5000);
    for (const [legIndex, leg] of legs.entries()) {
      leg.elevationProfile = sampleLeg(leg, overlay, spacing).map((point) => {
        const recorded = point.edgeKey && lookupRideElevation(rides, point.edgeKey, point);
        return {
          ...point,
          distanceMeters: distanceOffset + point.legDistanceMeters,
          legIndex,
          elevationMeters: recorded?.elevationMeters ?? null,
          source: recorded?.source ?? null,
          rideCount: recorded?.rideCount ?? 0,
          gradePercent: null,
        };
      });
      distanceOffset += leg.elevationProfile.at(-1).legDistanceMeters;
      allPoints.push(...leg.elevationProfile);
    }
    // Serialise cache writes and all network calls across concurrent requests.
    const request = queue.then(() =>
      resolveDEM(
        allPoints.filter((p) => p.elevationMeters === null),
        online && onlineAllowed,
        warnings,
      ),
    );
    queue = request.catch(() => {});
    await request;
    for (const leg of legs) {
      leg.elevationStats = analyseProfile(leg.elevationProfile);
      leg.elevationProfile.forEach((p) => {
        delete p.edgeKey;
      });
    }
    const available = allPoints.some((p) => validHeight(p.elevationMeters));
    const comparableDistanceMeters = legs.reduce((sum, leg) => sum + leg.elevationStats.comparableDistanceMeters, 0);
    const summary = {
      available,
      onlineAllowed,
      ascentMeters: available ? legs.reduce((sum, leg) => sum + (leg.elevationStats.ascentMeters || 0), 0) : null,
      descentMeters: available ? legs.reduce((sum, leg) => sum + (leg.elevationStats.descentMeters || 0), 0) : null,
      recoveryAscentMeters: available ? legs.filter((leg) => leg.type === "rest").reduce((sum, leg) => sum + (leg.elevationStats.ascentMeters || 0), 0) : null,
      coveragePercent: Math.round((100 * allPoints.filter((p) => validHeight(p.elevationMeters)).length) / Math.max(1, allPoints.length)),
      comparablePercent: distanceOffset ? Math.round((100 * comparableDistanceMeters) / distanceOffset) : available ? 100 : 0,
      partial: legs.some((leg) => leg.elevationStats.partial),
      recordedPoints: allPoints.filter((p) => p.source === "recorded-gpx").length,
      terrainPoints: allPoints.filter((p) => p.source === "srtm30m").length,
      warnings: [...new Set(warnings)],
      importedRides: rides?.summary?.rides || 0,
      importedStreets: rides?.summary?.namedStreets || 0,
    };
    return summary;
  }
  // Raw heights at exact coordinates, before profile smoothing or road matching.
  async function lookupTerrain(locations, online = false) {
    if (!Array.isArray(locations) || locations.some((p) => !p || !Number.isFinite(p.lat) || !Number.isFinite(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180)) {
      throw new Error("Invalid terrain lookup coordinates");
    }
    const points = locations.map((p) => ({ ...p, elevationMeters: null, source: null }));
    const warnings = [];
    const request = queue.then(() => resolveDEM(points, online && process.env.ELEVATION_ONLINE !== "false", warnings));
    queue = request.catch(() => {});
    await request;
    return { points, warnings: [...new Set(warnings)] };
  }
  return { enrich, lookupTerrain };
}

const elevationService = createElevationService();
module.exports = { createElevationService, elevationService, sampleLeg, analyseProfile };
