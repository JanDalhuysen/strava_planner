// Application State
const state = {
  cityKey: null,
  cityName: "",
  cityBbox: null,
  ways: [], // All roads in the city
  segments: [], // [{ name, startNode, endNode, coords, distance, path }]
  routeLegs: [], // Stitched legs of the generated route
  elevationMarker: null,
  plannerMode: "segments",
  routePoints: [], // [{ node, connection }] with no connection for the first point

  // Selection state when drawing a segment
  isDrawing: false,
  drawStep: "start", // 'start' or 'end'
  tempStartNode: null,
  tempEndNode: null,
  tempPathCoords: [],
  tempPathNodes: [],
  tempDistance: 0,

  // Map layers
  roadsLayerGroup: null,
  segmentsLayerGroup: null,
  routeLayerGroup: null,
  pointRouteLayerGroup: null,
  tempLayerGroup: null,
  gpxLayerGroup: null,
  gpxBounds: null,
  openedGpx: null,
  gpxCropStart: 0,
  gpxCropEnd: 0,
  heatmapLayerGroup: null,
  heatmapData: null,
  heatmapBounds: null,

  // Map markers
  startMarker: null,
  endMarker: null,
};

let map;
let routeRevision = 0;
let segmentDrawRevision = 0;
let pointRouteQueue = { tail: Promise.resolve(), pending: 0 };

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[char]);
}

function invalidateRoute() {
  routeRevision++;
  state.routeLegs = [];
  if (state.elevationMarker) {
    state.elevationMarker.remove();
    state.elevationMarker = null;
  }
  state.routeLayerGroup.clearLayers();
  document.getElementById("section-results").classList.add("hidden");
  drawAllSegments();
}

// Initialize the Application
document.addEventListener("DOMContentLoaded", () => {
  // Initialize Lucide Icons
  lucide.createIcons();

  // Initialize Map
  initMap();
  setupNavigation();
  setupMapStyle();

  // Bind UI Events
  setupEventListeners();
  const openPostcard = GpxPostcard.bind(downloadGpxViewerFile);
  document.getElementById("btn-open-postcard").addEventListener("click", () => openPostcard(state.openedGpx));
  GpxReplay.bind(parseGpxFile, downloadGpxViewerFile);
  loadCachedCities();
  loadDownloadedGpx();
});

function setupNavigation() {
  const sidebar = document.querySelector(".sidebar");
  const links = [...sidebar.querySelectorAll(".shortcuts a")];
  const sections = links.map((link) => document.querySelector(link.hash));
  function update() {
    const bottom = sidebar.scrollTop + sidebar.clientHeight >= sidebar.scrollHeight - 1;
    let active = Math.max(
      0,
      sections.findLastIndex((section) => section.offsetTop <= sidebar.scrollTop + 55),
    );
    if (bottom && sidebar.scrollTop > 0) {
      const target = links.findIndex((link) => link.hash === location.hash);
      active = target >= 0 && sections[target].offsetTop >= sidebar.scrollTop + 47 ? target : links.length - 1;
    }
    links.forEach((link, index) => {
      if (index === active) link.setAttribute("aria-current", "location");
      else link.removeAttribute("aria-current");
    });
  }
  sidebar.addEventListener("scroll", update);
  window.addEventListener("hashchange", update);
  new ResizeObserver(update).observe(sidebar);
  update();
}

function setupMapStyle() {
  const styles = document.querySelectorAll("[data-map]");
  for (const button of styles) {
    button.addEventListener("click", () => {
      map.getContainer().classList.toggle("original", button.dataset.map === "original");
      for (const option of styles) option.setAttribute("aria-pressed", String(option === button));
    });
  }
}

// Initialize Leaflet Map
function initMap() {
  map = L.map("map", {
    zoomControl: true,
    attributionControl: true,
  }).setView([-33.96, 18.83], 12);

  // Standard OSM tiles. The visual filter never affects GPS or routing layers.
  L.tileLayer("https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png", {
    attribution: '&copy; <a href="https://www.openstreetmap.org/copyright">OpenStreetMap</a> contributors',
    maxZoom: 19,
  }).addTo(map);

  // Create layer groups to manage layers easily
  state.roadsLayerGroup = L.layerGroup().addTo(map);
  state.segmentsLayerGroup = L.layerGroup().addTo(map);
  state.routeLayerGroup = L.layerGroup().addTo(map);
  state.pointRouteLayerGroup = L.layerGroup();
  state.tempLayerGroup = L.layerGroup().addTo(map);
  state.gpxLayerGroup = L.layerGroup().addTo(map);
  state.heatmapLayerGroup = L.layerGroup().addTo(map);
}

// Bind UI event listeners
function setupEventListeners() {
  document.getElementById("btn-load-heatmap").addEventListener("click", () => loadHeatmap());
  const heatmapInput = document.getElementById("heatmap-file-input");
  document.getElementById("btn-browse-heatmap").addEventListener("click", () => heatmapInput.click());
  heatmapInput.addEventListener("change", async () => {
    const files = Array.from(heatmapInput.files);
    if (files.length) await loadHeatmap(files);
    heatmapInput.value = "";
  });
  document.getElementById("heatmap-visible").addEventListener("change", renderHeatmap);
  document.getElementById("btn-zoom-heatmap").addEventListener("click", () => {
    if (state.heatmapBounds) map.fitBounds(state.heatmapBounds, { padding: [35, 35], maxZoom: 16 });
  });
  document.getElementById("btn-clear-heatmap").addEventListener("click", () => {
    state.heatmapLayerGroup.clearLayers();
    state.heatmapData = null;
    state.heatmapBounds = null;
    document.getElementById("heatmap-details").classList.add("hidden");
    document.getElementById("heatmap-status").textContent = "Heatmap cleared. Load GPX files to build it again.";
  });
  const gpxInput = document.getElementById("gpx-file-input");
  document.getElementById("btn-browse-gpx").addEventListener("click", () => gpxInput.click());
  document.getElementById("btn-refresh-gpx").addEventListener("click", loadDownloadedGpx);
  document.getElementById("downloaded-gpx-select").addEventListener("change", (event) => {
    document.getElementById("btn-open-downloaded-gpx").disabled = !event.target.value;
  });
  document.getElementById("btn-open-downloaded-gpx").addEventListener("click", () => {
    const name = document.getElementById("downloaded-gpx-select").value;
    if (name) openGpx(name);
  });
  gpxInput.addEventListener("change", async () => {
    const file = gpxInput.files[0];
    if (file) await openGpx(file.name, file);
    gpxInput.value = "";
  });
  document.getElementById("btn-zoom-gpx").addEventListener("click", () => {
    if (state.gpxBounds) map.fitBounds(state.gpxBounds, { padding: [35, 35], maxZoom: 16 });
  });
  document.getElementById("btn-clear-gpx").addEventListener("click", () => {
    state.gpxLayerGroup.clearLayers();
    state.gpxBounds = null;
    state.openedGpx = null;
    document.getElementById("gpx-details").classList.add("hidden");
    document.getElementById("gpx-open-status").textContent = "Track cleared. Open another GPX file to view it.";
  });
  for (const edge of ["start", "end"]) {
    for (const suffix of ["", "-number"]) {
      document.getElementById(`gpx-crop-${edge}${suffix}`).addEventListener("input", (event) => {
        if (!state.openedGpx || event.target.value === "") return;
        const count = state.openedGpx.points.length;
        const value = Number(event.target.value) - 1;
        if (!Number.isInteger(value)) return;
        if (edge === "start") state.gpxCropStart = Math.max(0, Math.min(state.gpxCropEnd - 1, value));
        else state.gpxCropEnd = Math.min(count - 1, Math.max(state.gpxCropStart + 1, value));
        updateGpxCrop();
      });
      document.getElementById(`gpx-crop-${edge}${suffix}`).addEventListener("change", () => {
        if (state.openedGpx) updateGpxCrop();
      });
    }
  }
  document.getElementById("btn-reset-gpx-crop").addEventListener("click", () => {
    if (!state.openedGpx) return;
    state.gpxCropStart = 0;
    state.gpxCropEnd = state.openedGpx.points.length - 1;
    updateGpxCrop();
  });
  document.getElementById("btn-save-gpx-crop").addEventListener("click", saveGpxCrop);
  document.getElementById("btn-download-gpx-png").addEventListener("click", saveGpxPng);
  const citySearchInput = document.getElementById("city-search-input");
  const citySearchBtn = document.getElementById("city-search-btn");
  const searchResults = document.getElementById("search-results");
  const cachedCitySelect = document.getElementById("cached-city-select");

  citySearchBtn.addEventListener("click", performCitySearch);
  citySearchInput.addEventListener("keydown", (e) => {
    if (e.key === "Enter") performCitySearch();
  });
  cachedCitySelect.addEventListener("change", () => {
    const city = cachedCitySelect.selectedOptions[0]?.city;
    if (city) selectCity(city, true);
  });

  document.addEventListener("click", (e) => {
    if (!citySearchInput.contains(e.target) && !searchResults.contains(e.target)) {
      searchResults.classList.add("hidden");
    }
  });

  const btnDrawSegment = document.getElementById("btn-draw-segment");
  const btnCancelDraw = document.getElementById("btn-cancel-draw");

  btnDrawSegment.addEventListener("click", startSegmentDrawing);
  btnCancelDraw.addEventListener("click", cancelSegmentDrawing);
  document.getElementById("planner-mode").addEventListener("change", (event) => setPlannerMode(event.target.value));
  document.getElementById("btn-undo-route-point").addEventListener("click", () => {
    state.routePoints.pop();
    renderPointRoute();
  });
  document.getElementById("btn-clear-point-route").addEventListener("click", clearPointRoute);
  document.getElementById("btn-download-point-gpx").addEventListener("click", () => downloadGPX(pointRouteLegs()));
  document.getElementById("btn-download-point-svg").addEventListener("click", () => downloadSVG(pointRouteLegs()));

  map.on("click", handleMapClick);

  const restSlider = document.getElementById("rest-distance");
  const restSliderVal = document.getElementById("rest-distance-val");
  restSlider.addEventListener("input", (e) => {
    restSliderVal.textContent = parseFloat(e.target.value).toFixed(1);
    invalidateRoute();
  });

  const btnGenerateRoute = document.getElementById("btn-generate-route");
  btnGenerateRoute.addEventListener("click", () => generateRoute());
  document.getElementById("btn-fetch-elevation").addEventListener("click", () => generateRoute({ fillElevation: true }));

  document.getElementById("btn-download-gpx").addEventListener("click", () => downloadGPX());
  document.getElementById("btn-download-svg").addEventListener("click", () => downloadSVG());
  document.getElementById("elevation-online").addEventListener("change", invalidateRoute);
  document.getElementById("gradient-colours").addEventListener("change", () => {
    if (state.routeLegs.length) renderRoute(state.routeLegs);
  });
}

async function loadDownloadedGpx() {
  const select = document.getElementById("downloaded-gpx-select");
  const previous = select.value;
  const refresh = document.getElementById("btn-refresh-gpx");
  refresh.disabled = true;
  try {
    const response = await fetch("/api/gpx/files", { cache: "no-store" });
    if (!response.ok) throw new Error("Could not load downloaded GPX files.");
    const files = await response.json();
    select.replaceChildren();
    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = files.length ? "Select a downloaded GPX..." : "No downloaded GPX files yet";
    select.appendChild(placeholder);
    for (const name of files) {
      const option = document.createElement("option");
      option.value = name;
      option.textContent = name;
      select.appendChild(option);
    }
    if (files.includes(previous)) select.value = previous;
  } catch (error) {
    select.replaceChildren();
    const option = document.createElement("option");
    option.value = "";
    option.textContent = "Downloaded files unavailable";
    select.appendChild(option);
    document.getElementById("gpx-open-status").textContent = `${error.message} You can still browse your computer.`;
  } finally {
    refresh.disabled = false;
    document.getElementById("btn-open-downloaded-gpx").disabled = !select.value;
  }
}

function calculateHeatmap(rides) {
  return new Promise((resolve, reject) => {
    const worker = new Worker("/js/heatmap.js");
    worker.onmessage = (event) => {
      worker.terminate();
      if (event.data.error) reject(new Error(event.data.error));
      else resolve(event.data.result);
    };
    worker.onerror = () => {
      worker.terminate();
      reject(new Error("Could not calculate the heatmap."));
    };
    worker.postMessage(rides);
  });
}

async function loadHeatmap(localFiles) {
  const controls = Array.from(document.querySelectorAll("#section-heatmap button, #section-heatmap input"));
  const status = document.getElementById("heatmap-status");
  controls.forEach((control) => (control.disabled = true));
  setLoading(true, "Loading GPX files for your heatmap...");
  try {
    let files = localFiles;
    if (!files) {
      const response = await fetch("/api/gpx/files", { cache: "no-store" });
      if (!response.ok) throw new Error("Could not load downloaded GPX files.");
      files = await response.json();
    }
    if (!files.length) throw new Error("No downloaded GPX files yet. Download rides or choose GPX files from your computer.");
    const rides = [],
      skipped = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      const name = typeof file === "string" ? file : file.name;
      status.textContent = `Reading ${i + 1} of ${files.length}: ${name}`;
      document.getElementById("loading-text").textContent = `Reading GPX ${i + 1} of ${files.length}...`;
      try {
        if (!/\.gpx$/i.test(name)) throw new Error("Not a GPX file");
        let xml;
        if (typeof file !== "string") {
          if (file.size > 20 * 1024 * 1024) throw new Error("File exceeds 20 MB");
          xml = await file.text();
        } else {
          const response = await fetch(`/api/gpx/files/${encodeURIComponent(name)}`);
          if (!response.ok) throw new Error((await response.json()).error || "File could not be read");
          xml = await response.text();
        }
        const parsed = parseGpxFile(xml);
        if (!parsed.paths.some((coords) => coords.length > 1)) throw new Error("No track or route lines");
        rides.push({ paths: parsed.paths });
      } catch (error) {
        skipped.push(`${name}: ${error.message}`);
      }
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    if (!rides.length) throw new Error(`No usable GPX tracks found. ${skipped.join("; ")}`);
    status.textContent = "Calculating ride frequency...";
    document.getElementById("loading-text").textContent = "Calculating ride frequency...";
    const data = await calculateHeatmap(rides);
    if (!data.bands.length) throw new Error("No connected track stretches found in these GPX files.");
    state.heatmapData = data;
    document.getElementById("heatmap-visible").checked = true;
    renderHeatmap();
    map.fitBounds(state.heatmapBounds, { padding: [35, 35], maxZoom: 16 });
    document.getElementById("heatmap-max-rides").textContent = `${data.maxRides} ride${data.maxRides === 1 ? "" : "s"}`;
    const steps = Math.min(7, data.maxRides);
    document.querySelector(".heatmap-scale").replaceChildren(
      ...Array.from({ length: steps }, (_, index) => {
        const count = 1 + Math.round(((data.maxRides - 1) * index) / Math.max(1, steps - 1));
        const sample = document.createElement("span");
        sample.style.background = GpxHeatmap.heatmapColor(count, data.maxRides);
        sample.style.height = heatmapWidth(count, data.maxRides) + "px";
        sample.title = String(count);
        return sample;
      }),
    );
    document.getElementById("heatmap-details").classList.remove("hidden");
    status.textContent = `${data.usedFiles} GPX files combined. Most frequent stretch: ${data.maxRides} rides.${data.ignoredGaps ? ` ${data.ignoredGaps} large GPS gaps excluded.` : ""}${skipped.length ? ` ${skipped.length} files skipped. ${skipped.join("; ")}` : ""}`;
  } catch (error) {
    status.textContent = error.message;
    showToast(error.message, true);
  } finally {
    setLoading(false);
    controls.forEach((control) => (control.disabled = false));
  }
}

function heatmapWidth(count, maximum) {
  return maximum > 1 ? 3 + (5 * Math.log(count)) / Math.log(maximum) : 3;
}

function renderHeatmap() {
  state.heatmapLayerGroup.clearLayers();
  const data = state.heatmapData;
  if (!data || !document.getElementById("heatmap-visible").checked) return;
  const bounds = L.latLngBounds();
  const renderer = L.canvas({ padding: 0.2 });
  // Draw wider bands last, with full opacity so duplicate GPS points do not
  // change intensity. This layer remains independent of the planner and GPX viewer.
  for (const band of data.bands) {
    for (const coords of band.paths) {
      coords.forEach((coord) => bounds.extend(coord));
      L.polyline(coords, {
        color: GpxHeatmap.heatmapColor(band.count, data.maxRides),
        weight: heatmapWidth(band.count, data.maxRides),
        opacity: 1,
        lineCap: "round",
        interactive: false,
        renderer,
      }).addTo(state.heatmapLayerGroup);
    }
  }
  state.heatmapBounds = bounds;
}

function parseGpxFile(xml) {
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Error("GPX files with DTDs or entities are not supported.");
  const doc = new DOMParser().parseFromString(xml, "application/xml");
  if (doc.getElementsByTagName("parsererror").length || doc.documentElement.localName !== "gpx") {
    throw new Error("This file is not valid GPX XML.");
  }
  const namespace = doc.documentElement.namespaceURI;
  const elements = (name) => Array.from(doc.getElementsByTagNameNS(namespace || "", name));
  const point = (element) => {
    const coordinate = (name, maximum) => {
      const value = element.getAttribute(name);
      const number = typeof value === "string" && /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim()) ? Number(value) : NaN;
      if (!Number.isFinite(number) || Math.abs(number) > maximum) throw new Error("The GPX file contains an invalid coordinate.");
      return number;
    };
    return [coordinate("lat", 90), coordinate("lon", 180)];
  };
  const paths = [];
  for (const [container, child] of [
    ["trkseg", "trkpt"],
    ["rte", "rtept"],
  ]) {
    for (const segment of elements(container)) {
      const coords = Array.from(segment.children)
        .filter((el) => el.localName === child && el.namespaceURI === namespace)
        .map(point);
      if (coords.length) paths.push(coords);
    }
  }
  const waypoints = elements("wpt").map(point);
  const pointCount = paths.reduce((total, coords) => total + coords.length, waypoints.length);
  if (!pointCount) throw new Error("No track, route, or waypoint coordinates were found in this GPX file.");
  if (pointCount > 100000) throw new Error("Please choose a GPX file with 100,000 points or fewer.");
  return { paths, waypoints, pointCount, distanceMeters: gpxPathDistance(paths), doc };
}

function gpxPathDistance(paths) {
  let distanceMeters = 0;
  const radians = (value) => (value * Math.PI) / 180;
  for (const coords of paths) {
    for (let i = 1; i < coords.length; i++) {
      const a = coords[i - 1],
        b = coords[i];
      const h = Math.sin(radians(b[0] - a[0]) / 2) ** 2 + Math.cos(radians(a[0])) * Math.cos(radians(b[0])) * Math.sin(radians(b[1] - a[1]) / 2) ** 2;
      distanceMeters += 6371000 * 2 * Math.asin(Math.sqrt(Math.min(1, h)));
    }
  }
  return distanceMeters;
}

function drawOpenedGpx(gpx, backgroundPaths = []) {
  const bounds = L.latLngBounds();
  state.gpxLayerGroup.clearLayers();
  const renderer = L.canvas();
  for (const coords of backgroundPaths) L.polyline(coords, { color: "#abb2bf", weight: 2, opacity: 0.4, interactive: false, renderer }).addTo(state.gpxLayerGroup);
  for (const coords of gpx.paths) {
    coords.forEach((coord) => bounds.extend(coord));
    L.polyline(coords, { color: "#c678dd", weight: 4, opacity: 0.9, interactive: false, renderer }).addTo(state.gpxLayerGroup);
  }
  for (const coord of gpx.waypoints) {
    bounds.extend(coord);
    L.circleMarker(coord, { color: "#c678dd", radius: 5, interactive: false }).addTo(state.gpxLayerGroup);
  }
  const first = gpx.paths.find((coords) => coords.length)?.[0];
  const last = gpx.paths.at(-1)?.at(-1);
  if (first)
    for (const [coord, label, color] of [
      [first, "GPX start", "#98c379"],
      [last, "GPX end", "#e06c75"],
    ]) {
      L.circleMarker(coord, { radius: 6, color, fillOpacity: 1, bubblingMouseEvents: false }).bindTooltip(label).addTo(state.gpxLayerGroup);
    }
  state.gpxBounds = bounds;
}

function updateGpxCrop() {
  const opened = state.openedGpx;
  if (!opened || opened.points.length < 2) return;
  const start = state.gpxCropStart,
    end = state.gpxCropEnd;
  for (const [edge, value, min, max] of [
    ["start", start + 1, 1, end],
    ["end", end + 1, start + 2, opened.points.length],
  ]) {
    for (const suffix of ["", "-number"]) {
      const input = document.getElementById(`gpx-crop-${edge}${suffix}`);
      input.min = min;
      input.max = max;
      input.value = value;
    }
  }
  const ns = opened.gpx.doc.documentElement.namespaceURI;
  const timeAt = (index) => {
    const time = Array.from(opened.points[index].children).find((el) => el.namespaceURI === ns && el.localName === "time")?.textContent;
    const parsed = time ? Date.parse(time) : NaN;
    return Number.isFinite(parsed) ? parsed : null;
  };
  const startTime = timeAt(start),
    endTime = timeAt(end);
  for (const [edge, time] of [
    ["start", startTime],
    ["end", endTime],
  ]) {
    document.getElementById(`gpx-crop-${edge}-time`).textContent = time === null ? "No timestamp" : new Date(time).toISOString().replace("T", " ").replace(".000Z", " UTC");
  }
  let offset = 0;
  const paths = opened.gpx.paths.flatMap((coords) => {
    const selected = coords.slice(Math.max(0, start - offset), Math.max(0, Math.min(coords.length, end + 1 - offset)));
    offset += coords.length;
    return selected.length ? [selected] : [];
  });
  const meters = gpxPathDistance(paths);
  const duration = startTime !== null && endTime !== null && endTime >= startTime ? ` · ${((endTime - startTime) / 60000).toFixed(2)} min elapsed` : "";
  document.getElementById("gpx-crop-summary").textContent =
    `Keep ${(end - start + 1).toLocaleString()} / ${opened.points.length.toLocaleString()} points · ${(meters / 1000).toFixed(2)} km${duration}`;
  const changed = start > 0 || end < opened.points.length - 1;
  drawOpenedGpx({ paths, waypoints: opened.gpx.waypoints }, changed ? opened.gpx.paths : []);
}

function saveGpxCrop() {
  if (!state.openedGpx) return;
  try {
    const xml = GpxCrop.crop(state.openedGpx.gpx.doc, state.gpxCropStart, state.gpxCropEnd);
    downloadGpxViewerFile(new Blob([xml], { type: "application/gpx+xml;charset=utf-8" }), state.openedGpx.name.replace(/\.gpx$/i, "") + "_cropped.gpx");
    document.getElementById("gpx-open-status").textContent = "Cropped GPX downloaded. The original file is unchanged.";
  } catch (error) {
    showToast(error.message, true);
  }
}

function downloadGpxViewerFile(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

async function saveGpxPng() {
  const opened = state.openedGpx;
  if (!opened) return;
  const button = document.getElementById("btn-download-gpx-png");
  button.disabled = true;
  try {
    const blob = await GpxPng.render(opened.gpx, opened.name, opened.points);
    downloadGpxViewerFile(blob, opened.name.replace(/\.gpx$/i, "") + ".png");
    showToast("Ride PNG downloaded.");
  } catch (error) {
    showToast(error.message, true);
  } finally {
    if (state.openedGpx === opened) button.disabled = false;
  }
}

async function openGpx(name, file) {
  const status = document.getElementById("gpx-open-status");
  const controls = Array.from(document.querySelectorAll("#section-gpx button, #section-gpx select, #section-gpx input"));
  controls.forEach((control) => (control.disabled = true));
  status.textContent = `Opening ${name}...`;
  setLoading(true, "Opening GPX track...");
  try {
    if (!/\.gpx$/i.test(name)) throw new Error("Please choose a .gpx file.");
    if (file && file.size > 20 * 1024 * 1024) throw new Error("GPX files must be 20 MB or smaller.");
    let xml;
    if (file) xml = await file.text();
    else {
      const response = await fetch(`/api/gpx/files/${encodeURIComponent(name)}`);
      if (!response.ok) {
        const error = await response.json();
        throw new Error(error.error || "Could not open the GPX file.");
      }
      xml = await response.text();
    }
    const gpx = parseGpxFile(xml);
    state.openedGpx = { name, gpx, points: GpxCrop.points(gpx.doc) };
    state.gpxCropStart = 0;
    state.gpxCropEnd = state.openedGpx.points.length - 1;
    document.getElementById("gpx-crop").classList.toggle("hidden", state.openedGpx.points.length < 2);
    if (state.openedGpx.points.length >= 2) updateGpxCrop();
    else drawOpenedGpx(gpx);
    const trackPoints = gpx.paths.flat();
    map.fitBounds(state.gpxBounds, { padding: [35, 35], maxZoom: 16 });
    document.getElementById("gpx-file-name").textContent = name;
    document.getElementById("gpx-visual-exports").classList.toggle("hidden", !gpx.paths.some((path) => path.length > 1));
    document.getElementById("gpx-summary").textContent =
      `${(gpx.distanceMeters / 1000).toFixed(2)} km · ${gpx.pointCount.toLocaleString()} points · ${gpx.paths.length} track / route section${gpx.paths.length === 1 ? "" : "s"}`;
    document.getElementById("gpx-details").classList.remove("hidden");
    status.textContent = trackPoints.length ? "GPX shown in purple. Green marks the start; red marks the end." : "GPX waypoints shown in purple.";
  } catch (error) {
    status.textContent = error.message;
    showToast(error.message, true);
  } finally {
    setLoading(false);
    controls.forEach((control) => (control.disabled = false));
    document.getElementById("btn-open-downloaded-gpx").disabled = !document.getElementById("downloaded-gpx-select").value;
  }
}

async function loadCachedCities() {
  const select = document.getElementById("cached-city-select");

  try {
    const res = await fetch("/api/cities/cached");
    if (!res.ok) throw new Error("Could not load saved cities.");

    const cities = await res.json();
    select.innerHTML = "";

    if (cities.length === 0) {
      select.innerHTML = '<option value="">No saved cities yet</option>';
      return;
    }

    const placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = "Select a saved city...";
    select.appendChild(placeholder);

    cities.forEach((city) => {
      const option = document.createElement("option");
      option.value = city.cityKey;
      option.textContent = `${city.displayName} (${city.wayCount.toLocaleString()} roads)`;
      option.city = city;
      select.appendChild(option);
    });
  } catch (error) {
    select.innerHTML = '<option value="">Saved cities unavailable</option>';
    console.error("[cities/cached]", error);
  }
}

// Show Toast message
function showToast(message, isError = false) {
  const toast = document.getElementById("toast");
  toast.textContent = message;
  toast.className = "toast";
  if (isError) toast.classList.add("error");
  toast.classList.remove("hidden");

  setTimeout(() => {
    toast.classList.add("hidden");
  }, 4000);
}

// Show / Hide loading spinner
function setLoading(isLoading, text = "Loading...") {
  const loader = document.getElementById("loading-overlay");
  const loaderText = document.getElementById("loading-text");
  loaderText.textContent = text;

  if (isLoading) {
    loader.classList.remove("hidden");
  } else {
    loader.classList.add("hidden");
  }
}

// Search for cities using Nominatim Geocoder via the Server
async function performCitySearch() {
  const query = document.getElementById("city-search-input").value.trim();
  if (!query) return;

  setLoading(true, "Searching for city...");
  const searchResults = document.getElementById("search-results");
  searchResults.innerHTML = "";
  searchResults.classList.add("hidden");

  try {
    const res = await fetch(`/api/cities/search?q=${encodeURIComponent(query)}`);
    if (!res.ok) throw new Error("Search failed. Nominatim service might be temporarily unavailable.");

    const cities = await res.json();
    setLoading(false);

    if (cities.length === 0) {
      showToast("No cities found with that name.", true);
      return;
    }

    cities.forEach((city) => {
      const item = document.createElement("div");
      item.className = "search-result-item";

      const nameParts = city.displayName.split(",");
      const title = nameParts[0] + (nameParts[1] ? `, ${nameParts[1]}` : "");
      const subtitle = nameParts.slice(2).join(",").trim();

      item.innerHTML = `
        <span class="result-title">${escapeHtml(title)}</span>
        <span class="result-subtitle">${escapeHtml(subtitle || city.displayName)}</span>
      `;

      item.addEventListener("click", () => selectCity(city));
      searchResults.appendChild(item);
    });

    searchResults.classList.remove("hidden");
  } catch (err) {
    setLoading(false);
    showToast(err.message, true);
  }
}

// Select a city and request its road network
async function selectCity(city, fromCache = false) {
  document.getElementById("search-results").classList.add("hidden");
  document.getElementById("city-search-input").value = city.displayName.split(",")[0];

  const bbox = city.bbox;
  const cityName = city.displayName.split(",")[0];

  setLoading(true, `${fromCache ? "Loading saved" : "Downloading"} roads for ${cityName}...`);

  try {
    const url = fromCache
      ? `/api/cities/${encodeURIComponent(city.cityKey)}`
      : `/api/cities/load?osmType=${city.osmType}&osmId=${city.osmId}&south=${bbox.minLat}&north=${bbox.maxLat}&west=${bbox.minLon}&east=${bbox.maxLon}&cityName=${encodeURIComponent(cityName)}`;
    const res = await fetch(url);
    if (!res.ok) {
      const errData = await res.json();
      throw new Error(errData.error || "Failed to download roads.");
    }
    const data = await res.json();

    // Update global state
    if (state.isDrawing) cancelSegmentDrawing({ notify: false });
    routeRevision++;
    state.cityKey = data.cityKey;
    state.cityName = cityName;
    state.cityBbox = bbox;
    state.ways = data.ways;
    state.segments = [];
    state.routeLegs = [];
    clearPointRoute();
    if (state.elevationMarker) {
      state.elevationMarker.remove();
      state.elevationMarker = null;
    }

    // Reset layers
    state.roadsLayerGroup.clearLayers();
    state.segmentsLayerGroup.clearLayers();
    state.routeLayerGroup.clearLayers();
    state.tempLayerGroup.clearLayers();

    // Render the road network on map
    renderRoadNetwork();

    // Zoom to city bounds
    map.fitBounds([
      [bbox.minLat, bbox.minLon],
      [bbox.maxLat, bbox.maxLon],
    ]);

    // Update UI Stats
    document.getElementById("loaded-city-name").textContent = cityName;
    document.getElementById("node-count").textContent = data.nodeCount.toLocaleString();
    document.getElementById("way-count").textContent = data.wayCount.toLocaleString();

    document.getElementById("city-status").classList.remove("hidden");

    // Enable the planner after the road network has loaded
    document.getElementById("section-planner").classList.remove("disabled");
    document.getElementById("planner-mode").disabled = false;
    document.getElementById("section-results").classList.add("hidden");

    updateSegmentsList();

    setLoading(false);
    showToast(`${fromCache ? "Loaded saved" : "Loaded"} ${data.ways.length} roads! You can now plan your route.`);
  } catch (error) {
    console.error("[cities/load]", error);
    setLoading(false);
    showToast(error.message, true);
  }
}

// Render the city roads as background polylines on the Leaflet Canvas
function renderRoadNetwork() {
  const canvasRenderer = L.canvas({ padding: 0.2 });

  state.ways.forEach((way) => {
    L.polyline(way.coords, {
      color: "#21252b", // Subtle road color
      weight: 1.5,
      opacity: 0.55,
      renderer: canvasRenderer,
      interactive: false,
    }).addTo(state.roadsLayerGroup);
  });
}

function setPlannerMode(mode) {
  if (!state.cityKey || mode === state.plannerMode) return;

  if (state.isDrawing) cancelSegmentDrawing({ notify: false });
  routeRevision++;
  state.plannerMode = mode;
  pointRouteQueue = { tail: Promise.resolve(), pending: 0 };
  const pointMode = mode === "points";
  document.getElementById("segment-planner").classList.toggle("hidden", pointMode);
  document.getElementById("point-route-planner").classList.toggle("hidden", !pointMode);
  document.getElementById("section-results").classList.toggle("hidden", pointMode || !state.routeLegs.length);

  if (pointMode) {
    map.removeLayer(state.segmentsLayerGroup).removeLayer(state.routeLayerGroup);
    if (state.elevationMarker) {
      state.elevationMarker.remove();
      state.elevationMarker = null;
    }
    state.pointRouteLayerGroup.addTo(map);
    updatePointRouteControls();
  } else {
    map.removeLayer(state.pointRouteLayerGroup);
    state.segmentsLayerGroup.addTo(map);
    state.routeLayerGroup.addTo(map);
  }
  map.getContainer().style.cursor = pointMode ? "crosshair" : "";
}

function clearPointRoute() {
  pointRouteQueue = { tail: Promise.resolve(), pending: 0 };
  state.routePoints = [];
  renderPointRoute();
}

function pointRouteLegs() {
  const connections = state.routePoints.slice(1).map(({ connection }) => connection);
  if (!connections.length) return [];
  return [
    {
      type: "route",
      name: "Click-to-Route",
      distance: connections.reduce((total, connection) => total + connection.distance, 0),
      coords: connections.flatMap(({ coords }, index) => (index ? coords.slice(1) : coords)),
      path: connections.flatMap(({ path }, index) => (index ? path.slice(1) : path)),
    },
  ];
}

function renderPointRoute() {
  const layer = state.pointRouteLayerGroup;
  layer.clearLayers();
  const [leg] = pointRouteLegs();
  if (leg) {
    L.polyline(leg.coords, { color: "#98c379", weight: 6, opacity: 0.95, interactive: false }).addTo(layer);
  }
  state.routePoints.forEach(({ node }, index) => {
    L.circleMarker([node.lat, node.lon], {
      radius: index === 0 || index === state.routePoints.length - 1 ? 7 : 4,
      color: "#21252b",
      fillColor: "#98c379",
      fillOpacity: 1,
      weight: 2,
      interactive: false,
    }).addTo(layer);
  });
  updatePointRouteControls();
}

function updatePointRouteControls() {
  const count = state.routePoints.length;
  const pending = pointRouteQueue.pending;
  const distance = state.routePoints.reduce((total, { connection }) => total + (connection?.distance ?? 0), 0);
  const summary = count ? `${count} ${count === 1 ? "point" : "points"} · ${(distance / 1000).toFixed(2)} km` : "Click the map to set your start point.";
  document.getElementById("point-route-status").textContent = pending ? `Routing ${pending === 1 ? "point" : `${pending} points`}… ${summary}` : summary;
  document.getElementById("btn-undo-route-point").disabled = !count || pending > 0;
  document.getElementById("btn-clear-point-route").disabled = !count && !pending;
  document.getElementById("btn-download-point-gpx").disabled = count < 2 || pending > 0;
  document.getElementById("btn-download-point-svg").disabled = count < 2 || pending > 0;
}

function queueRoutePoint(lat, lon) {
  const queue = pointRouteQueue;
  const cityKey = state.cityKey;
  queue.pending++;
  updatePointRouteControls();

  // Each click starts from the last successfully routed point, even when clicks arrive quickly.
  queue.tail = queue.tail.then(async () => {
    if (queue !== pointRouteQueue) return;
    try {
      const node = await findRoadPoint(cityKey, lat, lon);
      if (queue !== pointRouteQueue) return;
      const previous = state.routePoints.at(-1)?.node;
      if (previous?.id === node.id) throw new Error("Choose a different road point to extend the route.");
      const connection = previous ? await findRoadPath(cityKey, previous, node) : null;
      if (queue !== pointRouteQueue) return;
      state.routePoints.push({ node, connection });
      renderPointRoute();
    } catch (error) {
      if (queue === pointRouteQueue) showToast(error.message, true);
    } finally {
      queue.pending--;
      if (queue === pointRouteQueue) updatePointRouteControls();
    }
  });
  return queue.tail;
}

async function findRoadPoint(cityKey, lat, lon) {
  const response = await fetch("/api/planner/nearest", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cityKey, lat, lon }),
  });
  if (!response.ok) throw new Error("Could not find a road near this point.");
  return response.json();
}

async function findRoadPath(cityKey, startNode, endNode) {
  const response = await fetch("/api/planner/path", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ cityKey, startNode, endNode }),
  });
  if (!response.ok) throw new Error("Could not find a continuous road route between these two points. Try different locations.");
  return response.json();
}

// Start Segment Drawing Mode
function startSegmentDrawing() {
  segmentDrawRevision++;
  state.isDrawing = true;
  state.drawStep = "start";
  state.tempStartNode = null;
  state.tempEndNode = null;
  state.tempPathCoords = [];
  state.tempPathNodes = [];
  state.tempDistance = 0;

  state.tempLayerGroup.clearLayers();

  document.getElementById("btn-draw-segment").classList.add("hidden");
  const banner = document.getElementById("draw-instructions");
  banner.classList.remove("hidden");

  document.getElementById("draw-status-text").innerHTML = '<i data-lucide="map-pin"></i> Click on the map to set the Segment <strong>START</strong> point';
  lucide.createIcons();
  map.getContainer().style.cursor = "crosshair";

  // Create hover marker and guide line for selection guidance
  state.hoverMarker = L.marker([0, 0], {
    icon: L.divIcon({ className: "hidden-marker-icon", html: "", iconSize: [0, 0] }),
    interactive: false,
  }).addTo(state.tempLayerGroup);

  state.hoverMarker.bindTooltip("Click to set START point", {
    permanent: true,
    direction: "right",
    className: "guide-tooltip",
    offset: [10, 0],
  });

  state.guideLine = L.polyline([], {
    color: "#98c379",
    weight: 2,
    dashArray: "5, 8",
    opacity: 0.6,
    interactive: false,
  }).addTo(state.tempLayerGroup);

  map.on("mousemove", handleMapMouseMove);

  showToast("Drawing mode active. Click any point along a street.");
}

// Handle Mouse Move during drawing to update guidelines and tooltips
function handleMapMouseMove(e) {
  if (!state.isDrawing || !state.hoverMarker) return;

  state.hoverMarker.setLatLng(e.latlng);

  if (state.drawStep === "end" && state.tempStartNode) {
    state.guideLine.setLatLngs([[state.tempStartNode.lat, state.tempStartNode.lon], e.latlng]);
  }
}

// Cancel Segment Drawing Mode
function cancelSegmentDrawing({ notify = true } = {}) {
  segmentDrawRevision++;
  state.isDrawing = false;
  setLoading(false);

  map.off("mousemove", handleMapMouseMove);
  state.hoverMarker = null;
  state.guideLine = null;

  state.tempLayerGroup.clearLayers();

  document.getElementById("btn-draw-segment").classList.remove("hidden");
  document.getElementById("draw-instructions").classList.add("hidden");
  map.getContainer().style.cursor = "";

  if (notify) showToast("Segment drawing cancelled.");
}

// Map Click Handler
async function handleMapClick(e) {
  const { lat, lng } = e.latlng;
  if (state.plannerMode === "points") return queueRoutePoint(lat, lng);
  if (!state.isDrawing) return;

  const revision = segmentDrawRevision;
  setLoading(true, "Finding nearest road point...");

  try {
    const node = await findRoadPoint(state.cityKey, lat, lng);
    if (revision !== segmentDrawRevision) return;
    setLoading(false);

    if (state.drawStep === "start") {
      state.tempStartNode = node;

      // Place start marker
      L.circleMarker([node.lat, node.lon], {
        radius: 8,
        fillColor: "#98c379",
        color: "#21252b",
        weight: 2,
        fillOpacity: 1,
      })
        .bindTooltip("Segment Start Point", { permanent: false })
        .addTo(state.tempLayerGroup);

      state.drawStep = "end";
      document.getElementById("draw-status-text").innerHTML = '<i data-lucide="flag"></i> Click on the map to set the Segment <strong>END</strong> point';
      lucide.createIcons();

      // Update hover tooltip for end selection
      if (state.hoverMarker) {
        state.hoverMarker.setTooltipContent("Click to set END point");
      }

      showToast("Start point set. Now click on the map to set the End point.");
    } else if (state.drawStep === "end") {
      state.tempEndNode = node;

      // Place end marker
      L.circleMarker([node.lat, node.lon], {
        radius: 8,
        fillColor: "#e06c75",
        color: "#21252b",
        weight: 2,
        fillOpacity: 1,
      })
        .bindTooltip("Segment End Point", { permanent: false })
        .addTo(state.tempLayerGroup);

      setLoading(true, "Calculating shortest route...");

      const pathData = await findRoadPath(state.cityKey, state.tempStartNode, state.tempEndNode);
      if (revision !== segmentDrawRevision) return;
      setLoading(false);

      state.tempPathCoords = pathData.coords;
      state.tempPathNodes = pathData.path;
      state.tempDistance = pathData.distance;

      // Render preview path
      L.polyline(pathData.coords, {
        color: "#98c379",
        weight: 5,
        opacity: 0.8,
      }).addTo(state.tempLayerGroup);

      // Confirm segment addition
      const segName = `Segment ${state.segments.length + 1}`;
      saveCurrentSegment(segName);
    }
  } catch (err) {
    if (revision !== segmentDrawRevision) return;
    setLoading(false);
    showToast(err.message, true);
    // Keep in same drawing step so user can try clicking again
  }
}

// Save the drawn segment
function saveCurrentSegment(name) {
  const newSegment = {
    name,
    startNode: state.tempStartNode,
    endNode: state.tempEndNode,
    coords: state.tempPathCoords,
    path: state.tempPathNodes,
    distance: state.tempDistance,
  };

  state.segments.push(newSegment);
  invalidateRoute();

  map.off("mousemove", handleMapMouseMove);
  state.hoverMarker = null;
  state.guideLine = null;

  // Clear temporary layers
  state.tempLayerGroup.clearLayers();

  // Redraw permanent segments
  drawAllSegments();

  // Update list
  updateSegmentsList();

  // Exit drawing mode
  state.isDrawing = false;
  document.getElementById("btn-draw-segment").classList.remove("hidden");
  document.getElementById("draw-instructions").classList.add("hidden");
  map.getContainer().style.cursor = "";

  showToast(`Added segment: "${name}" (${(newSegment.distance / 1000).toFixed(2)} km)`);
}

// Redraw all saved segments on the map
function drawAllSegments() {
  state.segmentsLayerGroup.clearLayers();

  state.segments.forEach((seg, index) => {
    // Draw the path
    L.polyline(seg.coords, {
      color: "#98c379",
      weight: 5,
      opacity: 0.9,
      dashArray: null,
    })
      .bindTooltip(`Segment ${index + 1}: ${escapeHtml(seg.name)}`, { sticky: true })
      .addTo(state.segmentsLayerGroup);

    // Start Marker (Green Circle)
    L.circleMarker([seg.startNode.lat, seg.startNode.lon], {
      radius: 6,
      fillColor: "#98c379",
      color: "#21252b",
      weight: 2,
      fillOpacity: 1,
    })
      .bindPopup(`<b>${escapeHtml(seg.name)} Start</b>`)
      .addTo(state.segmentsLayerGroup);

    // End Marker (Dark Red Circle)
    L.circleMarker([seg.endNode.lat, seg.endNode.lon], {
      radius: 6,
      fillColor: "#e06c75",
      color: "#21252b",
      weight: 2,
      fillOpacity: 1,
    })
      .bindPopup(`<b>${escapeHtml(seg.name)} End</b>`)
      .addTo(state.segmentsLayerGroup);
  });

  // Re-create icons for the new elements
  lucide.createIcons();
}

// Update the segment cards in the sidebar
function updateSegmentsList() {
  const list = document.getElementById("segments-list");
  list.innerHTML = "";

  if (state.segments.length === 0) {
    list.innerHTML = `
      <div class="empty-state">
        <i data-lucide="map-pin" class="empty-icon"></i>
        <p>No segments added yet. Click "Mark New Segment" above to select a section of street on the map.</p>
      </div>
    `;
    lucide.createIcons();
    return;
  }

  state.segments.forEach((seg, idx) => {
    const card = document.createElement("div");
    card.className = "segment-card";

    card.innerHTML = `
      <div class="segment-card-header">
        <div class="segment-title-group">
          <span class="segment-number">${idx + 1}</span>
          <input type="text" class="segment-name" value="${escapeHtml(seg.name)}" data-index="${idx}">
        </div>
        <div class="segment-card-actions">
          <button class="icon-btn btn-reverse" title="Reverse segment direction" data-index="${idx}">
            <i data-lucide="arrow-left-right" style="width: 14px; height: 14px;"></i>
          </button>
          <button class="icon-btn btn-up" title="Move Up" data-index="${idx}" ${idx === 0 ? 'disabled style="opacity: 0.3;"' : ""}>
            <i data-lucide="chevron-up" style="width: 14px; height: 14px;"></i>
          </button>
          <button class="icon-btn btn-down" title="Move Down" data-index="${idx}" ${idx === state.segments.length - 1 ? 'disabled style="opacity: 0.3;"' : ""}>
            <i data-lucide="chevron-down" style="width: 14px; height: 14px;"></i>
          </button>
          <button class="icon-btn icon-btn-delete btn-delete" title="Delete segment" data-index="${idx}">
            <i data-lucide="trash-2" style="width: 14px; height: 14px;"></i>
          </button>
        </div>
      </div>
      <div class="segment-card-body">
        <div class="segment-direction">
          <i data-lucide="navigation-2" style="width: 12px; height: 12px; transform: rotate(45deg);"></i>
          <span>Directed effort</span>
        </div>
        <span class="segment-distance">${(seg.distance / 1000).toFixed(2)} km</span>
      </div>
    `;

    list.appendChild(card);
  });

  list.querySelectorAll(".segment-name").forEach((input) => {
    input.addEventListener("change", (e) => {
      const idx = parseInt(e.target.dataset.index);
      state.segments[idx].name = e.target.value;
      invalidateRoute();
      drawAllSegments();
    });
  });

  list.querySelectorAll(".btn-reverse").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const idx = parseInt(e.currentTarget.dataset.index);
      reverseSegment(idx);
    });
  });

  list.querySelectorAll(".btn-up").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const idx = parseInt(e.currentTarget.dataset.index);
      moveSegment(idx, -1);
    });
  });

  list.querySelectorAll(".btn-down").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const idx = parseInt(e.currentTarget.dataset.index);
      moveSegment(idx, 1);
    });
  });

  list.querySelectorAll(".btn-delete").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      const idx = parseInt(e.currentTarget.dataset.index);
      deleteSegment(idx);
    });
  });

  lucide.createIcons();
}

// Reverse the direction of a segment
async function reverseSegment(idx) {
  const seg = state.segments[idx];
  setLoading(true, `Reversing segment: ${seg.name}...`);

  try {
    const tempNode = seg.startNode;
    const res = await fetch("/api/planner/path", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        cityKey: state.cityKey,
        startNode: seg.endNode,
        endNode: tempNode,
      }),
    });

    setLoading(false);
    if (!res.ok) throw new Error("Could not find a path in the opposite direction (might be oneway restrictions).");

    const pathData = await res.json();

    seg.startNode = seg.endNode;
    seg.endNode = tempNode;
    seg.coords = pathData.coords;
    seg.path = pathData.path;
    seg.distance = pathData.distance;
    invalidateRoute();

    drawAllSegments();
    updateSegmentsList();
    showToast(`Reversed direction of segment: "${seg.name}"`);
  } catch (err) {
    setLoading(false);
    showToast(err.message, true);
  }
}

// Move a segment up or down in the sequence
function moveSegment(idx, offset) {
  const targetIdx = idx + offset;
  if (targetIdx < 0 || targetIdx >= state.segments.length) return;

  const temp = state.segments[idx];
  state.segments[idx] = state.segments[targetIdx];
  state.segments[targetIdx] = temp;
  invalidateRoute();

  drawAllSegments();
  updateSegmentsList();
}

// Delete a segment
function deleteSegment(idx) {
  const name = state.segments[idx].name;
  state.segments.splice(idx, 1);
  invalidateRoute();

  drawAllSegments();
  updateSegmentsList();
  showToast(`Deleted segment: "${name}"`);
}

// Call server to generate final route with segment efforts and detour rest periods
async function generateRoute({ fillElevation = false } = {}) {
  const generateButton = document.getElementById("btn-generate-route");
  const fetchElevationButton = document.getElementById("btn-fetch-elevation");
  if (generateButton.disabled) return;

  if (state.segments.length === 0) {
    showToast("Please add at least one segment first.", true);
    return;
  }

  const restKm = parseFloat(document.getElementById("rest-distance").value);
  const restMeters = restKm * 1000;
  if (!fillElevation) invalidateRoute();
  const revision = routeRevision;
  generateButton.disabled = true;
  fetchElevationButton.disabled = true;

  setLoading(true, fillElevation ? "Fetching missing elevations…" : "Synthesizing route with easy riding rest intervals...");

  try {
    const payload = {
      cityKey: state.cityKey,
      segments: state.segments.map((seg) => ({
        name: seg.name,
        startNode: seg.startNode,
        endNode: seg.endNode,
      })),
      restDistanceMeters: restMeters,
      elevationOnline: fillElevation || document.getElementById("elevation-online").checked,
    };

    const res = await fetch("/api/planner/route", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });

    const data = await res.json();
    if (revision !== routeRevision) return;

    if (!res.ok) throw new Error(data.error || "Failed to generate route.");

    state.routeLegs = data.legs;

    renderRoute(data.legs);
    renderElevation(data);

    document.getElementById("stat-total-dist").textContent = `${(data.totalDistance / 1000).toFixed(2)} km`;
    document.getElementById("stat-segment-dist").textContent = `${(data.totalSegmentDistance / 1000).toFixed(2)} km`;
    document.getElementById("stat-rest-dist").textContent = `${(data.totalRestDistance / 1000).toFixed(2)} km`;
    document.getElementById("stat-rest-count").textContent = data.legs.filter((l) => l.type === "rest").length;

    document.getElementById("section-results").classList.remove("hidden");
    const resultsTitle = document.getElementById("route-results-title");
    resultsTitle.focus({ preventScroll: true });
    resultsTitle.scrollIntoView({ block: "start", inline: "nearest" });

    if (!fillElevation) showToast("Route generated successfully! Check map and stats.");
  } catch (err) {
    if (revision === routeRevision) showToast(err.message, true);
  } finally {
    setLoading(false);
    generateButton.disabled = false;
    fetchElevationButton.disabled = false;
  }
}

// Render the final route onto the map
function renderRoute(legs) {
  state.segmentsLayerGroup.clearLayers();
  state.routeLayerGroup.clearLayers();

  const bounds = L.latLngBounds();
  let segmentIndex = 1;
  const gradientColours = document.getElementById("gradient-colours").checked;

  legs.forEach((leg) => {
    const isSegment = leg.type === "segment";

    leg.coords.forEach((coord) => bounds.extend(coord));

    L.polyline(leg.coords, {
      color: isSegment ? "#98c379" : "#61afef",
      weight: isSegment ? 6 : 3.5,
      opacity: 0.95,
      dashArray: isSegment ? null : "8, 6",
      lineCap: "round",
      lineJoin: "round",
    })
      .bindTooltip(isSegment ? `<b>Segment effort:</b> ${escapeHtml(leg.name)}` : `<b>Rest section:</b> ${(leg.distance / 1000).toFixed(2)} km`, { sticky: true })
      .addTo(state.routeLayerGroup);

    if (gradientColours && leg.elevationProfile) {
      for (let i = 1; i < leg.elevationProfile.length; i++) {
        const a = leg.elevationProfile[i - 1],
          b = leg.elevationProfile[i];
        if (!Number.isFinite(a.elevationMeters) || !Number.isFinite(b.elevationMeters) || !Number.isFinite(b.gradePercent) || a.source !== b.source) continue;
        const color = b.gradePercent > 6 ? "#e06c75" : b.gradePercent >= 3 ? "#e5c07b" : b.gradePercent < -3 ? "#56b6c2" : "#98c379";
        L.polyline(
          [
            [a.lat, a.lon],
            [b.lat, b.lon],
          ],
          { color, weight: 6, opacity: 1 },
        )
          .bindTooltip(`${escapeHtml(leg.name)} · ${b.gradePercent.toFixed(1)}% sustained gradient`, { sticky: true })
          .addTo(state.routeLayerGroup);
      }
    }

    if (isSegment) {
      const startCoord = leg.coords[0];
      const endCoord = leg.coords[leg.coords.length - 1];

      L.marker(startCoord, {
        icon: L.divIcon({
          className: "custom-div-icon",
          html: `<div class="marker-pill start-pill">${segmentIndex}S</div>`,
          iconSize: [26, 26],
          iconAnchor: [13, 13],
        }),
      })
        .bindPopup(`<b>Start of segment: ${escapeHtml(leg.name)}</b>`)
        .addTo(state.routeLayerGroup);

      L.marker(endCoord, {
        icon: L.divIcon({
          className: "custom-div-icon",
          html: `<div class="marker-pill end-pill">${segmentIndex}E</div>`,
          iconSize: [26, 26],
          iconAnchor: [13, 13],
        }),
      })
        .bindPopup(`<b>End of segment: ${escapeHtml(leg.name)}</b>`)
        .addTo(state.routeLayerGroup);

      segmentIndex++;
    }
  });

  map.fitBounds(bounds, { padding: [50, 50] });
}

function renderElevation(data) {
  const summary = data.elevation || {};
  const metres = (value) => (Number.isFinite(value) ? `${Math.round(value)} m${summary.partial ? "*" : ""}` : "—");
  document.getElementById("stat-ascent").textContent = metres(summary.ascentMeters);
  document.getElementById("stat-descent").textContent = metres(summary.descentMeters);
  document.getElementById("stat-recovery-ascent").textContent = metres(summary.recoveryAscentMeters);
  document.getElementById("stat-elevation-coverage").textContent = `${summary.coveragePercent || 0}%`;
  const status = [];
  if (summary.available) {
    status.push(`${summary.recordedPoints} samples from your rides · ${summary.terrainPoints} terrain samples.`);
    if (summary.partial) status.push(`* Climbing totals are partial. Comparable elevation covers ${summary.comparablePercent}% of the route.`);
  } else status.push("Elevation data is unavailable for this route.");
  status.push(...(summary.warnings || []));
  document.getElementById("elevation-status").textContent = status.join(" ");
  const list = document.getElementById("elevation-legs");
  list.replaceChildren();
  data.legs.forEach((leg) => {
    const stats = leg.elevationStats;
    if (!stats) return;
    const row = document.createElement("div");
    row.className = "elevation-leg";
    const title = document.createElement("strong");
    title.textContent = leg.type === "rest" ? "Recovery" : leg.name;
    const details = document.createElement("span");
    details.textContent = Number.isFinite(stats.ascentMeters)
      ? `${stats.ascentMeters} m ascent${stats.partial ? " (partial)" : ""} · ${stats.coveragePercent}% covered${Number.isFinite(stats.steepestClimbPercent) ? ` · steepest ~${stats.steepestClimbPercent}%` : ""}`
      : "Elevation unavailable";
    row.append(title, details);
    list.appendChild(row);
  });
  const container = document.getElementById("elevation-chart-container");
  const svg = document.getElementById("elevation-chart");
  svg.replaceChildren();
  svg.onpointermove = null;
  const points = data.legs.flatMap((leg) => leg.elevationProfile || []);
  const known = points.filter((p) => Number.isFinite(p.elevationMeters));
  container.classList.toggle("hidden", known.length === 0);
  const hasMissingElevations = known.length === 0 || known.length < points.length;
  document.getElementById("elevation-fetch").classList.toggle("hidden", !hasMissingElevations || summary.onlineAllowed === false);
  const slider = document.getElementById("elevation-cursor");
  slider.oninput = null;
  if (!known.length) {
    if (state.elevationMarker) {
      state.elevationMarker.remove();
      state.elevationMarker = null;
    }
    return;
  }
  const low = Math.min(...known.map((p) => p.elevationMeters));
  const high = Math.max(...known.map((p) => p.elevationMeters));
  const total = points.at(-1).distanceMeters || 1;
  const x = (p) => 42 + (p.distanceMeters / total) * 308;
  const y = (p) => 142 - ((p.elevationMeters - low) / Math.max(10, high - low)) * 120;
  function element(tag, attributes, text) {
    const node = document.createElementNS("http://www.w3.org/2000/svg", tag);
    Object.entries(attributes).forEach(([key, value]) => node.setAttribute(key, value));
    if (text !== undefined) node.textContent = text;
    svg.appendChild(node);
    return node;
  }
  element("line", { x1: 42, y1: 142, x2: 350, y2: 142, stroke: "#abb2bf" });
  element("text", { x: 2, y: 26 }, `${Math.round(Math.max(high, low + 10))} m`);
  element("text", { x: 2, y: 145 }, `${Math.round(low)} m`);
  element("text", { x: 42, y: 164 }, "0 km");
  element("text", { x: 350, y: 164, "text-anchor": "end" }, `${(total / 1000).toFixed(1)} km`);
  data.legs.forEach((leg) => {
    let run = [];
    const flush = () => {
      if (run.length > 1)
        element("polyline", {
          points: run.map((p) => `${x(p).toFixed(2)},${y(p).toFixed(2)}`).join(" "),
          fill: "none",
          stroke: leg.type === "segment" ? "#98c379" : "#61afef",
          "stroke-width": 2.5,
          "stroke-linejoin": "round",
        });
      else if (run.length === 1) element("circle", { cx: x(run[0]), cy: y(run[0]), r: 2, fill: leg.type === "segment" ? "#98c379" : "#61afef" });
      run = [];
    };
    for (const point of leg.elevationProfile || []) {
      if (!Number.isFinite(point.elevationMeters) || (run.length && run.at(-1).source !== point.source)) flush();
      if (Number.isFinite(point.elevationMeters)) run.push(point);
    }
    flush();
  });
  const cursor = element("line", { x1: 42, x2: 42, y1: 15, y2: 142, stroke: "#abb2bf", "stroke-dasharray": "3 3" });
  slider.max = points.length - 1;
  slider.value = 0;
  function inspect(index) {
    const point = points[index];
    cursor.setAttribute("x1", x(point));
    cursor.setAttribute("x2", x(point));
    const source = point.source === "recorded-gpx" ? `recorded ride${point.rideCount > 1 ? `s (${point.rideCount})` : ""}` : "SRTM terrain";
    const height = Number.isFinite(point.elevationMeters) ? `${Math.round(point.elevationMeters)} m · ${source}` : "elevation unknown";
    document.getElementById("elevation-hover").textContent =
      `${(point.distanceMeters / 1000).toFixed(2)} km · ${height}${Number.isFinite(point.gradePercent) ? ` · ~${point.gradePercent}%` : ""}`;
    if (!state.elevationMarker)
      state.elevationMarker = L.circleMarker([point.lat, point.lon], { radius: 7, color: "#61afef", weight: 2, fillColor: "#282c34", fillOpacity: 1 }).addTo(map);
    else state.elevationMarker.setLatLng([point.lat, point.lon]);
  }
  slider.oninput = () => inspect(Number(slider.value));
  svg.onpointermove = (event) => {
    const bounds = svg.getBoundingClientRect();
    const distance = Math.max(0, Math.min(total, ((((event.clientX - bounds.left) / bounds.width) * 360 - 42) / 308) * total));
    let nearest = 0;
    for (let i = 1; i < points.length; i++) if (Math.abs(points[i].distanceMeters - distance) < Math.abs(points[nearest].distanceMeters - distance)) nearest = i;
    slider.value = nearest;
    inspect(nearest);
  };
  inspect(0);
}

// Download the GPX File
async function downloadGPX(legs = state.routeLegs) {
  if (legs.length === 0) return;
  const cityName = state.cityName;
  const routeName = legs[0].type === "route" ? `${cityName} Click-to-Route` : `${cityName} Segment Planner Route`;

  setLoading(true, "Generating GPX file...");

  try {
    const res = await fetch("/api/exports/gpx", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ legs, routeName }),
    });

    if (!res.ok) throw new Error("Failed to export GPX.");

    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `${cityName.toLowerCase().replace(/[^a-z0-9]/g, "_")}_route.gpx`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);

    setLoading(false);
    showToast("GPX route downloaded! Load it into your bike computer.");
  } catch (err) {
    setLoading(false);
    showToast(err.message, true);
  }
}

// Download the city SVG Map with Route Overlay
async function downloadSVG(legs = state.routeLegs) {
  const cityKey = state.cityKey;
  if (!cityKey || !legs.length) return;

  setLoading(true, "Rendering SVG map...");

  try {
    const res = await fetch("/api/exports/svg", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ cityKey, legs }),
    });

    if (!res.ok) throw new Error("Failed to export SVG.");

    const blob = await res.blob();
    const url = window.URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `map_${cityKey}.svg`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.URL.revokeObjectURL(url);

    setLoading(false);
    showToast("SVG map exported and downloaded!");
  } catch (err) {
    setLoading(false);
    showToast(err.message, true);
  }
}
