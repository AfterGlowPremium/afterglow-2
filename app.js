// Afterglow 2.0 — Stage 3.2: map + tap selection + location view (the whole
// selection panel is the tap target that opens the location view, and tapping
// the already-selected spot again also opens it).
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
  var BUILD = "2.0-stage3.2"; // keep in sync with version.json — shown in the footer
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
  note.textContent = "Build " + BUILD + " — tap a spot to select it; tap it again (or tap its panel) to open the location view.";
  if (SCORES.generated) {
    var when = new Date(SCORES.generated).toLocaleString("en-US", { timeZone: "America/New_York" });
    note.textContent += " Scores: the current app's model on live Open-Meteo data, computed " + when + " ET when this build was made (they age like a forecast; live scoring comes in a later stage).";
  }

  applyMode(); // also does the first drawSpots()
})();
