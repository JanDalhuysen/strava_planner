const { haversine } = require("./haversine");

const RADIUS = 6371000;
const radians = (n) => (n * Math.PI) / 180;
const degrees = (n) => (n * 180) / Math.PI;
const DAY = 86400000;

function validDate(value) {
  return /^\d{4}-\d{2}-\d{2}$/.test(value || "") && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value;
}

function rideDate(file, xml) {
  const named = file.match(/^(\d{4}-\d{2}-\d{2})_/)?.[1];
  if (validDate(named)) return named;
  const time = xml.match(/<(?:[\w.-]+:)?time\b[^>]*>([^<]+)<\/(?:[\w.-]+:)?time\s*>/)?.[1]?.trim();
  // Require a timezone to keep reports reproducible on different computers.
  if (time && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(time) && Number.isFinite(Date.parse(time))) return new Date(time).toISOString().slice(0, 10);
  return null;
}

// Visit each grid square crossed by a line, including brief corner crossings.
function crossedTiles(a, b, size) {
  const cuts = [0, 1];
  for (let axis = 0; axis < 2; axis++) {
    const delta = b[axis] - a[axis];
    if (!delta) continue;
    const low = Math.min(a[axis], b[axis]),
      high = Math.max(a[axis], b[axis]);
    for (let k = Math.floor(low / size) + 1; k * size < high; k++) cuts.push((k * size - a[axis]) / delta);
  }
  cuts.sort((x, y) => x - y);
  const keys = new Set();
  const mark = (t) => keys.add(`${Math.floor((a[0] + (b[0] - a[0]) * t) / size)},${Math.floor((a[1] + (b[1] - a[1]) * t) / size)}`);
  mark(0);
  mark(1);
  for (let i = 1; i < cuts.length; i++) if (cuts[i] > cuts[i - 1]) mark((cuts[i] + cuts[i - 1]) / 2);
  return keys;
}

function buildAtlas(input, { tileMeters = 250, staleDays = 30, asOf } = {}) {
  if (!Number.isInteger(tileMeters) || tileMeters < 50 || tileMeters > 2000) throw new Error("Tile size must be an integer from 50 to 2000 metres.");
  if (!Number.isInteger(staleDays) || staleDays < 1) throw new Error("Stale days must be a positive integer.");
  if (!input.length) throw new Error("No dated GPX rides to analyse.");
  if (input.some((r) => !validDate(r.date))) throw new Error("Every ride must have a valid date.");
  const sorted = [...input].sort((a, b) => a.date.localeCompare(b.date) || a.file.localeCompare(b.file));
  const referenceDate = asOf || sorted.at(-1).date;
  if (!validDate(referenceDate) || referenceDate < sorted.at(-1).date) throw new Error("--as-of must be a valid YYYY-MM-DD on or after the latest ride.");
  const origin = sorted[0].tracks.flat()[0];
  if (!origin || Math.abs(origin.lat) > 85) throw new Error("Atlas requires track points below 85 degrees latitude.");
  const cos = Math.cos(radians(origin.lat));
  const project = (p) => [RADIUS * radians(((p.lon - origin.lon + 540) % 360) - 180) * cos, RADIUS * radians(p.lat - origin.lat)];
  const unproject = ([x, y]) => [((origin.lon + degrees(x / (RADIUS * cos)) + 540) % 360) - 180, origin.lat + degrees(y / RADIUS)];
  const tiles = new Map(),
    rides = [],
    days = [];
  let ignoredGaps = 0;
  for (const ride of sorted) {
    const visited = new Set(),
      paths = [];
    let distanceMeters = 0,
      gaps = 0;
    for (const track of ride.tracks) {
      let current = [];
      const save = () => {
        if (current.length > 1) paths.push(current);
        current = [];
      };
      for (let i = 1; i < track.length; i++) {
        const length = haversine(track[i - 1], track[i]);
        if (length > 1000) {
          save();
          gaps++;
          continue;
        }
        if (!length) continue;
        const a = project(track[i - 1]),
          b = project(track[i]);
        // A local projection is intentionally limited to regional collections.
        if ([...a, ...b].some((n) => Math.abs(n) > 300000)) throw new Error("Rides extend more than 300 km from the atlas origin. Use separate folders for different regions.");
        distanceMeters += length;
        for (const key of crossedTiles(a, b, tileMeters)) visited.add(key);
        if (!current.length) current.push(a);
        // Display geometry is thinned; tile statistics always use original points.
        if (Math.hypot(b[0] - current.at(-1)[0], b[1] - current.at(-1)[1]) >= 15 || i === track.length - 1 || haversine(track[i], track[i + 1]) > 1000) current.push(b);
      }
      save();
    }
    ignoredGaps += gaps;
    if (!visited.size) continue;
    if (days.at(-1)?.date !== ride.date) days.push({ date: ride.date, newTiles: 0, totalTiles: tiles.size, files: 0, distanceMeters: 0 });
    const day = days.at(-1);
    let newTiles = 0;
    for (const key of visited) {
      let tile = tiles.get(key);
      if (!tile) {
        const [x, y] = key.split(",").map(Number);
        tile = { key, x, y, firstDate: ride.date, lastDate: ride.date, files: 0, visitDays: 0 };
        tiles.set(key, tile);
        day.newTiles++;
      }
      if (tile.firstDate === ride.date) newTiles++;
      if (tile.lastDate !== ride.date || tile.files === 0) tile.visitDays++;
      tile.lastDate = ride.date;
      tile.files++;
    }
    day.totalTiles = tiles.size;
    day.files++;
    day.distanceMeters += distanceMeters;
    rides.push({
      file: ride.file,
      date: ride.date,
      distanceMeters,
      visitedTiles: visited.size,
      newTiles,
      noveltyPercent: (100 * newTiles) / visited.size,
      ignoredGaps: gaps,
      tiles: [...visited],
      paths,
    });
  }
  if (!tiles.size) throw new Error("No connected moving track sections were found.");
  const tileList = [...tiles.values()].map((t) => ({
    ...t,
    center: unproject([(t.x + 0.5) * tileMeters, (t.y + 0.5) * tileMeters]),
    daysSinceVisit: (Date.parse(referenceDate) - Date.parse(t.lastDate)) / DAY,
  }));
  const geojson = {
    type: "FeatureCollection",
    features: tileList.map((t) => ({
      type: "Feature",
      properties: { ...t, forgotten: t.daysSinceVisit >= staleDays },
      geometry: {
        type: "Polygon",
        coordinates: [
          [
            [t.x, t.y],
            [t.x + 1, t.y],
            [t.x + 1, t.y + 1],
            [t.x, t.y + 1],
            [t.x, t.y],
          ].map(([x, y]) => unproject([x * tileMeters, y * tileMeters])),
        ],
      },
    })),
  };
  return { version: 1, referenceDate, tileMeters, staleDays, origin: { lat: origin.lat, lon: origin.lon }, ignoredGaps, rides, days, tiles: tileList, geojson };
}

module.exports = { validDate, rideDate, crossedTiles, buildAtlas };
