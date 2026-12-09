window.GpxPng = (() => {
  const orange = "#ff6428";
  const font = "system-ui, sans-serif";

  function localCalendarDate(timestamp) {
    const date = new Date(timestamp);
    const month = String(date.getMonth() + 1).padStart(2, "0");
    const day = String(date.getDate()).padStart(2, "0");
    return date.getFullYear() + "-" + month + "-" + day;
  }

  function rideStats(gpx, filename, points = GpxCrop.points(gpx.doc)) {
    const root = gpx.doc.documentElement;
    let first;
    let last;
    let timedPoints = 0;
    for (const point of points) {
      const time = GpxCrop.pointTime(point);
      if (!Number.isFinite(time)) continue;
      first ??= time;
      last = time;
      timedPoints++;
    }

    const namedDate = filename.match(/^(\d{4}-\d{2}-\d{2})_\d+\.gpx$/i)?.[1];
    const validNamedDate = namedDate && Number.isFinite(Date.parse(namedDate)) && new Date(namedDate).toISOString().slice(0, 10) === namedDate;
    const metadata = Array.from(root.children).find((node) => node.localName === "metadata" && node.namespaceURI === root.namespaceURI);
    const metadataTime = GpxCrop.pointTime(metadata);
    const dateTime = first ?? (Number.isFinite(metadataTime) ? metadataTime : GpxCrop.pointTime(root));
    return {
      distanceMeters: gpx.distanceMeters,
      elapsedMs: timedPoints >= 2 && last >= first ? last - first : null,
      date: validNamedDate ? namedDate : Number.isFinite(dateTime) ? localCalendarDate(dateTime) : null,
    };
  }

  function formatDate(date, includeYear = true) {
    if (!date) return "Date unavailable";
    return new Intl.DateTimeFormat("en-GB", {
      day: "2-digit",
      month: "short",
      year: includeYear ? "numeric" : undefined,
      timeZone: "UTC",
    }).format(new Date(date));
  }

  function formatDuration(elapsedMs) {
    if (elapsedMs === null) return "Unavailable";
    const seconds = Math.floor(elapsedMs / 1000);
    const hours = Math.floor(seconds / 3600);
    const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, "0");
    return hours + ":" + minutes + ":" + String(seconds % 60).padStart(2, "0");
  }

  function fitPaths(paths, { x, y, width, height }) {
    const sections = paths.filter((path) => path.length > 1);
    if (!sections.length) throw new Error("Open a GPX with at least two connected points to export an outline.");

    const origin = sections[0][0][1];
    let west = Infinity;
    let east = -Infinity;
    let south = Infinity;
    let north = -Infinity;
    const projected = sections.map((section) => {
      let longitude = origin;
      return section.map(([lat, lon]) => {
        // Unwrap across the date line while retaining separate paths.
        longitude = lon + 360 * Math.round((longitude - lon) / 360);
        west = Math.min(west, longitude);
        east = Math.max(east, longitude);
        south = Math.min(south, lat);
        north = Math.max(north, lat);
        return [lat, longitude];
      });
    });
    const longitudeFactor = Math.max(Math.cos(((north + south) * Math.PI) / 360), 1e-6);
    const centerLon = (west + east) / 2;
    const centerLat = (north + south) / 2;
    const scale = Math.min(width / ((east - west) * longitudeFactor), height / (north - south));
    const centerX = x + width / 2;
    const centerY = y + height / 2;
    const fitScale = Number.isFinite(scale) ? scale : 0;
    return projected.map((section) => section.map(([lat, lon]) => [centerX + (lon - centerLon) * longitudeFactor * fitScale, centerY - (lat - centerLat) * fitScale]));
  }

  function drawOutline(ctx, paths, bounds, lineWidth, outlineWidth = 0) {
    ctx.save();
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    const outline = new Path2D();
    for (const section of fitPaths(paths, bounds)) {
      const [x, y] = section[0];
      outline.moveTo(x, y);
      outline.lineTo(x + 0.001, y);
      for (let i = 1; i < section.length; i++) outline.lineTo(...section[i]);
    }
    if (outlineWidth) {
      ctx.strokeStyle = "#24170f";
      ctx.lineWidth = lineWidth + 2 * outlineWidth;
      ctx.stroke(outline);
    }
    ctx.strokeStyle = orange;
    ctx.lineWidth = lineWidth;
    ctx.stroke(outline);
    ctx.restore();
  }

  function render(gpx, filename, points) {
    const canvas = document.createElement("canvas");
    canvas.width = canvas.height = 1200;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("PNG export requires browser canvas support.");

    const { distanceMeters, elapsedMs, date } = rideStats(gpx, filename, points);
    drawOutline(ctx, gpx.paths, { x: 94, y: 84, width: 1012, height: 750 }, 13, 3);
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.lineJoin = "round";
    ctx.strokeStyle = "#24170f";
    const caption = (text, x, y, size, color, maxWidth) => {
      ctx.font = "700 " + size + "px " + font;
      ctx.lineWidth = Math.max(4, size / 11);
      ctx.strokeText(text, x, y, maxWidth);
      ctx.fillStyle = color;
      ctx.fillText(text, x, y, maxWidth);
    };
    caption(formatDate(date).toUpperCase(), 600, 906, 38, orange, 490);
    caption((distanceMeters / 1000).toFixed(2) + " km", 330, 1000, 76, "#fff9f4", 445);
    caption(formatDuration(elapsedMs), 870, 1000, 76, "#fff9f4", 445);
    caption("DISTANCE", 330, 1068, 30, "#fff9f4", 220);
    caption("ELAPSED", 870, 1068, 30, "#fff9f4", 220);

    return encode(canvas);
  }

  function encode(canvas) {
    return new Promise((resolve, reject) => {
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("The PNG could not be created."))), "image/png");
    });
  }

  return { drawOutline, encode, fitPaths, formatDate, formatDuration, orange, render, rideStats };
})();
