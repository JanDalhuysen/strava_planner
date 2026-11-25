import assert from "node:assert/strict";
import { mkdtemp, rmdir, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import {
  activityId,
  dateOnly,
  isTrackGpx,
  positiveInteger,
  localCdpEndpoint,
  stravaStorageState,
  saveAttachedSession,
  renderedDevice,
  renderedEditMetadata,
  readDevice,
  readEditMetadata,
  readActivityPage,
  scanExistingGpx,
  nextActivityPage,
  deviceFamily,
  selectedDevices,
} from "../scripts/download-strava-gpx.mjs";

test("device filters recognize verified fields and retain Wahoo as the default", () => {
  assert.equal(deviceFamily("Wahoo ELEMNT"), "wahoo");
  assert.equal(deviceFamily("XOSS SPRINT"), "xoss");
  assert.equal(deviceFamily("Samsung Health"), "samsung");
  assert.equal(deviceFamily("Garmin"), null);
  assert.deepEqual(selectedDevices("all"), ["wahoo", "xoss", "samsung"]);
  assert.deepEqual(selectedDevices("wahoo"), ["wahoo"]);
  assert.throws(() => selectedDevices("unknown"), /--devices/);
});

test("rendered Strava metadata is verified from device fields and selected controls", async (t) => {
  const { chromium } = await import("playwright");
  const browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
  try {
    const page = await browser.newPage();
    await t.test("waits for the activity table instead of reading recent footer links", async () => {
      await page.setContent(`<footer><a href="https://www.strava.com/activities/999?source=global-footer">Recent activity</a></footer>
        <table id="search-results"><thead><tr><th class="col-date active" data-order="DESC">Date</th></tr></thead><tbody></tbody></table>
        <script>setTimeout(() => {
          document.querySelector("tbody").innerHTML = '<tr><td data-field-name="sport_type">Ride</td><td class="col-date">Wed, 11/25/2026</td><td><a data-field-name="name" href="https://www.strava.com/activities/101">Evening Ride</a></td></tr><tr><td><a data-field-name="name" href="https://www.strava.com/activities/102">Walk</a></td></tr>';
        }, 200)</script>`);
      assert.deepEqual(await readActivityPage(page), {
        rows: [
          { href: "https://www.strava.com/activities/101", date: "2026-11-25", sport: "Ride" },
          { href: "https://www.strava.com/activities/102", date: null, sport: undefined },
        ],
        dateDescending: true,
      });
    });
    await t.test("follows the AJAX next-page button and waits for new table rows", async () => {
      await page.setContent(`<table id="search-results"><tbody><tr><td><a data-field-name="name" href="https://www.strava.com/activities/101">First page</a></td></tr></tbody></table>
        <div class="pagination"><button class="next_page" onclick="document.querySelector('tbody').innerHTML = ''; setTimeout(() => { document.querySelector('tbody').innerHTML = '<tr><td><a data-field-name=&quot;name&quot; href=&quot;https://www.strava.com/activities/201&quot;>Second page</a></td></tr>'; this.disabled = true; }, 200)">→</button></div>
        <footer><a href="https://www.strava.com/activities/999">Unchanged footer</a></footer>`);
      const links = async () => (await readActivityPage(page)).rows.map(({ href }) => href);
      const first = await links();
      assert.equal(await nextActivityPage(page, first), true);
      assert.deepEqual(await links(), ["https://www.strava.com/activities/201"]);
      assert.equal(await nextActivityPage(page, await links()), false);
    });
    await t.test("stops at disabled pagination controls", async () => {
      for (const control of [
        '<span class="next_page disabled">→</span>',
        '<button class="next_page" aria-disabled="true">→</button>',
        '<li class="disabled"><a class="next" href="#">Next</a></li>',
      ]) {
        await page.setContent(`<div class="pagination">${control}</div>`);
        assert.equal(await nextActivityPage(page, []), false);
      }
    });
    await t.test("reads the current device field and ignores titles and hidden fields", async () => {
      await page.setContent('<h1>Wahoo Evening Ride</h1><div class="device" hidden>Wahoo</div>');
      assert.equal(await page.evaluate(renderedDevice), null);
      await page.setContent('<h1>Evening Ride</h1><div class="device spans8">\n Wahoo \n</div>');
      assert.equal(await page.evaluate(renderedDevice), "Wahoo");
      await page.setContent('<div class="device">Garmin Edge</div>');
      assert.equal(await page.evaluate(renderedDevice), "Garmin Edge");
      await page.setContent("<dl><dt>Device:</dt><dd>Wahoo ELEMNT</dd></dl>");
      assert.equal(await page.evaluate(renderedDevice), "Wahoo ELEMNT");
    });
    await t.test("uses the checked radio value despite descriptive labels", async () => {
      for (const [value, expected] of [
        ["everyone", "Everyone"],
        ["followers_only", "Followers"],
        ["only_me", "Only You"],
      ]) {
        await page.setContent(
          `<form><label><input type="radio" name="activity[visibility]" value="${value}" checked><span>${expected}</span><span>Long explanatory text mentioning Everyone.</span></label><label><input type="radio" name="activity[visibility]" value="everyone">Everyone</label><input name="activity[start_date_local]" value="2026-10-06"></form>`,
        );
        assert.deepEqual(await page.evaluate(renderedEditMetadata), { visibility: [expected], dates: ["2026-10-06"] });
      }
    });
    await t.test("supports selected options and leaves unknown visibility unverified", async () => {
      await page.setContent('<select name="activity[visibility]"><option value="only_me">Only You</option><option value="everyone" selected>Everyone</option></select>');
      assert.deepEqual((await page.evaluate(renderedEditMetadata)).visibility, ["Everyone"]);
      await page.setContent(
        '<label><input type="radio" name="activity[visibility]" value="unknown" checked>Unknown</label><label><input type="radio" name="activity[visibility]" value="everyone">Everyone</label>',
      );
      assert.deepEqual((await page.evaluate(renderedEditMetadata)).visibility, ["Unknown"]);
    });
    await t.test("waits for fields rendered after the heading or form", async () => {
      await page.setContent('<h1>Evening Ride</h1><script>setTimeout(() => { document.body.insertAdjacentHTML("beforeend", \'<div class="device">Wahoo</div>\'); }, 200)</script>');
      assert.equal(await readDevice(page), "Wahoo");
      await page.route("https://www.strava.com/activities/123/edit", (route) =>
        route.fulfill({
          contentType: "text/html",
          body: '<form></form><script>setTimeout(() => { document.querySelector("form").innerHTML = \'<input type="radio" name="activity[visibility]" value="everyone" checked>\'; }, 200)</script>',
        }),
      );
      assert.deepEqual((await readEditMetadata(page, "123")).visibility, ["Everyone"]);
    });
  } finally {
    await browser.close();
  }
});

test("session capture accepts only local debugging endpoints", () => {
  assert.equal(localCdpEndpoint("http://127.0.0.1:9222"), "http://127.0.0.1:9222/");
  assert.equal(localCdpEndpoint("ws://localhost:9222/devtools/browser/abc"), "ws://localhost:9222/devtools/browser/abc");
  for (const endpoint of ["https://example.org:9222", "http://127.0.0.1.example.org:9222", "file:///tmp/debug", "http://user:secret@localhost:9222"]) {
    assert.throws(() => localCdpEndpoint(endpoint), /localhost/);
  }
});

test("saved session includes Strava data and excludes Google and unrelated cookies", () => {
  const storage = {
    cookies: [".strava.com", "www.strava.com", ".google.com", "evilstrava.com", "strava.com.example.org"].map((domain) => ({ domain, name: "session", value: "synthetic" })),
    origins: ["https://www.strava.com", "https://accounts.google.com", "https://strava.com.example.org"].map((origin) => ({ origin, localStorage: [] })),
  };
  const saved = stravaStorageState(storage);
  assert.deepEqual(
    saved.cookies.map((cookie) => cookie.domain),
    [".strava.com", "www.strava.com"],
  );
  assert.deepEqual(
    saved.origins.map((origin) => origin.origin),
    ["https://www.strava.com"],
  );
  assert.equal(storage.cookies.length, 5);
});

test("failed attached login closes its own tab and disconnects", async () => {
  const calls = [];
  const page = {
    setDefaultTimeout() {},
    setDefaultNavigationTimeout() {},
    async goto() {
      return { ok: () => true };
    },
    url: () => "https://www.strava.com/login",
    async close() {
      calls.push("tab closed");
    },
  };
  const browser = {
    contexts: () => [{ newPage: async () => page }],
    close: async () => {
      calls.push("disconnected");
    },
  };
  await assert.rejects(saveAttachedSession({ connectOverCDP: async () => browser }, "http://127.0.0.1:9222", "/unused"), /session expired/);
  assert.deepEqual(calls, ["tab closed", "disconnected"]);
});

test("activity IDs come only from Strava activity detail links", () => {
  assert.equal(activityId("/activities/20477655418"), "20477655418");
  assert.equal(activityId("https://www.strava.com/activities/20477655418?foo=bar"), "20477655418");
  assert.equal(activityId("https://example.org/activities/20477655418"), undefined);
  assert.equal(activityId("/activities/20477655418/edit"), undefined);
  assert.equal(activityId("/athletes/123"), undefined);
});

test("date naming preserves the displayed local date and rejects unknown or impossible dates", () => {
  assert.equal(dateOnly("2026-10-06T23:45:00-07:00"), "2026-10-06");
  assert.equal(dateOnly("Tuesday, October 6, 2026 at 5:30 AM"), "2026-10-06");
  assert.equal(dateOnly("2026-02-30"), null);
  assert.equal(dateOnly("Yesterday"), null);
  assert.equal(dateOnly(undefined), null);
});

test("download validation rejects login HTML and exports without GPS tracks", () => {
  assert.equal(isTrackGpx('<?xml version="1.0"?><gpx version="1.1"><trk><trkseg><trkpt lat="-34" lon="18"><ele>100</ele></trkpt></trkseg></trk></gpx>'), true);
  assert.equal(isTrackGpx('<html><body>Log in <gpx><trkpt lat="1" lon="2"/></gpx></body></html>'), false);
  assert.equal(isTrackGpx("<gpx><trk><trkseg/></trk></gpx>"), false);
  assert.equal(isTrackGpx('<gpx><trkpt lat="1" lon="2"/>'), false);
});

test("the folder scan indexes valid tracks by activity ID and keeps same-day rides distinct", async (t) => {
  const folder = await mkdtemp(path.join(tmpdir(), "strava-gpx-"));
  const track = '<gpx><trk><trkseg><trkpt lat="1" lon="2"/></trkseg></trk></gpx>';
  const files = {
    "2026-11-13_101.gpx": track,
    "2026-11-13_102.GPX": track,
    "2026-11-13_103.gpx": "<gpx>",
    "2026-11-13_104.gpx.123.part": track,
  };
  t.after(async () => {
    await Promise.all(Object.keys(files).map((name) => unlink(path.join(folder, name))));
    await rmdir(folder);
  });
  await Promise.all(Object.entries(files).map(([name, contents]) => writeFile(path.join(folder, name), contents)));
  const existing = await scanExistingGpx(folder);
  assert.equal(existing.size, 2);
  assert.equal(existing.get("101"), "2026-11-13_101.gpx");
  assert.equal(existing.get("102"), "2026-11-13_102.GPX");
});

test("limits reject values that could silently disable batching", () => {
  assert.equal(positiveInteger("30", "--limit"), 30);
  for (const value of ["0", "-1", "1.5", "abc", "Infinity", "9007199254740992"]) {
    assert.throws(() => positiveInteger(value, "--limit"), /positive integer/);
  }
});
