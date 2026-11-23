(() => {
  const el = (id) => document.getElementById(id);
  const canvas = el("map"),
    ctx = canvas.getContext("2d");
  const tiles = new Map(atlas.tiles.map((t) => [t.key, t]));
  const size = atlas.tileMeters;
  let scale = 1,
    offsetX = 0,
    offsetY = 0,
    width = 0,
    height = 0,
    down;
  const dayMs = 86400000;
  el("date").max = atlas.days.length - 1;
  el("date").value = atlas.days.length - 1;
  for (const [index, ride] of atlas.rides.entries()) {
    const option = document.createElement("option");
    option.value = index;
    option.textContent = `${ride.date} • ${ride.file} • ${ride.noveltyPercent.toFixed(0)}% new`;
    el("ride").append(option);
  }
  el("summary").textContent = `${atlas.rides.length} recordings · ${atlas.days.length} riding days · ${atlas.tiles.length} tiles · ${size} m grid`;
  el("notes").textContent =
    `${atlas.method} Forgotten at the final slider position is measured against ${atlas.referenceDate}; earlier positions use that ride date. ${atlas.skipped.length} files skipped. Track locations are personal: keep this report private when appropriate.`;

  function selectedRide() {
    return el("ride").value === "" ? null : atlas.rides[Number(el("ride").value)];
  }
  function state() {
    const date = atlas.days[Number(el("date").value)].date;
    const rides = atlas.rides.filter((r) => r.date <= date);
    const visits = new Map();
    for (const r of rides)
      for (const key of r.tiles) {
        if (!visits.has(key)) visits.set(key, { dates: new Set(), last: r.date });
        visits.get(key).dates.add(r.date);
        visits.get(key).last = r.date;
      }
    return { date, rides, visits, reference: Number(el("date").value) === atlas.days.length - 1 ? atlas.referenceDate : date };
  }
  function position(x, y) {
    return [x * scale + offsetX, -y * scale + offsetY];
  }
  function fit() {
    const visible = atlas.tiles.filter((t) => t.firstDate <= atlas.days[Number(el("date").value)].date);
    let minX = Infinity,
      maxX = -Infinity,
      minY = Infinity,
      maxY = -Infinity;
    for (const t of visible) {
      minX = Math.min(minX, t.x * size);
      maxX = Math.max(maxX, (t.x + 1) * size);
      minY = Math.min(minY, t.y * size);
      maxY = Math.max(maxY, (t.y + 1) * size);
    }
    scale = Math.min((width - 50) / Math.max(size, maxX - minX), (height - 50) / Math.max(size, maxY - minY));
    offsetX = width / 2 - ((minX + maxX) / 2) * scale;
    offsetY = height / 2 + ((minY + maxY) / 2) * scale;
    draw();
  }
  function draw() {
    const { date, rides, visits, reference } = state(),
      ride = selectedRide();
    const selected = new Set(ride?.tiles || []),
      mode = el("mode").value;
    const maxVisits = Math.max(1, ...[...visits.values()].map((v) => v.dates.size));
    el("dateLabel").textContent = date;
    el("legend").textContent = ride
      ? `${ride.file} · ${(ride.distanceMeters / 1000).toFixed(1)} km · ${ride.newTiles}/${ride.visitedTiles} tiles new to that day. Green: new, blue: already known, grey: other territory.`
      : mode === "forgotten"
        ? `Orange: ${atlas.staleDays}+ days without a visit, measured at ${reference}. Pale: recently visited.`
        : mode === "discovery"
          ? "Green: territory first explored on the selected day. Grey: previously known territory."
          : `Darker teal: more distinct visit days (up to ${maxVisits}).`;
    ctx.clearRect(0, 0, width, height);
    for (const t of atlas.tiles) {
      const visit = visits.get(t.key);
      if (!visit) continue;
      let color;
      if (ride) color = selected.has(t.key) ? (t.firstDate === ride.date ? "#40c980" : "#69aedd") : "#cdd7d0";
      else if (mode === "forgotten") color = (Date.parse(reference) - Date.parse(visit.last)) / dayMs >= atlas.staleDays ? "#e89b45" : "#d3ded5";
      else if (mode === "discovery") color = t.firstDate === date ? "#40c980" : "#cdd7d0";
      else color = `hsl(163, 39%, ${85 - (55 * Math.log1p(visit.dates.size)) / Math.log1p(maxVisits)}%)`;
      const [x, y] = position(t.x * size, (t.y + 1) * size);
      if (x > width || x + size * scale < 0 || y > height || y + size * scale < 0) continue;
      ctx.fillStyle = color;
      ctx.fillRect(x, y, size * scale, size * scale);
      if (size * scale > 5) {
        ctx.strokeStyle = "#ffffff55";
        ctx.lineWidth = 0.6;
        ctx.strokeRect(x, y, size * scale, size * scale);
      }
    }
    if (el("tracks").checked) {
      ctx.strokeStyle = ride ? "#172f4f" : "#24483e66";
      ctx.lineWidth = ride ? 1.8 : 0.8;
      for (const r of ride ? [ride] : rides) {
        if (r.date > date) continue;
        ctx.beginPath();
        for (const path of r.paths)
          for (const [i, p] of path.entries()) {
            const [x, y] = position(...p);
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        ctx.stroke();
      }
    }
    ctx.fillStyle = "#183531";
    ctx.font = "12px system-ui";
    ctx.fillText("N ↑", width - 40, 22);
    const metres = 10 ** Math.floor(Math.log10(100 / scale)),
      pixels = metres * scale;
    ctx.fillRect(18, height - 24, pixels, 2);
    ctx.fillText(`${metres >= 1000 ? `${metres / 1000} km` : `${metres} m`} (approx.)`, 18, height - 32);
    drawGrowth();
  }
  function drawGrowth() {
    const graph = el("growth"),
      g = graph.getContext("2d"),
      w = graph.clientWidth,
      h = graph.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    graph.width = w * dpr;
    graph.height = h * dpr;
    g.scale(dpr, dpr);
    const first = Date.parse(atlas.days[0].date),
      span = Math.max(dayMs, Date.parse(atlas.days.at(-1).date) - first);
    const max = atlas.tiles.length,
      chosen = Number(el("date").value);
    g.strokeStyle = "#278565";
    g.lineWidth = 2;
    g.beginPath();
    for (const [i, day] of atlas.days.entries()) {
      const x = 14 + ((Date.parse(day.date) - first) / span) * (w - 28),
        y = h - 25 - (day.totalTiles / max) * (h - 40);
      if (!i) g.moveTo(x, y);
      else g.lineTo(x, y);
    }
    g.stroke();
    const day = atlas.days[chosen],
      x = 14 + ((Date.parse(day.date) - first) / span) * (w - 28),
      y = h - 25 - (day.totalTiles / max) * (h - 40);
    g.fillStyle = "#e59437";
    g.beginPath();
    g.arc(x, y, 5, 0, Math.PI * 2);
    g.fill();
    g.fillStyle = "#183531";
    g.font = "12px system-ui";
    g.fillText(`${day.totalTiles} tiles at ${day.date}`, 14, h - 4);
  }
  function resize() {
    width = canvas.clientWidth;
    height = canvas.clientHeight;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = width * dpr;
    canvas.height = height * dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    fit();
  }
  canvas.addEventListener(
    "wheel",
    (e) => {
      e.preventDefault();
      const rect = canvas.getBoundingClientRect(),
        x = e.clientX - rect.left,
        y = e.clientY - rect.top;
      const next = Math.max(0.00001, Math.min(10, scale * Math.exp(-e.deltaY * 0.001))),
        ratio = next / scale;
      offsetX = x - (x - offsetX) * ratio;
      offsetY = y - (y - offsetY) * ratio;
      scale = next;
      draw();
    },
    { passive: false },
  );
  canvas.addEventListener("pointerdown", (e) => {
    down = { x: e.clientX, y: e.clientY, startX: e.clientX, startY: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", (e) => {
    if (!down) return;
    offsetX += e.clientX - down.x;
    offsetY += e.clientY - down.y;
    down.x = e.clientX;
    down.y = e.clientY;
    draw();
  });
  canvas.addEventListener("pointerup", (e) => {
    if (down && Math.hypot(e.clientX - down.startX, e.clientY - down.startY) < 5) {
      const rect = canvas.getBoundingClientRect(),
        x = (e.clientX - rect.left - offsetX) / scale,
        y = -(e.clientY - rect.top - offsetY) / scale;
      const tile = tiles.get(`${Math.floor(x / size)},${Math.floor(y / size)}`),
        { visits, reference } = state();
      const visit = tile && visits.get(tile.key);
      el("details").textContent = visit
        ? `Tile ${tile.key} · Centre ${tile.center[1].toFixed(5)}, ${tile.center[0].toFixed(5)} · First ${tile.firstDate} · Last ${visit.last} · ${visit.dates.size} visit days · ${(Date.parse(reference) - Date.parse(visit.last)) / dayMs} days since visit`
        : "No recorded visits to this tile by the selected date.";
    }
    down = null;
  });
  canvas.addEventListener("pointercancel", () => {
    down = null;
  });
  for (const id of ["mode", "date", "tracks"]) el(id).addEventListener("input", draw);
  el("ride").addEventListener("change", () => {
    const ride = selectedRide();
    if (ride) el("date").value = atlas.days.findIndex((d) => d.date === ride.date);
    draw();
  });
  el("fit").addEventListener("click", fit);
  window.addEventListener("resize", resize);
  resize();
})();
