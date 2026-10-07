const express = require("express");
const fs = require("node:fs/promises");
const path = require("node:path");

const MAX_GPX_BYTES = 20 * 1024 * 1024;

function createGpxRouter(directory = path.join(__dirname, "..", "ride_exports")) {
  const router = express.Router();
  router.get("/files", async (req, res, next) => {
    try {
      const entries = await fs.readdir(directory, { withFileTypes: true });
      const files = entries.filter((entry) => entry.isFile() && /\.gpx$/i.test(entry.name)).map((entry) => entry.name);
      res.json(files.sort((a, b) => b.localeCompare(a)));
    } catch (error) {
      if (error.code === "ENOENT") return res.json([]);
      next(error);
    }
  });
  router.get("/files/:name", async (req, res, next) => {
    const name = req.params.name;
    if (!/\.gpx$/i.test(name) || /[\\/:\x00]/.test(name) || path.basename(name) !== name) {
      return res.status(400).json({ error: "Choose a GPX file from the downloaded files list." });
    }
    try {
      const filename = path.join(directory, name);
      const info = await fs.lstat(filename);
      if (!info.isFile()) return res.status(400).json({ error: "Choose a regular GPX file." });
      if (info.size > MAX_GPX_BYTES) return res.status(413).json({ error: "GPX files must be 20 MB or smaller." });
      const realDirectory = await fs.realpath(directory);
      const realFile = await fs.realpath(filename);
      if (path.dirname(realFile) !== realDirectory) return res.status(400).json({ error: "File is outside the download folder." });
      res.set("Cache-Control", "no-store");
      res.type("application/gpx+xml").send(await fs.readFile(realFile, "utf8"));
    } catch (error) {
      if (error.code === "ENOENT") return res.status(404).json({ error: "GPX file was not found. Refresh the downloaded files list." });
      next(error);
    }
  });
  return router;
}

module.exports = createGpxRouter();
module.exports.createGpxRouter = createGpxRouter;
