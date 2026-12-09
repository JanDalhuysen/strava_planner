window.GpxReplay = (() => {
  const duration = 20000;
  const introEnd = 1500;
  const outroStart = 16800;
  const monthFormat = new Intl.DateTimeFormat("en", { month: "long", timeZone: "UTC" });
  const kmFormat = new Intl.NumberFormat("en", { maximumFractionDigits: 1 });

  function makeRide(gpx, name) {
    const points = GpxCrop.points(gpx.doc);
    let offset = 0;
    const sections = [];
    for (const path of gpx.paths) {
      if (path.length > 1) sections.push({ path, times: points.slice(offset, offset + path.length).map(GpxCrop.pointTime) });
      offset += path.length;
    }
    if (!sections.length) throw new Error("No connected track or route points.");
    const start = sections[0].times.find(Number.isFinite);
    return { name, sections, start, ...GpxPng.rideStats(gpx, name, points) };
  }

  function preparePaths(ride, mapPaths) {
    const timestamps = ride.sections.flatMap(({ times }) => times);
    const first = timestamps[0];
    const elapsed = timestamps.at(-1) - first;
    const timed = elapsed > 0 && timestamps.every((time, index) => Number.isFinite(time) && (index === 0 || time >= timestamps[index - 1]));
    let traversed = 0;
    const outline = new Path2D();
    const sections = mapPaths.map((path, index) => {
      const [x, y] = path[0];
      outline.moveTo(x, y);
      outline.lineTo(x + 0.001, y);
      const at = path.map(([x, y], point) => {
        if (point) {
          outline.lineTo(x, y);
          traversed += Math.hypot(x - path[point - 1][0], y - path[point - 1][1]);
        }
        return timed ? (ride.sections[index].times[point] - first) / elapsed : traversed;
      });
      return { path, at };
    });
    return { ...ride, sections, outline, range: timed ? 1 : traversed };
  }

  function drawActive(ctx, ride, progress) {
    const end = progress * ride.range;
    const outline = new Path2D();
    let head;
    for (const { path, at } of ride.sections) {
      if (at[0] > end) break;
      outline.moveTo(...path[0]);
      head = path[0];
      for (let i = 1; i < path.length; i++) {
        const point = path[i];
        if (at[i] > end) {
          const fraction = (end - at[i - 1]) / (at[i] - at[i - 1]);
          head = [head[0] + (point[0] - head[0]) * fraction, head[1] + (point[1] - head[1]) * fraction];
          outline.lineTo(...head);
          break;
        }
        outline.lineTo(...point);
        head = point;
      }
    }
    ctx.strokeStyle = "#3d190d";
    ctx.lineWidth = 15;
    ctx.stroke(outline);
    ctx.strokeStyle = GpxPng.orange;
    ctx.lineWidth = 7;
    ctx.stroke(outline);
    if (head) {
      ctx.beginPath();
      ctx.arc(...head, 9, 0, Math.PI * 2);
      ctx.fillStyle = "#ffd3a6";
      ctx.fill();
    }
  }

  function create(canvas, input, source = "RIDE REPLAY") {
    if (!input.length) throw new Error("Choose one or more GPX tracks for the replay.");
    const width = 1080;
    const height = 1920;
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext("2d", { alpha: false });
    if (!ctx) throw new Error("Video replay requires browser canvas support.");
    const sorted = [...input].sort((a, b) => (a.date || "9999").localeCompare(b.date || "9999") || (a.start || 0) - (b.start || 0) || a.name.localeCompare(b.name));
    const paths = GpxPng.fitPaths(
      sorted.flatMap(({ sections }) => sections.map(({ path }) => path)),
      { x: 118, y: 496, width: 844, height: 815 },
    );
    let offset = 0;
    const rides = sorted.map((ride) => {
      const result = preparePaths(ride, paths.slice(offset, offset + ride.sections.length));
      offset += ride.sections.length;
      return result;
    });
    const month = sorted[0].date?.slice(0, 7);
    const oneMonth = month && sorted.every(({ date }) => date?.slice(0, 7) === month);
    const title = oneMonth ? monthFormat.format(new Date(month + "-01")).toUpperCase() : "RIDES";
    const year = oneMonth ? month.slice(0, 4) : "";
    const totalKm = kmFormat.format(rides.reduce((sum, ride) => sum + ride.distanceMeters, 0) / 1000);
    const recordedTime = rides.every(({ elapsedMs }) => elapsedMs !== null);
    const totalTime = recordedTime ? GpxPng.formatDuration(rides.reduce((sum, ride) => sum + ride.elapsedMs, 0)) : null;
    const count = rides.length + (rides.length === 1 ? " ride" : " rides");
    const ivory = "#fff6ec";
    const muted = "#bfb1a7";
    const orange = GpxPng.orange;
    const sans = "Arial, sans-serif";
    const mono = "Consolas, monospace";

    function text(target, value, x, y, font, color, maxWidth = 952) {
      target.font = font;
      target.textBaseline = "top";
      target.fillStyle = color;
      target.fillText(value, x, y, maxWidth);
    }

    const backdrop = document.createElement("canvas");
    backdrop.width = width;
    backdrop.height = height;
    const bg = backdrop.getContext("2d", { alpha: false });
    bg.fillStyle = "#121315";
    bg.fillRect(0, 0, width, height);
    const glow = bg.createRadialGradient(925, 120, 20, 925, 120, 1330);
    glow.addColorStop(0, "#452419");
    glow.addColorStop(1, "#13141600");
    bg.fillStyle = glow;
    bg.fillRect(0, 0, width, 1400);
    bg.fillStyle = orange;
    bg.fillRect(64, 95, 38, 8);
    text(bg, (year ? year + "  /  " : "") + source, 120, 80, "700 31px " + mono, orange);
    text(bg, title, 57, 155, "900 118px Arial Black, Arial, sans-serif", ivory);
    text(bg, "IN MOTION", 57, 286, "900 118px Arial Black, Arial, sans-serif", orange);

    bg.fillStyle = "rgba(14, 14, 16, 0.48)";
    bg.fillRect(64, 450, 952, 919);
    bg.strokeStyle = "#343032";
    bg.lineWidth = 1;
    for (let x = 120; x < 1016; x += 80) {
      bg.beginPath();
      bg.moveTo(x, 450);
      bg.lineTo(x, 1369);
      bg.stroke();
    }
    for (let y = 498; y < 1369; y += 80) {
      bg.beginPath();
      bg.moveTo(64, y);
      bg.lineTo(1016, y);
      bg.stroke();
    }
    bg.strokeStyle = "#61504a";
    bg.strokeRect(64, 450, 952, 919);
    bg.lineCap = bg.lineJoin = "round";
    bg.strokeStyle = "#694334";
    bg.lineWidth = 2.25;
    for (const { outline } of rides) bg.stroke(outline);

    function draw(time) {
      time = Math.max(0, Math.min(duration, time));
      const index = ((time - introEnd) / (outroStart - introEnd)) * rides.length;
      const active = Math.floor(index);
      ctx.drawImage(backdrop, 0, 0);
      ctx.lineCap = ctx.lineJoin = "round";
      ctx.save();
      ctx.globalCompositeOperation = "lighter";
      ctx.strokeStyle = "rgba(248, 62, 15, 0.22)";
      ctx.lineWidth = 4.5;
      for (let i = 0; i < Math.min(active, rides.length); i++) ctx.stroke(rides[i].outline);
      ctx.restore();
      if (active >= 0 && active < rides.length) drawActive(ctx, rides[active], index - active);

      ctx.fillStyle = "#583a2c";
      ctx.fillRect(64, 1437, 952, 2);
      ctx.fillStyle = "#372c27";
      ctx.fillRect(64, 1792, 952, 5);
      ctx.fillStyle = orange;
      ctx.fillRect(64, 1792, (952 * time) / duration, 5);
      if (time < introEnd) {
        text(ctx, count.toUpperCase(), 64, 1520, "800 100px " + sans, ivory);
      } else if (time >= outroStart) {
        text(ctx, totalKm + " KM", 58, 1487, "900 145px " + sans, ivory);
        text(ctx, count.toUpperCase() + (totalTime ? "  /  " + totalTime + " ELAPSED" : ""), 67, 1665, "700 40px " + mono, muted);
      } else {
        const ride = rides[active];
        text(ctx, "RIDE " + String(active + 1).padStart(2, "0") + " / " + rides.length, 64, 1473, "700 32px " + mono, orange);
        text(ctx, GpxPng.formatDate(ride.date).toUpperCase(), 64, 1525, "800 74px " + sans, ivory);
        const elapsed = ride.elapsedMs === null ? "" : "  /  " + GpxPng.formatDuration(ride.elapsedMs) + " ELAPSED";
        text(ctx, (ride.distanceMeters / 1000).toFixed(2) + " KM" + elapsed, 68, 1648, "700 38px " + mono, muted);
      }
    }

    return { draw, count: rides.length, filename: (oneMonth ? month + "-" : "") + "rides-in-motion" };
  }

  const videoFormat = () =>
    typeof MediaRecorder === "function" &&
    typeof HTMLCanvasElement.prototype.captureStream === "function" &&
    ["video/mp4;codecs=avc1.42002a", "video/webm;codecs=vp9", "video/webm;codecs=vp8"].find((type) => MediaRecorder.isTypeSupported(type));

  async function record(canvas, replay, type, update, signal) {
    replay.draw(0);
    const stream = canvas.captureStream(30);
    let frame;
    let stop;
    try {
      const recorder = new MediaRecorder(stream, { mimeType: type, videoBitsPerSecond: 7000000 });
      const chunks = [];
      const recorded = new Promise((resolve, reject) => {
        recorder.ondataavailable = ({ data }) => {
          if (data.size) chunks.push(data);
        };
        recorder.onerror = () => reject(new Error("The browser could not record the replay."));
        recorder.onstop = () => resolve(new Blob(chunks, { type: recorder.mimeType }));
      });
      stop = () => {
        cancelAnimationFrame(frame);
        if (recorder.state !== "inactive") recorder.stop();
      };
      signal.addEventListener("abort", stop, { once: true });
      recorder.start();
      const begin = performance.now();
      function tick(now) {
        const time = Math.min(duration, now - begin);
        replay.draw(time);
        update(time);
        if (time >= duration) stop();
        else frame = requestAnimationFrame(tick);
      }
      frame = requestAnimationFrame(tick);
      const blob = await recorded;
      signal.throwIfAborted();
      if (!blob.size) throw new Error("The browser produced an empty video.");
      return blob;
    } finally {
      if (stop) signal.removeEventListener("abort", stop);
      cancelAnimationFrame(frame);
      for (const track of stream.getTracks()) track.stop();
    }
  }

  function bind(parse, download) {
    const get = (id) => document.getElementById(id);
    const dialog = get("ride-replay");
    const month = get("replay-month");
    const load = get("btn-load-replay");
    const choose = get("btn-choose-replay");
    const files = get("replay-files");
    const canvas = get("replay-canvas");
    const player = get("replay-player");
    const position = get("replay-time");
    const play = get("btn-play-replay");
    const save = get("btn-download-replay");
    const status = get("replay-status");
    const type = videoFormat();
    let replay;
    let frame;
    let busy;
    let time = 0;

    function pause() {
      cancelAnimationFrame(frame);
      frame = undefined;
      play.textContent = "Play";
    }

    function seek(next) {
      time = next;
      position.value = String(time);
      replay.draw(time);
    }

    function enable(active) {
      for (const control of [month, load, choose]) control.disabled = active;
      play.disabled = position.disabled = active;
      save.disabled = active || !type;
    }

    async function loadRides(localFiles) {
      if (busy) return;
      pause();
      const work = new AbortController();
      busy = work;
      enable(true);
      status.textContent = "Reading GPX tracks…";
      const signal = work.signal;
      try {
        let selected = localFiles;
        if (!selected) {
          if (!month.value) throw new Error("Choose a month first.");
          const response = await fetch("/api/gpx/files", { signal, cache: "no-store" });
          if (!response.ok) throw new Error("Could not list downloaded rides.");
          selected = (await response.json()).filter((name) => name.startsWith(month.value + "-"));
        }
        if (!selected.length) throw new Error("No GPX files found for this selection.");
        const rides = [];
        const skipped = [];
        for (const file of selected) {
          const name = typeof file === "string" ? file : file.name;
          try {
            signal.throwIfAborted();
            let xml;
            if (typeof file === "string") {
              const response = await fetch("/api/gpx/files/" + encodeURIComponent(name), { signal });
              if (!response.ok) throw new Error("Could not read GPX file.");
              xml = await response.text();
            } else {
              if (file.size > 20 * 1024 * 1024) throw new Error("GPX file exceeds 20 MB.");
              xml = await file.text();
            }
            rides.push(makeRide(parse(xml), name));
          } catch (error) {
            signal.throwIfAborted();
            skipped.push(name + " (" + error.message + ")");
          }
        }
        signal.throwIfAborted();
        if (!rides.length) throw new Error("No usable GPX tracks. " + skipped[0]);
        replay = create(canvas, rides);
        seek(0);
        for (const item of [canvas, player]) item.classList.remove("hidden");
        status.textContent =
          replay.count +
          (replay.count === 1 ? " ride loaded. " : " rides loaded. ") +
          (skipped.length ? skipped.length + " skipped, including " + skipped[0] + ". " : "") +
          (type ? "20-second portrait replay." : "Video export is unavailable in this browser.");
      } catch (error) {
        if (!signal.aborted) status.textContent = error.message;
      } finally {
        if (busy === work) {
          busy = null;
          enable(false);
        }
      }
    }

    get("btn-open-replay").addEventListener("click", () => {
      if (!month.value) {
        const now = new Date();
        const last = new Date(now.getFullYear(), now.getMonth() - 1, 1);
        month.value = last.getFullYear() + "-" + String(last.getMonth() + 1).padStart(2, "0");
      }
      status.textContent = "Choose a month or select GPX files.";
      dialog.showModal();
    });
    load.addEventListener("click", () => loadRides());
    choose.addEventListener("click", () => files.click());
    files.addEventListener("change", () => {
      const selected = Array.from(files.files);
      files.value = "";
      if (selected.length) loadRides(selected);
    });
    position.addEventListener("input", () => {
      pause();
      seek(Number(position.value));
    });
    play.addEventListener("click", () => {
      if (frame !== undefined) return pause();
      if (time >= duration) seek(0);
      const begin = performance.now() - time;
      play.textContent = "Pause";
      function step(now) {
        seek(Math.min(now - begin, duration));
        if (time >= duration) pause();
        else frame = requestAnimationFrame(step);
      }
      frame = requestAnimationFrame(step);
    });
    save.addEventListener("click", async () => {
      if (!replay || !type || busy) return;
      pause();
      const work = new AbortController();
      busy = work;
      enable(true);
      status.textContent = "Recording for 20 seconds. Keep this tab visible.";
      const update = (next) => {
        time = next;
        position.value = String(time);
      };
      try {
        const video = await record(canvas, replay, type, update, work.signal);
        const extension = video.type.includes("mp4") ? ".mp4" : ".webm";
        download(video, replay.filename + extension);
        status.textContent = "Replay video downloaded.";
      } catch (error) {
        if (!work.signal.aborted) status.textContent = error.message;
      } finally {
        if (busy === work) {
          busy = null;
          enable(false);
        }
      }
    });
    dialog.addEventListener("close", () => {
      pause();
      busy?.abort();
      busy = null;
      replay = null;
      for (const item of [canvas, player]) item.classList.add("hidden");
      canvas.width = canvas.height = 1;
      enable(false);
    });
  }

  return { bind, create, duration, makeRide };
})();
