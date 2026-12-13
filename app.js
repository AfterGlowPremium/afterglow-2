// Afterglow 2.0 — Stage 1 map shell.
//
// FREEZE RULES (from the iOS 27.2.1 investigation, spec §15 — do not break these):
//  - NO Leaflet marker layer of any kind, and no per-spot DOM or canvas layer objects.
//  - All 92 spots live on ONE static canvas overlay (#spotlayer), drawn once per view state.
//  - The spot surface is redrawn ONLY on pan/zoom end (moveend/zoomend/resize) or on a
//    date/mode change. Never on a timer. Never on selection.
//  - Tap selection is plain coordinate hit-testing against the spot lat/lngs and touches
//    only the info panel — it does not redraw, re-style, or refresh the spot surface.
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
  }
  // Hide the spot surface while the map is moving (it is drawn for the settled view),
  // redraw exactly once when movement ends.
  map.on("movestart zoomstart", function () { canvas.style.visibility = "hidden"; });
  map.on("moveend zoomend resize", function () { drawSpots(); canvas.style.visibility = "visible"; });

  // ---- tap: coordinate hit-testing only; updates the panel, never the spot surface ----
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
  document.getElementById("panel-close").addEventListener("click", hidePanel);

  var TAP_RADIUS = 26; // CSS pixels
  map.on("click", function (e) {
    var pt = map.latLngToContainerPoint(e.latlng);
    var best = -1, bestD = TAP_RADIUS;
    for (var i = 0; i < SPOTS.length; i++) {
      var p = map.latLngToContainerPoint([SPOTS[i].lat, SPOTS[i].lng]);
      var d = Math.hypot(p.x - pt.x, p.y - pt.y);
      if (d < bestD) { bestD = d; best = i; }
    }
    if (best < 0) { hidePanel(); return; }
    state.selected = best;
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

  // ---- footer note: what these scores are, plainly ----
  var note = document.getElementById("note");
  if (SCORES.generated) {
    var when = new Date(SCORES.generated).toLocaleString("en-US", { timeZone: "America/New_York" });
    note.textContent = "Stage 1 test build — map only. Scores: the current app's model on live Open-Meteo data, computed " + when + " ET when this build was made (they age like a forecast; live scoring is stage 2).";
  }

  applyMode(); // also does the first drawSpots()
})();
