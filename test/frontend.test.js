const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const vm = require("node:vm");
const path = require("node:path");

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
