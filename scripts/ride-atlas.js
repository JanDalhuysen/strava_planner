const fs = require("node:fs/promises");
const path = require("node:path");
const { parseArgs } = require("node:util");
const { parseGPX } = require("../services/ride-elevation");
const { rideDate, buildAtlas } = require("../services/ride-atlas");
const ROOT = path.join(__dirname, "..");
const cell = (s) => String(s).replace(/[|\r\n]/g, " ");
const method =
  "Tiles measure explored territory, not streets completed or land area ridden. The local grid defaults to roughly 250 m squares, with no GPS drift buffer; grid-boundary drift can add tiles. First visits mean first in this input collection. Each file votes once per tile; visit days combine same-day recordings. Ride novelty uses the territory known before that day, so same-day files do not compete for discovery credit. Disconnected GPX sections and jumps over 1 km are never joined. The regional projection is approximate and collections extending over 300 km from the origin are rejected. Files must have a downloader date in their name or a timezone-qualified GPX time (converted to UTC date).";

async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      folder: { type: "string", default: path.join(ROOT, "ride_exports") },
      out: { type: "string", default: path.join(ROOT, "data/ride-atlas") },
      "tile-meters": { type: "string", default: "250" },
      "stale-days": { type: "string", default: "30" },
      "as-of": { type: "string" },
      help: { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(
      "Build an offline Exploration Atlas from all GPX files.\n\n npm run analyse:atlas\n\n--folder PATH    GPX folder (default ride_exports)\n--out PATH       Report folder (default data/ride-atlas)\n--tile-meters N  Territory grid size, 50–2000 (default 250)\n--stale-days N   Days without a visit to mark forgotten (default 30)\n--as-of DATE     Reference YYYY-MM-DD (default latest ride date)\n\nWrites atlas.html, atlas.md, atlas.json and atlas.geojson. No network calls.",
    );
    return;
  }
  const folder = path.resolve(values.folder),
    out = path.resolve(values.out);
  const names = (await fs.readdir(folder, { withFileTypes: true }))
    .filter((e) => e.isFile() && /\.gpx$/i.test(e.name))
    .map((e) => e.name)
    .sort();
  if (!names.length) throw new Error("No GPX files found. Download rides or supply --folder PATH.");
  const input = [],
    skipped = [];
  for (const file of names) {
    try {
      if ((await fs.stat(path.join(folder, file))).size > 20 * 1024 * 1024) throw new Error("File exceeds 20 MB limit");
      const xml = await fs.readFile(path.join(folder, file), "utf8");
      const tracks = parseGPX(xml),
        date = rideDate(file, xml);
      if (!date) throw new Error("No valid date in filename or GPX time");
      input.push({ file, date, tracks });
    } catch (error) {
      skipped.push({ file, reason: error.message });
    }
  }
  const atlas = buildAtlas(input, { tileMeters: Number(values["tile-meters"]), staleDays: Number(values["stale-days"]), asOf: values["as-of"] });
  for (const ride of input) if (!atlas.rides.some((r) => r.file === ride.file)) skipped.push({ file: ride.file, reason: "No connected moving track sections" });
  const { geojson, ...report } = atlas;
  Object.assign(report, { created: new Date().toISOString(), method, skipped });
  const forgotten = atlas.tiles.filter((t) => t.daysSinceVisit >= atlas.staleDays).sort((a, b) => b.daysSinceVisit - a.daysSinceVisit || b.visitDays - a.visitDays);
  const discoveries = [...atlas.days].sort((a, b) => b.newTiles - a.newTiles).slice(0, 10);
  const markdown = `# Your Exploration Atlas\n\n${atlas.rides.length} recordings on ${atlas.days.length} days; **${atlas.tiles.length} explored tiles**, **${forgotten.length} forgotten tiles** (${atlas.staleDays}+ days since last visit). Reference date: ${atlas.referenceDate}. Grid: ${atlas.tileMeters} m.\n\nOpen **atlas.html** in your browser for the interactive offline atlas. Drag to pan, scroll to zoom, click a tile for its history, and choose a ride to see new territory in green. The date slider reveals how your territory grew. Forgotten mode highlights places to revisit. GeoJSON can be opened in a GIS tool.\n\n## Biggest discovery days\n\n| Day | New tiles | Total territory | Recorded km |\n| --- | ---: | ---: | ---: |\n${discoveries.map((d) => `| ${d.date} | ${d.newTiles} | ${d.totalTiles} | ${(d.distanceMeters / 1000).toFixed(1)} |`).join("\n")}\n\n## Ride discoveries\n\n| File | Date | km | Visited tiles | New to that day | Novelty |\n| --- | --- | ---: | ---: | ---: | ---: |\n${atlas.rides.map((r) => `| ${cell(r.file)} | ${r.date} | ${(r.distanceMeters / 1000).toFixed(1)} | ${r.visitedTiles} | ${r.newTiles} | ${r.noveltyPercent.toFixed(1)}% |`).join("\n")}\n\n## Longest-unvisited tiles (first 20)\n\nTile centres are longitude, latitude. Use the interactive atlas to see their surroundings.\n\n| Tile | Centre | First seen | Last seen | Days away | Visit days |\n| --- | --- | --- | --- | ---: | ---: |\n${forgotten
    .slice(0, 20)
    .map((t) => `| ${t.key} | ${t.center.map((n) => n.toFixed(5)).join(", ")} | ${t.firstDate} | ${t.lastDate} | ${t.daysSinceVisit} | ${t.visitDays} |`)
    .join(
      "\n",
    )}\n\n## Method and limits\n\n${method}\n\nForgotten is measured against ${atlas.referenceDate}; use --as-of to assess your collection at a later date. Forgotten does not imply a place is accessible today. File counts may include multiple devices recording the same outing; visit-day counts do not. Display tracks are thinned to about 15 m; statistics use original geometry. ${atlas.ignoredGaps} GPS jumps excluded. All reports stay local and contain personal locations. Re-running overwrites the four reports in the chosen output folder.\n\n## Skipped files\n\n${skipped.length ? skipped.map((s) => `- ${cell(s.file)}: ${cell(s.reason)}`).join("\n") : "None."}\n`;
  const template = await fs.readFile(path.join(__dirname, "templates/ride-atlas.html"), "utf8");
  const browserCode = await fs.readFile(path.join(__dirname, "templates/ride-atlas-browser.js"), "utf8");
  const data = JSON.stringify(report)
    .replace(/</g, "\\u003c")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
  const html = template.replace("/* ATLAS_DATA */", () => `const atlas = ${data};`).replace("/* ATLAS_BROWSER */", () => browserCode);
  await fs.mkdir(out, { recursive: true });
  await Promise.all([
    fs.writeFile(path.join(out, "atlas.md"), markdown),
    fs.writeFile(path.join(out, "atlas.json"), JSON.stringify(report, null, 2)),
    fs.writeFile(path.join(out, "atlas.geojson"), JSON.stringify(geojson)),
    fs.writeFile(path.join(out, "atlas.html"), html),
  ]);
  console.log(
    `${atlas.rides.length} recordings • ${atlas.tiles.length} explored tiles • ${forgotten.length} forgotten tiles\nInteractive atlas: ${path.join(out, "atlas.html")}\nSummary: ${path.join(out, "atlas.md")}\n${skipped.length} skipped files (reasons in report).`,
  );
  return report;
}

module.exports = { main };
if (require.main === module)
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
