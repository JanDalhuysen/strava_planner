#!/usr/bin/env node
import { access, chmod, mkdir, readdir, readFile, rename, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline/promises";

const BASE = "https://www.strava.com";
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const ACTIVITY_LIST_LINKS = '#search-results tbody a[data-field-name="name"][href*="/activities/"]';
const CYCLING = new Set(["ride", "mountainbikeride", "gravelride", "ebikeride", "emountainbikeride", "virtualride", "handcycle", "velomobile"]);
const HELP = `Download your recent Wahoo + Everyone Strava activities.

  node scripts/download-strava-gpx.mjs --login
  node scripts/download-strava-gpx.mjs --dry-run --limit 30
  node scripts/download-strava-gpx.mjs --limit 30

Options:
  --login             Open a browser for manual login and save the session
  --limit N           Stop after N verified matches (default: 30)
  --max-pages N       Maximum activity-list pages to inspect (default: 20)
  --out PATH          Download folder (default: ride_exports)
  --state PATH        Session file (default: playwright/.auth/strava.json)
  --channel NAME      Installed browser, e.g. chrome or msedge
  --cdp URL           With --login: save Strava session from a local debug browser
  --headed            Show the browser during a batch
  --dry-run           Inspect activities and write a report without GPX downloads
  --devices LIST      wahoo (default), xoss, samsung, or all; comma-separated
  --since YYYY-MM-DD  Earliest activity date to include
  --until YYYY-MM-DD  Latest activity date to include
  --date-order ORDER  Numeric activity-list dates: mdy (default) or dmy
  --include-private   Also download your verified Followers / Only You activities
  --rides-only        Include only cycling activities
  --help              Show this help

The output folder is scanned for valid GPX files before any downloads.
Existing activities are matched by Strava ID and count toward the limit.
The activity table is paged automatically. GPX download attempts are spaced by a 10-second pause.
Use an English Strava interface. Unknown metadata is skipped, never assumed.`;

export function positiveInteger(value, name) {
  if (!/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) {
    throw new Error(`${name} must be a positive integer.`);
  }
  return Number(value);
}

export function deviceFamily(value) {
  if (/\bwahoo\b/i.test(value || "")) return "wahoo";
  if (/\bxoss\s+sprint\b/i.test(value || "")) return "xoss";
  if (/\bsamsung\s+health\b/i.test(value || "")) return "samsung";
  return null;
}

export function selectedDevices(value) {
  const devices =
    value === "all"
      ? ["wahoo", "xoss", "samsung"]
      : [
          ...new Set(
            value
              .toLowerCase()
              .split(",")
              .map((s) => s.trim()),
          ),
        ];
  if (!devices.length || devices.some((s) => !["wahoo", "xoss", "samsung"].includes(s))) throw new Error("--devices must be wahoo, xoss, samsung, or all (comma-separated).");
  return devices;
}

export function activityId(href) {
  const url = new URL(href, BASE);
  return url.origin === BASE ? url.pathname.match(/^\/activities\/(\d+)\/?$/)?.[1] : undefined;
}

async function activityListLinks(page) {
  // The global footer renders five recent links before the activity table loads.
  // Wait for and read only the actual My Activities results.
  const links = page.locator(ACTIVITY_LIST_LINKS);
  await links.first().waitFor();
  return links;
}

export async function readActivityPage(page, dateOrder = "mdy") {
  const links = await activityListLinks(page);
  const rows = await links.evaluateAll((nodes) =>
    nodes.map((node) => {
      const row = node.closest("tr");
      return {
        href: node.href,
        date: row?.querySelector(".col-date")?.textContent.trim(),
        sport: row?.querySelector('[data-field-name="sport_type"]')?.textContent.trim(),
      };
    }),
  );
  const dateDescending = (await page.locator('#search-results th.col-date.active[data-order="DESC"]').count()) > 0;
  return { rows: rows.map((row) => ({ ...row, date: tableDate(row.date, dateOrder) })), dateDescending };
}

export async function readActivityLinks(page) {
  const links = await activityListLinks(page);
  return links.evaluateAll((nodes) => nodes.map((node) => node.href));
}

export async function nextActivityPage(page, before) {
  const next = page.locator('.pagination .next_page, a[rel="next"], .pagination a.next, .pagination li.next a').first();
  if (!(await next.count()) || !(await next.isVisible()) || !(await next.isEnabled())) return false;
  if (await next.evaluate((el) => !!el.closest('.disabled, [aria-disabled="true"]'))) return false;
  await next.click();
  // AJAX pagination may clear the table first. An empty table is not a new page,
  // and the unchanged footer must not count as pagination progress.
  await page.waitForFunction(
    ({ selector, previous }) => {
      const links = Array.from(document.querySelectorAll(selector)).map((el) => el.href);
      return links.length > 0 && links.some((href) => !previous.includes(href));
    },
    { selector: ACTIVITY_LIST_LINKS, previous: before },
  );
  return true;
}

export function localCdpEndpoint(value) {
  const url = new URL(value);
  if (!["http:", "https:", "ws:", "wss:"].includes(url.protocol) || !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname) || url.username || url.password) {
    throw new Error("--cdp must be a localhost browser debugging URL, e.g. http://127.0.0.1:9222.");
  }
  return url.href;
}

export function stravaStorageState(storage) {
  const isStrava = (host) => /(^|\.)strava\.com$/i.test(host.replace(/^\./, ""));
  return {
    cookies: storage.cookies.filter((cookie) => isStrava(cookie.domain)),
    origins: storage.origins.filter((origin) => isStrava(new URL(origin.origin).hostname)),
  };
}

async function saveSession(context, state) {
  await mkdir(path.dirname(state), { recursive: true, mode: 0o700 });
  const storage = stravaStorageState(await context.storageState());
  await writeFile(state, JSON.stringify(storage, null, 2), { mode: 0o600 });
  await chmod(state, 0o600);
  console.log(`Strava session saved to ${state}`);
}

export async function saveAttachedSession(chromium, endpoint, state) {
  const browser = await chromium.connectOverCDP(endpoint, { timeout: 20000 });
  let page;
  try {
    const context = browser.contexts()[0];
    if (!context) throw new Error("Connected browser has no existing context.");
    page = await context.newPage();
    page.setDefaultTimeout(20000);
    page.setDefaultNavigationTimeout(45000);
    await goto(page, `${BASE}/athlete/training`);
    await page.locator('a[href*="/activities/"], #training-log, .training-log').first().waitFor();
    await saveSession(context, state);
  } finally {
    // Close our own tab, then disconnect from the externally launched browser.
    try {
      if (page) await page.close();
    } finally {
      await browser.close();
    }
  }
}

export function dateOnly(value) {
  // Preserve the activity's displayed calendar date instead of converting to UTC.
  const iso = value?.match(/^(\d{4}-\d{2}-\d{2})(?:T|$)/)?.[1];
  if (iso) {
    const date = new Date(`${iso}T00:00:00Z`);
    return Number.isFinite(date.getTime()) && date.toISOString().startsWith(iso) ? iso : null;
  }
  const english = value?.match(/\b(January|February|March|April|May|June|July|August|September|October|November|December)\s+(\d{1,2}),?\s+(\d{4})\b/i);
  if (!english) return null;
  const month = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"].indexOf(english[1].toLowerCase()) + 1;
  return dateOnly(`${english[3]}-${String(month).padStart(2, "0")}-${english[2].padStart(2, "0")}`);
}

export function tableDate(value, order = "dmy") {
  const text = value?.trim() || "";
  const iso = dateOnly(text);
  if (iso) return iso;
  const numeric = text.match(/(?:^|\s)(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!numeric) return null;
  const [, first, second, year] = numeric;
  const [month, day] = order === "dmy" ? [second, first] : [first, second];
  return dateOnly(`${year}-${month.padStart(2, "0")}-${day.padStart(2, "0")}`);
}

export function isCycling(sport) {
  return CYCLING.has(sport.toLowerCase().replace(/[^a-z]/g, ""));
}

export function isTrackGpx(text) {
  const xml = text.replace(/^\uFEFF/, "").trim();
  return (
    !/<(?:html|!doctype\s+html)\b/i.test(xml) &&
    /^(?:<\?xml[^>]*\?>\s*)?(?:<!--[\s\S]*?-->\s*)*<gpx\b/i.test(xml) &&
    /<\/gpx>\s*$/i.test(xml) &&
    /<trkpt\b[^>]*\blat=["'][^"']+["'][^>]*\blon=["'][^"']+["']/i.test(xml)
  );
}

export async function scanExistingGpx(out) {
  const files = await readdir(out, { withFileTypes: true });
  const existing = new Map();
  for (const file of files) {
    const match = file.name.match(/^(\d{4}-\d{2}-\d{2})_(\d+)\.gpx$/i);
    if (!file.isFile() || !match || !dateOnly(match[1]) || existing.has(match[2])) continue;
    const contents = await readFile(path.join(out, file.name), "utf8").catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
    if (contents && isTrackGpx(contents)) existing.set(match[2], file.name);
  }
  return existing;
}

async function exists(filename) {
  try {
    await access(filename);
    return true;
  } catch (error) {
    if (error.code === "ENOENT") return false;
    throw error;
  }
}

export async function goto(page, url) {
  const response = await page.goto(url, { waitUntil: "domcontentloaded" });
  if (/\/(login|session)(?:\/|$)/.test(new URL(page.url()).pathname)) {
    throw new Error("Strava session expired. Run again with --login.");
  }
  if (response && !response.ok()) throw new Error(`Strava returned HTTP ${response.status()} at ${url}`);
  if (await page.getByText(/verify you are human|just a moment|access denied/i).count()) {
    throw new Error("Strava displayed a verification or access page. Try --headed or refresh with --login.");
  }
}

// Read rendered device fields only; never infer a device from an activity title.
export function renderedDevice() {
  const clean = (text) => text?.replace(/\s+/g, " ").trim() || "";
  for (const el of document.querySelectorAll('.device, .device-type, .device-name, [data-testid="device-name"]')) {
    if (el.getClientRects().length && clean(el.textContent)) return clean(el.textContent);
  }
  for (const el of document.querySelectorAll("dt, th, label, span, div")) {
    if (el.getClientRects().length && /^(?:Device|Device name):?$/i.test(clean(el.textContent))) {
      const value = clean(el.nextElementSibling?.textContent);
      if (value && value.length < 120) return value;
    }
  }
  return null;
}

export async function readDevice(page) {
  await page.waitForFunction(renderedDevice, null, { timeout: 5000 }).catch((error) => {
    if (error.name !== "TimeoutError") throw error;
  });
  return page.evaluate(renderedDevice);
}

// Visit the owner's edit form to read the actual selected visibility value.
// Nothing is filled, submitted, saved, or changed.
export async function readEditMetadata(page, id) {
  await goto(page, `${BASE}/activities/${id}/edit`);
  await page.locator("form").first().waitFor();
  await page
    .waitForFunction(() => Array.from(document.querySelectorAll('select, input[type="radio"]:checked')).some((el) => /visibility|privacy/i.test(`${el.name} ${el.id}`)), null, {
      timeout: 5000,
    })
    .catch((error) => {
      if (error.name !== "TimeoutError") throw error;
    });
  return page.evaluate(renderedEditMetadata);
}

export function renderedEditMetadata() {
  const clean = (s) => s?.replace(/\s+/g, " ").trim() || "";
  const visibility = [];
  for (const el of document.querySelectorAll('select, input[type="radio"]:checked')) {
    const identity = `${el.name} ${el.id}`;
    if (!/visibility|privacy/i.test(identity)) continue;
    const label =
      el.tagName === "SELECT"
        ? clean(el.selectedOptions[0]?.textContent)
        : clean(
            Array.from(el.labels || [])
              .map((x) => x.textContent)
              .join(" "),
          );
    // Strava's radio labels contain both a title and explanatory paragraphs.
    // Use the selected control's explicit value, never an unselected label.
    const knownValue = { everyone: "Everyone", followers_only: "Followers", only_me: "Only You" }[el.value];
    if (knownValue || label) visibility.push(knownValue || label);
  }
  const dates = Array.from(document.querySelectorAll("input"))
    .filter((el) => el.type === "date" || /(?:^|[_\[])date(?:$|\])/i.test(el.name) || /start_date(?:_local)?(?:$|\])/i.test(el.name))
    .map((el) => el.value);
  return { visibility, dates };
}

async function downloadGpx(page, id, filename) {
  // Start listening before navigation: the response is a browser download.
  const pending = page.waitForEvent("download", { timeout: 45000 });
  const navigation = page.goto(`${BASE}/activities/${id}/export_gpx`, { waitUntil: "commit" }).catch((error) => {
    if (!/download is starting|ERR_ABORTED/i.test(error.message)) throw error;
  });
  const [download] = await Promise.all([pending, navigation]);
  const failure = await download.failure();
  if (failure) throw new Error(`Download failed: ${failure}`);
  const temporary = `${filename}.${process.pid}.part`;
  try {
    await download.saveAs(temporary);
    if (!isTrackGpx(await readFile(temporary, "utf8"))) throw new Error("Export did not contain a GPX track (possibly no GPS data).");
    await rename(temporary, filename);
  } finally {
    await unlink(temporary).catch((error) => {
      if (error.code !== "ENOENT") throw error;
    });
  }
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      login: { type: "boolean" },
      headed: { type: "boolean" },
      "dry-run": { type: "boolean" },
      help: { type: "boolean" },
      limit: { type: "string", default: "30" },
      "max-pages": { type: "string", default: "20" },
      out: { type: "string", default: path.join(ROOT, "ride_exports") },
      state: { type: "string", default: path.join(ROOT, "playwright/.auth/strava.json") },
      channel: { type: "string" },
      cdp: { type: "string" },
      devices: { type: "string", default: "wahoo" },
      since: { type: "string" },
      until: { type: "string" },
      "date-order": { type: "string", default: "mdy" },
      "include-private": { type: "boolean" },
      "rides-only": { type: "boolean" },
    },
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  const limit = positiveInteger(values.limit, "--limit");
  const maxPages = positiveInteger(values["max-pages"], "--max-pages");
  const state = path.resolve(values.state);
  const out = path.resolve(values.out);
  const devices = selectedDevices(values.devices);
  if (!["mdy", "dmy"].includes(values["date-order"])) throw new Error("--date-order must be mdy or dmy.");
  for (const option of ["since", "until"]) {
    if (values[option] && dateOnly(values[option]) !== values[option]) throw new Error(`--${option} must be a valid YYYY-MM-DD date.`);
  }
  if (values.since && values.until && values.since > values.until) throw new Error("--since must be on or before --until.");
  if (values.cdp && !values.login) throw new Error("--cdp is for session capture only; use it with --login after signing in to Strava.");
  const endpoint = values.cdp ? localCdpEndpoint(values.cdp) : null;
  if (!values.login && !(await exists(state))) throw new Error("No saved session. Run with --login first.");
  let existing;
  if (!values.login) {
    await mkdir(out, { recursive: true });
    existing = await scanExistingGpx(out);
    console.log(`Found ${existing.size} previously exported activities with valid GPX files in ${out}.`);
  }
  const { chromium } = await import("playwright");
  if (endpoint) return saveAttachedSession(chromium, endpoint, state);
  const browser = await chromium.launch({ headless: !values.login && !values.headed, ...(values.channel ? { channel: values.channel } : {}) });
  const context = await browser.newContext({ acceptDownloads: true, locale: "en-US", ...(values.login ? {} : { storageState: state }) });
  context.setDefaultTimeout(20000);
  context.setDefaultNavigationTimeout(45000);
  const report = {
    started: new Date().toISOString(),
    dryRun: !!values["dry-run"],
    limit,
    devices,
    since: values.since,
    until: values.until,
    includePrivate: !!values["include-private"],
    ridesOnly: !!values["rides-only"],
    matches: 0,
    activities: [],
  };
  let reportFile;
  try {
    const list = await context.newPage();
    if (values.login) {
      await list.goto(`${BASE}/login`);
      const prompt = createInterface({ input: process.stdin, output: process.stdout });
      try {
        await prompt.question("Sign in in the browser, then press Enter here to save the session: ");
      } finally {
        prompt.close();
      }
      await goto(list, `${BASE}/athlete/training`);
      await list.locator('a[href*="/activities/"], #training-log, .training-log').first().waitFor();
      await saveSession(context, state);
      return;
    }
    reportFile = path.join(out, `batch-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    const detail = await context.newPage();
    const edit = await context.newPage();
    const exportPage = await context.newPage();
    let downloadAttempted = false;
    const seen = new Set();
    await goto(list, `${BASE}/athlete/training`);
    for (let number = 1; number <= maxPages && report.matches < limit; number++) {
      const { rows, dateDescending } = await readActivityPage(list, values["date-order"]);
      const activities = rows.map((row) => ({ ...row, id: activityId(row.href) })).filter(({ id }) => id && !seen.has(id));
      if (!activities.length) {
        report.stopReason = "No new activities on this page.";
        break;
      }
      console.log(`List page ${number}: checking ${activities.length} activities.`);
      for (const { id, date, sport } of activities) {
        if (report.matches >= limit) break;
        if (seen.has(id)) continue;
        seen.add(id);
        if (date && ((values.since && date < values.since) || (values.until && date > values.until))) continue;
        if (values["rides-only"] && !isCycling(sport || "")) continue;
        const item = { id, url: `${BASE}/activities/${id}` };
        report.activities.push(item);
        try {
          await goto(detail, item.url);
          await detail.locator("h1").first().waitFor();
          item.device = await readDevice(detail);
          item.deviceFamily = deviceFamily(item.device);
          if (!devices.includes(item.deviceFamily)) {
            item.status = "skipped";
            item.reason = item.device
              ? `Device is not ${devices.length === 1 && devices[0] === "wahoo" ? "Wahoo" : "one of the selected devices"}.`
              : "Device field could not be verified.";
          } else {
            const dates = await detail.locator("time").evaluateAll((nodes) => nodes.map((node) => node.getAttribute("datetime") || node.textContent));
            const metadata = await readEditMetadata(edit, id);
            item.visibility = metadata.visibility;
            item.date = date || [...metadata.dates, ...dates].map(dateOnly).find(Boolean);
            if (!item.date) {
              item.status = "skipped";
              item.reason = "Activity date could not be verified.";
            } else if ((values.since && item.date < values.since) || (values.until && item.date > values.until)) {
              item.status = "skipped";
              item.reason = "Outside the requested date range.";
            } else if (metadata.visibility.length !== 1 || !(values["include-private"] ? /^(Everyone|Followers|Only You)$/i : /^Everyone$/i).test(metadata.visibility[0])) {
              item.status = "skipped";
              item.reason =
                metadata.visibility.length === 1 && /^(Followers|Only You)$/i.test(metadata.visibility[0])
                  ? `Visibility is ${metadata.visibility[0]}, not Everyone.`
                  : "Selected Everyone visibility could not be verified.";
            } else {
              report.matches++;
              const saved = existing.get(id);
              const hasSavedFile = saved && (await exists(path.join(out, saved)));
              item.file = hasSavedFile ? saved : `${item.date}_${id}.gpx`;
              const filename = path.join(out, item.file);
              if (hasSavedFile) item.status = "existing";
              else if (values["dry-run"]) item.status = "matched";
              else if (await exists(filename)) {
                if (!isTrackGpx(await readFile(filename, "utf8"))) throw new Error("Existing file is invalid; move it aside before retrying.");
                item.status = "existing";
              } else {
                if (downloadAttempted) {
                  console.log("Waiting 10 seconds before the next GPX download attempt.");
                  await exportPage.waitForTimeout(10000);
                }
                downloadAttempted = true;
                await downloadGpx(exportPage, id, filename);
                item.status = "downloaded";
              }
            }
          }
        } catch (error) {
          item.status = "failed";
          item.reason = error.message;
          if (/session expired|HTTP (401|403|429)|verification or access/.test(error.message)) throw error;
        }
        console.log(`${id}: ${item.status}${item.reason ? ` — ${item.reason}` : ""}`);
        await writeFile(reportFile, JSON.stringify(report, null, 2));
        await list.waitForTimeout(1000);
      }
      if (report.matches >= limit) {
        report.stopReason = "Match limit reached.";
        break;
      }
      if (values.since && dateDescending && rows.every(({ date }) => date) && rows.some(({ date }) => date < values.since)) {
        report.stopReason = "Reached activities older than the requested start date.";
        break;
      }
      if (number === maxPages) break;
      if (
        !(await nextActivityPage(
          list,
          rows.map(({ href }) => href),
        ))
      ) {
        report.stopReason = "Reached the end of the activity list (no enabled next-page control).";
        break;
      }
    }
    report.stopReason ??= "Maximum list pages reached.";
    console.log(`${report.matches} verified matches. ${report.stopReason}\nReport: ${reportFile}`);
    if (!report.matches || report.activities.some((item) => item.status === "failed")) process.exitCode = 1;
  } catch (error) {
    report.error = error.message;
    throw error;
  } finally {
    report.finished = new Date().toISOString();
    try {
      if (reportFile) await writeFile(reportFile, JSON.stringify(report, null, 2));
    } finally {
      await browser.close();
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
