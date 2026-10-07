const express = require("express");
const path = require("path");
const fs = require("fs");

const app = express();
const PORT = process.env.PORT || 3000;

["cache", "data"].forEach((dir) => {
  const p = path.join(__dirname, dir);
  if (!fs.existsSync(p)) fs.mkdirSync(p, { recursive: true });
});

app.use(express.json({ limit: "50mb" }));
app.use(express.static(path.join(__dirname, "public")));

app.use("/api/cities", require("./routes/cities"));
app.use("/api/segments", require("./routes/segments"));
app.use("/api/planner", require("./routes/planner"));
app.use("/api/exports", require("./routes/exports"));
app.use("/api/gpx", require("./routes/gpx"));

// Keep API failures JSON-shaped, including malformed request bodies.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  const status = err.status || 500;
  res.status(status).json({ error: status < 500 ? err.message : "Unexpected server error" });
});

if (require.main === module) {
  app.listen(PORT, () => {
    console.log(`\n Strava Route Planner running at http://localhost:${PORT}\n`);
  });
}

module.exports = app;
