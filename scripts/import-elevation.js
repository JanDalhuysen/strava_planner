const fs = require("node:fs");
const path = require("node:path");
const { importRides, lookupRideElevation } = require("../services/ride-elevation");

const root = path.join(__dirname, "..");
const folder = path.resolve(process.argv[2] || path.join(root, "strava-wahoo-last-10"));
const cityKey = process.argv[3] || "W_761712072";
if (!/^[A-Za-z0-9_-]+$/.test(cityKey)) throw new Error("Invalid city key");
const roadData = JSON.parse(fs.readFileSync(path.join(root, "data", `osm_${cityKey}.json`), "utf8"));
const files = fs
  .readdirSync(folder)
  .filter((f) => /\.gpx$/i.test(f))
  .sort()
  .map((f) => path.join(folder, f));
if (!files.length) throw new Error("No GPX files found in the supplied folder");
const result = importRides(roadData, files);
const nodeValues = new Map();
for (const [key, edge] of Object.entries(result.edges)) {
  for (const [id, point] of [
    [edge.u, edge.a],
    [edge.v, edge.b],
  ]) {
    const value = lookupRideElevation(result, key, point);
    if (value) nodeValues.set(id, value.elevationMeters);
  }
}
result.summary.coveredNodes = nodeValues.size;
result.summary.totalNodes = Object.keys(roadData.nodes).length;
const outputFolder = path.join(root, "data", "elevation");
fs.mkdirSync(outputFolder, { recursive: true });
fs.writeFileSync(path.join(outputFolder, `rides_${cityKey}.json`), JSON.stringify(result));
const s = result.summary;
const report = `# Recorded elevation import\n\nImported: ${result.importedAt}\n\nCity: ${roadData.city.displayName}\n\n- GPX rides: ${s.rides}\n- Track points: ${s.totalPoints}\n- Points with elevation: ${s.elevationPoints}\n- Points matched to roads within 15 m: ${s.matchedPoints}\n- Covered road edges: ${s.matchedEdges} of ${s.totalRoadEdges}\n- Named streets represented: ${s.namedStreets}\n- Road nodes with nearby elevation support: ${s.coveredNodes} of ${s.totalNodes}\n- Bins rejected for more than 15 m disagreement between rides: ${s.rejectedBins}\n\nElevations are estimates from Strava GPX exports, with an unknown vertical datum. Road matching uses proximity and, when available, heading. Parallel roads, bridges and GPS drift can still cause mismatches. These are not surveyed road heights. Each ride has one vote per 20 m road bin; repeated rides are combined with medians. Values are used only on the matched road edge and within 40 m of supporting observations. Original GPX files are unchanged.\n\n## Source files\n\n| File | Points | With elevation | Matched |\n| --- | ---: | ---: | ---: |\n${result.sources.map((r) => `| ${r.file} | ${r.points} | ${r.elevationPoints} | ${r.matchedPoints} |`).join("\n")}\n`;
fs.writeFileSync(path.join(outputFolder, `import_${cityKey}.md`), report);
console.log(JSON.stringify({ city: roadData.city.displayName, ...s }, null, 2));
