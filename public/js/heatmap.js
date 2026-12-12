// Runs in a worker in the browser and can also be required by offline tests.
(function () {
  const RADIUS = 6378137;
  const CELL = 10;
  const TOLERANCE = 20;
  const STEP = 15;
  const MAX_GAP = 1000;
  const MAX_SAMPLES = 2000000;
  const radians = (value) => (value * Math.PI) / 180;

  function project(coord) {
    const latitude = Math.max(-85, Math.min(85, coord[0]));
    return [RADIUS * radians(coord[1]), RADIUS * Math.log(Math.tan(Math.PI / 4 + radians(latitude) / 2))];
  }

  function distance(a, b) {
    const h = Math.sin(radians(b[0] - a[0]) / 2) ** 2 + Math.cos(radians(a[0])) * Math.cos(radians(b[0])) * Math.sin(radians(b[1] - a[1]) / 2) ** 2;
    return 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
  }

  function buildHeatmap(rides) {
    const counts = new Map();
    const sections = [];
    let samples = 0;
    let usedFiles = 0;
    let ignoredGaps = 0;
    for (const ride of rides) {
      const visited = new Set();
      const radius = TOLERANCE;
      const mark = (coord) => {
        const [x, y] = project(coord);
        // Convert the ground-distance tolerance to Mercator units at this latitude.
        const reach = radius / Math.max(0.1, Math.cos(radians(coord[0])));
        for (let ix = Math.floor((x - reach) / CELL); ix <= Math.floor((x + reach) / CELL); ix++) {
          for (let iy = Math.floor((y - reach) / CELL); iy <= Math.floor((y + reach) / CELL); iy++) {
            if (Math.hypot((ix + 0.5) * CELL - x, (iy + 0.5) * CELL - y) <= reach) visited.add(`${ix},${iy}`);
          }
        }
      };
      let used = false;
      for (const path of ride.paths) {
        let current = [];
        for (let i = 1; i < path.length; i++) {
          const a = path[i - 1],
            b = path[i];
          const length = distance(a, b);
          if (length > MAX_GAP) {
            if (current.length > 1) sections.push(current);
            current = [];
            ignoredGaps++;
            continue;
          }
          if (!length) continue;
          if (!current.length) {
            current.push(a);
            mark(a);
          }
          const steps = Math.ceil(length / STEP);
          for (let step = 1; step <= steps; step++) {
            const fraction = step / steps;
            const deltaLon = ((b[1] - a[1] + 540) % 360) - 180;
            const coord = [a[0] + (b[0] - a[0]) * fraction, ((a[1] + deltaLon * fraction + 540) % 360) - 180];
            if (++samples > MAX_SAMPLES) throw new Error("These files are too large to combine at once. Choose fewer GPX files.");
            current.push(coord);
            mark(coord);
            used = true;
          }
        }
        if (current.length > 1) sections.push(current);
      }
      if (used) usedFiles++;
      // One vote per file at each location, regardless of stops, loops, or point density.
      for (const cell of visited) counts.set(cell, (counts.get(cell) || 0) + 1);
    }
    const bands = new Map();
    let maxRides = 0;
    for (const coords of sections) {
      let currentCount = 0;
      let current = [];
      const save = () => {
        if (current.length < 2) return;
        if (!bands.has(currentCount)) bands.set(currentCount, []);
        bands.get(currentCount).push(current);
      };
      for (let i = 1; i < coords.length; i++) {
        const a = coords[i - 1],
          b = coords[i];
        const deltaLon = ((b[1] - a[1] + 540) % 360) - 180;
        const [x, y] = project([(a[0] + b[0]) / 2, ((a[1] + deltaLon / 2 + 540) % 360) - 180]);
        const count = Math.max(1, counts.get(`${Math.floor(x / CELL)},${Math.floor(y / CELL)}`) || 0);
        maxRides = Math.max(maxRides, count);
        if (count !== currentCount) {
          save();
          currentCount = count;
          current = [coords[i - 1]];
        }
        current.push(coords[i]);
      }
      save();
    }
    return { bands: [...bands].sort((a, b) => a[0] - b[0]).map(([count, paths]) => ({ count, paths })), maxRides, usedFiles, ignoredGaps };
  }

  function heatmapColor(count, maximum) {
    const fraction = maximum > 1 ? Math.log(count) / Math.log(maximum) : 0;
    // One Dark blue, green and red. Stroke width carries the continuous frequency.
    return fraction < 0.25 ? "rgb(97, 175, 239)" : fraction < 0.75 ? "rgb(152, 195, 121)" : "rgb(224, 108, 117)";
  }

  const api = { buildHeatmap, heatmapColor };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else if (typeof window !== "undefined") window.GpxHeatmap = api;
  else
    self.onmessage = (event) => {
      try {
        self.postMessage({ result: buildHeatmap(event.data) });
      } catch (error) {
        self.postMessage({ error: error.message });
      }
    };
})();
