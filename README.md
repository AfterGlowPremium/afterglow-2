# Afterglow 2.0

New app, built per the approved architecture plan (2026-12-12). The current app
(afterglow-premium / afterglow-preview / afterglow-events) is untouched and stays
live until 2.0 passes Sean's iPhone test.

## Stage 1 (this build) — map shell only

- Full-screen Leaflet map (tiles / pan / zoom), one Esri dark-gray tile layer.
- All 92 spots drawn on ONE static canvas overlay, in their score colors
  (Epic #ff4f9a ≥85 · Great #ff7a3d ≥70 · Good #ffb347 ≥50 · Fair #c9a46a ≥30 · Poor #6f7590).
- **Freeze rules (spec §15):** no marker layer of any kind (no L.marker / divIcon /
  circleMarker, no per-spot layer objects); the spot canvas redraws ONLY on pan/zoom
  end or date/mode change — never on a timer, never on selection. Tap = plain
  coordinate hit-testing → info panel with the spot's name and score.
- Date strip (7 days, native scroll, tappable) + sunrise/sunset toggle (`?mode=` works).
- Not in stage 1 (later stages): detail/stage view, slider, hero animation, 3D,
  satellite layer, live scoring.

## Scores in stage 1

Stage 1 colors come from `scores.js`, baked at build time by `tools/bake.mjs`:
the current app's own `model.js` `evaluate()` run headless on **live** Open-Meteo
gfs_seamless data (spot + 40/120/200/350 km sun-path + 10/30 km anti-sun + CAMS air
quality), assembled exactly as `afterglow-premium/app.js` assembles it. Nothing was
invented — but it is a snapshot: it ages like a forecast. Re-bake with:

```
node tools/bake.mjs
```

`spots.js` is the 92-spot set extracted from `afterglow-premium/spots.js`,
including the runtime DRAFT additions (Grandview Beach, 484 Wind Mill Point Rd).
