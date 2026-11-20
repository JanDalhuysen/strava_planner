import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseGpx, repairGpx, serializeGpx, distance } from "../scripts/repair-walk-gpx.mjs";

const start = Date.parse("2026-01-01T00:00:00Z");
const point = (lat, lon, seconds, extra = {}) => ({ lat, lon, time: start + seconds * 1000, hr: 100 + seconds, cad: 110, speed: null, ele: null, ...extra });

test("keeps route bends, original sensor samples, and interpolates inserted sensor samples", () => {
  const watch = [point(0, 0, 0), point(0, 0.002, 200)];
  const route = [point(0, 0), point(0.001, 0.001), point(0, 0.002)];
  const { points } = repairGpx(watch, route);
  assert.equal(points.length, 3);
  assert.ok(distance(points[1], route[1]) < 0.001);
  assert.equal(points[1].time, start + 100000);
  assert.equal(points[1].hr, 200);
  assert.equal(points[0].hr, 100);
  assert.equal(points.at(-1).hr, 300);
  const parsed = parseGpx(serializeGpx(points));
  assert.equal(parsed.length, points.length);
  assert.equal(parsed[1].cad, 110);
  assert.ok(parsed[1].speed > 0);
});

test("recorded zero speed can preserve a stop without treating stale GPS as a stop", () => {
  const watch = [point(0, 0, 0, { speed: 1 }), point(0, 0, 50, { speed: 0 }), point(0, 0, 100, { speed: 0 }), point(0, 0.001, 150, { speed: 1 })];
  const route = [point(0, 0), point(0, 0.001)];
  const result = repairGpx(watch, route);
  const a = result.points.find((p) => p.time === start + 50000);
  const b = result.points.find((p) => p.time === start + 100000);
  assert.equal(a.s, b.s);
  assert.equal(b.speed, 0);
  const estimated = repairGpx(
    watch.map((p) => ({ ...p, speed: null })),
    route,
  );
  assert.ok(estimated.points.find((p) => p.time === b.time).s > estimated.points.find((p) => p.time === a.time).s);
});

test("ordered anchors follow the correct pass through a repeated location", () => {
  const route = [point(0, 0), point(0, 0.001), point(0.001, 0.001), point(0, 0.001), point(0, 0)];
  const watch = route.map((p, i) => ({ ...p, time: start + i * 100000 }));
  const { report } = repairGpx(watch, route, { tolerance: 1 });
  assert.equal(report.acceptedInteriorAnchors, 3);
  for (let i = 1; i < report.anchors.length; i++) assert.ok(report.anchors[i].routeMeters > report.anchors[i - 1].routeMeters);
});

test("coalesces duplicate times and rejects invalid times or discontinuous input", () => {
  const route = [point(0, 0), point(0, 0.001)];
  const watch = [point(0, 0, 0), point(0, 0, 0, { hr: 123 }), point(0, 0.001, 100)];
  const result = repairGpx(watch, route);
  assert.equal(result.points[0].hr, 123);
  assert.match(result.report.warnings.join(" "), /duplicate/);
  assert.throws(() => repairGpx([...watch].reverse(), route), /chronological/);
  assert.throws(() => repairGpx([point(0, 0, 0), point(0, 1, 1)], [point(0, 0), point(0, 1)]), /maximum speed/);
  assert.throws(() => parseGpx("<!DOCTYPE gpx><gpx/>"), /DTD/);
  assert.throws(() => parseGpx("<gpx><trkseg/><trkseg/></gpx>"), /continuous/);
});

test("provided walk retains original times/sensors and follows the entire corrected polyline", async () => {
  const [watchXml, routeXml] = await Promise.all(
    ["Afternoon_Walk.gpx", "stellenbosch_route_walk_fixed.gpx"].map((f) =>
      readFile(new URL(`../${f}`, import.meta.url), "utf8").catch((e) => (e.code === "ENOENT" ? null : Promise.reject(e))),
    ),
  );
  // Personal GPX files need not be committed for the synthetic regression tests.
  if (!watchXml || !routeXml) return;
  const watch = parseGpx(watchXml),
    route = parseGpx(routeXml);
  const { points, report } = repairGpx(watch, route);
  assert.equal(report.acceptedInteriorAnchors, 7);
  assert.ok(report.anchors.filter((a) => !a.endpoint).every((a) => a.offsetMeters < 6));
  assert.equal(points[0].time, watch[0].time);
  assert.equal(points.at(-1).time, watch.at(-1).time);
  const originals = new Map(watch.map((p) => [p.time, p]));
  const output = new Map(points.map((p) => [p.time, p]));
  for (const [time, p] of originals) {
    assert.equal(output.get(time)?.hr, p.hr);
    assert.equal(output.get(time)?.cad, p.cad);
  }
  for (const vertex of route) assert.ok(points.some((p) => distance(vertex, p) < 0.001));
  let length = 0;
  for (let i = 1; i < points.length; i++) {
    assert.ok(points[i].time > points[i - 1].time);
    assert.ok(points[i].s >= points[i - 1].s);
    length += distance(points[i - 1], points[i]);
  }
  assert.ok(Math.abs(length - report.distanceMeters) < 0.1);
  assert.ok(report.peakSpeedMps < 2);
});
