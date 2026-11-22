import assert from "node:assert/strict";
import test from "node:test";
import { dateRange, tableDate, distanceKm, periodFor, summarize, scanActivities, reportMarkdown } from "../scripts/strava-totals.mjs";

test("totals validate calendar ranges, dates, units and Monday weeks", () => {
  assert.deepEqual(dateRange({ month: "2024-02" }), { since: "2024-02-01", until: "2024-02-29" });
  assert.throws(() => dateRange({ month: "2026-13" }));
  assert.throws(() => dateRange({ since: "2026-02-30", until: "2026-03-01" }));
  assert.throws(() => dateRange({ month: "2026-10", since: "2026-10-01" }));
  assert.equal(tableDate("Sat, 14/11/2026"), "2026-11-14");
  assert.equal(tableDate("10/04/2026", "mdy"), "2026-10-04");
  assert.equal(tableDate("31/02/2026"), null);
  assert.equal(distanceKm("1,234.56 km"), 1234.56);
  assert.equal(distanceKm("10 mi"), 16.09344);
  assert.equal(distanceKm("500 m"), 0.5);
  assert.equal(distanceKm("12,34 km"), null);
  assert.equal(distanceKm("25 furlongs"), null);
  assert.equal(periodFor("2026-11-01", "week"), "2026-10-26");
  assert.equal(periodFor("2026-11-02", "week"), "2026-11-02");
});

test("totals exclude other records, deduplicate IDs and retain empty periods", () => {
  const included = { id: "1", date: "2026-10-01", status: "included", distanceKm: 20 };
  const totals = summarize([included, included, { ...included, id: "2", status: "skipped" }, { ...included, id: "3", date: "2026-09-30" }], {
    since: "2026-10-01",
    until: "2026-11-01",
    group: "month",
  });
  assert.deepEqual(totals, [
    { period: "2026-10", rides: 1, distanceKm: 20 },
    { period: "2026-11", rides: 0, distanceKm: 0 },
  ]);
});

function row(id, date, sport = "Ride", distance = "10 km") {
  return `<tr><td class="view-col" data-field-name="sport_type">${sport}</td><td class="view-col col-date">${date}</td>
    <td><a data-field-name="name" href="https://www.strava.com/activities/${id}">Wahoo title is not device evidence</a></td>
    <td class="view-col col-dist">${distance}</td><td hidden><form><input value="99999 km"></form></td></tr>`;
}
function table(rows, next = false, sorted = true) {
  return `<table id="search-results"><thead><tr><th class="col-date ${sorted ? "active desc" : ""}">Date</th></tr></thead><tbody>${rows}</tbody></table>
    ${next ? '<div class="pagination"><a class="next_page" href="https://www.strava.com/athlete/training?page=2">Next</a></div>' : ""}
    <footer><a href="https://www.strava.com/activities/999">Unrelated activity</a></footer>`;
}

test("website scan verifies devices, ignores other sports, includes private rides and detects incomplete scans", async (t) => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  try {
    const context = await browser.newContext();
    let firstPage;
    await context.route("**/*", (route) => {
      const url = new URL(route.request().url());
      assert.equal(route.request().method(), "GET", "reporting must never submit forms");
      if (url.pathname === "/athlete/training") return route.fulfill({ contentType: "text/html", body: url.search ? table(row("7", "30/09/2026")) : firstPage });
      const id = url.pathname.split("/").at(-1);
      const device = { 1: "Wahoo", 2: "Samsung Health", 3: "Wahoo", 4: "", 5: "Wahoo", 6: "Wahoo" }[id];
      return route.fulfill({ contentType: "text/html", body: `<h1>Activity</h1><div class="device">${device}</div>` });
    });
    const list = await context.newPage();
    const detail = await context.newPage();
    // Keep the real DOM/device reader; eliminate throttling only in this fixture.
    detail.waitForTimeout = async () => {};
    const config = { since: "2026-10-01", until: "2026-10-31", dateOrder: "dmy", maxPages: 2 };
    await t.test("only verified Wahoo cycling counts, across pagination and range boundaries", async () => {
      firstPage = table(
        row("6", "01/11/2026") +
          row("1", "31/10/2026", "Ride", "10 mi") +
          row("2", "31/10/2026") +
          row("3", "30/10/2026", "Run") +
          row("5", "01/10/2026", "Mountain Bike Ride", "25.81 km"),
        true,
      );
      const report = { activities: [] };
      await scanActivities(list, detail, config, report);
      assert.equal(report.coverageComplete, true);
      assert.deepEqual(
        report.activities.filter((a) => a.status === "included").map((a) => a.id),
        ["1", "5"],
      );
      const result = summarize(report.activities, { ...config, group: "month" });
      assert.equal(result[0].rides, 2);
      assert.ok(Math.abs(result[0].distanceKm - 41.90344) < 1e-8);
      assert.equal(report.pages, 2);
    });
    await t.test("page cap leaves coverage incomplete", async () => {
      firstPage = table(row("1", "31/10/2026"), true);
      const report = { activities: [] };
      await scanActivities(list, detail, { ...config, maxPages: 1 }, report);
      assert.ok(!report.coverageComplete);
      assert.match(report.stopReason, /Page limit/);
    });
    await t.test("unknown device and malformed distance are unresolved, never zero", async () => {
      firstPage = table(row("4", "31/10/2026") + row("5", "30/10/2026", "Ride", "unknown"));
      const report = { activities: [] };
      await scanActivities(list, detail, config, report);
      assert.equal(report.coverageComplete, true);
      assert.ok(report.activities.every((a) => a.status === "unresolved"));
    });
    await t.test("wrong sort and out-of-order dates stop the scan", async () => {
      firstPage = table(row("1", "31/10/2026"), false, false);
      await assert.rejects(scanActivities(list, detail, config, { activities: [] }), /Sort My Activities/);
      firstPage = table(row("1", "30/10/2026") + row("5", "31/10/2026"));
      await assert.rejects(scanActivities(list, detail, config, { activities: [] }), /not newest first/);
    });
  } finally {
    await browser.close();
  }
});

test("partial Markdown reports explicitly label totals and escape activity titles", () => {
  const text = reportMarkdown({
    since: "2026-10-01",
    until: "2026-10-31",
    complete: false,
    totals: [],
    rides: 0,
    distanceKm: 0,
    activities: [{ title: "ride | extra\nrow", status: "unresolved" }],
  });
  assert.match(text, /PARTIAL/);
  assert.match(text, /ride \\\| extra row/);
});
