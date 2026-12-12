# Strava Segment Planner

![Somerset West](somerset_west.png)

![Segments](segments.png)

## How it works

- **Select on the map the segments you want to cycle and set the distance you want to rest between each segment. The application will then calculate a route that covers all the
  selected segments in the specified order and will respect the segment direction.**

- **If two segments are closer to each other than the specified rest distance, the program will automatically choose a route that connects the two segments but is at least the
  specified rest distance apart.**

- **Click Generate Rest Route to generate the route. The application will then display the route on the map and will also provide a GPX file that you can download and use with your
  cycling computer.**

To plan a continuous ride, load a city's roads and select **Click-to-Route** under **Planning mode**. Click the start, then click along the roads you want to ride in order.
Each click snaps to a road and extends the route. After two connected points, use **Download GPX File** or **Download SVG Map** in the same panel. **Undo last point** removes the
last point and its connection, and **Clear route** starts a fresh draft.

## Running the Application

Requires Node.js 22 or newer.

1. **Install dependencies**:

   ```bash
   npm install
   ```

2. **Start the local server**:

   ```bash
   node server.js
   ```

3. Open your browser and navigate to `http://localhost:3000`.

Run regression checks with `npm test`. They use synthetic road networks and a local HTTP server; no external API calls are required.

For a different port, copy `.env.example` to `.env` and run `node --env-file=.env server.js`. A plain `npm start` uses the process environment and does not load `.env`
automatically.

The map opens in **Dark** mode. Choose **Original** to see the standard OpenStreetMap colours. The switch only affects the base map.
Use the shortcuts at the top of the sidebar to jump to GPX, Heatmap, Replay or Plan route. On narrow phones, scroll the controls below the map.

## Open a GPX file

Use **Open GPX** in the sidebar to select a downloaded activity from `ride_exports`, then click **Open selected**. **Refresh** picks up newly downloaded files. Alternatively,
**Browse computer...** opens the normal file picker for a GPX anywhere on your computer; that file is read in your browser without being uploaded or copied. The track appears in
purple, with start/end markers and its distance. **Zoom to track** returns to it; **Clear track** removes it. No city download is required. Tracks, routes, and waypoints are
supported, up to 20 MB and 100,000 points. Separate track sections stay separate on the map.

After opening a track or route, use **Crop track** to choose the first and last points to keep with the start/finish sliders or point numbers. The retained section is purple;
the full track remains faintly visible for reference. Endpoint timestamps, retained distance, elapsed time and point count update as you adjust the crop. **Reset crop** restores
the full selection. **Save cropped GPX** downloads a new `_cropped.gpx` file, keeping original timestamps, elevation, heart rate, cadence and other point extensions. The source
file stays unchanged, separate sections stay separate, and waypoints remain included. Files containing only waypoints cannot be cropped. This all happens locally in your browser.
Cropping does not guarantee that Strava will accept a corrected activity as a new upload; it may still recognise it as a duplicate.

**Download ride PNG** exports the opened track or route as a 1200 × 1200 transparent image with an orange outline, GPX distance, elapsed time and ride date. Elapsed time runs from the
first to the last recorded timestamp and includes stops. The date comes from a Strava download filename or the GPX timestamps in your browser's time zone. To export a cropped ride,
save and open the cropped GPX first.

**Make ride postcard** pairs the opened GPX with a photo from your computer. Choose the overlay corner and a 4:5 portrait or 9:16 story crop, then download a PNG with the orange
route, ride date, GPX distance, and elapsed time. The browser processes the photo locally.

## Ride replay video

Open **Ride Replay → Make replay video**. Load a month of downloaded rides or choose several local GPX files. The 20-second portrait preview draws each track in recorded order on
the same map and brightens overlapping roads as rides accumulate. Use the playback slider to inspect a ride, or choose **Download video** and keep the tab visible while the browser
records. The export is 1080 × 1920 at up to 30 fps. The browser selects MP4 or WebM based on its available encoder. The month picker uses dates in downloaded GPX filenames.

## Personal heatmap

In **Personal Heatmap**, click **Load all downloaded GPX** to combine every GPX in `ride_exports`. Click it again after downloading more rides to rebuild the heatmap. **Choose GPX
files...** lets you select several files elsewhere on your computer; these stay in your browser.

Line width increases with frequency, from thin blue through green to thick red. Each GPX file counts once per location, so dense recordings, stops, and
repeat laps within a file do not inflate the count. The legend shows the highest number of files covering a stretch. Colours are relative to the selected files. Use **Show
heatmap**, **Zoom to heatmap**, or **Clear heatmap** to control the overlay. Your segments and planned route remain available.

This is an estimate from recorded GPS tracks, with about 20 metres of tolerance for GPS drift; closely spaced roads can overlap. It requires no city road download. Separate GPX
sections and GPS jumps over one kilometre are excluded from connecting lines. Unreadable files are skipped with a reason. Large collections are processed in a background worker; if
the collection is too large, select fewer files.

## Exploration Atlas

Run `npm run analyse:atlas` to turn all downloaded GPX files in `ride_exports` into a
personal exploration history. Open `data/ride-atlas/atlas.html` in your browser: drag
and zoom, select a ride to highlight its newly explored territory, move the date
slider to replay growth, or choose **Forgotten territory** to find places to revisit.
The report works completely offline; your recorded tracks provide the map context.

```bash
npm run analyse:atlas
npm run analyse:atlas -- --tile-meters 100 --stale-days 21 --as-of 2026-10-08
npm run analyse:atlas -- --folder device_exports --out data/ride-atlas/devices
```

Defaults are 250 m tiles and 30 days without a visit, measured at the latest ride
date. `--as-of YYYY-MM-DD` changes the reference date. Markdown, JSON and GeoJSON
reports are saved alongside the HTML and overwritten on rerun. First visits mean
first in the supplied collection; tiles measure approximate territory rather than
completed streets. Same-day recordings share discovery credit and count as one
visit day. Track sections and GPS jumps over 1 km stay separate. Use separate folders
for different regions; the atlas rejects rides more than 300 km from its origin.
Unreadable and undated files are skipped with reasons. Reports contain personal
locations and the default output folder is ignored by Git.

Four feature ideas and the implementation rationale are in
[docs/ride-analysis-ideas.md](docs/ride-analysis-ideas.md).

## Elevation from rides and terrain

### Compare three devices and repeated routes

The downloader can include Wahoo, XOSS SPRINT and Samsung Health for a date range:

```bash
npm run strava:gpx -- --channel msedge --devices all --include-private --since 2026-10-04 --until 2026-10-07 --out device_exports --limit 20 --max-pages 1
npm run compare:devices
```

`--include-private` reads your verified private activity exports without changing their visibility. The normal downloader default remains Wahoo with Everyone visibility.
`--devices wahoo,xoss,samsung` selects individual families; `--since` and `--until` are inclusive dates. Increase `--max-pages` for a longer period.

`compare:devices` reads GPX files and verified device labels from the downloader's batch reports in `device_exports`, plus the latest 12 recordings in `ride_exports`. It compares
200 distance-spaced locations against the other track within 20 m, interpolating its elevation between neighboring points. A comparable full route requires at least 90% overlap in
both directions and distances within 12%; other qualifying comparisons are labelled shared stretches. Different recording intervals and ride directions are supported. Markdown and
JSON reports under `data/elevation/comparisons` include same-day device comparisons and repeated full routes across days. These compare Strava GPX exports, whose elevations may
reflect Strava processing, rather than establishing raw device sensor accuracy.

The GPX `<ele>` field carries elevation in metres. Strava generally uses recognized barometric device heights, or looks up GPS locations in its elevation basemap when barometric
data is unavailable; it also smooths profiles. [Strava elevation documentation](https://support.strava.com/en-us/articles/15401909-elevation). For the originally uploaded device
file, use [Export Original](https://support.strava.com/en-us/articles/15401919-how-do-i-export-my-strava-data).

### Compare your latest GPX elevations with terrain

Run `npm run compare:elevation` to compare the latest four GPX rides in `ride_exports` with Open Topo Data SRTM30m. For three rides:

```bash
npm run compare:elevation -- --rides 3
```

The script selects up to 100 original GPX points per ride, spread by distance, and looks up terrain at the same coordinates. It prints the average signed difference, mean absolute
difference, RMSE, correlation, and RMSE after removing a constant offset. Markdown, CSV, and JSON reports are saved under `data/elevation/comparisons`. Positive differences mean
your GPX is higher. Smaller errors indicate closer agreement; correlation near 1 indicates similar rises and falls. Elevations are estimates, and the GPX height reference may
differ from SRTM. This check does not compare total climbing from sparse samples.

Use `--rides 4`, `--samples 200`, `--folder "C:\path\to\rides"`, or `--offline` to customize the run. Files with downloader date names are ordered by that date; other names use
modification time. The script reuses the app's terrain cache, batches at most 100 locations, and respects its request and daily limits. Online runs send sampled coordinates to Open
Topo Data. Original GPX files remain local.

### Weekly and monthly Wahoo cycling totals

Use the existing saved Strava login to read your My Activities table and verify
each relevant cycling activity's device with Playwright:

```powershell
npm.cmd run strava:totals -- --channel chrome --month 2026-10
npm.cmd run strava:totals -- --channel chrome --month 2026-10 --group week
npm.cmd run strava:totals -- --channel chrome --since 2026-10-01 --until 2026-11-15 --group week
```

On Windows PowerShell, `npm.cmd` avoids argument forwarding problems in the
`npm.ps1` wrapper. On other platforms use `npm` instead.

Only **Wahoo** recordings count, including private activities. This matches the
Wahoo phone app preference; watch and other computer recordings are excluded.
Cycling includes Ride, Mountain Bike Ride, Gravel Ride, E-Bike Ride, E-Mountain
Bike Ride, Virtual Ride, Handcycle and Velomobile. No GPX downloads or API/MCP
credentials are required. Use `--channel msedge` if preferred. If login expires,
use the session-capture instructions below, including the Google login workaround.

Keep the website in English and My Activities sorted by **Date, newest first**.
Dates follow Strava's displayed local calendar date; numeric dates default to
day/month/year (use `--date-order mdy` for month/day/year). Weeks start Monday;
weeks overlapping the date boundaries include only days in the requested range.
Zero-ride periods are included. Totals sum the website's displayed, rounded
distances, converting miles to kilometres; they may differ slightly from totals
computed from unrounded data or GPX tracks.

The terminal prints totals and saves Markdown and JSON reports with an activity
audit under `data/ride-totals/` (ignored by Git). Unknown dates/devices/distances,
errors or reaching the default 50-page limit mark results **PARTIAL** and return
a nonzero exit code. Increase `--max-pages` to search further. Repeated activity
IDs count once; separate Wahoo uploads of the same outing are not merged. Nothing
is edited or deleted. `--headed` shows the browser; `--help` lists options.

### Download recent Wahoo GPX recordings

The standalone [Playwright downloader](scripts/download-strava-gpx.mjs) uses your signed-in Strava website session. Install its browser once:

```bash
npm install
npx playwright install chromium
```

Sign in manually in the browser that opens, complete any verification, then press Enter in the terminal:

```bash
npm run strava:login
```

Review a batch first, then download:

```bash
npm run strava:gpx -- --dry-run --limit 30
npm run strava:gpx -- --limit 30
```

The script starts at **Training → My Activities**, follows next-page links, and defaults to a cap of 30 verified matches or 20 list pages. It reads each activity's device field and
the selected visibility in its edit form. It defaults to Wahoo devices and **Everyone** visibility. Add `--include-private` to also include your **Followers** and **Only You**
activities, and `--rides-only` to select cycling activities by their Strava sport. Use `--since YYYY-MM-DD` and `--until YYYY-MM-DD` for an inclusive date range. With a start date
and the list sorted newest first, the script stops once it reaches older activities. Set the Strava website language to English and use `--date-order dmy` if the site displays
numeric dates with the day first.

Files are saved as `ride_exports/YYYY-MM-DD_ACTIVITY_ID.gpx`. The script scans the output folder before opening Strava and reuses valid GPX files by activity ID, so multiple rides
on the same date are handled separately. Existing matches count toward the batch limit. Failures are recorded and return a nonzero exit code. The limit counts verified matches,
including failed exports, so consult the report for the actual download count. Every run writes a `batch-*.json` report in the output folder, including dry runs. Unknown fields,
unavailable GPS exports, and website layout changes can produce fewer than 30 files. An empty result also returns a nonzero exit code. The script spaces inspections by one second
and stops on authentication/access/rate-limit errors.

Use `--headed` to see a batch, `--max-pages 50` to search further, or `--out "path/to/gpx"` for another folder. On Windows or WSL, run login and downloads in an environment that
can open a browser window. To use installed Chrome instead of bundled Chromium, add `--channel chrome` to **both** commands; `--channel msedge` also works. Run
`npm run strava:gpx -- --help` for all options. If login expires, repeat `npm run strava:login` with the same browser channel.

The saved session is under `playwright/.auth/strava.json`; it and the default download folder are ignored by Git. Treat the session file like a password and do not share it. If you
choose custom paths with `--state` or `--out`, keep those files out of version control too. Authentication and downloads follow the official
[Playwright authentication](https://playwright.dev/docs/auth) and [download](https://playwright.dev/docs/downloads) guidance.

#### Keep Google sign-in using a normally launched browser

If Google refuses login in Playwright's browser, launch Chrome yourself with a separate persistent profile, sign in **before connecting Playwright**, then capture the Strava
session. This uses [Playwright's CDP connection](https://playwright.dev/docs/api/class-browsertype#browser-type-connect-over-cdp). Chrome 136+ requires a separate profile for
remote debugging; your everyday Chrome profile cannot be used with this method. See [Chrome's debugging changes](https://developer.chrome.com/blog/remote-debugging-port). Google
may still require verification or reject login; this does not guarantee acceptance.

In **Windows PowerShell**, launch Chrome (adjust the executable path if installed elsewhere):

```powershell
& "$env:ProgramFiles\Google\Chrome\Application\chrome.exe" --remote-debugging-address=127.0.0.1 --remote-debugging-port=9222 --user-data-dir="$env:LOCALAPPDATA\StravaGpxBrowser" "https://www.strava.com/login"
```

For Edge, use the same flags with `"${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe"` as the executable. Finish **Continue with Google** in this browser, wait until
you are back in your signed-in Strava account, and leave the browser open. From another PowerShell terminal in this project, using Windows Node.js:

```powershell
npm run strava:login -- --cdp http://127.0.0.1:9222
```

The script verifies access to My Activities, saves only Strava cookies and origin storage (excluding Google cookies), closes its own temporary tab, and disconnects. It does not
read or decrypt browser cookie databases. You can now close that browser and run normal batches:

```powershell
npm run strava:gpx -- --channel chrome --dry-run --limit 30
npm run strava:gpx -- --channel chrome --limit 30
```

Use `--channel msedge` for Edge. Keep debugging on localhost and close the debugging browser after session capture: the local debugging endpoint grants browser control. The
separate profile itself retains its login data; use it only for this workflow. When the saved Strava session expires, repeat the launch and capture steps with the same profile
folder. Do not open two browsers simultaneously with that folder.

To use the new downloads for the planner's elevation data:

```bash
npm run import:elevation -- ride_exports W_761712072
```

This rebuilds the elevation sidecar from that folder. To retain the previous ten rides as well, put both batches in the same input folder before importing.

The generated route now includes an elevation profile, ascent/descent, recovery ascent, per-leg climbing summaries, and an optional map gradient overlay. Hover over the profile or
use its slider to highlight the corresponding map point. Efforts are green and recovery sections are blue. GPX downloads include sampled track points and `<ele>` values wherever
elevation is known.

Import GPX recordings after downloading the city's road network:

```bash
npm run import:elevation
```

The defaults are `strava-wahoo-last-10/` and the saved Somerset West network (`W_761712072`). For another folder or city:

```bash
npm run import:elevation -- "path/to/your/gpx-folder" W_761712072
```

This reads all GPX files in that folder and rebuilds a separate elevation sidecar under `data/elevation/`; original rides and OSM data remain unchanged. Add future rides to the
same folder and rerun it. Restart the server after changing road-network caches; elevation imports themselves are reloaded when the sidecar changes. The import report is
`data/elevation/import_W_761712072.md`.

Run `npm run check:elevation` for an end-to-end route and GPX export check using the imported Somerset West data. To also check the terrain provider, run
`node scripts/check-elevation.js --online`; this makes up to one 100-point request and caches the returned SRTM elevations. Ordinary `npm test` uses synthetic/mocked elevation data
and makes no external requests.

Recorded points are matched to road edges within 15 m, with heading checks when moving. Each ride contributes one median observation per 20 m road bin; repeated rides are combined
with medians. Bins with more than 15 m disagreement between rides are rejected. A route uses observations only on its actual road edge and within 40 m of supporting observations,
including snapped virtual endpoints. Single-ride estimates are allowed and identified as such. GPS drift, nearby parallel roads and bridges remain sources of uncertainty. GPX
elevations may have been processed by Strava; their original sensor and vertical reference cannot be established from these exports.

Recorded elevations and cached SRTM elevations are used automatically. Select **Fill elevation gaps with Open Topo Data** before generating a route to fetch missing elevations.
Only uncovered route coordinates are sent; original GPX files, timestamps and health data stay local. The [Open Topo Data API](https://www.opentopodata.org/api/) uses the `srtm30m`
dataset. Its [public limits](https://www.opentopodata.org/#public-api) are 100 locations/request, one request/second and 1,000 calls/day. The application serialises calls, spaces
them by at least 1.1 seconds, persists a daily attempt count, and limits each route generation to ten batches (1,000 new points). These limits apply to this application instance;
avoid running multiple servers concurrently against the same cache. Generate again to fill remaining gaps on very long routes. Network failures leave the route and known elevations
usable.

Set `ELEVATION_ONLINE=false` in the server environment to prohibit online elevation lookups. The checkbox defaults off. Cached no-data responses remain unknown. Terrain cache keys
include the provider/dataset and coordinates. Attributions appear in the interface. Public API limits/terms can change; check the linked documentation before hosted deployment.

Profiles retain original road vertices and add samples along long edges at about 40 m spacing (coarser on very long routes). Heights are smoothed within each continuous source
using a 40 m median window; ascent uses a cumulative 3 m deadband and gradients are estimated over roughly 100 m. Missing values and changes between recorded and terrain sources
break the calculation, avoiding artificial climbing caused by unknown datum offsets. Coverage, partial totals and source counts are shown explicitly. An asterisk marks a partial
climbing total. Different elevation systems can give different totals.

Personal ride exports and derived elevation caches are ignored by Git. The importer does not publish or upload them.

Flatter recovery routing, automatic climb detection and additional providers are future work; the new gradient overlay informs route assessment but does not change route selection.
Further ideas and rationale are in [elevation_notes.md](elevation_notes.md).

## Current behavior and limitations

- Segments are drawn manually on OpenStreetMap roads. There is currently no Strava account connection or Strava segment import.
- The generated route follows the segment order shown in the sidebar. Use the arrows to change that order.
- A rest route must meet the requested minimum distance. If the detour search cannot find one, route generation reports an error; try a shorter rest distance. The search uses one
  intermediate waypoint and can miss routes that require more complex loops.
- Rest routing first avoids effort edges, but may reuse them when needed to find a connection.
- Editing a segment or changing the rest distance clears the generated route. Generate it again before downloading.
- Downloaded city networks are stored under `data/`. Saved cities can be loaded without downloading their road data again, but map tiles, icons, and fonts still need internet
  access.
- Drawn segments currently live in browser memory and are lost on refresh. The segment storage API is not connected to the interface yet.
- Routing currently considers generic road direction, but does not implement bicycle access restrictions, bicycle-specific one-way exceptions, surface preferences, or turn
  restrictions.
