const test = require("node:test");
const assert = require("node:assert/strict");
const { geocodeCity } = require("../services/geocoder");

test("geocoding sets request timeouts and falls back after a provider failure", async (t) => {
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url, options) => {
    assert.ok(options.signal instanceof AbortSignal);
    calls++;
    if (calls === 1) {
      assert.match(url, /photon/);
      throw new Error("Provider unavailable");
    }
    assert.match(url, /nominatim/);
    return {
      ok: true,
      json: async () => [
        {
          type: "town",
          display_name: "Example Town",
          boundingbox: ["-34", "-33.9", "18", "18.1"],
          lat: "-33.95",
          lon: "18.05",
          osm_type: "relation",
          osm_id: 123,
        },
      ],
    };
  });
  const city = await geocodeCity("Example Town");
  assert.equal(calls, 2);
  assert.equal(city.osmType, "R");
  assert.deepEqual(city.bbox, { minLat: -34, maxLat: -33.9, minLon: 18, maxLon: 18.1 });
});
