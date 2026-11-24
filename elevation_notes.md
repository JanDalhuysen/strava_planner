# Elevation ideas for Strava Segment Planner

## Implementation status

Implemented: GPX import with road-edge matching and per-ride median aggregation; local elevation sidecars and import report; route sampling; optional Open Topo Data SRTM30 fallback
with batching/rate limits/persistent caching; source-aware smoothing and ascent/gradient calculations; total and recovery ascent/descent and per-leg summaries; interactive
elevation chart with map cursor; optional sustained-gradient map colours; GPX `<ele>` export. Original map coordinate arrays remain unchanged.

Imported the supplied 10 rides: 30,860 points with elevation, 30,798 matched points, 869 road edges, 43 named streets and 894 supported road nodes in the saved Somerset West
network. Reimport after adding rides using `npm run import:elevation`. See README for operation and accuracy limits.

Still future work: elevation-aware recovery route selection, automatic climb detection, additional elevation providers, and local DEM raster hosting. GPX and terrain heights have
separate provenance; calculations do not cross source changes because their vertical references have not been aligned.

## Recommended first release

Fetch elevation for the generated route, cache it locally, and display an interactive elevation profile with total ascent, descent, and ascent during recovery. Include elevation in
GPX exports. Assess the results around Somerset West before using elevation to influence routing.

## Data sources

- **Open Topo Data:** https://www.opentopodata.org/#public-api — recommended starting point for a personal planner. Its public API offers SRTM at approximately 30 m resolution
  covering South Africa. Published limits checked on 7 October 2026: 100 locations per request, one request per second, and 1,000 requests per day. API documentation:
  https://www.opentopodata.org/api/
- **Open-Meteo:** https://open-meteo.com/en/docs/elevation-api — worldwide Copernicus GLO-90 elevation at 90 m resolution, with up to 100 coordinates per request. Its free hosted
  service is for noncommercial use; commercial use requires a paid plan. Credit Open-Meteo and Copernicus. Pricing: https://open-meteo.com/en/pricing
- **OpenTopography:** https://www.opentopography.org/developers — regional DEM downloads including 30 m SRTM and Copernicus data, useful for later local/offline lookups. Its API
  requires a key. It also offers a point elevation API: https://opentopography.org/blog/new-point-elevation-api-opentopography

Example batch request:

```text
https://api.opentopodata.org/v1/srtm30m?locations=-34.08,18.85|-34.09,18.86
```

The response contains elevation in metres for each location. Grid resolution describes approximate horizontal spacing, not vertical accuracy or guaranteed road-level accuracy.
Recheck provider limits and terms before implementation.

## Integration into this project

1. Add `services/elevation.js` for batched server-side requests, rate limiting, timeouts, and persistent caching under `data/`. Include the dataset and coordinate in cache keys to
   avoid mixing sources.
2. Enrich generated `legs` after `stitchRoute()` in `routes/planner.js`. Sample along route polylines at roughly 30–50 m intervals for SRTM30, including leg boundaries, rather than
   querying only widely spaced OSM nodes. Deduplicate lookup coordinates but preserve repeated traversals in the route profile.
3. Keep map coordinates as `[lat, lon]`. `services/validation.js` currently requires exactly two values per coordinate, so adding a third value would break exports. Return a
   separate ordered profile containing cumulative distance, latitude, longitude, elevation, and leg index.
4. Calculate total and per-leg ascent/descent and gradient. Gradient is `100 * elevationChange / horizontalDistance`. Smooth elevations before adding positive changes for ascent.
   Estimate grade over a distance window, initially about 100 m, to reduce noise. Retain unknown values as unknown, never zero, and avoid computing across missing stretches.
5. Update `services/export.js` to emit `<ele>` within GPX track points when known. If exporting the sampled profile, carry those points through the export flow and validate them
   too.
6. If the elevation provider fails, still return the generated route and mark elevation unavailable.

Proposed profile point:

```js
{
  distanceMeters: 1250,
  lat: -34.08,
  lon: 18.85,
  elevationMeters: 142,
  legIndex: 2
}
```

## Feature ideas

- Interactive elevation chart: orange effort sections and blue recovery sections, matching the current map. Hovering highlights the corresponding map location.
- Total ascent/descent, recovery ascent, and ascent for each effort.
- Climb previews showing length, elevation gain, average gradient, and steepest sustained section.
- Optional gradient colouring on the route map.
- A preference to minimise climbing between efforts while preserving the requested minimum recovery distance.

## Flatter recovery routing

Current recovery routing considers distance and repeated roads; an easy recovery leg can still contain a steep climb. `Graph.findDetourPath()` in `services/graph.js` is the natural
starting point.

Initially, score existing detour candidates using distance, repeated roads, and ascent. This improves selection only among existing candidates. Finding better alternatives later
requires elevation-aware graph search and elevation for candidate roads, not just the final route.

Keep physical distance separate from routing cost: a climbing penalty must never count towards the required recovery kilometres. Elevation and grade are directional; the same edge
climbs in one direction and descends in the other. Virtual snapped nodes and split edges also need elevation handling. Sampling long edges avoids missing intermediate hills.

## Using recorded rides

The user's next proposed source is GPX exports of their 10 most recent public Wahoo phone rides around Somerset West. They record duplicate activities on a Samsung Galaxy Watch and
a bike computer; select the public phone/Wahoo activities, usually named "cycling", and verify activity details rather than relying on the name alone.

Recorded GPX elevation could supplement or help evaluate terrain-model data. Inspect exported files for `<ele>` and check whether elevations come from the recording device or
subsequent processing. Preserve source provenance and avoid treating repeated noisy measurements as exact road elevations. These rides cover ridden streets only; unseen roads still
need a DEM or another source. Do not mix vertical references without checking compatibility.
