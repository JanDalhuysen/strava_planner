import assert from "node:assert/strict";
import test from "node:test";
import { readFile, writeFile, mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright";

const require = createRequire(import.meta.url);
const express = require("express");
const { createGpxRouter } = require("../routes/gpx");
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const xml =
  '<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="0" lon="0"/><trkpt lat="0" lon="0.001"/></trkseg><trkseg><trkpt lat="45" lon="45"/><trkpt lat="45" lon="45.001"/></trkseg></trk></gpx>';

test("downloaded GPX browsing and local file picker", async (t) => {
  const temporary = await mkdtemp(path.join(os.tmpdir(), "strava-gpx-viewer-"));
  const directory = path.join(temporary, "downloads");
  await mkdir(directory);
  await writeFile(path.join(directory, "2026-10-07_123.gpx"), xml);
  await writeFile(path.join(directory, "report.json"), "{}");
  await mkdir(path.join(directory, "folder.gpx"));
  const app = express();
  app.use("/api/gpx", createGpxRouter(directory));
  app.use("/api/empty-gpx", createGpxRouter(path.join(temporary, "missing")));
  app.get("/api/cities/cached", (_, res) => res.json([]));
  app.use(express.static(path.join(root, "public")));
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  let browser;
  try {
    await t.test("lists and opens GPX files but excludes reports and directories", async () => {
      assert.deepEqual(await (await fetch(`${base}/api/gpx/files`)).json(), ["2026-10-07_123.gpx"]);
      assert.deepEqual(await (await fetch(`${base}/api/empty-gpx/files`)).json(), []);
      const response = await fetch(`${base}/api/gpx/files/2026-10-07_123.gpx`);
      assert.equal(response.status, 200);
      assert.match(response.headers.get("content-type"), /application\/gpx\+xml/);
      assert.equal(await response.text(), xml);
    });
    await t.test("rejects arbitrary paths and returns useful missing-file errors", async () => {
      for (const name of ["..\\outside.gpx", "../outside.gpx", "C:\\outside.gpx", "report.json", "folder.gpx"]) {
        const response = await fetch(`${base}/api/gpx/files/${encodeURIComponent(name)}`);
        assert.equal(response.status, 400, name);
        assert.ok((await response.json()).error);
      }
      assert.equal((await fetch(`${base}/api/gpx/files/missing.gpx`)).status, 404);
    });
    browser = await chromium.launch(process.platform === "win32" ? { channel: "msedge" } : {});
    const page = await browser.newPage();
    // Keep browser regression tests offline. Record map layers while exercising
    // the actual page, event handlers, file picker, parser, and API requests.
    await page.route("https://fonts.googleapis.com/**", (route) => route.fulfill({ body: "", contentType: "text/css" }));
    await page.route("https://fonts.gstatic.com/**", (route) => route.abort());
    await page.route("https://unpkg.com/**", async (route) => {
      if (route.request().url().includes("lucide")) return route.fulfill({ contentType: "application/javascript", body: "window.lucide = {createIcons() {}};" });
      if (route.request().url().endsWith(".css")) return route.fulfill({ contentType: "text/css", body: "" });
      // Remove the integrity attribute before loading the Leaflet stub below.
      return route.abort();
    });
    await page.route(`${base}/`, async (route) => {
      const html = await readFile(path.join(root, "public", "index.html"), "utf8");
      await route.fulfill({ contentType: "text/html", body: html.replace(/ integrity="[^"]*"/g, "") });
    });
    await page.addInitScript(() => {
      window.testLayers = [];
      const layer = (coords, options) => ({
        coords,
        options,
        bindTooltip() {
          return this;
        },
        addTo(group) {
          group.layers.push(this);
          return this;
        },
      });
      window.L = {
        map: () => ({
          setView() {
            return this;
          },
          on() {},
          fitBounds(bounds) {
            window.testBounds = bounds.coords;
          },
        }),
        tileLayer: () => ({ addTo() {} }),
        layerGroup: () => {
          const group = {
            layers: [],
            addTo() {
              window.testLayers.push(this);
              return this;
            },
            clearLayers() {
              this.layers = [];
            },
          };
          return group;
        },
        canvas: () => ({}),
        latLngBounds: () => ({
          coords: [],
          extend(coord) {
            this.coords.push(coord);
          },
        }),
        polyline: layer,
        circleMarker: layer,
      };
    });
    await page.goto(base);
    await t.test("opens a downloaded file with multiple sections and preserves the planner", async () => {
      await page.evaluate(() => {
        state.routeLegs = [{ name: "Planned route" }];
      });
      await page.locator('#downloaded-gpx-select option[value="2026-10-07_123.gpx"]').waitFor({ state: "attached" });
      await page.selectOption("#downloaded-gpx-select", "2026-10-07_123.gpx");
      await page.click("#btn-open-downloaded-gpx");
      await page.locator("#gpx-details").waitFor();
      assert.equal(await page.locator("#gpx-file-name").textContent(), "2026-10-07_123.gpx");
      assert.match(await page.locator("#gpx-summary").textContent(), /0\.19 km.*4 points.*2 track/);
      assert.deepEqual(await page.evaluate(() => window.testLayers[4].layers.filter((layer) => layer.options.weight === 4).map((layer) => layer.coords)), [
        [
          [0, 0],
          [0, 0.001],
        ],
        [
          [45, 45],
          [45, 45.001],
        ],
      ]);
      assert.equal(await page.evaluate(() => state.routeLegs[0].name), "Planned route");
    });
    await t.test("the Browse button opens a picker and local files stay in the browser", async () => {
      const gpxRequests = [];
      const capture = (request) => {
        if (request.url().includes("/api/gpx")) gpxRequests.push(request.url());
      };
      page.on("request", capture);
      const chooser = page.waitForEvent("filechooser");
      await page.click("#btn-browse-gpx");
      await (await chooser).setFiles({ name: "anywhere.GPX", mimeType: "application/gpx+xml", buffer: Buffer.from(xml) });
      await page.waitForFunction(() => document.getElementById("gpx-file-name").textContent === "anywhere.GPX");
      assert.equal(await page.locator("#gpx-file-input").inputValue(), "");
      page.off("request", capture);
      assert.deepEqual(gpxRequests, []);
      await page.click("#btn-clear-gpx");
      assert.equal(await page.locator("#gpx-details").isVisible(), false);
      assert.equal(await page.evaluate(() => window.testLayers[4].layers.length), 0);
    });
    await t.test("invalid files show errors and retain the previously opened track", async () => {
      await page.setInputFiles("#gpx-file-input", { name: "valid.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from(xml) });
      await page.waitForFunction(() => document.getElementById("gpx-file-name").textContent === "valid.gpx");
      await page.setInputFiles("#gpx-file-input", { name: "broken.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from("<html>not GPX</html>") });
      await page.waitForFunction(() => document.getElementById("gpx-open-status").textContent.includes("not valid GPX"));
      assert.equal(await page.locator("#gpx-file-name").textContent(), "valid.gpx");
      assert.equal(await page.evaluate(() => window.testLayers[4].layers.length), 4);
    });
    await t.test("loads every downloaded GPX into the heatmap and reports invalid files", async () => {
      await writeFile(path.join(directory, "second.gpx"), xml);
      await writeFile(path.join(directory, "invalid.gpx"), "<html>not GPX</html>");
      await page.click("#btn-load-heatmap");
      await page.waitForFunction(() => document.getElementById("heatmap-status").textContent.includes("2 GPX files combined"));
      assert.match(await page.locator("#heatmap-status").textContent(), /1 files skipped.*invalid\.gpx/);
      assert.equal(await page.evaluate(() => state.heatmapData.maxRides), 2);
      assert.ok(await page.evaluate(() => window.testLayers[5].layers.length > 0));
      assert.equal(await page.evaluate(() => state.routeLegs[0].name), "Planned route");
      assert.equal(await page.evaluate(() => window.testLayers[4].layers.length), 4);
      await page.uncheck("#heatmap-visible");
      assert.equal(await page.evaluate(() => window.testLayers[5].layers.length), 0);
      await page.check("#heatmap-visible");
      assert.ok(await page.evaluate(() => window.testLayers[5].layers.length > 0));
      await page.click("#btn-clear-heatmap");
      assert.equal(await page.evaluate(() => state.heatmapData), null);
      assert.equal(await page.locator("#heatmap-details").isVisible(), false);
    });
    await t.test("combines several local files without uploading them", async () => {
      const requests = [];
      const capture = (request) => {
        if (request.url().includes("/api/gpx")) requests.push(request.url());
      };
      page.on("request", capture);
      const chooser = page.waitForEvent("filechooser");
      await page.click("#btn-browse-heatmap");
      await (await chooser).setFiles(["one.gpx", "two.gpx"].map((name) => ({ name, mimeType: "application/gpx+xml", buffer: Buffer.from(xml) })));
      await page.waitForFunction(() => document.getElementById("heatmap-status").textContent.includes("2 GPX files combined"));
      page.off("request", capture);
      assert.deepEqual(requests, []);
      assert.equal(await page.evaluate(() => state.heatmapData.maxRides), 2);
      assert.equal(await page.locator("#heatmap-file-input").inputValue(), "");
      await page.route(`${base}/api/gpx/files`, (route) => route.fulfill({ contentType: "application/json", body: "[]" }));
      await page.click("#btn-load-heatmap");
      await page.waitForFunction(() => document.getElementById("heatmap-status").textContent.includes("No downloaded GPX files yet"));
      assert.equal(await page.evaluate(() => state.heatmapData.maxRides), 2);
      assert.ok(await page.evaluate(() => window.testLayers[5].layers.length > 0));
    });
    await t.test("accepts routes, waypoints, and prefixed GPX; rejects malformed or empty XML", async () => {
      assert.equal(
        await page.evaluate(
          () =>
            parseGpxFile(
              '<g:gpx xmlns:g="http://www.topografix.com/GPX/1/1"><g:rte><g:rtept lat="0" lon="0"/><g:rtept lat="0" lon="0.001"/></g:rte><g:wpt lat="0" lon="0"/></g:gpx>',
            ).pointCount,
        ),
        3,
      );
      assert.equal(await page.evaluate(() => parseGpxFile('<gpx><wpt lat="0" lon="0"/></gpx>').pointCount), 1);
      for (const invalid of ["<gpx>", "<gpx/>", '<gpx><trk><trkseg><trkpt lat="91" lon="0"/></trkseg></trk></gpx>', "<!DOCTYPE gpx><gpx/>"]) {
        assert.equal(
          await page.evaluate((value) => {
            try {
              parseGpxFile(value);
              return false;
            } catch {
              return true;
            }
          }, invalid),
          true,
        );
      }
    });
  } finally {
    if (browser) await browser.close();
    await new Promise((resolve) => server.close(resolve));
    // Only remove the temporary fixture directory created by this test.
    await rm(temporary, { recursive: true, force: true });
  }
});
