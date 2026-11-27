const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

test("Click-to-Route connects queued clicks in order and discards a pending click after clear", async () => {
  const controls = new Map();
  const marker = { addTo() {} };
  const sandbox = {
    document: {
      addEventListener() {},
      getElementById(id) {
        if (!controls.has(id)) controls.set(id, {});
        return controls.get(id);
      },
    },
    L: { polyline: () => marker, circleMarker: () => marker },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "public", "js", "app.js"), "utf8"), sandbox);
  const connections = [];
  sandbox.snap = async (_, lat, lon) => ({ id: lon, lat, lon });
  sandbox.connect = async (_, start, end) => {
    connections.push([start.id, end.id]);
    return {
      path: [start.id, end.id],
      coords: [
        [start.lat, start.lon],
        [end.lat, end.lon],
      ],
      distance: 100,
    };
  };
  const run = (script) => vm.runInContext(script, sandbox);
  run(`state.cityKey = "test"; state.plannerMode = "points"; state.pointRouteLayerGroup = { clearLayers() {} };
    findRoadPoint = snap; findRoadPath = connect;
    function clickRoad(lng) { return handleMapClick({ latlng: { lat: 0, lng } }); }`);
  const routed = run("Promise.all([clickRoad(1), clickRoad(2), clickRoad(3)])");
  assert.equal(controls.get("btn-download-point-gpx").disabled, true);
  await routed;
  assert.deepEqual(connections, [
    [1, 2],
    [2, 3],
  ]);
  assert.deepEqual(Array.from(run("pointRouteLegs()[0].path")), [1, 2, 3]);
  assert.equal(controls.get("point-route-status").textContent, "3 points · 0.20 km");
  assert.equal(controls.get("btn-download-point-gpx").disabled, false);
  assert.equal(controls.get("btn-download-point-svg").disabled, false);

  let releaseSnap;
  const pendingSnap = new Promise((resolve) => {
    releaseSnap = resolve;
  });
  sandbox.pendingSnap = pendingSnap;
  const pendingClick = run("findRoadPoint = () => pendingSnap; clickRoad(4)");
  await Promise.resolve();
  run("clearPointRoute()");
  releaseSnap({ id: 4, lat: 0, lon: 4 });
  await pendingClick;
  assert.equal(run("state.routePoints.length"), 0);
  assert.deepEqual(connections, [
    [1, 2],
    [2, 3],
  ]);
  assert.equal(controls.get("btn-download-point-gpx").disabled, true);
});

test("editing a segment clears the generated route and hides exports", () => {
  let cleared = 0;
  let hidden = false;
  const sandbox = {
    document: {
      addEventListener() {},
      getElementById: () => ({
        classList: {
          add: () => {
            hidden = true;
          },
        },
      }),
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "public", "js", "app.js"), "utf8"), sandbox);
  sandbox.clearRoute = () => {
    cleared++;
  };
  vm.runInContext(
    'drawAllSegments = () => {}; updateSegmentsList = () => {}; state.routeLayerGroup = { clearLayers: clearRoute }; state.routeLegs = [{ name: "Old route" }]; state.segments = [{ name: "A" }, { name: "B" }]; moveSegment(0, 1);',
    sandbox,
  );
  assert.equal(vm.runInContext("state.routeLegs.length", sandbox), 0);
  assert.equal(cleared, 1);
  assert.ok(hidden);
  assert.equal(vm.runInContext("escapeHtml('<img src=x onerror=\"alert(1)\">')", sandbox), "&lt;img src=x onerror=&quot;alert(1)&quot;&gt;");
});

test("profile shows zero heights, breaks at source changes, and moves the map cursor", () => {
  function node() {
    const classes = new Set();
    return {
      children: [],
      attributes: {},
      textContent: "",
      checked: false,
      classList: {
        toggle(name, enabled) {
          if (enabled) classes.add(name);
          else classes.delete(name);
        },
        contains: (name) => classes.has(name),
      },
      replaceChildren() {
        this.children = [];
      },
      append(...children) {
        this.children.push(...children);
      },
      appendChild(child) {
        this.children.push(child);
      },
      setAttribute(key, value) {
        this.attributes[key] = String(value);
      },
      getBoundingClientRect() {
        return { left: 0, width: 360 };
      },
    };
  }
  const elements = new Map();
  let markerLocation;
  const sandbox = {
    document: {
      addEventListener() {},
      getElementById(id) {
        if (!elements.has(id)) elements.set(id, node());
        return elements.get(id);
      },
      createElement: node,
      createElementNS: (_, tag) => ({ ...node(), tag }),
    },
    L: {
      circleMarker(location) {
        markerLocation = location;
        return {
          addTo() {
            return this;
          },
          setLatLng(location) {
            markerLocation = location;
          },
          remove() {
            markerLocation = null;
          },
        };
      },
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(fs.readFileSync(path.join(__dirname, "..", "public", "js", "app.js"), "utf8"), sandbox);
  sandbox.route = {
    elevation: {
      available: true,
      partial: true,
      ascentMeters: 5,
      descentMeters: 0,
      recoveryAscentMeters: 0,
      coveragePercent: 80,
      comparablePercent: 60,
      recordedPoints: 3,
      terrainPoints: 1,
    },
    legs: [
      {
        type: "segment",
        name: "Safe <name>",
        elevationStats: { ascentMeters: 5, partial: true, coveragePercent: 80 },
        elevationProfile: [
          { lat: 0, lon: 0, distanceMeters: 0, elevationMeters: 0, source: "recorded-gpx", gradePercent: null, rideCount: 2 },
          { lat: 0, lon: 0.001, distanceMeters: 100, elevationMeters: 5, source: "recorded-gpx", gradePercent: 5 },
          { lat: 0, lon: 0.002, distanceMeters: 200, elevationMeters: null, source: null, gradePercent: null },
          { lat: 0, lon: 0.003, distanceMeters: 300, elevationMeters: 20, source: "srtm30m", gradePercent: null },
          { lat: 0, lon: 0.004, distanceMeters: 400, elevationMeters: 8, source: "recorded-gpx", gradePercent: null },
        ],
      },
    ],
  };
  vm.runInContext("renderElevation(route)", sandbox);
  assert.match(elements.get("elevation-hover").textContent, /0 m/);
  assert.match(elements.get("stat-ascent").textContent, /5 m\*/);
  assert.equal(elements.get("elevation-chart-container").classList.contains("hidden"), false);
  assert.equal(elements.get("elevation-fetch").classList.contains("hidden"), false);
  assert.equal(elements.get("elevation-chart").children.filter((n) => n.tag === "polyline").length, 1);
  const slider = elements.get("elevation-cursor");
  slider.value = 2;
  slider.oninput();
  assert.match(elements.get("elevation-hover").textContent, /unknown/);
  assert.deepEqual(Array.from(markerLocation), [0, 0.002]);
  assert.equal(elements.get("elevation-legs").children[0].children[0].textContent, "Safe <name>");

  sandbox.route.legs[0].elevationProfile[2].elevationMeters = 15;
  vm.runInContext("renderElevation(route)", sandbox);
  assert.equal(elements.get("elevation-fetch").classList.contains("hidden"), true);

  sandbox.route = { elevation: { available: false }, legs: [{}] };
  vm.runInContext("renderElevation(route)", sandbox);
  assert.equal(elements.get("stat-ascent").textContent, "—");
  assert.equal(elements.get("elevation-chart-container").classList.contains("hidden"), true);
  assert.equal(elements.get("elevation-fetch").classList.contains("hidden"), false);
  assert.equal(markerLocation, null);

  sandbox.route.elevation.onlineAllowed = false;
  vm.runInContext("renderElevation(route)", sandbox);
  assert.equal(elements.get("elevation-fetch").classList.contains("hidden"), true);
});
