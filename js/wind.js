// Wind app (D36, D45): animated 10 m wind lines over the speed field. Live: ECMWF IFS analysis (past 48 h)
// and forecast (wind/live.json). Archive: hourly ERA5-Land months from 2025 (wind/archive/YYYYMM.json).
// Measured wind of the CiROCCO stations (north-aligned, D43) is drawn as arrows at the selected hour.
import * as W from "./wind_core.js";
import * as TB from "./timebar.js";
import { WindParticles, paintSpeed } from "./windviz.js";
import * as G from "./legend.js";
import { createMap, boundsOf, geojsonPoints } from "./mapui.js";
import { t, setLang, getLang, applyI18n, locale } from "./i18n.js";

const $ = (id) => document.getElementById(id);
async function getJSON(u, optional = false) {
  const r = await fetch(u, { cache: "no-cache" });
  if (!r.ok) { if (optional) return null; throw new Error(`${u}: HTTP ${r.status}`); }
  return r.json();
}
const cfg = await getJSON("apps/wind.json");
const url = (k) => new URL(cfg.data + k, document.baseURI).href;   // absolute: MapLibre workers need it; "data/" works at / and under a subpath (D50)
const [raw, zones, arch, insitu, insituArch] = await Promise.all([getJSON(url("wind/live.json"), true), getJSON(url("grid/zones_lonlat.geojson"), true),
  getJSON(url("wind/archive.json"), true), getJSON(url("ts/insitu/index.json"), true), getJSON(url("ts/insitu/archive.json"), true)]);
const live = raw ? W.decodeWind(raw) : null;
const reserveBounds = zones ? boundsOf(geojsonPoints({ features: zones.features.filter((f) => f.properties.zone === "reserve") })) : null;
const centre = reserveBounds ? [(reserveBounds[0][0] + reserveBounds[1][0]) / 2, (reserveBounds[0][1] + reserveBounds[1][1]) / 2] : cfg.view.center;

const nf = (d) => new Intl.NumberFormat(locale(), { maximumFractionDigits: d, minimumFractionDigits: d });
const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? "–" : nf(d).format(v));
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const fmtTime = (ms) => new Intl.DateTimeFormat(locale(), { timeZone: cfg.timezone, weekday: "short", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(ms);
const monthLabel = (m) => new Intl.DateTimeFormat(locale(), { month: "long", year: "numeric", timeZone: "UTC" }).format(Date.parse(`${m}-01T00:00Z`));

const state = { tab: "live", wind: live, timeline: [], idx: 0, point: null, playing: null, month: null, obs: new Map() };
const nowMs = Date.now();
const layerOn = { speed: true, particles: true, obs: true, zones: true };
const speedSel = new Set();
let layerOpacity = 1;
const kindAt = (ms) => (state.tab === "archive" ? "windArchive" : ms < Date.parse(raw.run_time) ? "windPast" : "windForecast");

// ------------------------------------------------------------------ map
const mapUI = await createMap(cfg, { t, attribution: "Wind: ECMWF IFS Open Data (CC-BY-4.0) · ERA5-Land: Copernicus Climate Change Service · CiROCCO Pilot 3",
  extent: live ? boundsOf(W.gridCorners(live.grid)) : null });
const map = mapUI.map;
const speedCanvas = document.createElement("canvas");
let particles = null;
if (zones) {
  map.addSource("zones", { type: "geojson", data: zones });
  map.addLayer({ id: "zones", type: "line", source: "zones", filter: ["==", ["get", "zone"], "reserve"], paint: { "line-color": "#593029", "line-width": 2 } });
}
// station arrows: point where the wind blows to
function arrowImage() {
  const c = document.createElement("canvas"); c.width = c.height = 32;
  const g = c.getContext("2d");
  g.fillStyle = "#593029"; g.strokeStyle = "#fff"; g.lineWidth = 2;
  g.beginPath(); g.moveTo(16, 2); g.lineTo(25, 26); g.lineTo(16, 20); g.lineTo(7, 26); g.closePath(); g.stroke(); g.fill();
  return g.getImageData(0, 0, 32, 32);
}
map.addImage("p3-arrow", arrowImage());
map.addSource("obs", { type: "geojson", data: { type: "FeatureCollection", features: [] } });
map.addLayer({ id: "obs-dot", type: "circle", source: "obs", paint: { "circle-radius": 5, "circle-color": "#fff", "circle-stroke-color": "#593029", "circle-stroke-width": 2 } });
map.addLayer({ id: "obs-arrow", type: "symbol", source: "obs", filter: ["has", "rot"], layout: { "icon-image": "p3-arrow", "icon-size": 0.85,
  "icon-rotate": ["get", "rot"], "icon-rotation-alignment": "map", "icon-allow-overlap": true } });
let marker = null;
map.on("click", (ev) => {
  state.point = [ev.lngLat.lng, ev.lngLat.lat];
  marker = marker || new maplibregl.Marker({ color: "#593029", scale: 0.7 });
  marker.setLngLat(ev.lngLat).addTo(map);
  renderPoint();
});

function setField() {
  const w = state.wind;
  if (!w) return;
  const frame = W.frameAt(w, state.timeline[state.idx]);
  paintSpeed(speedCanvas, w.grid, frame, cfg.speed_alpha, speedSel.size ? (sp) => speedSel.has(String(W.speedBin(sp))) : null);
  const img = { url: speedCanvas.toDataURL(), coordinates: W.gridCorners(w.grid) };
  if (map.getSource("speed")) map.getSource("speed").updateImage(img);
  else {
    map.addSource("speed", { type: "image", ...img });
    map.addLayer({ id: "speed", type: "raster", source: "speed", layout: { visibility: layerOn.speed ? "visible" : "none" },
      paint: { "raster-resampling": "linear", "raster-fade-duration": 0, "raster-opacity": layerOpacity } }, map.getLayer("zones") ? "zones" : undefined);
  }
  particles = particles || new WindParticles(map, cfg.particles);
  const newGrid = particles.grid && particles.grid !== w.grid;
  particles.setField(w.grid, frame);
  if (newGrid) particles.seed();
  particles.setVisible(layerOn.particles);
  return frame;
}

// ------------------------------------------------------------------ measured wind (CiROCCO stations)
async function loadObs() {
  state.obs = new Map();
  const list = [];
  if (state.tab === "live" && insitu) for (const s of insitu.stations) list.push([s, s.series]);
  if (state.tab === "archive" && insituArch && state.month) {
    for (const [id, s] of Object.entries(insituArch.stations)) if (s.months.includes(state.month)) list.push([{ id, ...s }, `ts/insitu/${id}/${state.month.replace("-", "")}.json`]);
  }
  await Promise.all(list.map(async ([s, key]) => {
    const ser = await getJSON(url(key), true);
    if (!ser?.wd) return;
    const byT = new Map(ser.time.map((tm, i) => [Date.parse(tm), i]));
    state.obs.set(s.id, { s, ser, byT });
  }));
}
function obsAt(ms) {
  const out = [];
  for (const { s, ser, byT } of state.obs.values()) {
    // exact hour, else the latest reading of the 3 hours before (live: the newest hour may not be in yet)
    let i;
    for (let h = 0; h <= 3 && i === undefined; h++) { const k = byT.get(ms - h * 3600e3); if (k !== undefined && ser.wd?.[k] != null) i = k; }
    out.push({ s, ws: i === undefined ? null : ser.ws?.[i], wd: i === undefined ? null : ser.wd?.[i] });
  }
  return out;
}
function renderObs(ms, frame) {
  const rows = obsAt(ms);
  map.getSource("obs").setData({ type: "FeatureCollection", features: rows.map((o) => ({ type: "Feature", geometry: { type: "Point", coordinates: [o.s.lon, o.s.lat] },
    properties: { id: o.s.id, ...(o.wd != null && o.ws > 0.2 ? { rot: (o.wd + 180) % 360 } : {}) } })) });
  if (!rows.length) { $("obs-body").innerHTML = `<p class="muted">${esc(t("noWind"))}</p>`; return; }
  $("obs-body").innerHTML = `<table class="kv">${rows.map((o) => {
    const uv = frame ? W.sample(state.wind.grid, frame, o.s.lon, o.s.lat) : null;
    const m = uv ? W.directionFrom(uv[0], uv[1]) : null;
    const meas = o.wd == null ? "–" : `${fmt(o.ws)} m/s · ${esc(W.compass(o.wd, t("compass")))} (${fmt(o.wd, 0)}°)`;
    const mod = m == null ? "" : `<br><span class="muted small">${esc(t("windModel"))}: ${fmt(Math.hypot(uv[0], uv[1]))} m/s · ${esc(W.compass(m, t("compass")))} (${fmt(m, 0)}°)</span>`;
    return `<tr><th>${esc(o.s.id)}</th><td>${meas}${mod}</td></tr>`;
  }).join("")}</table>`;
}

// ------------------------------------------------------------------ rendering
const windCell = (frame, lon, lat) => {
  const uv = W.sample(state.wind.grid, frame, lon, lat);
  if (!uv) return "–";
  const sp = Math.hypot(uv[0], uv[1]), dir = W.directionFrom(uv[0], uv[1]);
  return `<b>${fmt(sp)} m/s</b> · ${fmt(sp * 3.6, 0)} km/h<br>${esc(t("windDir"))}: ${esc(W.compass(dir, t("compass")))} (${fmt(dir, 0)}°)`;
};
function renderPoint() {
  if (!state.wind || !state.point) return;
  $("point-body").classList.remove("muted");
  $("point-body").innerHTML = windCell(W.frameAt(state.wind, state.timeline[state.idx]), ...state.point);
}
function show() {
  if (!state.wind || !state.timeline.length) return;
  const ms = state.timeline[state.idx];
  const frame = setField();
  $("time-label").textContent = `${fmtTime(ms)} · ${t(kindAt(ms))}`;
  $("now-body").innerHTML = windCell(frame, ...centre);
  renderPoint();
  renderObs(ms, frame);
  chart?.redraw(false);
}
function setIdx(i) { state.idx = Math.max(0, Math.min(state.timeline.length - 1, i)); $("slider").value = state.idx; show(); }
$("slider").oninput = (e) => setIdx(+e.target.value);
$("prev").onclick = () => setIdx(state.idx - 1);
$("next").onclick = () => setIdx(state.idx + 1);
$("next-day").onclick = () => setIdx(TB.dayStep(state.timeline, state.idx, 1));
$("prev-day").onclick = () => setIdx(TB.dayStep(state.timeline, state.idx, -1));
$("play").onclick = () => {
  if (state.playing) { clearInterval(state.playing); state.playing = null; $("play").textContent = "▶"; return; }
  $("play").textContent = "❚❚";
  state.playing = setInterval(() => setIdx(state.idx + 1 >= state.timeline.length ? 0 : state.idx + 1), 900);
};
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, select, textarea")) return;
  if (e.key === "ArrowLeft") setIdx(state.idx - 1);
  if (e.key === "ArrowRight") setIdx(state.idx + 1);
});
function drawTicks() {
  const marks = [];
  if (state.tab === "live" && raw) {
    const k = state.timeline.findIndex((ms) => ms >= Math.floor(nowMs / 3600e3) * 3600e3);
    if (k >= 0) marks.push({ i: k, cls: "now", title: t("now") });
    const f = state.timeline.findIndex((ms) => ms >= Date.parse(raw.run_time));
    if (f > 0) marks.push({ i: f, cls: "fc", title: t("forecast") });
  }
  TB.renderTicks($("slider-ticks"), state.timeline, { tz: cfg.timezone, locale: locale(), marks });
}
TB.watchTicks($("slider-ticks"), drawTicks);

// chart: speed at the reserve centre (model) and the measured speed at the stations
let chart = null;
function renderChart() {
  chart?.destroy(); chart = null;
  const el = $("chart"); el.innerHTML = "";
  const w = state.wind;
  if (!w) return;
  const xs = w.times.map((ms) => ms / 1000);
  const sp = w.times.map((ms) => { const uv = W.sample(w.grid, W.frameAt(w, ms), ...centre); return uv ? Math.hypot(uv[0], uv[1]) : null; });
  const marks = (u) => {
    const c = u.ctx; c.save();
    const line = (ms, colour, lw) => { const x = u.valToPos(ms / 1000, "x", true); c.strokeStyle = colour; c.lineWidth = lw; c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke(); };
    if (state.tab === "live") {
      const x0 = u.valToPos(Date.parse(raw.run_time) / 1000, "x", true);
      c.fillStyle = "rgba(255,142,44,.08)"; c.fillRect(x0, u.bbox.top, u.bbox.left + u.bbox.width - x0, u.bbox.height);
      line(nowMs, "#593029", 1.5);
    }
    line(state.timeline[state.idx], "#ff8e2c", 2);
    c.restore();
  };
  chart = new uPlot({ width: el.clientWidth || 600, height: 120, legend: { live: true },
    tzDate: (ts) => uPlot.tzDate(new Date(ts * 1e3), cfg.timezone),
    scales: { x: { time: true }, y: { range: (u, mn, mx) => [0, Math.max(5, mx * 1.2)] } },
    series: [{ label: t("timeLbl") }, { label: `${t("windReserve")} (m/s)`, stroke: "#2c7fb8", width: 2, value: (u, v) => fmt(v) }],
    axes: [{ space: 70, size: 30, values: (u, vals) => vals.map((v) => new Intl.DateTimeFormat(locale(), { timeZone: cfg.timezone, day: "numeric", month: "numeric" }).format(v * 1000)) },
      { label: "m/s", size: 40 }], hooks: { draw: [marks] } }, [xs, sp], el);
  chart.over.addEventListener("click", () => {
    const i = chart.cursor.idx;
    if (i !== null && i !== undefined) setIdx(state.timeline.indexOf(w.times[i]));
  });
}
window.addEventListener("resize", () => chart?.setSize({ width: $("chart").clientWidth, height: 120 }));

// ------------------------------------------------------------------ tabs and archive
function buildTimeline() {
  const w = state.wind;
  state.timeline = [];
  if (w) for (let ms = w.times[0]; ms <= w.times.at(-1); ms += 3600e3) state.timeline.push(ms);
  $("slider").max = Math.max(0, state.timeline.length - 1);
}
async function loadMonth(m) {
  state.month = m;
  const j = await getJSON(url(`wind/archive/${m.replace("-", "")}.json`), true);
  state.wind = j ? W.decodeWind(j) : null;
  state.archRaw = j;
  buildTimeline();
  await loadObs();
  state.idx = state.idx >= state.timeline.length ? 0 : state.idx;
  $("slider").value = state.idx;
  renderChart(); renderStatic(); drawTicks(); show();
}
async function setTab(tab) {
  state.tab = tab;
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  $("archive-card").hidden = tab !== "archive";
  if (tab === "live") {
    state.wind = live;
    buildTimeline();
    state.idx = Math.max(0, state.timeline.findIndex((ms) => ms >= Math.floor(nowMs / 3600e3) * 3600e3));
    await loadObs();
    $("slider").value = state.idx;
    renderChart(); renderStatic(); drawTicks(); show();
  } else {
    state.idx = 0;
    await loadMonth($("month-sel").value);
  }
}
function fillMonths() {
  const months = arch?.months || [];
  const keep = $("month-sel").value;
  $("month-sel").innerHTML = [...months].reverse().map((m) => `<option value="${m}">${esc(monthLabel(m))}</option>`).join("");
  if (keep && months.includes(keep)) $("month-sel").value = keep;
  $("month-sel").onchange = () => { state.idx = 0; loadMonth($("month-sel").value); };
  document.querySelector(".tabs button[data-tab=archive]").disabled = !months.length;
}
for (const b of document.querySelectorAll(".tabs button[data-tab]")) b.onclick = () => !b.disabled && setTab(b.dataset.tab);

// layer switches and speed-class picking (D46)
function renderLayers() {
  $("layer-list").innerHTML = G.layerListHtml({ rasters: [{ key: "speed", label: t("windSpeed") }], shown: layerOn.speed ? "speed" : "none",
    opacity: layerOpacity, opacityLabel: t("opacity"),
    checks: [{ key: "particles", label: t("windFlow"), on: layerOn.particles }, { key: "obs", label: t("stationsWind"), on: layerOn.obs },
      ...(zones ? [{ key: "zones", label: t("zones"), on: layerOn.zones }] : [])] });
  G.bindLayerList($("layer-list"), {
    onRaster: (k) => { layerOn.speed = k === "speed"; speedSel.clear(); applyWindLayers(); setField(); renderLayers(); },
    onOpacity: (v) => { layerOpacity = v; if (map.getLayer("speed")) map.setPaintProperty("speed", "raster-opacity", v); },
    onCheck: (k, on) => { layerOn[k] = on; applyWindLayers(); },
  });
  const b = W.SPEED_BINS;
  $("legend").innerHTML = layerOn.speed ? `<h3>${esc(t("windSpeed"))}</h3>` + G.pickRowsHtml(b.map((v, i) => ({ key: i,
    colour: `rgb(${W.speedRGB(i + 1 < b.length ? (v + b[i + 1]) / 2 : v + 2).join(",")})`,
    label: i + 1 < b.length ? `${v}–${b[i + 1]} m/s` : `≥ ${v} m/s` })), speedSel, { hint: t("legendPickHint"), note: t("legendPickNote") }) : "";
  G.bindPicks($("legend"), speedSel, () => { setField(); renderLayers(); });
}
function applyWindLayers() {
  const vis = (on) => (on ? "visible" : "none");
  if (map.getLayer("speed")) map.setLayoutProperty("speed", "visibility", vis(layerOn.speed));
  for (const id of ["obs-dot", "obs-arrow", "obs-label"]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", vis(layerOn.obs));
  if (map.getLayer("zones")) map.setLayoutProperty("zones", "visibility", vis(layerOn.zones));
  particles?.setVisible(layerOn.particles && !!state.wind);
}
function renderStatic() {
  renderLayers();
  const w = state.wind, src = state.tab === "archive" ? state.archRaw : raw;
  $("meta-body").innerHTML = w && src ? `<table class="kv">${state.tab === "live" ? `<tr><th>${esc(t("windRun"))}</th><td>${esc(src.run_time)}</td></tr>` : ""}
    <tr><th>${esc(t("source"))}</th><td>${esc(src.source)}, ${esc(src.licence)}</td></tr>
    <tr><th>Grid</th><td>${w.grid.nx} × ${w.grid.ny}, ${w.grid.dlon.toFixed(2)}°</td></tr>
    <tr><th>${esc(t("stationsWind"))}</th><td>${esc(t("vaneAligned"))}</td></tr></table>` : "–";
  const dl = state.tab === "archive" && state.month ? `wind/archive/${state.month.replace("-", "")}.json` : "wind/live.json";
  $("dl-body").innerHTML = w ? `<a href="${url(dl)}" download>${esc(dl)}</a>` : "";
  $("wind-note").textContent = t(state.tab === "archive" ? "windNoteArchive" : "windNote");
  const b = $("banner");
  b.hidden = !!w; b.textContent = w ? "" : t("windNone");
}
function langUI() {
  for (const bt of document.querySelectorAll(".lang button")) bt.setAttribute("aria-pressed", String(bt.dataset.lang === getLang()));
  applyI18n(); mapUI.relabel();
  document.title = `${t("site")} – ${t("windTitle")}`;
  fillMonths();
}
function renderLang() { langUI(); renderStatic(); renderChart(); drawTicks(); show(); }
for (const bt of document.querySelectorAll(".lang button")) bt.onclick = () => { setLang(bt.dataset.lang); renderLang(); };

setLang(getLang());
if (innerWidth < 900) document.querySelector("details.layers").open = false;
langUI();
await setTab("live");
