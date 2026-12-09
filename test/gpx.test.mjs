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
    await t.test("downloads a transparent ride PNG with elapsed time, date and disconnected sections", async () => {
      const track =
        '<gpx xmlns="http://www.topografix.com/GPX/1/1"><trk><trkseg><trkpt lat="0" lon="0"><time>2026-11-01T23:00:00Z</time></trkpt><trkpt lat="0" lon="0.001"/></trkseg><trkseg><trkpt lat="0" lon="0.003"/><trkpt lat="0" lon="0.004"><time>2026-11-02T00:01:01Z</time></trkpt></trkseg></trk></gpx>';
      await page.setInputFiles("#gpx-file-input", { name: "2026-11-02_123.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from(track) });
      await page.waitForFunction(() => document.getElementById("gpx-file-name").textContent === "2026-11-02_123.gpx");
      const stats = await page.evaluate(() => GpxPng.rideStats(state.openedGpx.gpx, state.openedGpx.name));
      assert.equal(stats.date, "2026-11-02");
      assert.equal(stats.elapsedMs, 3661000);
      assert.equal((stats.distanceMeters / 1000).toFixed(2), "0.22");

      const downloading = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download ride PNG" }).click();
      const download = await downloading;
      assert.equal(download.suggestedFilename(), "2026-11-02_123.png");
      const base64 = await readFile(await download.path(), "base64");
      const pixels = await page.evaluate(async (base64) => {
        const response = await fetch("data:image/png;base64," + base64);
        const bitmap = await createImageBitmap(await response.blob());
        const canvas = document.createElement("canvas");
        canvas.width = bitmap.width;
        canvas.height = bitmap.height;
        const ctx = canvas.getContext("2d");
        ctx.drawImage(bitmap, 0, 0);
        const pixel = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
        return { size: [bitmap.width, bitmap.height], outside: pixel(0, 0), gap: pixel(600, 459), track: pixel(200, 459) };
      }, base64);
      assert.deepEqual(pixels, { size: [1200, 1200], outside: [0, 0, 0, 0], gap: [0, 0, 0, 0], track: [255, 100, 40, 255] });

      await page.setInputFiles("#gpx-file-input", { name: "waypoint.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from('<gpx><wpt lat="0" lon="0"/></gpx>') });
      await page.waitForFunction(() => document.getElementById("gpx-file-name").textContent === "waypoint.gpx");
      assert.equal(await page.getByRole("button", { name: "Download ride PNG" }).isVisible(), false);
    });
    await t.test("exports a local photo with the ride overlay in the selected corner and crop", async () => {
      await page.selectOption("#downloaded-gpx-select", "2026-10-07_123.gpx");
      await page.click("#btn-open-downloaded-gpx");
      await page.getByRole("button", { name: "Make ride postcard" }).click();
      const base64 = await page.evaluate(() => {
        const photo = document.createElement("canvas");
        photo.width = photo.height = 640;
        const ctx = photo.getContext("2d");
        ctx.fillStyle = "#397b9f";
        ctx.fillRect(0, 0, 640, 640);
        return photo.toDataURL().split(",")[1];
      });
      const requests = [];
      const capture = (request) => requests.push(request.method());
      page.on("request", capture);
      await page.setInputFiles("#postcard-photo", { name: "ride.png", mimeType: "image/png", buffer: Buffer.from(base64, "base64") });
      await page.locator("#postcard-canvas").waitFor();
      await page.selectOption("#postcard-format", "1920");
      await page.selectOption("#postcard-position", "top-right");
      const pixels = await page.locator("#postcard-canvas").evaluate((canvas) => {
        const ctx = canvas.getContext("2d");
        const at = (x, y) => Array.from(ctx.getImageData(x, y, 1, 1).data);
        return { photo: at(150, 150), overlay: at(955, 148), bottom: at(955, 1730) };
      });
      assert.deepEqual(pixels.photo, [57, 123, 159, 255]);
      assert.deepEqual(pixels.bottom, pixels.photo);
      assert.notDeepEqual(pixels.overlay, pixels.photo);
      const downloading = page.waitForEvent("download");
      await page.getByRole("button", { name: "Download postcard PNG" }).click();
      const download = await downloading;
      assert.equal(download.suggestedFilename(), "2026-10-07_123-postcard.png");
      const png = await readFile(await download.path());
      assert.equal(png.readUInt32BE(16), 1080);
      assert.equal(png.readUInt32BE(20), 1920);
      page.off("request", capture);
      assert.deepEqual(requests, []);
      await page.getByRole("dialog", { name: "Ride postcard" }).getByRole("button", { name: "Close" }).click();
    });
    await t.test("loads a downloaded month into the portrait replay and seeks to the summary", async () => {
      await page.getByRole("button", { name: "Make replay video" }).click();
      await page.locator("#replay-month").fill("2026-10");
      await page.getByRole("button", { name: "Load month" }).click();
      await page.waitForFunction(() => document.getElementById("replay-status").textContent.startsWith("1 ride loaded."));
      const canvas = page.locator("#replay-canvas");
      const before = await canvas.evaluate((canvas) => canvas.toDataURL());
      await page.locator("#replay-time").evaluate((slider) => {
        slider.value = slider.max;
        slider.dispatchEvent(new Event("input", { bubbles: true }));
      });
      assert.deepEqual(await canvas.evaluate((canvas) => [canvas.width, canvas.height]), [1080, 1920]);
      assert.notEqual(await canvas.evaluate((canvas) => canvas.toDataURL()), before);
      await page.getByRole("dialog", { name: "Ride replay" }).getByRole("button", { name: "Close" }).click();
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
    await t.test("previews and downloads a crop with original timestamps, sensors and extensions", async () => {
      const sensorXml = `<?xml version="1.0"?><gpx version="1.1" xmlns="http://www.topografix.com/GPX/1/1" xmlns:t="http://www.garmin.com/xmlschemas/TrackPointExtension/v1" xmlns:x="urn:test"><metadata><time>2026-10-15T07:00:00Z</time><bounds minlat="0" minlon="0" maxlat="1" maxlon="1"/></metadata><trk><name>Run &amp; walk</name><type>running</type><trkseg>${Array.from({ length: 6 }, (_, i) => `<trkpt lat="0" lon="${i / 1000}"><ele>${100 + i}</ele><time>2026-10-15T07:00:0${i}Z</time><extensions><t:TrackPointExtension><t:hr>${120 + i}</t:hr><t:cad>80</t:cad></t:TrackPointExtension><x:custom>${i}</x:custom></extensions></trkpt>`).join("")}</trkseg></trk></gpx>`;
      await page.setInputFiles("#gpx-file-input", { name: "sensor-run.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from(sensorXml) });
      await page.waitForFunction(() => document.getElementById("gpx-file-name").textContent === "sensor-run.gpx");
      assert.equal(await page.locator("#gpx-crop").isVisible(), true);
      await page.fill("#gpx-crop-start-number", "2");
      await page.fill("#gpx-crop-end-number", "5");
      assert.equal(await page.inputValue("#gpx-crop-start"), "2");
      assert.equal(await page.inputValue("#gpx-crop-end"), "5");
      assert.match(await page.locator("#gpx-crop-summary").textContent(), /Keep 4 \/ 6 points/);
      assert.match(await page.locator("#gpx-crop-start-time").textContent(), /07:00:01 UTC/);
      assert.deepEqual(await page.evaluate(() => state.gpxLayerGroup.layers.find((layer) => layer.options.weight === 4).coords), [
        [0, 0.001],
        [0, 0.002],
        [0, 0.003],
        [0, 0.004],
      ]);
      assert.equal(await page.evaluate(() => state.openedGpx.points.length), 6);
      const downloading = page.waitForEvent("download");
      await page.click("#btn-save-gpx-crop");
      const download = await downloading;
      assert.equal(download.suggestedFilename(), "sensor-run_cropped.gpx");
      const saved = await readFile(await download.path(), "utf8");
      const result = await page.evaluate(
        ({ saved, original }) => {
          const doc = parseGpxFile(saved).doc,
            before = parseGpxFile(original).doc;
          const points = GpxCrop.points(doc),
            originalPoints = GpxCrop.points(before).slice(1, 5);
          return {
            equal: points.every((p, i) => p.isEqualNode(originalPoints[i])),
            count: points.length,
            metadataTime: doc.getElementsByTagNameNS(doc.documentElement.namespaceURI, "metadata")[0].textContent,
            bounds: doc.getElementsByTagNameNS(doc.documentElement.namespaceURI, "bounds").length,
            name: doc.getElementsByTagNameNS(doc.documentElement.namespaceURI, "name")[0].textContent,
          };
        },
        { saved, original: sensorXml },
      );
      assert.equal(result.equal, true);
      assert.equal(result.count, 4);
      assert.equal(result.metadataTime, "2026-10-15T07:00:01Z");
      assert.equal(result.bounds, 0);
      assert.equal(result.name, "Run & walk");
      await page.click("#btn-reset-gpx-crop");
      assert.match(await page.locator("#gpx-crop-summary").textContent(), /Keep 6 \/ 6 points/);
      await page.fill("#gpx-crop-start-number", "99");
      assert.equal(await page.inputValue("#gpx-crop-start-number"), "5");
      await page.click("#btn-clear-gpx");
      assert.equal(await page.evaluate(() => state.openedGpx), null);
      await page.setInputFiles("#gpx-file-input", { name: "valid.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from(xml) });
      await page.waitForFunction(() => document.getElementById("gpx-file-name").textContent === "valid.gpx");
      assert.equal(await page.inputValue("#gpx-crop-start"), "1");
      assert.equal(await page.inputValue("#gpx-crop-end"), "4");
    });
    await t.test("crops prefixed tracks/routes, removes empty sections, and never bridges gaps", async () => {
      const result = await page.evaluate(() => {
        const xml =
          '<g:gpx xmlns:g="http://www.topografix.com/GPX/1/1"><g:wpt lat="1" lon="1"/><g:trk><g:trkseg><g:trkpt lat="0" lon="0"/><g:trkpt lat="0" lon="0.001"/></g:trkseg><g:trkseg><g:trkpt lat="1" lon="1"/><g:trkpt lat="1" lon="1.001"/></g:trkseg></g:trk><g:trk><g:trkseg><g:trkpt lat="2" lon="2"/><g:trkpt lat="2" lon="2.001"/></g:trkseg></g:trk><g:rte><g:rtept lat="3" lon="3"/><g:rtept lat="3" lon="3.001"/></g:rte></g:gpx>';
        const original = parseGpxFile(xml);
        const cropped = parseGpxFile(GpxCrop.crop(original.doc, 2, 4));
        const routeOnly = parseGpxFile(GpxCrop.crop(original.doc, 6, 7));
        const invalid = [
          [-1, 4],
          [3, 3],
          [4, 3],
          [0, 8],
          [0.5, 4],
        ].every(([a, b]) => {
          try {
            GpxCrop.crop(original.doc, a, b);
            return false;
          } catch {
            return true;
          }
        });
        return {
          paths: cropped.paths,
          waypoints: cropped.waypoints,
          originalPoints: original.pointCount,
          routePaths: routeOnly.paths,
          routeTracks: routeOnly.doc.getElementsByTagNameNS(routeOnly.doc.documentElement.namespaceURI, "trk").length,
          invalid,
        };
      });
      assert.deepEqual(result.paths, [
        [
          [1, 1],
          [1, 1.001],
        ],
        [[2, 2]],
      ]);
      assert.deepEqual(result.waypoints, [[1, 1]]);
      assert.equal(result.originalPoints, 9);
      assert.deepEqual(result.routePaths, [
        [
          [3, 3],
          [3, 3.001],
        ],
      ]);
      assert.equal(result.routeTracks, 0);
      assert.equal(result.invalid, true);
      await page.setInputFiles("#gpx-file-input", { name: "waypoint.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from('<gpx><wpt lat="0" lon="0"/></gpx>') });
      await page.waitForFunction(() => document.getElementById("gpx-file-name").textContent === "waypoint.gpx");
      assert.equal(await page.locator("#gpx-crop").isVisible(), false);
      await page.setInputFiles("#gpx-file-input", { name: "valid.gpx", mimeType: "application/gpx+xml", buffer: Buffer.from(xml) });
      await page.waitForFunction(() => document.getElementById("gpx-file-name").textContent === "valid.gpx");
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
