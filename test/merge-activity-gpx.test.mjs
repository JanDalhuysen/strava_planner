import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { parseGpx } from "../scripts/repair-walk-gpx.mjs";
import { mergeActivities, serializeMergedGpx } from "../scripts/merge-activity-gpx.mjs";

const origin = Date.parse("2026-10-15T07:45:00Z");
const point = (seconds, extra = {}) => ({
  lat: -33.9,
  lon: 18.8 + seconds / 100000,
  time: origin + seconds * 1000,
  ele: 100 + seconds,
  hr: null,
  cad: null,
  speed: null,
  ...extra,
});

test("retains phone geometry, elevation and timing while using watch sensors", () => {
  const phone = [point(0), point(1), point(2)];
  const watch = [point(0, { lat: 0, hr: 120, cad: 80 }), point(1, { lat: 0, hr: 123, cad: 81 }), point(2, { lat: 0, hr: 126, cad: 82 })];
  const before = structuredClone({ phone, watch });
  const { points, report } = mergeActivities(phone, watch);
  assert.equal(report.exactHeartRatePoints, 3);
  assert.deepEqual({ phone, watch }, before);
  for (let i = 0; i < points.length; i++) {
    for (const key of ["lat", "lon", "time", "ele"]) assert.equal(points[i][key], phone[i][key]);
    assert.equal(points[i].hr, watch[i].hr);
    assert.equal(points[i].cad, watch[i].cad);
  }
  assert.deepEqual(parseGpx(serializeMergedGpx(points)), points);
  assert.match(serializeMergedGpx(points), /<type>running<\/type>/);
});

test("interpolates short bounded gaps without extrapolation or long-gap filling", () => {
  const phone = [point(0), point(1), point(2), point(3), point(10), point(30), point(31)];
  const watch = [point(1, { hr: 100, cad: 80 }), point(3, { hr: 120, cad: 84 }), point(30, { hr: 150, cad: 90 })];
  const { points, report } = mergeActivities(phone, watch);
  assert.deepEqual(
    points.map((p) => p.hr),
    [null, 100, 110, 120, null, 150, null],
  );
  assert.equal(points[2].cad, 82);
  assert.equal(report.interpolatedHeartRatePoints, 1);
  assert.equal(report.pointsWithoutWatchHeartRate, 3);
  assert.doesNotMatch(serializeMergedGpx([points[0], points.at(-1)]), /<gpxtpx:hr>/);
});

test("applies explicit clock offset and coalesces duplicate times using last sensors", () => {
  const phone = [point(0), point(1), point(2)];
  const watch = [point(5, { hr: 100 }), point(5, { hr: 111 }), point(6, { hr: 112 })];
  const { points, report } = mergeActivities(phone, watch, { watchOffsetSeconds: -5 });
  assert.deepEqual(
    points.map((p) => p.hr),
    [111, 112, null],
  );
  assert.equal(report.watchDuplicateTimesCoalesced, 1);
  assert.throws(() => mergeActivities(phone, watch), /overlap/);
  assert.throws(() => mergeActivities(phone, [...watch].reverse()), /chronological/);
  assert.throws(() => mergeActivities(phone, phone), /no heart-rate/);
  assert.throws(() => mergeActivities(phone, watch, { maxSensorGapSeconds: 0 }), /positive/);
});

test("detects frozen watch GPS without substituting it into the phone track", () => {
  const phone = [point(0), point(30), point(60)];
  const watch = [point(0, { hr: 100 }), point(30, { hr: 110, lon: 18.8 }), point(60, { hr: 120, lon: 18.8 })];
  const { points, report } = mergeActivities(phone, watch);
  assert.equal(report.frozenWatchGps[0].durationSeconds, 60);
  assert.equal(report.phoneGaps.length, 2);
  assert.equal(points.at(-1).lon, phone.at(-1).lon);
});

test("provided run preserves every phone point and transfers every matching watch sensor", async (t) => {
  const files = await Promise.all(
    ["phone_Morning_Run.gpx", "watch_Morning_Run.gpx"].map((f) =>
      readFile(new URL(`../${f}`, import.meta.url), "utf8").catch((e) => (e.code === "ENOENT" ? null : Promise.reject(e))),
    ),
  );
  if (files.some((f) => f === null)) {
    t.skip("Personal GPX inputs not present");
    return;
  }
  const [phone, watch] = files.map(parseGpx);
  const { points, report } = mergeActivities(phone, watch);
  const byTime = new Map(watch.map((p) => [p.time, p]));
  assert.equal(points.length, phone.length);
  for (let i = 0; i < points.length; i++) {
    for (const key of ["lat", "lon", "time", "ele"]) assert.equal(points[i][key], phone[i][key]);
    const sensor = byTime.get(points[i].time);
    if (sensor) {
      assert.equal(points[i].hr, sensor.hr);
      assert.equal(points[i].cad, sensor.cad);
    }
    if (i) assert.ok(points[i].time > points[i - 1].time);
  }
  assert.equal(report.durationSeconds, 1557);
  assert.equal(report.pointsWithHeartRate, 1502);
  assert.equal(report.exactHeartRatePoints, 1501);
  assert.equal(report.interpolatedHeartRatePoints, 1);
  assert.equal(report.pointsWithoutWatchHeartRate, 37);
  assert.equal(report.watchDuplicateTimesCoalesced, 3);
  assert.equal(report.frozenWatchGps[0].durationSeconds, 133);
  assert.ok(Math.abs(report.distanceMeters - 6116.009) < 0.01);
  assert.deepEqual(parseGpx(serializeMergedGpx(points)), points);
});
