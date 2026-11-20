import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";

const R = 6371000;
const rad = Math.PI / 180;
const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
export function distance(a, b) {
  const h = Math.sin(((b.lat - a.lat) * rad) / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(((b.lon - a.lon) * rad) / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(clamp(h, 0, 1)));
}

// Deliberately read only GPX's numeric subset; never resolve entities or copy XML.
export function parseGpx(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("DTD/entity declarations are not supported.");
  xml = xml.replace(/<!--[\s\S]*?-->/g, "");
  const segments = [...xml.matchAll(/<(?:[\w.-]+:)?(?:trkseg|rte)\b[^>]*>([\s\S]*?)<\/(?:[\w.-]+:)?(?:trkseg|rte)\s*>/g)];
  if (segments.length !== 1) throw new Error("Expected exactly one continuous track segment or route; combine separate segments explicitly first.");
  const points = [];
  for (const m of segments[0][1].matchAll(/<(?:[\w.-]+:)?(?:trkpt|rtept)\b([^>]*?)(?:\/>|>([\s\S]*?)<\/(?:[\w.-]+:)?(?:trkpt|rtept)\s*>)/g)) {
    const attrs = Object.fromEntries([...m[1].matchAll(/\b(lat|lon)\s*=\s*["']([^"']+)["']/g)].map((a) => [a[1], a[2]]));
    const value = (tag) => m[2]?.match(new RegExp(`<(?:[\\w.-]+:)?${tag}\\b[^>]*>([^<]*)<\\/(?:[\\w.-]+:)?${tag}\\s*>`))?.[1]?.trim();
    const num = (tag) => {
      const v = value(tag);
      return v && Number.isFinite(Number(v)) ? Number(v) : null;
    };
    const p = {
      lat: Number(attrs.lat),
      lon: Number(attrs.lon),
      time: value("time") ? Date.parse(value("time")) : null,
      hr: num("hr"),
      cad: num("cad"),
      speed: num("speed"),
      ele: num("ele"),
    };
    if (!Number.isFinite(p.lat) || !Number.isFinite(p.lon) || Math.abs(p.lat) > 90 || Math.abs(p.lon) > 180) throw new Error("Invalid GPX coordinates.");
    points.push(p);
  }
  if (points.length < 2) throw new Error("At least two points are required.");
  return points;
}

function project(p, a, b) {
  const cos = Math.cos(p.lat * rad);
  const dx = (b.lon - a.lon) * cos,
    dy = b.lat - a.lat;
  const f = clamp(((p.lon - a.lon) * cos * dx + (p.lat - a.lat) * dy) / (dx * dx + dy * dy || 1), 0, 1);
  return { f, error: distance(p, { lat: a.lat + f * (b.lat - a.lat), lon: a.lon + f * (b.lon - a.lon) }) };
}

// Douglas-Peucker removes the many synthetic points along straight GPS chords.
function corners(points, tolerance) {
  const keep = new Set([0, points.length - 1]);
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    let max = tolerance,
      index = -1;
    for (let i = a + 1; i < b; i++) {
      const error = project(points[i], points[a], points[b]).error;
      if (error > max) {
        max = error;
        index = i;
      }
    }
    if (index >= 0) {
      keep.add(index);
      stack.push([a, index], [index, b]);
    }
  }
  return [...keep].sort((a, b) => a - b);
}

function interpolate(a, b, f, key) {
  if (f <= 1e-9) return a[key];
  if (f >= 1 - 1e-9) return b[key];
  return a[key] !== null && b[key] !== null ? a[key] + f * (b[key] - a[key]) : null;
}

export function repairGpx(watch, route, options = {}) {
  const tolerance = options.tolerance ?? 8;
  const maxOffset = options.maxOffset ?? 30;
  const maxSpeed = options.maxSpeed ?? 4;
  const originalCount = watch.length;
  const unique = [];
  for (const p of watch) {
    if (!Number.isFinite(p.time) || (unique.length && p.time < unique.at(-1).time)) throw new Error("Watch timestamps must be valid and chronological.");
    // A GPS reacquisition can emit the old and new position at the same instant.
    if (unique.length && p.time === unique.at(-1).time) unique[unique.length - 1] = p;
    else unique.push(p);
  }
  watch = unique;
  if (watch.length < 2) throw new Error("At least two distinct watch timestamps are required.");
  for (let i = 0; i < watch.length; i++) {
    for (const key of ["speed", "cad", "hr"]) if (watch[i][key] !== null && watch[i][key] < 0) throw new Error(`Negative ${key} sample.`);
  }
  const cumulative = [0];
  for (let i = 1; i < route.length; i++) cumulative.push(cumulative.at(-1) + distance(route[i - 1], route[i]));
  const length = cumulative.at(-1);
  const duration = (watch.at(-1).time - watch[0].time) / 1000;
  if (!length || length / duration > maxSpeed) throw new Error("Route distance and duration exceed the maximum speed; check route direction/extent or --max-speed.");
  const cadences = watch
    .map((p) => p.cad)
    .filter((v) => v > 0)
    .sort((a, b) => a - b);
  const medianCad = cadences[Math.floor(cadences.length / 2)] || 1;
  const hasSpeed = watch.every((p) => p.speed !== null);
  // Cadence is a weak pace proxy, not a stride-length or stop measurement.
  const weights = watch.map((p, i) => {
    if (hasSpeed) return p.speed;
    const neighbors = watch
      .slice(Math.max(0, i - 7), Math.min(watch.length, i + 8))
      .map((p) => p.cad)
      .filter((v) => v !== null);
    const cad = neighbors.length ? neighbors.reduce((a, b) => a + b, 0) / neighbors.length : medianCad;
    return 1 + 0.5 * (clamp(cad / medianCad, 0.5, 1.5) - 1);
  });
  const effort = [0];
  for (let i = 1; i < watch.length; i++) effort.push(effort.at(-1) + (((weights[i - 1] + weights[i]) / 2) * (watch[i].time - watch[i - 1].time)) / 1000);
  if (!effort.at(-1)) throw new Error("Recorded speeds contain no movement.");
  const candidates = corners(watch, tolerance).filter((i) => i > 0 && i < watch.length - 1);
  const groups = candidates.map((index, group) => {
    const matches = [];
    for (let j = 1; j < route.length; j++) {
      const p = project(watch[index], route[j - 1], route[j]);
      if (p.error <= maxOffset) matches.push({ index, group, s: cumulative[j - 1] + p.f * (cumulative[j] - cumulative[j - 1]), error: p.error });
    }
    matches.sort((a, b) => a.error - b.error);
    const selected = [];
    for (const m of matches) if (selected.every((p) => Math.abs(m.s - p.s) > 20) && selected.length < 12) selected.push(m);
    return selected;
  });
  const start = { index: 0, group: -1, s: 0, error: distance(watch[0], route[0]), cost: 0, prev: null };
  const end = { index: watch.length - 1, group: groups.length, s: length, error: distance(watch.at(-1), route.at(-1)) };
  const nodes = [start];
  // Global ordered matching handles loops/out-and-back routes and may skip bad fixes.
  for (const group of [...groups, [end]]) {
    for (const node of group) {
      node.cost = Infinity;
      for (const prev of nodes) {
        if (prev.group >= node.group || prev.s > node.s) continue;
        const dt = (watch[node.index].time - watch[prev.index].time) / 1000;
        const ds = node.s - prev.s;
        if (ds / dt > maxSpeed) continue;
        const expected = (length * (effort[node.index] - effort[prev.index])) / effort.at(-1);
        const pacePenalty = 2 * Math.log((ds + 10) / (expected + 10)) ** 2;
        const cost = prev.cost + 6 * (node.group - prev.group - 1) + (node === end ? 0 : (node.error / 20) ** 2) + pacePenalty;
        if (cost < node.cost) {
          node.cost = cost;
          node.prev = prev;
        }
      }
    }
    nodes.push(...group.filter((n) => Number.isFinite(n.cost)));
  }
  if (!Number.isFinite(end.cost)) throw new Error("No feasible ordered anchor alignment.");
  const anchors = [];
  for (let n = end; n; n = n.prev) anchors.unshift(n);
  const positions = Array(watch.length);
  for (let k = 1; k < anchors.length; k++) {
    const a = anchors[k - 1],
      b = anchors[k];
    const total = effort[b.index] - effort[a.index];
    for (let i = a.index; i <= b.index; i++) {
      const fraction = total > 0 ? (effort[i] - effort[a.index]) / total : (watch[i].time - watch[a.index].time) / (watch[b.index].time - watch[a.index].time);
      positions[i] = a.s + fraction * (b.s - a.s);
    }
  }
  // Include every original sample AND every route vertex, so bends aren't cut off.
  const events = watch.map((p, i) => ({ time: p.time, s: positions[i] }));
  let wi = 1;
  for (const s of cumulative) {
    while (wi < positions.length - 1 && positions[wi] < s) wi++;
    const span = positions[wi] - positions[wi - 1];
    const f = span ? clamp((s - positions[wi - 1]) / span, 0, 1) : 0;
    events.push({ s, time: watch[wi - 1].time + f * (watch[wi].time - watch[wi - 1].time) });
  }
  events.sort((a, b) => a.time - b.time || a.s - b.s);
  const output = [];
  let ri = 1;
  wi = 1;
  for (const event of events) {
    // Millisecond timestamps: coalesce coincident events rather than invent time.
    const time = Math.round(event.time);
    if (output.length && time <= output.at(-1).time) continue;
    while (ri < route.length - 1 && cumulative[ri] < event.s) ri++;
    while (wi < watch.length - 1 && watch[wi].time < event.time) wi++;
    const rf = clamp((event.s - cumulative[ri - 1]) / (cumulative[ri] - cumulative[ri - 1] || 1), 0, 1);
    const tf = clamp((event.time - watch[wi - 1].time) / (watch[wi].time - watch[wi - 1].time), 0, 1);
    const p = { lat: route[ri - 1].lat + rf * (route[ri].lat - route[ri - 1].lat), lon: route[ri - 1].lon + rf * (route[ri].lon - route[ri - 1].lon), time, s: event.s };
    for (const key of ["hr", "cad"]) p[key] = interpolate(watch[wi - 1], watch[wi], tf, key);
    p.ele = interpolate(route[ri - 1], route[ri], rf, "ele");
    p.speed = output.length ? (p.s - output.at(-1).s) / ((time - output.at(-1).time) / 1000) : 0;
    output.push(p);
  }
  output[0].speed = output[1].speed;
  const warnings = [];
  if (originalCount !== watch.length) warnings.push(`Coalesced ${originalCount - watch.length} duplicate timestamp(s), keeping the last sample at each instant.`);
  if (!hasSpeed)
    warnings.push("No complete recorded speed stream: timing within each anchor interval uses a smoothed, modest cadence adjustment. Exact pace and pauses are unknown.");
  for (const [label, node] of [
    ["Start", start],
    ["Finish", end],
  ])
    if (node.error > maxOffset) warnings.push(`${label} differs from watch GPS by ${node.error.toFixed(1)} m. Full corrected route is fitted to the original activity duration.`);
  if (anchors.length === 2) warnings.push("No interior anchors accepted; timing is estimated across the whole route.");
  if (route.every((p) => p.ele === null)) warnings.push("Corrected route has no elevation; output omits elevation rather than attaching altitude from unreliable GPS positions.");
  const peak = output.reduce((max, p) => Math.max(max, p.speed), 0);
  if (peak > maxSpeed * 1.01) warnings.push(`Estimated peak speed ${peak.toFixed(2)} m/s exceeds the anchor speed limit; inspect the timing profile.`);
  return {
    points: output,
    report: {
      distanceMeters: length,
      durationSeconds: duration,
      averageSpeedMps: length / duration,
      peakSpeedMps: peak,
      watchSamples: watch.length,
      routeVertices: route.length,
      outputPoints: output.length,
      speedMethod: hasSpeed ? "recorded speed, scaled within anchor intervals" : "smoothed cadence proxy, scaled within anchor intervals",
      candidateAnchors: candidates.length,
      acceptedInteriorAnchors: anchors.length - 2,
      anchors: anchors.map((n) => ({
        watchIndex: n.index,
        time: new Date(watch[n.index].time).toISOString(),
        routeMeters: n.s,
        offsetMeters: n.error,
        endpoint: n === start || n === end,
      })),
      warnings,
    },
  };
}

export function serializeGpx(points) {
  const rows = points.map(
    (p) =>
      `      <trkpt lat="${p.lat.toFixed(8)}" lon="${p.lon.toFixed(8)}">\n${p.ele === null ? "" : `        <ele>${p.ele.toFixed(2)}</ele>\n`}        <time>${new Date(p.time).toISOString()}</time>\n        <extensions>\n          <gpxtpx:TrackPointExtension>${p.hr === null ? "" : `<gpxtpx:hr>${Math.round(p.hr)}</gpxtpx:hr>`}${p.cad === null ? "" : `<gpxtpx:cad>${Math.round(p.cad)}</gpxtpx:cad>`}</gpxtpx:TrackPointExtension>\n          <repair:speed>${p.speed.toFixed(4)}</repair:speed>\n        </extensions>\n      </trkpt>`,
  );
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="repair-walk-gpx" xmlns="http://www.topografix.com/GPX/1/1" xmlns:gpxtpx="http://www.garmin.com/xmlschemas/TrackPointExtension/v1" xmlns:repair="urn:strava-planner:gpx-repair:1">\n  <metadata><desc>Reconstructed route; original watch times and sensors, estimated positions and speed. Speed extension is metres per second.</desc><time>${new Date(points[0].time).toISOString()}</time></metadata>\n  <trk><name>Afternoon Walk (GPS repaired)</name><type>walking</type><trkseg>\n${rows.join("\n")}\n  </trkseg></trk>\n</gpx>\n`;
}

async function main() {
  const args = process.argv.slice(2);
  if (args.includes("--help")) {
    console.log(
      "Usage: node scripts/repair-walk-gpx.mjs [--watch Afternoon_Walk.gpx] [--route stellenbosch_route_walk_fixed.gpx] [--out Afternoon_Walk_repaired.gpx] [--tolerance 8] [--max-offset 30] [--max-speed 4]\nDistances in metres; maximum speed in m/s. Writes GPX and an adjacent .report.json. Existing outputs are replaced; inputs are protected.",
    );
    return;
  }
  const config = { watch: "Afternoon_Walk.gpx", route: "stellenbosch_route_walk_fixed.gpx", out: "Afternoon_Walk_repaired.gpx", tolerance: 8, "max-offset": 30, "max-speed": 4 };
  for (let i = 0; i < args.length; i += 2) {
    const key = args[i].replace(/^--/, "");
    if (!args[i].startsWith("--") || !(key in config) || !args[i + 1] || args[i + 1].startsWith("--")) throw new Error(`Unknown or incomplete option: ${args[i]}`);
    config[key] = typeof config[key] === "number" ? Number(args[i + 1]) : args[i + 1];
  }
  for (const key of ["tolerance", "max-offset", "max-speed"]) if (!Number.isFinite(config[key]) || config[key] <= 0) throw new Error(`${key} must be a positive number.`);
  const reportPath = `${config.out}.report.json`;
  const inputs = [config.watch, config.route].map((p) => path.resolve(p).toLowerCase());
  if ([config.out, reportPath].some((p) => inputs.includes(path.resolve(p).toLowerCase()))) throw new Error("Output must not overwrite either input.");
  const [watchXml, routeXml] = await Promise.all([readFile(config.watch, "utf8"), readFile(config.route, "utf8")]);
  const result = repairGpx(parseGpx(watchXml), parseGpx(routeXml), { tolerance: config.tolerance, maxOffset: config["max-offset"], maxSpeed: config["max-speed"] });
  await writeFile(config.out, serializeGpx(result.points));
  await writeFile(reportPath, JSON.stringify({ ...result.report, inputs: { watch: config.watch, route: config.route }, options: config }, null, 2) + "\n");
  console.log(
    `Saved ${config.out}\n${(result.report.distanceMeters / 1000).toFixed(3)} km in ${(result.report.durationSeconds / 60).toFixed(2)} min; ${result.report.acceptedInteriorAnchors} interior anchors; ${result.points.length} points.\nReport: ${reportPath}`,
  );
  for (const warning of result.report.warnings) console.log(`Note: ${warning}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
