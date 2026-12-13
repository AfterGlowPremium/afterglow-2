// Afterglow 2.0 — stage 1 score bake.
// Runs the CURRENT app's own model (afterglow-premium/model.js, unmodified) headless in Node,
// fed with fresh Open-Meteo data assembled exactly the way afterglow-premium/app.js assembles it
// (same variables, same path/anti-sun geometry, same mergeE, models=gfs_seamless).
// Output: spots.js (the 92 spots) + scores.js (per mode, per day-index 0..6, per spot score).
// Scores are a build-time snapshot of live forecast data — they go stale like any forecast bake;
// stage 2 wires scoring live in the app. Re-run: node tools/bake.mjs
import vm from "node:vm";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.dirname(fileURLToPath(import.meta.url)) + "/..";
const PREMIUM = process.env.HOME + "/workspace/afterglow-premium";
const API = "https://api.open-meteo.com/v1/forecast";
const AQ_API = "https://air-quality-api.open-meteo.com/v1/air-quality";
const SPOT_VARS = "cloud_cover,cloud_cover_low,cloud_cover_mid,cloud_cover_high,relative_humidity_2m,dew_point_2m,temperature_2m,visibility,wind_speed_10m,wind_direction_10m,wind_gusts_10m,precipitation,precipitation_probability,weather_code,cape,pressure_msl,relative_humidity_850hPa,relative_humidity_500hPa,relative_humidity_300hPa,temperature_300hPa,wind_speed_200hPa,wind_speed_250hPa,wind_speed_300hPa,wind_direction_200hPa,wind_direction_250hPa,wind_direction_300hPa";
const WEST_VARS = "cloud_cover_low,cloud_cover_mid,cloud_cover_high,precipitation";
const EAST_VARS = "precipitation,precipitation_probability,weather_code,cloud_cover_low,cloud_cover_mid";
const FAR_VARS = "cloud_cover_low,cloud_cover_mid,cloud_cover_high";

// ---- load spots.js + model.js from the current app into a sandbox (no DOM) ----
const store = {};
const sandbox = { console, URLSearchParams, setTimeout, clearTimeout };
sandbox.window = sandbox;
sandbox.location = { search: "" };
sandbox.localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; },
  key: i => Object.keys(store)[i],
  get length() { return Object.keys(store).length; },
};
sandbox.fetch = () => Promise.reject(new Error("bake: network disabled inside model sandbox")); // AG_CAL stays null, as when calib.json is absent
vm.createContext(sandbox);
vm.runInContext(fs.readFileSync(PREMIUM + "/spots.js", "utf8"), sandbox, { filename: "spots.js" });
vm.runInContext(fs.readFileSync(PREMIUM + "/model.js", "utf8"), sandbox, { filename: "model.js" });
const Model = sandbox.Model;
const BASE_SPOTS = sandbox.SPOTS;
if (!Model || !BASE_SPOTS) throw new Error("model/spots failed to load");
console.log("spots loaded:", BASE_SPOTS.length);

// ---- fetch helpers: same request shape as app.js fetchBatch ----
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function fetchBatch(points, hourly, daily, base = API, models, tries = 3) {
  const p = new URLSearchParams({
    latitude: points.map(x => x.lat).join(","), longitude: points.map(x => x.lng).join(","),
    hourly, timezone: "auto", timeformat: "unixtime", forecast_days: "7",
    temperature_unit: "fahrenheit", wind_speed_unit: "mph", precipitation_unit: "mm",
  });
  if (daily) p.set("daily", daily);
  if (models) p.set("models", models);
  if (base !== API) ["temperature_unit", "wind_speed_unit", "precipitation_unit"].forEach(k => p.delete(k));
  let last;
  for (let a = 0; a < tries; a++) {
    try {
      const r = await fetch(`${base}?${p}`);
      if (r.ok) { const j = await r.json(); return Array.isArray(j) ? j : [j]; }
      last = new Error("Open-Meteo HTTP " + r.status);
      if (r.status === 400) break;
    } catch (e) { last = e; }
    if (a < tries - 1) await sleep(1500 * 2 ** a);
  }
  throw last || new Error("fetch failed");
}
// app.js mergeE, verbatim logic: merge the 10 km + 30 km anti-sun series per spot
function mergeE(A, SPOTS) {
  if (!A || A.length !== SPOTS.length * 2) return A;
  return SPOTS.map((_, i) => {
    const a = A[2 * i], b = A[2 * i + 1], h = JSON.parse(JSON.stringify(a.hourly)), hb = b.hourly;
    for (const k of Object.keys(h)) {
      if (k === "time" || !hb[k]) continue;
      h[k] = h[k].map((v, j) => {
        const w = hb[k][j]; if (v == null) return w; if (w == null) return v;
        return k === "weather_code" ? ((w >= 80 && w <= 82) || w >= 95 ? Math.max(v, w) : Math.max(v, w) === w && !((v >= 80 && v <= 82) || v >= 95) ? w : v) : /cloud/.test(k) ? (v + w) / 2 : Math.max(v, w);
      });
    }
    return Object.assign({}, a, { hourly: h, merged: 2 });
  });
}
// app.js mode mapping: sunrise swaps in the east-facing view (arc/obst/water/note/type)
function modeSpots(RISE) {
  return BASE_SPOTS.map(sp0 => {
    if (!RISE) return Object.assign({}, sp0);
    const v = (sandbox.SUNRISE_VIEW || {})[sp0.id] || [60, 150, 2, false, ""];
    const sc = (sandbox.SCENE || {})[sp0.id] || ["lowshore", sp0.type, "lowshore"];
    const at = sc[3];
    return Object.assign({}, sp0, {
      arc: [v[0], v[1]], obst: v[2], water: v[3], note: v[4] || sp0.note, type: sc[1],
      vantage: at ? { name: at[0], lat: at[1], lng: at[2] } : null,
    });
  });
}
// app.js geometry derivation, verbatim logic
function derive(SPOTS, RISE) {
  const nowT = Date.now() / 1000;
  SPOTS.forEach(sp => {
    let t = Math.floor(nowT / 86400) * 86400 + (RISE ? 5 : 12) * 3600, az = RISE ? 90 : 270;
    for (let k = 0; k < 160; k++) {
      const p = Model.sunPos(t + k * 300, sp.lat, sp.lng);
      if (RISE ? (p.elev > 0 && k > 0) : (p.elev < 0 && k > 0)) { az = p.az; break; }
    }
    sp.az = az;
    sp.west = Model.offset(sp.lat, sp.lng, az, 80);
    sp.path = [40, 120, 200].map(km => Model.offset(sp.lat, sp.lng, az, km));
    sp.far = Model.offset(sp.lat, sp.lng, az, 350);
    sp.east = Model.offset(sp.lat, sp.lng, (az + 180) % 360, 12);
    sp.eastPts = [10, 30].map(km => Model.offset(sp.lat, sp.lng, (az + 180) % 360, km));
  });
}

// ---- shared fetches (spot + air quality), then per-mode path fetches ----
console.log("fetching spot forecasts…");
const S = await fetchBatch(BASE_SPOTS, SPOT_VARS, "sunset,sunrise", API, "gfs_seamless");
console.log("fetching air quality…");
let AQ = null;
try { AQ = await fetchBatch(BASE_SPOTS, "aerosol_optical_depth,pm2_5,dust", null, AQ_API, null, 1); }
catch (e) { console.warn("AQ unavailable:", e.message); }

const out = { sunset: [], sunrise: [] };
for (const mode of ["sunset", "sunrise"]) {
  const RISE = mode === "sunrise";
  sandbox.AG_MODE = mode;
  const SPOTS = modeSpots(RISE);
  derive(SPOTS, RISE);
  console.log(`fetching ${mode} path/anti-sun/far…`);
  const [Wraw, Eraw, WF] = await Promise.all([
    fetchBatch(SPOTS.flatMap(s => s.path), WEST_VARS, null, API, "gfs_seamless"),
    fetchBatch(SPOTS.flatMap(s => s.eastPts), EAST_VARS, null, API, "gfs_seamless"),
    fetchBatch(SPOTS.map(s => s.far), FAR_VARS, null, API, "gfs_seamless", 1).catch(() => null),
  ]);
  const E = mergeE(Eraw, SPOTS);
  let nulls = 0;
  for (let di = 0; di < 7; di++) {
    const row = SPOTS.map((sp, i) => {
      try {
        const ev = Model.evaluate(sp, S[i], [Wraw[i * 3], Wraw[i * 3 + 1], Wraw[i * 3 + 2], WF && WF[i]], E[i], di, AQ && AQ[i]);
        if (!ev || typeof ev.score !== "number" || !isFinite(ev.score)) { nulls++; return null; }
        return Math.round(ev.score);
      } catch (e) { nulls++; return null; }
    });
    out[mode].push(row);
  }
  console.log(mode, "done; null scores:", nulls, "/ 644");
}

// ---- dates for the strip, from a reference spot's daily array (its own timezone) ----
const refIdx = Math.max(0, BASE_SPOTS.findIndex(s => s.id === "buckroe"));
const ref = S[refIdx], tz = ref.timezone || "America/New_York";
const isoFmt = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" });
const labFmt = new Intl.DateTimeFormat("en-US", { timeZone: tz, weekday: "short", day: "numeric" });
const dates = ref.daily.time.map(t => isoFmt.format(new Date(t * 1000)));
const labels = ref.daily.time.map(t => labFmt.format(new Date(t * 1000)));

const spotsOut = BASE_SPOTS.map(s => ({ id: s.id, name: s.name, state: s.state, lat: s.lat, lng: s.lng }));
fs.writeFileSync(ROOT + "/spots.js",
  "// Afterglow 2.0 stage 1 — the 92 spots, extracted from afterglow-premium/spots.js (incl. runtime DRAFT additions).\n" +
  "window.AG2_SPOTS = " + JSON.stringify(spotsOut) + ";\n");
fs.writeFileSync(ROOT + "/scores.js",
  "// Afterglow 2.0 stage 1 — scores baked by tools/bake.mjs: the current app's own model.js evaluate()\n" +
  "// run on live Open-Meteo gfs_seamless data (spot + sun-path + anti-sun + CAMS air quality), assembled\n" +
  "// exactly as afterglow-premium/app.js does. Rows = day index 0..6 (dates below), values align with\n" +
  "// AG2_SPOTS order. A build-time snapshot: it ages like a forecast. Stage 2 wires scoring live.\n" +
  "window.AG2_SCORES = " + JSON.stringify({ generated: new Date().toISOString(), source: "afterglow-premium model.js evaluate() on live Open-Meteo gfs_seamless, baked " + new Date().toLocaleString("en-US", { timeZone: tz }) + " " + tz, dates, labels, sunset: out.sunset, sunrise: out.sunrise }) + ";\n");
console.log("wrote spots.js + scores.js; dates:", dates.join(", "));
