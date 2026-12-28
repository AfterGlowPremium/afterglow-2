// Afterglow 2.0 — Stage 4: map + tap selection + location view with the event
// scene and time slider (the whole selection panel is the tap target that opens
// the location view, and tapping the already-selected spot again also opens it).
//
// FREEZE RULES (from the iOS 27.2.1 investigation, spec §15 — do not break these):
//  - NO Leaflet marker layer of any kind, and no per-spot DOM or canvas layer objects.
//  - All 92 spots live on ONE static canvas overlay (#spotlayer), drawn once per view state.
//  - The spot surface is redrawn ONLY on pan/zoom end (moveend/zoomend/resize), on a
//    date/mode change, or ONCE on a selection change to paint/clear the highlight ring.
//    Never on a timer. Selection never starts a refresh cycle.
//  - Tap selection is plain coordinate hit-testing against the spot lat/lngs. It updates
//    the info panel and the ring drawn on the same canvas — no layers, no popups.
//  - The location view is a static page-level overlay (#locview), filled ONCE from the
//    baked snapshot when opened and simply shown/hidden. Opening or closing it never
//    touches the map, the canvas, or the selection — no redraw, no refresh cycle.
//  - Stage 4's scene lives ONLY inside the location view, on its own single canvas
//    (#scene), and renders ONLY when the view opens and when the time slider is
//    scrubbed (slider "input" events). No animation loop, no timers, no autoplay.
(function () {
  "use strict";
  var SPOTS = window.AG2_SPOTS || [];
  var SCORES = window.AG2_SCORES || { dates: [], labels: [], sunset: [], sunrise: [] };

  // Score labels/colors — the current app's model.js label() thresholds (spec §4.2).
  function labelOf(score) {
    if (score == null) return { t: "—", c: "#555a6e" };
    if (score >= 85) return { t: "Epic", c: "#ff4f9a" };
    if (score >= 70) return { t: "Great", c: "#ff7a3d" };
    if (score >= 50) return { t: "Good", c: "#ffb347" };
    if (score >= 30) return { t: "Fair", c: "#c9a46a" };
    return { t: "Poor", c: "#6f7590" };
  }

  var params = new URLSearchParams(location.search);
  var BUILD = "2.0-stage4"; // keep in sync with version.json — shown in the footer
  var state = {
    mode: params.get("mode") === "sunrise" ? "sunrise" : "sunset",
    day: 0,
    selected: -1,
  };

  // ---- map: tiles / pan / zoom only. Single tile layer, lean buffer — the same
  // configuration as the pin-free build (d28zzg) that stayed usable on Sean's iPhone. ----
  var map = L.map("map", { minZoom: 4 }).setView([34.5, -77.5], 5);
  L.tileLayer("https://server.arcgisonline.com/ArcGIS/rest/services/Canvas/World_Dark_Gray_Base/MapServer/tile/{z}/{y}/{x}", {
    maxZoom: 16,
    keepBuffer: 1,
    updateWhenZooming: false,
    attribution: "Tiles © Esri",
  }).addTo(map);

  // ---- the one spot surface ----
  var canvas = document.getElementById("spotlayer");
  function drawSpots() {
    var size = map.getSize();
    var dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(size.x * dpr);
    canvas.height = Math.round(size.y * dpr);
    canvas.style.width = size.x + "px";
    canvas.style.height = size.y + "px";
    var ctx = canvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size.x, size.y);
    var row = (SCORES[state.mode] || [])[state.day] || [];
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.font = "700 9px system-ui, sans-serif";
    for (var i = 0; i < SPOTS.length; i++) {
      var sp = SPOTS[i];
      var p = map.latLngToContainerPoint([sp.lat, sp.lng]);
      if (p.x < -16 || p.y < -16 || p.x > size.x + 16 || p.y > size.y + 16) continue;
      var score = row[i];
      ctx.beginPath();
      ctx.arc(p.x, p.y, 11, 0, Math.PI * 2);
      ctx.fillStyle = labelOf(score).c;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = "rgba(0,0,0,.55)";
      ctx.stroke();
      ctx.fillStyle = "#fff";
      ctx.fillText(score == null ? "–" : String(score), p.x, p.y + 0.5);
    }
    // Highlight ring for the selected spot — drawn on this same canvas, as part of
    // this redraw. No separate layer, no marker object.
    if (state.selected >= 0 && SPOTS[state.selected]) {
      var sp2 = SPOTS[state.selected];
      var p2 = map.latLngToContainerPoint([sp2.lat, sp2.lng]);
      if (p2.x >= -20 && p2.y >= -20 && p2.x <= size.x + 20 && p2.y <= size.y + 20) {
        ctx.beginPath();
        ctx.arc(p2.x, p2.y, 17.5, 0, Math.PI * 2);
        ctx.lineWidth = 4.5;
        ctx.strokeStyle = "rgba(0,0,0,.6)";
        ctx.stroke();
        ctx.beginPath();
        ctx.arc(p2.x, p2.y, 17.5, 0, Math.PI * 2);
        ctx.lineWidth = 2.5;
        ctx.strokeStyle = "#ffffff";
        ctx.stroke();
      }
    }
  }
  // Hide the spot surface while the map is moving (it is drawn for the settled view),
  // redraw exactly once when movement ends.
  map.on("movestart zoomstart", function () { canvas.style.visibility = "hidden"; });
  map.on("moveend zoomend resize", function () { drawSpots(); canvas.style.visibility = "visible"; });

  // ---- tap: coordinate hit-testing only; updates the panel and, with one static
  // redraw of the same canvas, the highlight ring. No layers, no refresh cycle. ----
  var panel = document.getElementById("panel");
  var panelName = document.getElementById("panel-name");
  var panelSub = document.getElementById("panel-sub");
  function showPanel(i) {
    var sp = SPOTS[i];
    var row = (SCORES[state.mode] || [])[state.day] || [];
    var score = row[i];
    var lab = labelOf(score);
    panelName.textContent = sp.name;
    panelSub.innerHTML = "";
    var modeWord = state.mode === "sunrise" ? "Sunrise" : "Sunset";
    var dayWord = (SCORES.labels || [])[state.day] || "";
    var span = document.createElement("span");
    span.className = "score";
    span.style.color = lab.c;
    span.textContent = score == null ? "No score" : score + " · " + lab.t;
    panelSub.appendChild(span);
    panelSub.appendChild(document.createTextNode(" — " + sp.state + " · " + modeWord + " · " + dayWord));
    panel.hidden = false;
  }
  function hidePanel() { state.selected = -1; panel.hidden = true; }
  document.getElementById("panel-close").addEventListener("click", function () {
    hidePanel();
    drawSpots(); // clear the ring — one static redraw of the same canvas
  });

  // ---- location view: a static page-level overlay, filled once from the baked
  // snapshot when opened. Show/hide only — it never touches the map or canvas,
  // and closing it returns to the map with selection, ring and panel intact. ----
  var locview = document.getElementById("locview");
  var locTitle = document.getElementById("loc-title");
  var locBody = document.getElementById("loc-body");
  function scoreSpan(score) {
    var lab = labelOf(score);
    var s = document.createElement("span");
    s.className = "loc-score";
    s.style.color = lab.c;
    s.textContent = score == null ? "No score" : score + " · " + lab.t;
    return s;
  }
  function outlookList(i, mode) {
    var ul = document.createElement("ul");
    ul.className = "loc-days";
    (SCORES.dates || []).forEach(function (iso, d) {
      var li = document.createElement("li");
      if (mode === state.mode && d === state.day) li.className = "on";
      var day = document.createElement("span");
      day.className = "loc-day";
      day.textContent = ((SCORES.labels || [])[d] || iso) + " · " + iso;
      li.appendChild(day);
      li.appendChild(scoreSpan(((SCORES[mode] || [])[d] || [])[i]));
      ul.appendChild(li);
    });
    return ul;
  }
  function openLocation() {
    if (state.selected < 0) return;
    var i = state.selected;
    var sp = SPOTS[i];
    locTitle.textContent = sp.name;
    locBody.innerHTML = "";

    var hero = document.createElement("div");
    hero.className = "loc-hero";
    var heroScore = ((SCORES[state.mode] || [])[state.day] || [])[i];
    var big = document.createElement("div");
    big.className = "loc-big";
    big.appendChild(scoreSpan(heroScore));
    hero.appendChild(big);
    var heroSub = document.createElement("div");
    heroSub.className = "loc-sub";
    var modeWord = state.mode === "sunrise" ? "Sunrise" : "Sunset";
    var dayWord = (SCORES.labels || [])[state.day] || "";
    var isoWord = (SCORES.dates || [])[state.day] || "";
    heroSub.textContent = modeWord + " · " + dayWord + " · " + isoWord;
    hero.appendChild(heroSub);
    var heroMeta = document.createElement("div");
    heroMeta.className = "loc-sub";
    heroMeta.textContent = sp.state + " · " + sp.lat.toFixed(4) + ", " + sp.lng.toFixed(4);
    hero.appendChild(heroMeta);
    locBody.appendChild(hero);

    // The snapshot's complete per-spot data: a 7-day score outlook for each mode.
    // Current mode first, then the other.
    var modes = state.mode === "sunrise" ? ["sunrise", "sunset"] : ["sunset", "sunrise"];
    modes.forEach(function (mode) {
      var h = document.createElement("h3");
      h.className = "loc-h";
      h.textContent = (mode === "sunrise" ? "Sunrise" : "Sunset") + " — 7-day outlook";
      locBody.appendChild(h);
      locBody.appendChild(outlookList(i, mode));
    });

    if (SCORES.source) {
      var src = document.createElement("p");
      src.className = "loc-src";
      src.textContent = "Scores snapshot: " + SCORES.source + ".";
      locBody.appendChild(src);
    }
    locview.hidden = false;
    setupScene(); // stage 4: size + range the slider and render the event scene
  }
  function closeLocation() { locview.hidden = true; }
  document.getElementById("panel-open").addEventListener("click", openLocation);
  // Stage 3.1 fix: the WHOLE panel is the open target. The small "Open location"
  // button alone was too easy to miss — tapping the panel's name/score area did
  // nothing, so the view looked like it would not open. Tapping anywhere on the
  // panel now opens the location view, except the close button, which keeps its
  // own job of only clearing the selection. (The Open button's own handler above
  // covers taps on the button itself, so this handler skips it.)
  panel.addEventListener("click", function (e) {
    if (e.target.closest("#panel-close") || e.target.closest("#panel-open")) return;
    openLocation();
  });
  document.getElementById("loc-back").addEventListener("click", closeLocation);

  // ==== SOLAR (pure) — no DOM in this block ====
  // Sun position: the current app's own NOAA math (afterglow-premium model.js
  // sunPos). t = unix seconds → {elev, az} in degrees (az from north, clockwise).
  // Event / golden-hour / civil-twilight times are found by scanning that
  // function for elevation crossings — real geometry computed from the spot's
  // lat/lng and the selected date. The baked snapshot carries scores only (no
  // per-spot times, no weather), so the scene below draws sky, sun and water
  // from the sun's elevation/azimuth alone — the parts that are computable —
  // and shows no invented clouds or weather.
  var RAD = Math.PI / 180, DEG = 180 / Math.PI;
  function clampN(x, a, b) { return Math.max(a, Math.min(b, x)); }
  function sunPos(t, lat, lng) {
    var jd = t / 86400 + 2440587.5, T = (jd - 2451545) / 36525;
    var L0 = (280.46646 + T * (36000.76983 + T * 0.0003032)) % 360;
    var M = 357.52911 + T * (35999.05029 - 0.0001537 * T);
    var e = 0.016708634 - T * (0.000042037 + 0.0000001267 * T);
    var C = Math.sin(M * RAD) * (1.914602 - T * (0.004817 + 0.000014 * T)) + Math.sin(2 * M * RAD) * (0.019993 - 0.000101 * T) + Math.sin(3 * M * RAD) * 0.000289;
    var lam = L0 + C - 0.00569 - 0.00478 * Math.sin((125.04 - 1934.136 * T) * RAD);
    var eps0 = 23 + (26 + (21.448 - T * (46.815 + T * (0.00059 - T * 0.001813))) / 60) / 60;
    var eps = eps0 + 0.00256 * Math.cos((125.04 - 1934.136 * T) * RAD);
    var decl = Math.asin(Math.sin(eps * RAD) * Math.sin(lam * RAD));
    var y = Math.tan(eps * RAD / 2) * Math.tan(eps * RAD / 2);
    var eqt = 4 * DEG * (y * Math.sin(2 * L0 * RAD) - 2 * e * Math.sin(M * RAD) + 4 * e * y * Math.sin(M * RAD) * Math.cos(2 * L0 * RAD) - 0.5 * y * y * Math.sin(4 * L0 * RAD) - 1.25 * e * e * Math.sin(2 * M * RAD));
    var minutesUTC = (((t % 86400) + 86400) % 86400) / 60;
    var tst = (minutesUTC + eqt + 4 * lng) % 1440; if (tst < 0) tst += 1440;
    var ha = tst / 4 - 180;
    var latR = lat * RAD, haR = ha * RAD;
    var cosZ = Math.sin(latR) * Math.sin(decl) + Math.cos(latR) * Math.cos(decl) * Math.cos(haR);
    var zen = Math.acos(clampN(cosZ, -1, 1));
    var az = Math.atan2(Math.sin(haR), Math.cos(haR) * Math.sin(latR) - Math.tan(decl) * Math.cos(latR)) * DEG + 180;
    return { elev: 90 - zen * DEG, az: (az + 360) % 360 };
  }
  // All 92 spots are US East Coast / Gulf. spots.js has no timezone field, so the
  // zone is taken from longitude: Eastern, except the Central-zone spots west of
  // −84.5° (the Florida panhandle pair and Galveston). Intl applies real DST rules.
  function tzOf(sp) { return sp.lng <= -84.5 ? "America/Chicago" : "America/New_York"; }
  function localDateStr(t, tz) {
    return new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(t * 1000));
  }
  var HORIZON_ELEV = -0.833; // standard sunrise/sunset depression (refraction + solar disc)
  function bisectElev(lo, hi, lat, lng, target) {
    var eLo = sunPos(lo, lat, lng).elev - target;
    for (var k = 0; k < 24; k++) {
      var tm = (lo + hi) / 2, em = sunPos(tm, lat, lng).elev - target;
      if ((eLo < 0) === (em < 0)) { lo = tm; eLo = em; } else { hi = tm; }
    }
    return (lo + hi) / 2;
  }
  // The event (sun crossing the horizon) on the spot's local date `iso`.
  function eventTime(sp, iso, mode, tz) {
    var center = Date.parse(iso + "T12:00:00Z") / 1000;
    var wantRising = mode === "sunrise";
    var prevT = center - 26 * 3600, prevE = sunPos(prevT, sp.lat, sp.lng).elev - HORIZON_ELEV;
    for (var t = prevT + 120; t <= center + 26 * 3600; t += 120) {
      var e = sunPos(t, sp.lat, sp.lng).elev - HORIZON_ELEV;
      if ((prevE < 0) !== (e < 0)) {
        var rising = e > prevE;
        if (rising === wantRising) {
          var tc = bisectElev(prevT, t, sp.lat, sp.lng, HORIZON_ELEV);
          if (localDateStr(tc, tz) === iso) return tc;
        }
      }
      prevT = t; prevE = e;
    }
    return null;
  }
  // First crossing of `target` elevation from tFrom, stepping stepSign (+1 fwd /
  // −1 back) in time, keeping only crossings whose time-direction is wantRising.
  function crossingFrom(tFrom, lat, lng, target, stepSign, wantRising, maxSec) {
    var prevT = tFrom, prevE = sunPos(prevT, lat, lng).elev - target;
    for (var dt = 120; dt <= maxSec; dt += 120) {
      var t = tFrom + stepSign * dt;
      var e = sunPos(t, lat, lng).elev - target;
      if ((prevE < 0) !== (e < 0)) {
        var rising = stepSign > 0 ? e > prevE : prevE > e;
        if (rising === wantRising) {
          return bisectElev(Math.min(prevT, t), Math.max(prevT, t), lat, lng, target);
        }
      }
      prevT = t; prevE = e;
    }
    return null;
  }
  // The slider window, mirroring the current app's scrubRange (app.js): from
  // golden hour to civil-twilight end, padded 10 minutes on both sides.
  function eventWindow(sp, iso, mode) {
    var tz = tzOf(sp);
    var tE = eventTime(sp, iso, mode, tz);
    if (tE == null) return null;
    var golden, civil;
    if (mode === "sunset") {
      golden = crossingFrom(tE, sp.lat, sp.lng, 6, -1, false, 3 * 3600);  // sun descending through +6° before the event
      civil = crossingFrom(tE, sp.lat, sp.lng, -6, 1, false, 3 * 3600);   // descending through −6° after it
      if (golden == null) golden = tE - 3600;
      if (civil == null) civil = tE + 1800;
    } else {
      civil = crossingFrom(tE, sp.lat, sp.lng, -6, -1, true, 3 * 3600);   // ascending through −6° before the event
      golden = crossingFrom(tE, sp.lat, sp.lng, 6, 1, true, 3 * 3600);    // ascending through +6° after it
      if (civil == null) civil = tE - 1800;
      if (golden == null) golden = tE + 3600;
    }
    return { tz: tz, tEvent: tE, t0: Math.min(golden, civil) - 600, t1: Math.max(golden, civil) + 600 };
  }
  // Elevation-keyed color ramps (stops sorted by descending elevation), in the
  // spirit of the current app's preview.js ramps: the whole scene is a function
  // of the sun's elevation.
  function ramp(stops, x) {
    if (x >= stops[0][0]) return stops[0][1];
    for (var i = 1; i < stops.length; i++) {
      if (x >= stops[i][0]) {
        var a = stops[i - 1], b = stops[i], f = (x - b[0]) / (a[0] - b[0]);
        return [0, 1, 2].map(function (k) { return Math.round(b[1][k] + (a[1][k] - b[1][k]) * f); });
      }
    }
    return stops[stops.length - 1][1];
  }
  var SKY_TOP = [[14, [33, 66, 110]], [8, [38, 66, 116]], [4, [52, 66, 120]], [1, [66, 55, 110]], [0, [74, 52, 104]], [-2, [52, 44, 96]], [-4, [36, 36, 82]], [-6, [24, 26, 66]], [-10, [15, 16, 42]]];
  var SKY_HOR = [[14, [196, 222, 240]], [8, [240, 205, 150]], [4, [255, 179, 92]], [1, [255, 138, 61]], [0, [255, 107, 53]], [-2, [214, 84, 94]], [-4, [120, 58, 100]], [-6, [52, 54, 96]], [-10, [24, 26, 56]]];
  var WATER_C = [[14, [42, 72, 102]], [8, [52, 66, 96]], [4, [66, 58, 90]], [1, [80, 52, 80]], [0, [72, 46, 72]], [-2, [52, 38, 72]], [-4, [36, 30, 62]], [-6, [26, 26, 54]], [-10, [16, 17, 38]]];
  var SUN_C = [[14, [255, 244, 196]], [6, [255, 223, 138]], [2, [255, 190, 92]], [0, [255, 138, 61]], [-1, [255, 107, 53]]];
  // Phase names by sun elevation — the current app's bands (photostage.js).
  function phaseFor(e, mode) {
    if (mode === "sunrise") {
      if (e < -6) return "Dawn — before civil twilight";
      if (e < -2.5) return "Civil twilight";
      if (e < -0.9) return "First color";
      if (e <= 1) return "Sunrise — sun at the horizon";
      if (e <= 6) return "Golden hour";
      return "Morning";
    }
    if (e > 1) return "Golden hour";
    if (e > -0.9) return "Sunset — sun at the horizon";
    if (e > -2.5) return "Afterglow";
    if (e > -6) return "Blue hour";
    return "Dusk — past civil twilight";
  }
  function rng(seedStr) {
    var s = 0;
    for (var i = 0; i < seedStr.length; i++) s = (s * 31 + seedStr.charCodeAt(i)) >>> 0;
    return function () { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
  }
  // ==== END SOLAR ====

  // ---- Stage 4: the event scene + time slider, inside the location view only.
  // One canvas (#scene). It renders when the location view opens (at the event
  // moment, sun at the horizon) and on slider input — never on a loop or timer.
  var sceneWrap = document.getElementById("scene-wrap");
  var sceneCanvas = document.getElementById("scene");
  var sceneSlider = document.getElementById("scene-slider");
  var sceneTime = document.getElementById("scene-time");
  var scenePhase = document.getElementById("scene-phase");
  var sceneT0 = document.getElementById("scene-t0");
  var sceneT1 = document.getElementById("scene-t1");
  var sceneCtx = null; // { sp, tz, tEvent, azEvent }
  function css(c, a) { return "rgba(" + c[0] + "," + c[1] + "," + c[2] + "," + (a == null ? 1 : a) + ")"; }
  function mixc(a, b, f) { return [0, 1, 2].map(function (k) { return Math.round(a[k] + (b[k] - a[k]) * f); }); }
  function renderScene() {
    if (!sceneCtx) return;
    var sp = sceneCtx.sp;
    var t = +sceneSlider.value;
    var pos = sunPos(t, sp.lat, sp.lng);
    var e = pos.elev;
    var W = sceneCanvas.clientWidth, H = sceneCanvas.clientHeight;
    if (!W || !H) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 2);
    var pw = Math.round(W * dpr), ph = Math.round(H * dpr);
    if (sceneCanvas.width !== pw || sceneCanvas.height !== ph) { sceneCanvas.width = pw; sceneCanvas.height = ph; }
    var ctx = sceneCanvas.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    var hz = Math.round(H * 0.62); // horizon line
    // The view faces the event azimuth; the sun drifts across an ~80° field of
    // view as its azimuth changes, and rises/sinks with its elevation.
    var dAz = ((pos.az - sceneCtx.azEvent + 540) % 360) - 180;
    var sunX = W / 2 + (dAz / 80) * W;
    var sunY = hz - e * (hz / 15);
    var top = ramp(SKY_TOP, e), hor = ramp(SKY_HOR, e), wat = ramp(WATER_C, e);
    var sunC = ramp(SUN_C, Math.max(e, -1));
    // sky
    var sky = ctx.createLinearGradient(0, 0, 0, hz);
    sky.addColorStop(0, css(top));
    sky.addColorStop(1, css(hor));
    ctx.fillStyle = sky;
    ctx.fillRect(0, 0, W, hz + 1);
    // stars, fading in as the sun drops below −1.5° (fixed per spot — no motion)
    var starA = clampN((-1.5 - e) / 4, 0, 0.9);
    if (starA > 0) {
      var rs = rng("stars:" + sp.id);
      ctx.fillStyle = "#ffffff";
      for (var i = 0; i < 110; i++) {
        var sx = rs() * W, sy = rs() * hz * 0.72, tw = 0.3 + rs() * 0.7;
        ctx.globalAlpha = starA * tw * (1 - sy / hz);
        ctx.fillRect(sx, sy, 1.4, 1.4);
      }
      ctx.globalAlpha = 1;
    }
    // glow around the sun's position — becomes the afterglow once it has set
    var glowI = clampN(1 - Math.abs(e + 0.5) / 9, 0, 1);
    if (glowI > 0) {
      var gy = Math.min(sunY, hz);
      var glow = ctx.createRadialGradient(sunX, gy, 0, sunX, gy, W * 0.55);
      glow.addColorStop(0, css(hor, 0.5 * glowI));
      glow.addColorStop(1, css(hor, 0));
      ctx.fillStyle = glow;
      ctx.fillRect(0, 0, W, hz + 1);
    }
    // sun disc (the water drawn after this covers whatever has sunk below the line)
    if (e > -1.4) {
      var sr = Math.max(7, H * 0.042);
      var discA = clampN((e + 1.4) / 1.4, 0, 1);
      var halo = ctx.createRadialGradient(sunX, sunY, 0, sunX, sunY, sr * 2.6);
      halo.addColorStop(0, css(sunC, 0.55 * discA));
      halo.addColorStop(1, css(sunC, 0));
      ctx.fillStyle = halo;
      ctx.fillRect(sunX - sr * 2.6, sunY - sr * 2.6, sr * 5.2, sr * 5.2);
      ctx.beginPath();
      ctx.arc(sunX, sunY, sr, 0, Math.PI * 2);
      ctx.fillStyle = css(sunC, discA);
      ctx.fill();
    }
    // water: mirrors the horizon color at the line, deepening downward
    var wg = ctx.createLinearGradient(0, hz, 0, H);
    wg.addColorStop(0, css(mixc(hor, wat, 0.45)));
    wg.addColorStop(0.25, css(wat));
    wg.addColorStop(1, css(mixc(wat, [5, 6, 14], 0.55)));
    ctx.fillStyle = wg;
    ctx.fillRect(0, hz, W, H - hz);
    // sun glitter path on the water; streak offsets are a function of the slider
    // time itself (like the current app's phase = t/420), never of the wall clock
    var glitA = clampN((e + 4.5) / 5, 0, 1) * 0.85;
    if (glitA > 0 && H > hz + 8) {
      var rg = rng("glit:" + sp.id + ":" + Math.floor(t / 60));
      ctx.fillStyle = css(sunC, 1);
      for (var j = 0; j < 46; j++) {
        var gy2 = hz + 3 + Math.pow(rg(), 1.6) * (H - hz - 6);
        var spread = 6 + (gy2 - hz) * 0.55;
        var gx = sunX + (rg() * 2 - 1) * spread;
        var gw = 3 + rg() * (4 + (gy2 - hz) * 0.22);
        ctx.globalAlpha = glitA * (0.25 + rg() * 0.75) * (1 - (gy2 - hz) / (H - hz) * 0.55);
        ctx.fillRect(gx - gw / 2, gy2, gw, 1.6);
      }
      ctx.globalAlpha = 1;
    }
    // bright seam on the horizon line while the sun is near it
    ctx.fillStyle = css(hor, 0.35 + 0.35 * glowI);
    ctx.fillRect(0, hz, W, 1);
    // readout: the scrubbed time in the spot's own timezone + phase + elevation
    sceneTime.textContent = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: sceneCtx.tz, timeZoneName: "short" }).format(new Date(t * 1000));
    scenePhase.textContent = phaseFor(e, state.mode) + " · sun " + (e >= 0 ? "+" : "") + e.toFixed(1) + "°";
  }
  function setupScene() {
    var sp = SPOTS[state.selected];
    var iso = (SCORES.dates || [])[state.day];
    var win = sp && iso ? eventWindow(sp, iso, state.mode) : null;
    if (!win) { sceneWrap.style.display = "none"; sceneCtx = null; return; }
    sceneWrap.style.display = "";
    sceneCtx = { sp: sp, tz: win.tz, tEvent: win.tEvent, azEvent: sunPos(win.tEvent, sp.lat, sp.lng).az };
    sceneSlider.min = win.t0;
    sceneSlider.max = win.t1;
    sceneSlider.value = win.tEvent; // open at the key moment: sun at the horizon
    sceneSlider.setAttribute("aria-label", "Time of " + state.mode);
    var fmtT = new Intl.DateTimeFormat("en-US", { hour: "numeric", minute: "2-digit", timeZone: win.tz });
    sceneT0.textContent = fmtT.format(new Date(win.t0 * 1000));
    sceneT1.textContent = fmtT.format(new Date(win.t1 * 1000));
    renderScene();
  }
  sceneSlider.addEventListener("input", renderScene);

  var TAP_RADIUS = 24; // CSS pixels
  map.on("click", function (e) {
    var pt = map.latLngToContainerPoint(e.latlng);
    var best = -1, bestD = TAP_RADIUS;
    for (var i = 0; i < SPOTS.length; i++) {
      var p = map.latLngToContainerPoint([SPOTS[i].lat, SPOTS[i].lng]);
      var d = Math.hypot(p.x - pt.x, p.y - pt.y);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) { hidePanel(); drawSpots(); return; }
    // Stage 3.2: tapping the already-selected spot again opens its location
    // view — the same openLocation() path the panel uses. A first tap on an
    // unselected spot still only selects it, exactly as before.
    if (best === state.selected) { openLocation(); return; }
    state.selected = best;
    drawSpots(); // paint the ring — one static redraw of the same canvas
    showPanel(best);
  });

  // ---- date strip: 7 baked days, native horizontal scroll ----
  var strip = document.getElementById("daystrip");
  var dayBtns = [];
  (SCORES.dates || []).forEach(function (iso, di) {
    var b = document.createElement("button");
    b.type = "button";
    b.textContent = (SCORES.labels || [])[di] || iso;
    var small = document.createElement("small");
    small.textContent = iso;
    b.appendChild(small);
    b.addEventListener("click", function () {
      state.day = di;
      dayBtns.forEach(function (x, j) { x.classList.toggle("on", j === di); });
      drawSpots();
      if (state.selected >= 0) showPanel(state.selected);
    });
    strip.appendChild(b);
    dayBtns.push(b);
  });
  if (dayBtns[0]) dayBtns[0].classList.add("on");

  // ---- sunrise / sunset toggle ----
  var btnRise = document.getElementById("btn-sunrise");
  var btnSet = document.getElementById("btn-sunset");
  function applyMode() {
    btnRise.classList.toggle("on", state.mode === "sunrise");
    btnSet.classList.toggle("on", state.mode === "sunset");
    var q = new URLSearchParams(location.search);
    q.set("mode", state.mode);
    history.replaceState(null, "", location.pathname + "?" + q.toString());
    drawSpots();
    if (state.selected >= 0) showPanel(state.selected);
  }
  btnRise.addEventListener("click", function () { state.mode = "sunrise"; applyMode(); });
  btnSet.addEventListener("click", function () { state.mode = "sunset"; applyMode(); });

  // ---- footer note: the build string first (so Sean can read which build his
  // phone is showing), then what these scores are, plainly ----
  var note = document.getElementById("note");
  note.textContent = "Build " + BUILD + " — tap a spot to select it; tap it again (or tap its panel) to open the location view, with its sunrise/sunset scene and time slider.";
  if (SCORES.generated) {
    var when = new Date(SCORES.generated).toLocaleString("en-US", { timeZone: "America/New_York" });
    note.textContent += " Scores: the current app's model on live Open-Meteo data, computed " + when + " ET when this build was made (they age like a forecast; live scoring comes in a later stage).";
  }

  applyMode(); // also does the first drawSpots()
})();
