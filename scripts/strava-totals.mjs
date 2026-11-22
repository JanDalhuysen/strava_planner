#!/usr/bin/env node
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { activityId, dateOnly, deviceFamily, goto, nextActivityPage, positiveInteger, readActivityLinks, readDevice } from "./download-strava-gpx.mjs";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const CYCLING = new Set(["ride", "mountainbikeride", "gravelride", "ebikeride", "emountainbikeride", "virtualride", "handcycle", "velomobile"]);
const HELP = `Sum your Wahoo cycling activities using the Strava website and saved login.

  npm run strava:totals -- --channel chrome --month 2026-10
  npm run strava:totals -- --channel chrome --month 2026-10 --group week
  npm run strava:totals -- --since 2026-10-01 --until 2026-11-15 --group week

--month YYYY-MM      Calendar month (instead of --since / --until)
--since YYYY-MM-DD   First date, inclusive; requires --until
--until YYYY-MM-DD   Last date, inclusive; requires --since
--group month|week  Group by month (default) or Monday-start week
--channel NAME      Installed browser: chrome or msedge
--headed            Show the browser
--max-pages N       Maximum list pages (default 50); a truncated scan is partial
--date-order ORDER  Numeric website dates: dmy (default) or mdy
--state PATH        Saved login (default playwright/.auth/strava.json)
--out PATH          Reports (default data/ride-totals)

Includes your private activities. Only verified Wahoo cycling recordings count.
Uses displayed, rounded distances; converts miles to km. No GPX downloads.
Use an English website and My Activities sorted by Date, newest first.
Dates are the local calendar dates displayed by Strava. Boundary weeks contain
only dates inside your requested range. Unknown metadata makes a report partial.
Reports contain personal activity information; keep custom output folders private.`;

export function dateRange(values) {
  let { since, until } = values;
  if (values.month) {
    if (since || until || !/^\d{4}-(0[1-9]|1[0-2])$/.test(values.month)) throw new Error("Use --month YYYY-MM OR --since and --until.");
    since = `${values.month}-01`;
    const last = new Date(`${since}T12:00:00Z`);
    last.setUTCMonth(last.getUTCMonth() + 1, 0);
    until = last.toISOString().slice(0, 10);
  }
  if (!since || !until || dateOnly(since) !== since || dateOnly(until) !== until || since > until) {
    throw new Error("Specify --month YYYY-MM or a valid inclusive --since / --until range.");
  }
  return { since, until };
}

export function tableDate(value, order = "dmy") {
  const text = value?.trim() || "";
  const iso = dateOnly(text);
  if (iso) return iso;
  const numeric = text.match(/(?:^|\s)(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  if (!numeric) return null;
  const [, first, second, year] = numeric;
  return dateOnly(`${year}-${(order === "dmy" ? second : first).padStart(2, "0")}-${(order === "dmy" ? first : second).padStart(2, "0")}`) || null;
}

export function distanceKm(value) {
  const match = value
    ?.replace(/\s+/g, " ")
    .trim()
    .match(/^(\d+(?:,\d{3})*(?:\.\d+)?)\s*(km|mi|m)$/i);
  if (!match) return null;
  return Number(match[1].replaceAll(",", "")) * { km: 1, mi: 1.609344, m: 0.001 }[match[2].toLowerCase()];
}

export function isCycling(sport) {
  return CYCLING.has(sport.toLowerCase().replace(/[^a-z]/g, ""));
}

export function periodFor(date, group) {
  if (group === "month") return date.slice(0, 7);
  const monday = new Date(`${date}T12:00:00Z`);
  monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
  return monday.toISOString().slice(0, 10);
}

export function summarize(activities, { since, until, group }) {
  const buckets = new Map();
  // Include zero-ride periods, including boundary weeks.
  for (let date = since; date <= until;) {
    buckets.set(periodFor(date, group), { period: periodFor(date, group), rides: 0, distanceKm: 0 });
    const next = new Date(`${date}T12:00:00Z`);
    next.setUTCDate(next.getUTCDate() + 1);
    date = next.toISOString().slice(0, 10);
  }
  const seen = new Set();
  for (const item of activities) {
    if (item.status !== "included" || seen.has(item.id) || item.date < since || item.date > until) continue;
    seen.add(item.id);
    const bucket = buckets.get(periodFor(item.date, group));
    bucket.rides++;
    bucket.distanceKm += item.distanceKm;
  }
  return [...buckets.values()];
}

// Read only the displayed table cells, excluding nested quick-edit forms/footer.
export function renderedRows() {
  const clean = (el) => el?.textContent?.replace(/\s+/g, " ").trim() || "";
  return [...document.querySelectorAll("#search-results > tbody > tr")].map((row) => {
    const link = row.querySelector('a[data-field-name="name"][href*="/activities/"]');
    return {
      url: link?.href,
      title: clean(link),
      dateText: clean(row.querySelector(".view-col.col-date")),
      sport: clean(row.querySelector('.view-col[data-field-name="sport_type"]')),
      distanceText: clean(row.querySelector(".view-col.col-dist")),
    };
  });
}

export async function scanActivities(list, detail, config, report) {
  const seen = new Set();
  let previousDate;
  await goto(list, "https://www.strava.com/athlete/training");
  for (let number = 1; number <= config.maxPages; number++) {
    const links = await readActivityLinks(list);
    if (!(await list.locator("#search-results th.col-date.active.desc").count())) {
      throw new Error("Sort My Activities by Date, newest first, then retry.");
    }
    const rows = await list.evaluate(renderedRows);
    if (!rows.length || rows.some((row) => !row.url)) throw new Error("Activity table layout could not be verified.");
    report.pages = number;
    let newRows = 0;
    let reachedEarlierDate = false;
    for (const row of rows) {
      const id = activityId(row.url);
      if (!id) throw new Error("Unrecognised activity link in table.");
      if (seen.has(id)) continue;
      seen.add(id);
      newRows++;
      const item = { ...row, id, date: tableDate(row.dateText, config.dateOrder), status: "skipped" };
      report.activities.push(item);
      if (!item.date) {
        item.status = "unresolved";
        item.reason = "Date could not be verified; check --date-order and English website language.";
        continue;
      }
      if (previousDate && item.date > previousDate) throw new Error("Activity dates are not newest first; scan is incomplete.");
      previousDate = item.date;
      if (item.date < config.since) {
        reachedEarlierDate = true;
        item.reason = "Outside requested dates.";
        continue;
      }
      if (item.date > config.until) {
        item.reason = "Outside requested dates.";
        continue;
      }
      if (!item.sport) {
        item.status = "unresolved";
        item.reason = "Sport could not be verified.";
        continue;
      }
      if (!isCycling(item.sport)) {
        item.reason = "Not a cycling activity.";
        continue;
      }
      try {
        await goto(detail, item.url);
        await detail.locator("h1").first().waitFor();
        item.device = await readDevice(detail);
        if (!item.device) {
          item.status = "unresolved";
          item.reason = "Device could not be verified.";
        } else if (deviceFamily(item.device) !== "wahoo") item.reason = "Not recorded with Wahoo.";
        else {
          item.distanceKm = distanceKm(item.distanceText);
          if (item.distanceKm === null) {
            item.status = "unresolved";
            item.reason = "Distance or unit could not be verified.";
          } else item.status = "included";
        }
      } catch (error) {
        item.status = "unresolved";
        item.reason = error.message;
        // Stop instead of retrying authentication, verification or access failures.
        throw error;
      }
      console.log(`${item.date} ${id}: ${item.status}${item.reason ? ` (${item.reason})` : ""}`);
      await detail.waitForTimeout(1000);
    }
    if (!newRows) throw new Error("Pagination returned no new activities; scan is incomplete.");
    if (reachedEarlierDate) {
      report.coverageComplete = true;
      report.stopReason = "Reached activities before the requested range.";
      return;
    }
    if (!(await nextActivityPage(list, links))) {
      report.coverageComplete = true;
      report.stopReason = "Reached the end of My Activities.";
      return;
    }
    if (number === config.maxPages) {
      report.stopReason = "Page limit reached. Increase --max-pages.";
      return;
    }
  }
}

export function reportMarkdown(report) {
  const escape = (value) =>
    String(value ?? "")
      .replaceAll("|", "\\|")
      .replace(/[\r\n]+/g, " ");
  return `# Wahoo cycling totals\n\n${report.since} to ${report.until} (inclusive). **${report.complete ? "Complete scan" : "PARTIAL — not a full period total"}**\n\n${report.stopReason || report.error || "Scan interrupted."}\n\nOnly verified Wahoo cycling recordings; includes private activities. Distances are sums of the website's rounded values, converted to km. Dates are as displayed by Strava; weeks start Monday. Boundary weeks cover only the requested dates. Records are deduplicated by activity ID; separate Wahoo uploads of the same outing are not automatically merged.\n\n| ${report.group === "week" ? "Week starting" : "Month"} | Rides | Distance (km) |\n| --- | ---: | ---: |\n${report.totals.map((p) => `| ${p.period} | ${p.rides} | ${p.distanceKm.toFixed(2)} |`).join("\n")}\n\n**Total: ${report.rides} rides, ${report.distanceKm.toFixed(2)} km.**\n\n## Activity audit\n\n| Date | Activity ID | Title | Sport | Device | Distance shown | Status / reason |\n| --- | --- | --- | --- | --- | --- | --- |\n${report.activities.map((a) => `| ${[a.date || a.dateText, a.id, a.title, a.sport, a.device, a.distanceText, `${a.status}${a.reason ? `: ${a.reason}` : ""}`].map(escape).join(" | ")} |`).join("\n")}\n`;
}

export async function main(args = process.argv.slice(2)) {
  const { values } = parseArgs({
    args,
    options: {
      month: { type: "string" },
      since: { type: "string" },
      until: { type: "string" },
      group: { type: "string", default: "month" },
      "max-pages": { type: "string", default: "50" },
      "date-order": { type: "string", default: "dmy" },
      channel: { type: "string" },
      headed: { type: "boolean" },
      help: { type: "boolean" },
      state: { type: "string", default: path.join(ROOT, "playwright/.auth/strava.json") },
      out: { type: "string", default: path.join(ROOT, "data/ride-totals") },
    },
  });
  if (values.help) {
    console.log(HELP);
    return;
  }
  const config = { ...dateRange(values), group: values.group, dateOrder: values["date-order"], maxPages: positiveInteger(values["max-pages"], "--max-pages") };
  if (!["week", "month"].includes(config.group)) throw new Error("--group must be week or month.");
  if (!["dmy", "mdy"].includes(config.dateOrder)) throw new Error("--date-order must be dmy or mdy.");
  const report = { ...config, started: new Date().toISOString(), coverageComplete: false, activities: [] };
  const out = path.resolve(values.out);
  await mkdir(out, { recursive: true });
  const base = path.join(out, `totals-${config.since}-${config.until}-${config.group}-${report.started.replace(/[:.]/g, "-")}`);
  let browser;
  try {
    const { chromium } = await import("playwright");
    browser = await chromium.launch({ headless: !values.headed, ...(values.channel ? { channel: values.channel } : {}) });
    const context = await browser.newContext({ storageState: path.resolve(values.state), locale: "en-GB" });
    context.setDefaultTimeout(20000);
    context.setDefaultNavigationTimeout(45000);
    await scanActivities(await context.newPage(), await context.newPage(), config, report);
  } catch (error) {
    report.error = error.message;
    console.error(`Error: ${error.message}`);
  } finally {
    if (browser) await browser.close();
    report.complete = report.coverageComplete && !report.error && !report.activities.some((a) => a.status === "unresolved");
    report.finished = new Date().toISOString();
    report.totals = summarize(report.activities, config);
    report.rides = report.totals.reduce((sum, p) => sum + p.rides, 0);
    report.distanceKm = report.totals.reduce((sum, p) => sum + p.distanceKm, 0);
    await writeFile(`${base}.json`, JSON.stringify(report, null, 2));
    await writeFile(`${base}.md`, reportMarkdown(report));
    console.table(report.totals.map((p) => ({ period: p.period, rides: p.rides, km: p.distanceKm.toFixed(2) })));
    console.log(`${report.complete ? "Complete scan" : "PARTIAL RESULTS"}: ${report.rides} Wahoo rides, ${report.distanceKm.toFixed(2)} km.\nReport: ${base}.md`);
    if (!report.complete) process.exitCode = 1;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`Error: ${error.message}`);
    process.exitCode = 1;
  });
}
