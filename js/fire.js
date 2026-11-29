// Wildfire app: Live & forecast / Archive (Climate in WP3b). Static files only (SPEC §3).
import * as C from "./core.js";
import * as K from "./climate.js";
import * as W from "./wind_core.js";
import * as TB from "./timebar.js";
import { WindParticles } from "./windviz.js";
import { createMap, boundsOf, geojsonPoints, addSpreadSource } from "./mapui.js";
import { t, setLang, getLang, applyI18n, locale } from "./i18n.js";

const params = new URLSearchParams(location.search);
const $ = (id) => document.getElementById(id);

// ------------------------------------------------------------------ fetching
async function getJSON(u, optional = false) {
  const r = await fetch(u, { cache: "no-cache" });
  if (!r.ok) { if (optional) return null; throw new Error(`${u}: HTTP ${r.status}`); }
  return r.json();
}
async function getBin(u) {
  const r = await fetch(cfg?.bin_gz ? u + ".gz" : u);
  if (!r.ok) throw new Error(`${u}: HTTP ${r.status}`);
  return C.gunzipIfNeeded(await r.arrayBuffer());
}

const cfg = await getJSON("apps/fire.json");
const url = (k) => new URL(cfg.data + k, document.baseURI).href;   // absolute: MapLibre workers need it; "data/" works at / and under a subpath (D50)
const chunkCache = new Map();
async function loadChunk(key) {
  if (!chunkCache.has(key)) {
    chunkCache.set(key, (async () => {
      const [hdr, buf] = await Promise.all([getJSON(url(key + ".json")), getBin(url(key + ".bin"))]);
      const ch = C.decodeChunk(hdr, buf);
      ch.key = key; // for download links
      return ch;
    })());
  }
  return chunkCache.get(key);
}

// ------------------------------------------------------------------ static inputs
const [manifest, grid10, grid1, zones, riskm, susMeta, alerts, fIndex, reserveTs, climate] = await Promise.all([
  getJSON(url("manifest.json")), getJSON(url("grid/grid_10m.json")), getJSON(url("grid/grid_1km.json")),
  getJSON(url("grid/zones_lonlat.geojson"), true), getJSON(url("fire/risk_matrix.json"), true),
  getJSON(url("fire/susceptibility.json"), true), getJSON(url("alerts.json"), true),
  getJSON(url("fire/forecast/index.json"), true), getJSON(url("ts/fire/reserve.json"), true),
  getJSON(url("fire/climate.json"), true),
]);
const f = Math.round(grid1.res / grid10.res);
const geom = C.makeGeometry(grid1.height, grid1.width, f);
const thr = riskm ? riskm.fwi_thresholds_stored : [52, 112, 213, 380, 500];
const rtab = C.riskTable(riskm, thr); // D42: risk value per susceptibility class and stored FWI
const sus = susMeta?.bin ? new Uint8Array(await getBin(url(susMeta.bin.key))) : null;
// Fire season (D35): daily risk with the pre-fire fuels, day of burning of the 2026 fire; bins loaded on first use.
const seasonCfg = cfg.season;
const season = seasonCfg ? await getJSON(url(`${seasonCfg.key}/season.json`), true) : null;
const prog = season ? await getJSON(url(`fire/burned/${cfg.burned_event}/progression.json`), true) : null;
// Pre-fire fuels (D37): risk before risk_matrix.prefire.until (and in the 2026 fire tab) uses them.
const prefire = riskm?.prefire || (season ? { susceptibility: `${seasonCfg.key}/susceptibility_prefire`, until: "9999" } : null);
let preSus = null, dob = null, dobIdx = null;
async function loadPreSus() {
  if (!preSus && prefire) preSus = new Uint8Array(await getBin(url(`${prefire.susceptibility}.bin`)));
}
async function loadSeasonBins() {
  if (dob || !season) return;
  await loadPreSus();
  if (prog) {
    dob = new Uint8Array(await getBin(url(prog.files.bin)));
    const n = []; for (let i = 0; i < dob.length; i++) if (dob[i]) n.push(i);
    dobIdx = Uint32Array.from(n);
  }
}
const usesPrefire = (e = state.timeline[state.idx]) => !!preSus && (state.tab === "season"
  || (state.tab === "archive" && !!e && monthKey(e.t) < prefire.until));
const curSus = (e = state.timeline[state.idx]) => (usesPrefire(e) ? preSus : sus);
// Maps show the reserve and its 2 km ring only (D37).
const zmask = zones ? C.zoneMask(zones, grid10, ["reserve", "buffer"]) : null;
const dayNum = (ms) => C.dayNumber(ms, prog.base_date);
const corners10 = grid10.corners_lonlat;

// ------------------------------------------------------------------ in-situ (WP2; demo with ?demo=insitu)
let insitu = await getJSON(url(cfg.insitu.index), true);
if (!insitu && params.get("demo") === "insitu") insitu = await getJSON(cfg.insitu.demo_index, true);
const nowMs = insitu?.demo ? Date.parse(insitu.updated) : Date.now();
const insituArch = await getJSON(url("ts/insitu/archive.json"), true); // monthly archive (D36)
const windRaw = await getJSON(url("wind/live.json"), true);
const wind = windRaw ? W.decodeWind(windRaw) : null;

// ------------------------------------------------------------------ state
const state = {
  tab: "live", timeline: [], idx: 0, dyn: cfg.layers.risk ? "risk" : (cfg.layers.fwi ? "fwi" : "none"),
  layers: { ...cfg.layers }, opacity: cfg.opacity, point: null, playing: null, classes: new Uint8Array(geom.H * geom.W),
  station: null, statsLabel: "fwiMax", sel: new Set(), demOpen: false,
};
const canvas = document.createElement("canvas");
canvas.width = geom.W; canvas.height = geom.H;
const ctx = canvas.getContext("2d");
const img = ctx.createImageData(geom.W, geom.H);
const img32 = new Uint32Array(img.data.buffer);

// ------------------------------------------------------------------ formatting
const nf = (d = 1) => new Intl.NumberFormat(locale(), { maximumFractionDigits: d, minimumFractionDigits: d });
const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? "–" : nf(d).format(v));
function fmtTime(ms, withUtc = true) {
  const loc = new Intl.DateTimeFormat(locale(), { timeZone: cfg.timezone, weekday: "short", day: "numeric", month: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(ms);
  return withUtc ? `${loc} · ${new Date(ms).toISOString().slice(11, 16)} UTC` : loc;
}
const pill = (k, ramp, names) => (k === null || k === undefined || k < 0 || k > 5)
  ? "–" : `<span class="class-pill" style="background:${ramp[k]};color:${k >= 3 ? "#fff" : "#1f1a17"}">${names[k]}</span>`;
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

// ------------------------------------------------------------------ timelines
function statsAt(stats, i) {
  if (!stats) return null;
  const pick = (k) => (stats[k] ? stats[k][i] : undefined);
  return { fwi_max: pick("fwi_max"), fwi_h_max: pick("fwi_h_max"), risk_peak: pick("risk_peak"), risk_peak_reserve: pick("risk_peak_reserve"),
    risk_peak_buffer: pick("risk_peak_buffer"), risk_high_ha_reserve: pick("risk_high_ha_reserve"), risk_high_ha_buffer: pick("risk_high_ha_buffer") };
}
function gridMax(chunk, i) {
  const q = C.hourSlice(chunk, "fwi", i);
  let m = -1;
  for (const v of q) if (v !== C.U16_NODATA && v > m) m = v;
  return m < 0 ? null : m / 10;
}
function entries(chunk, kind, stats, from = -Infinity, to = Infinity) {
  const out = [];
  chunk.times.forEach((tm, i) => {
    if (tm < from || tm >= to) return;
    const s = statsAt(stats, i) || { fwi_max: gridMax(chunk, i) };
    if (s.fwi_max === null || s.fwi_max === undefined) return; // no data in this hour
    out.push({ t: tm, chunk, i, kind, stats: s,
      provisional: !!chunk.flags.provisional?.[i], gap: !!chunk.flags.gap?.[i], insitu: !!chunk.flags.insitu?.[i] });
  });
  return out;
}
const monthKey = (ms) => new Date(ms).toISOString().slice(0, 7);

async function buildLive() {
  const run = fIndex?.runs?.at(-1);
  if (!run) return [];
  const fc = await loadChunk(run.chunk);
  const fStats = await getJSON(url(`ts/${run.chunk}.json`), true);
  const start = fc.times[0] - cfg.live.past_hours * 3600e3;
  const months = [...new Set([monthKey(start), monthKey(fc.times[0] - 3600e3)])];
  const past = [];
  for (const m of months) {
    const key = `fire/fwi/${m.replace("-", "")}`;
    if (!manifest.products.fire_fwi?.some((s) => s.startsWith(m))) continue;
    const ch = await loadChunk(key);
    past.push(...entries(ch, "past", reserveTs?.months?.[m], start, fc.times[0]));
  }
  state.statsLabel = "fwiMax";
  state.runMeta = { run, header: fc.header };
  return [...past, ...entries(fc, "forecast", fStats)];
}
async function buildMonth(series, m) {
  const ch = await loadChunk(`${series}/${m.replace("-", "")}`);
  const stats = series === "fire/fwi" ? reserveTs?.months?.[m] : null;
  state.statsLabel = stats ? "fwiMax" : "fwiMaxGrid";
  state.runMeta = null;
  if (prefire && m < prefire.until) await loadPreSus();
  await loadArchSeries(m);
  return entries(ch, "past", stats);
}
async function buildSeason() {
  const ch = await loadChunk(`${seasonCfg.key}/daily`);
  const d = season.daily;
  state.statsLabel = "fwiDaily";
  state.runMeta = null;
  return ch.times.map((tm, i) => ({ t: tm, chunk: ch, i, kind: "season", provisional: !!ch.flags.provisional?.[i], gap: !!ch.flags.gap?.[i],
    stats: { fwi_max: d.fwi_max[i], fwi_h_max: d.fwi_h_max[i], fwi_h_hour: d.fwi_h_hour[i], risk_peak_reserve: d.risk_peak_reserve[i],
      risk_high_ha_reserve: d.risk_high_ha_reserve[i], risk_high_ha_buffer: d.risk_high_ha_buffer[i], new_ha: d.new_ha[i], cum_ha: d.cum_ha[i] } }));
}

async function rebuild() {
  if (state.tab === "season") state.timeline = await buildSeason();
  else if (state.tab === "live") state.timeline = await buildLive();
  else state.timeline = await buildMonth($("series-sel").value, $("month-sel").value);
  const tl = state.timeline;
  const slider = $("slider");
  slider.max = Math.max(0, tl.length - 1);
  let idx = 0;
  if (state.tab === "live") {
    const now = C.floorHour(nowMs);
    const k = tl.findIndex((e) => e.t >= now);
    idx = k >= 0 ? k : Math.max(0, tl.findIndex((e) => e.kind === "forecast"));
  }
  if (state.tab === "season") idx = Math.max(0, tl.findIndex((e) => new Date(e.t).toISOString().slice(0, 10) === seasonCfg.fire_date));
  state.idx = idx; slider.value = idx;
  drawTicks();
  if (state.tab === "archive") { renderLayerList(); renderLegend(); } // pre- or post-fire fuels (D37)
  renderChart(); renderMeta(); renderDownloads();
  await showHour();
}

// ------------------------------------------------------------------ map
const mapUI = await createMap(cfg, { t, attribution: "Wildfire risk: CiROCCO Pilot 3",
  extent: zones ? boundsOf(geojsonPoints(zones)) : boundsOf(corners10) });
const map = mapUI.map;

function arrowImage() {
  const c = document.createElement("canvas"); c.width = c.height = 32;
  const g = c.getContext("2d");
  g.fillStyle = "#593029"; g.strokeStyle = "#fff"; g.lineWidth = 2;
  g.beginPath(); g.moveTo(16, 2); g.lineTo(25, 26); g.lineTo(16, 20); g.lineTo(7, 26); g.closePath(); g.stroke(); g.fill();
  return g.getImageData(0, 0, 32, 32);
}
map.addImage("p3-arrow", arrowImage());
// Relief (D38): Copernicus DEM GLO-30 tint and hillshade, below every other app layer.
const relief = await getJSON(url("relief/relief.json"), true);
if (relief) {
  map.addSource("relief", { type: "image", url: `${url(relief.png)}?v=${encodeURIComponent(relief.run_time)}`, coordinates: relief.corners_lonlat });
  map.addLayer({ id: "relief", type: "raster", source: "relief", paint: { "raster-resampling": "linear", "raster-opacity": 0.9 } },
    map.getStyle().layers.find((l) => l.type === "symbol")?.id); // above the basemap fills, below its labels and every app layer
}
let demBin = null, demLoading = null;
function loadDem() {
  demLoading = demLoading || getBin(url(relief.bin)).then((b) => { demBin = new Int16Array(b); });
  return demLoading;
}
function elevationAt(lon, lat) {
  if (!demBin) return undefined;
  const px = C.pixelAt(relief.grid, lon, lat);
  const v = px ? demBin[px.r * relief.grid.width + px.c] : -32768;
  return v === -32768 ? null : v / 10;
}
map.addSource("dyn", { type: "canvas", canvas, coordinates: corners10, animate: false });
map.addLayer({ id: "dyn", type: "raster", source: "dyn", paint: { "raster-resampling": "nearest", "raster-opacity": state.opacity, "raster-fade-duration": 0 } });
const burnedKey = `fire/burned/${cfg.burned_event}`;
const spreadCanvas = document.createElement("canvas");
spreadCanvas.width = geom.W; spreadCanvas.height = geom.H;
const sctx = spreadCanvas.getContext("2d");
const simg = sctx.createImageData(geom.W, geom.H);
const simg32 = new Uint32Array(simg.data.buffer);
if (season) {
  map.addSource("exposure", { type: "image", url: url(`${seasonCfg.key}/exposure.png`), coordinates: corners10 });
  map.addLayer({ id: "exposure", type: "raster", source: "exposure", paint: { "raster-resampling": "nearest", "raster-opacity": 0.8 } });
}
// Burned rasters (D34) stay downloads only (D37: no map layers); the EFFIS perimeter is shown.
const burnedInfo = manifest.products.fire_burned ? await getJSON(url(`${burnedKey}/burned.json`), true) : null;
const haveConf = !!burnedInfo?.confidence;
if (manifest.products.fire_burned) {
  map.addSource("effis", { type: "geojson", data: url(`${burnedKey}/effis.geojson`) });
  map.addLayer({ id: "effis", type: "line", source: "effis", paint: { "line-color": "#1b1b1b", "line-width": 1.5, "line-dasharray": [2, 1] } });
}
if (prog) {
  map.addSource("spread", { type: "canvas", canvas: spreadCanvas, coordinates: corners10, animate: false });
  map.addLayer({ id: "spread", type: "raster", source: "spread", paint: { "raster-resampling": "nearest", "raster-opacity": 0.85, "raster-fade-duration": 0 } });
  map.addSource("firms", { type: "geojson", data: url(prog.files.firms) });
  map.addLayer({ id: "firms", type: "circle", source: "firms", filter: ["==", ["slice", ["get", "time"], 0, 10], ""],
    paint: { "circle-radius": 4, "circle-color": "#ffd400", "circle-stroke-color": "#1b1b1b", "circle-stroke-width": 1 } });
}
if (zones) {
  map.addSource("zones", { type: "geojson", data: zones });
  map.addLayer({ id: "zones", type: "line", source: "zones", filter: ["==", ["get", "zone"], "reserve"], paint: { "line-color": "#593029", "line-width": 2 } });
  map.addLayer({ id: "zones-buffer", type: "line", source: "zones", filter: ["==", ["get", "zone"], "buffer"], paint: { "line-color": "#7d2e00", "line-width": 1, "line-dasharray": [3, 2] } });
}
/** Archive (D36): stations with published data in month "YYYY-MM". */
const archStations = (m) => Object.entries(insituArch?.stations || {}).filter(([, s]) => s.months.includes(m)).map(([id, s]) => ({ id, ...s }));
const archSeries = new Map(); // "id/YYYYMM" -> month series (or null)
async function loadArchSeries(m) {
  const ym = m.replace("-", "");
  await Promise.all(archStations(m).map(async (s) => {
    const k = `${s.id}/${ym}`;
    if (!archSeries.has(k)) archSeries.set(k, await getJSON(url(`ts/insitu/${k}.json`), true));
  }));
}
/** Values of an archive station at the selected hour ({} if none). */
function archAt(id, e) {
  const ser = e && archSeries.get(`${id}/${$("month-sel").value.replace("-", "")}`);
  const i = ser ? ser.time.indexOf(new Date(e.t).toISOString().slice(0, 16) + "Z") : -1;
  return i < 0 ? {} : Object.fromEntries(["T", "RH", "ws", "wd", "Tsoil", "pm10", "pm25"].map((k) => [k, ser[k]?.[i] ?? null]));
}
const isAnchor = (f) => !/^AQ/i.test(f.properties.id); // co-located: the weather station keeps its position, AQMesh to its left
function stationFeatures() {
  if (state.tab === "archive") {
    const e = state.timeline[state.idx];
    return { type: "FeatureCollection", features: archStations($("month-sel").value).map((s) => {
      const L = archAt(s.id, e), has = Object.values(L).some((v) => v != null);
      return { type: "Feature", geometry: { type: "Point", coordinates: [s.lon, s.lat] },
        properties: { id: s.id, name: s.name, status: has ? "ok" : "offline", wd: L.wd ?? null, ws: L.ws ?? 0 } };
    }) };
  }
  return { type: "FeatureCollection", features: (insitu?.stations || []).map((s) => {
    const age = s.latest?.time ? (nowMs - Date.parse(s.latest.time)) / 3600e3 : Infinity;
    const status = age <= cfg.insitu.stale_hours ? "ok" : age <= 24 ? "stale" : "offline";
    return { type: "Feature", geometry: { type: "Point", coordinates: [s.lon, s.lat] },
      properties: { id: s.id, name: s.name, status, wd: s.latest?.wd ?? null, ws: s.latest?.ws ?? 0 } };
  }) };
}
const setStations = addSpreadSource(map, "stations", stationFeatures(), { isAnchor });
map.addLayer({ id: "stations", type: "circle", source: "stations", paint: { "circle-radius": 7, "circle-stroke-color": "#fff", "circle-stroke-width": 2,
  "circle-color": ["match", ["get", "status"], "ok", "#2f6f4f", "stale", "#d08a00", "#8c8c8c"] } });
map.addLayer({ id: "stations-wind", type: "symbol", source: "stations", filter: ["!=", ["get", "wd"], null],
  layout: { "icon-image": "p3-arrow", "icon-size": 0.7, "icon-rotate": ["+", ["get", "wd"], 180], "icon-rotation-alignment": "map",
    "icon-offset": [0, -26], "icon-allow-overlap": true } });

// Animated wind (D36): IFS 10 m wind, live tab only, follows the selected hour.
const windViz = wind ? new WindParticles(map, { colour: "rgba(255,255,255,.95)", width: 1.3, density: 1000, fade: 0.94 }) : null;
function updateWind(e) {
  if (windViz && e && state.tab === "live") windViz.setField(wind.grid, W.frameAt(wind, e.t));
}

function refreshCanvas() {
  const src = map.getSource("dyn");
  src.play();
  map.once("render", () => src.pause());
}
function applyLayerVisibility() {
  const vis = (id, on) => map.getLayer(id) && map.setLayoutProperty(id, "visibility", on ? "visible" : "none");
  vis("dyn", state.dyn !== "none");
  const inSeason = state.tab === "season";
  vis("spread", inSeason && state.layers.spread); vis("firms", inSeason && state.layers.firms); vis("exposure", inSeason && state.layers.exposure);
  vis("relief", state.layers.relief); vis("effis", state.layers.effis); vis("zones", state.layers.zones); vis("zones-buffer", state.layers.zones);
  const stTab = (state.tab === "live" && !!insitu) || (state.tab === "archive" && !!insituArch);
  vis("stations", state.layers.stations && stTab); vis("stations-wind", state.layers.stations && stTab);
  windViz?.setVisible(state.tab === "live" && state.layers.wind && !!wind);
  map.setPaintProperty("dyn", "raster-opacity", state.opacity);
}

// ------------------------------------------------------------------ layer list and legend
// Raster layers (risk, FWI, susceptibility) are mutually exclusive toggles with the opacity slider under
// them; the other layers are independent toggles (D37).
const toggle = (attr, on, label) => `<label class="toggle"><input type="checkbox" role="switch" ${attr} ${on ? "checked" : ""}><span class="sw" aria-hidden="true"></span>${esc(label)}</label>`;
const susLabel = () => t(usesPrefire() ? "susPrefire" : "susceptibility");
function renderLayerList() {
  const inSeason = state.tab === "season";
  const rasters = [["risk", !!sus], ["fwi", true], ["susceptibility", !!sus]];
  const checks = [["spread", inSeason && !!prog], ["firms", inSeason && !!prog], ["exposure", inSeason && !!season], ["effis", !!manifest.products.fire_burned],
    ["relief", !!relief],
    ["zones", !!zones], ["stations", (state.tab === "live" && !!insitu) || (state.tab === "archive" && !!insituArch)], ["wind", state.tab === "live" && !!wind]];
  $("layer-list").innerHTML = rasters.filter((o) => o[1]).map(([k]) => toggle(`data-raster="${k}"`, state.dyn === k, k === "susceptibility" ? susLabel() : t(k))).join("")
    + `<label class="opacity"><span>${esc(t("opacity"))}</span> <input id="opacity" type="range" min="0.2" max="1" step="0.05"></label>`
    + "<hr>"
    + checks.filter((c) => c[1]).map(([k]) => toggle(`data-layer="${k}"`, state.layers[k], t(k === "wind" ? "windLayer" : k))).join("");
  for (const c of document.querySelectorAll("input[data-raster]")) c.onchange = () => {
    state.dyn = c.checked ? c.dataset.raster : "none";
    state.sel.clear();
    for (const o of document.querySelectorAll("input[data-raster]")) if (o !== c) o.checked = false;
    applyLayerVisibility(); renderLegend(); showHour();
  };
  for (const c of document.querySelectorAll("input[data-layer]")) c.onchange = () => { state.layers[c.dataset.layer] = c.checked; applyLayerVisibility(); renderLegend(); updateWind(state.timeline[state.idx]); };
  $("opacity").value = state.opacity;
  $("opacity").oninput = (e) => { state.opacity = +e.target.value; applyLayerVisibility(); };
}
function renderLegend() {
  const rows = (ramp, names) => names.map((n, k) =>
    `<div class="legend-row"><span class="swatch" style="background-color:${ramp[k]}"></span>${esc(n)}</div>`).join("");
  // raster legend rows pick classes to show on the map (D38)
  const pick = (key, swatch, label) => `<div class="legend-row pick${state.sel.has(key) ? " sel" : ""}" role="button" tabindex="0" aria-pressed="${state.sel.has(key)}" data-cls="${key}">${swatch}${esc(label)}</div>`;
  const sw = (c, op = 1) => `<span class="swatch" style="background-color:${c};opacity:${op}"></span>`;
  let h = "";
  if (state.dyn === "susceptibility") h += `<h3>${esc(susLabel())}</h3>` + t("susClasses").map((n, k) => pick(k, sw(cfg.ramps.susceptibility[k]), n)).join("");
  else if (state.dyn !== "none") {
    h += `<h3>${esc(t(state.dyn === "risk" ? "risk" : "fwi"))}</h3>` + t("riskClasses").map((n, k) => pick(k, sw(cfg.ramps[state.dyn][k]), n)).join("");
    if (state.dyn === "risk") h += pick("u", sw(cfg.ramps.risk[2], cfg.unrated_alpha), t("unratedNote"));
  }
  if (state.dyn !== "none" && state.sel.size) h += `<p class="muted small" style="margin:2px 0">${esc(t("legendPickNote"))}</p>`;
  else if (state.dyn !== "none") h += `<p class="muted small" style="margin:2px 0">${esc(t("legendPickHint"))}</p>`;
  if (state.tab === "season") {
    if (state.layers.spread && prog) h += `<h3 style="margin-top:6px">${esc(t("spread"))}</h3>` + rows([SPREAD_NEW_CSS, SPREAD_OLD_CSS], [t("burningToday"), t("burnedBefore")]);
    if (state.layers.firms && prog) h += `<div class="legend-row"><span class="swatch" style="background:#ffd400;border-radius:50%;border:1px solid #1b1b1b"></span>${esc(t("firmsToday"))}</div>`;
    if (state.layers.exposure && season) h += `<h3 style="margin-top:6px">${esc(t("exposure"))}</h3>` + rows(EXPO_CSS, t("exposureBins"));
  }
  if (state.tab === "live" && state.layers.wind && wind) h += `<div class="legend-row" style="margin-top:6px"><span class="muted">〰 ${esc(t("windLayer"))}</span></div>`;
  if (state.layers.relief && relief) {
    const st = relief.stops;
    h += `<details class="legend-dem"${state.demOpen ? " open" : ""}><summary>${esc(t("relief"))}</summary>`
      + `<div class="dem-bar" style="background:linear-gradient(to right, ${st.map(([, c], i) => `${c} ${(i / (st.length - 1)) * 100}%`).join(", ")})"></div>`
      + `<div class="dem-ticks"><span>${fmt(st[0][0], 0)} m</span><span>${fmt(st.at(-1)[0], 0)} m</span></div>`
      + `<p class="muted small" style="margin:2px 0">${esc(t("reliefNote"))}</p></details>`;
  }
  $("legend").innerHTML = h || "–";
  const dem = document.querySelector("details.legend-dem");
  if (dem) dem.ontoggle = () => { state.demOpen = dem.open; };
  for (const r of document.querySelectorAll(".legend-row.pick")) {
    const flip = () => {
      const k = r.dataset.cls === "u" ? "u" : +r.dataset.cls;
      if (state.sel.has(k)) state.sel.delete(k); else state.sel.add(k);
      renderLegend();
      if (state.tab === "climate") renderClimate(); else showHour();
    };
    r.onclick = flip;
    r.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); flip(); } };
  }
}

// ------------------------------------------------------------------ hour rendering
async function showHour() {
  if (state.tab === "climate") return renderClimate();
  const e = state.timeline[state.idx];
  if (!e) { $("hour-body").textContent = "–"; $("time-label").textContent = "–"; return; }
  const q = C.hourSlice(e.chunk, "fwi", e.i);
  paintDyn(q, curSus(e));
  if (e.kind === "season" && prog) paintSpread(e);
  updateWind(e);
  if (state.tab === "archive") { setStations(stationFeatures()); if (state.station) renderStationReadings(); }
  $("time-label").textContent = e.kind === "season" ? fmtDay(e.t) : fmtTime(e.t);
  renderHourCard(e);
  if (state.point) renderPoint();
  chart?.redraw(false);
}
/** Legend selection (D38) as paint flags, or null when nothing is selected. */
function selFlags() {
  if (!state.sel.size) return null;
  const f = new Uint8Array(7);
  for (const k of state.sel) f[k === "u" ? 6 : k] = 1;
  return f;
}
/** Paint the selected raster layer (risk / FWI class / susceptibility), clipped to the reserve and ring. */
function paintDyn(q, S) {
  if (state.dyn === "none") return;
  if (state.dyn === "susceptibility") {
    if (!S) return;
    C.paint(S, cfg.ramps.susceptibility, img32, geom.W, null, 1, zmask, selFlags());
  } else {
    const useSus = state.dyn === "risk" && S;
    // D42: B-spline FWI and the expected-class risk table; colours follow the continuous risk value
    C.riskClasses(q, geom, useSus ? S : null, rtab, state.classes,
      { colours: cfg.ramps[state.dyn], out32: img32, unratedAlpha: cfg.unrated_alpha, mask: zmask, sel: selFlags() });
  }
  ctx.putImageData(img, 0, 0);
  refreshCanvas();
}
const SPREAD_NEW = C.packRGBA("#00aaff", 0.92), SPREAD_OLD = C.packRGBA("#232323", 0.75);
const SPREAD_NEW_CSS = "rgb(0,170,255)", SPREAD_OLD_CSS = "rgb(35,35,35)";
const EXPO_CSS = season ? Object.values(season.exposure.palette).map((c) => `rgb(${c[0]},${c[1]},${c[2]})`) : [];
function paintSpread(e) {
  const v = dayNum(e.t);
  simg32.fill(0);
  for (const i of dobIdx) { const d = dob[i]; if (d < v) simg32[i] = SPREAD_OLD; else if (d === v) simg32[i] = SPREAD_NEW; }
  sctx.putImageData(simg, 0, 0);
  const src = map.getSource("spread");
  src.play(); map.once("render", () => src.pause());
  map.setFilter("firms", ["==", ["slice", ["get", "time"], 0, 10], new Date(e.t).toISOString().slice(0, 10)]);
}
function fmtDay(ms) {
  return new Intl.DateTimeFormat(locale(), { timeZone: "UTC", weekday: "short", day: "numeric", month: "long", year: "numeric" }).format(ms);
}
const localHour = (dayMs, h) => new Intl.DateTimeFormat(locale(), { timeZone: cfg.timezone, hour: "2-digit", minute: "2-digit" })
  .format(Date.parse(`${new Date(dayMs).toISOString().slice(0, 10)}T00:00:00Z`) + h * 3600e3);
function renderSeasonCard(e) {
  const s = e.stats, names = t("riskClasses");
  const fwiCls = s.fwi_max == null ? null : C.classQ(Math.round(s.fwi_max * 10), thr);
  const hCls = s.fwi_h_max == null ? null : C.classQ(Math.round(s.fwi_h_max * 10), thr);
  let h = `<p style="margin:0 0 6px"><b>${esc(fmtDay(e.t))}</b><br><span class="badge">${esc(t("seasonBadge"))}</span></p><table class="kv">`;
  h += `<tr><th>${esc(t("fwiDaily"))}</th><td>${fmt(s.fwi_max)} ${pill(fwiCls, cfg.ramps.fwi, names)}</td></tr>`;
  h += `<tr><th>${esc(t("fwiPeakHour"))}</th><td>${fmt(s.fwi_h_max)} ${pill(hCls, cfg.ramps.fwi, names)}${s.fwi_h_hour != null ? ` · ${esc(localHour(e.t, s.fwi_h_hour))}` : ""}</td></tr>`;
  h += `<tr><th>${esc(t("riskPeak"))}</th><td>${pill(s.risk_peak_reserve, cfg.ramps.risk, names)} · ${esc(t("highArea"))}: ${fmt(s.risk_high_ha_reserve, 0)} ha</td></tr>`;
  if (prog) h += `<tr><th>${esc(t("burnedDay"))}</th><td>${fmt(s.new_ha, 0)} ha · ${esc(t("burnedCum"))} ${fmt(s.cum_ha, 0)} ha</td></tr>`;
  $("hour-body").innerHTML = h + "</table>";
}
function renderHourCard(e) {
  if (e.kind === "season") return renderSeasonCard(e);
  const s = e.stats || {};
  const names = t("riskClasses");
  const src = e.kind === "forecast"
    ? `${t("forecast")} +${Math.round((e.t - Date.parse(e.chunk.header.run_time)) / 3600e3)} h`
    : `${t("past")} – ${e.gap ? t("gap") : e.provisional ? t("provisional") : t("confirmed")}`;
  const fwiCls = s.fwi_max == null ? null : C.classQ(Math.round(s.fwi_max * 10), thr);
  let h = `<p style="margin:0 0 6px"><b>${esc(fmtTime(e.t, false))}</b> <span class="badge ${e.provisional ? "warn" : ""}">${esc(src)}</span></p><table class="kv">`;
  h += `<tr><th>${esc(t(state.statsLabel))}</th><td>${fmt(s.fwi_max)} ${pill(fwiCls, cfg.ramps.fwi, names)}</td></tr>`;
  let more = "";
  if (s.risk_peak !== undefined) {
    h += `<tr><th>${esc(t("reserve"))}</th><td>${pill(s.risk_peak_reserve, cfg.ramps.risk, names)} · ${esc(t("highArea"))}: ${fmt(s.risk_high_ha_reserve, 0)} ha</td></tr>`;
    more += `<tr><th>${esc(t("buffer"))}</th><td>${pill(s.risk_peak_buffer, cfg.ramps.risk, names)} · ${esc(t("highArea"))}: ${fmt(s.risk_high_ha_buffer, 0)} ha</td></tr>`;
    more += `<tr><th>${esc(t("riskPeak"))}</th><td>${pill(s.risk_peak, cfg.ramps.risk, names)}</td></tr>`;
  }
  more += `<tr><th>UTC</th><td>${esc(new Date(e.t).toISOString().slice(0, 16).replace("T", " "))}</td></tr>`;
  more += `<tr><th>${esc(t("source"))}</th><td>${esc(e.insitu ? t("insituCorrected") : t("modelOnly"))}</td></tr>`;
  $("hour-body").innerHTML = h + `</table><details class="inline-more"><summary>${esc(t("moreDetails"))}</summary><table class="kv">${more}</table></details>`;
}

// ------------------------------------------------------------------ point query
function zoneAt(lon, lat) {
  for (const ft of zones?.features || []) if (C.inPolygon(ft.geometry, lon, lat)) return ft.properties.zone;
  return null;
}
function renderPoint() {
  const { lon, lat } = state.point;
  const px = C.pixelAt(grid10, lon, lat);
  const e = state.timeline[state.idx];
  if (!px || !e) { $("point-body").textContent = "–"; return; }
  const q = C.hourSlice(e.chunk, "fwi", e.i);
  const fwi = C.fwiAt(q, geom, px.r, px.c);
  const fc = Number.isNaN(fwi) ? null : C.classQ(Math.round(fwi * 10 * 1e6) / 1e6, thr);
  const S = curSus();
  const s = S ? S[px.r * geom.W + px.c] : 255;
  // exact class at the pixel (same code path as the map)
  const cls = C.riskClasses(q, geom, S, rtab, state.dyn === "risk" ? state.classes : undefined)[px.r * geom.W + px.c];
  const cell = Math.floor(px.r / f) * grid1.width + Math.floor(px.c / f);
  const comp = (n) => { const v = C.hourSlice(e.chunk, n, e.i)[cell]; return v === C.U16_NODATA ? null : v / 10; };
  const z = zoneAt(lon, lat);
  const names = t("riskClasses");
  const elev = relief ? elevationAt(lon, lat) : null;
  if (relief && elev === undefined) loadDem().then(() => state.point && renderPoint());
  const uv = wind && e.kind !== "season" ? W.sample(wind.grid, W.frameAt(wind, e.t), lon, lat) : null;
  const windRow = uv && e.t >= wind.times[0] - 3 * 3600e3 && e.t <= wind.times.at(-1) + 3 * 3600e3
    ? `<tr><th>${esc(t("wind"))}</th><td>${fmt(Math.hypot(uv[0], uv[1]))} m/s · ${esc(W.compass(W.directionFrom(uv[0], uv[1]), t("compass")))}</td></tr>` : "";
  $("point-body").innerHTML = `<table class="kv">
    <tr><th>${esc(t("risk"))}</th><td>${pill(cls, cfg.ramps.risk, names)}</td></tr>
    <tr><th>${esc(t("fwiHere"))}</th><td>${fmt(fwi)} ${pill(fc, cfg.ramps.fwi, names)}</td></tr>
    ${relief ? `<tr><th>${esc(t("elevation"))}</th><td>${elev === undefined ? "…" : elev === null ? "–" : `${fmt(elev, 0)} m`}</td></tr>` : ""}
    <tr><th>${esc(t("susceptibility"))}</th><td>${s <= 5 ? `<span class="swatch" style="background-color:${cfg.ramps.susceptibility[s]}"></span>${esc(t("susClasses")[s])}` : "–"}</td></tr>
    ${e.kind === "season" ? seasonPointRows(e, px, comp) : windRow}</table>
    <details class="inline-more"><summary>${esc(t("moreDetails"))}</summary><table class="kv">
    <tr><th>${esc(t("zone"))}</th><td>${esc(z ? t(z) : t("outside"))}</td></tr>
    <tr><th>${esc(t("cell1km"))}</th><td>FFMC ${fmt(comp("ffmc"))} · DMC ${fmt(comp("dmc"))} · DC ${fmt(comp("dc"))}<br>ISI ${fmt(comp("isi"))} · BUI ${fmt(comp("bui"))}</td></tr>
    <tr><th>UTM 34N</th><td>${fmt(px.x, 0)} E, ${fmt(px.y, 0)} N</td></tr></table></details>`;
}
function seasonPointRows(e, px, comp) {
  let h = "";
  const hm = comp("fwi_hmax"), hh = comp("hour_hmax");
  if (hm != null) h += `<tr><th>${esc(t("fwiPeakHour"))}</th><td>${fmt(hm)}${hh != null ? ` · ${esc(localHour(e.t, Math.round(hh)))}` : ""}</td></tr>`;
  if (dob) {
    const d = dob[px.r * geom.W + px.c];
    const day = d ? new Date(Date.parse(`${prog.base_date}T00:00:00Z`) + (d - 1) * 864e5) : null;
    h += `<tr><th>${esc(t("burnDate"))}</th><td>${day ? esc(fmtDay(day.getTime())) : esc(t("notBurned"))}</td></tr>`;
  }
  return h;
}
let marker = null;
map.on("click", (ev) => {
  const st = map.getLayer("stations") && map.queryRenderedFeatures(ev.point, { layers: ["stations"] });
  if (st?.length) { showStation(st[0].properties.id); return; }
  state.point = { lon: ev.lngLat.lng, lat: ev.lngLat.lat };
  marker = marker || new maplibregl.Marker({ color: "#593029", scale: 0.7 });
  marker.setLngLat(ev.lngLat).addTo(map);
  renderPoint();
});
map.on("mouseenter", "stations", () => (map.getCanvas().style.cursor = "pointer"));
map.on("mouseleave", "stations", () => (map.getCanvas().style.cursor = ""));

// ------------------------------------------------------------------ chart
const XAXIS = () => ({ space: 70, size: 44, values: (u, splits) => splits.map((v) => {
  const d = new Date(v * 1000), o = { timeZone: cfg.timezone };
  return `${new Intl.DateTimeFormat(locale(), { ...o, hour: "2-digit", minute: "2-digit" }).format(d)}\n${new Intl.DateTimeFormat(locale(), { ...o, day: "numeric", month: "numeric" }).format(d)}`;
}) });
let chart = null;
function renderChart() {
  if (state.tab === "climate") return renderClimateChart();
  const el = $("chart");
  chart?.destroy(); chart = null; el.innerHTML = "";
  const tl = state.timeline;
  if (!tl.length) return;
  const xs = tl.map((e) => e.t / 1000);
  const fwi = tl.map((e) => e.stats?.fwi_max ?? null);
  const hasArea = tl.some((e) => e.stats?.risk_high_ha_reserve !== undefined);
  const area = tl.map((e) => (e.stats?.risk_high_ha_reserve === undefined ? null
    : (e.stats.risk_high_ha_reserve ?? 0) + (e.stats.risk_high_ha_buffer ?? 0)));
  const fcStart = tl.find((e) => e.kind === "forecast")?.t;
  const isSeason = state.tab === "season";
  const series = [{ label: t("timeLbl") }, { label: t(state.statsLabel), stroke: "#7d2e00", width: 2, scale: "fwi", value: (u, v) => fmt(v) }];
  const data = [xs, fwi];
  if (isSeason) return renderSeasonChart(el, tl, xs, fwi);
  if (tl.some((e) => e.stats?.fwi_h_max != null)) { // D32: hourly FWI as the curve within the day
    series.push({ label: t("fwiHourly"), stroke: "#7d2e00", width: 1, dash: [2, 3], scale: "fwi", value: (u, v) => fmt(v) });
    data.push(tl.map((e) => e.stats?.fwi_h_max ?? null));
  }
  if (hasArea) { series.push({ label: `${t("highArea")} (ha)`, stroke: "#e31a1c", width: 1, fill: "rgba(227,26,28,.12)", scale: "ha", value: (u, v) => fmt(v, 0) }); data.push(area); }
  const thrLines = (u) => {
    const c = u.ctx;
    c.save();
    // EFFIS thresholds as faint lines
    for (const [k, v] of (riskm?.fwi_thresholds || [5.2, 11.2, 21.3, 38, 50]).entries()) {
      const y = u.valToPos(v, "fwi", true);
      if (y < u.bbox.top || y > u.bbox.top + u.bbox.height) continue;
      c.strokeStyle = cfg.ramps.fwi[k + 1]; c.lineWidth = 1; c.setLineDash([4, 3]);
      c.beginPath(); c.moveTo(u.bbox.left, y); c.lineTo(u.bbox.left + u.bbox.width, y); c.stroke();
    }
    c.setLineDash([]);
    if (fcStart && state.tab === "live") { // forecast shading
      const x0 = u.valToPos(fcStart / 1000, "x", true);
      c.fillStyle = "rgba(255,142,44,.08)"; c.fillRect(x0, u.bbox.top, u.bbox.left + u.bbox.width - x0, u.bbox.height);
    }
    const line = (ms, colour, w) => {
      const x = u.valToPos(ms / 1000, "x", true);
      if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) return;
      c.strokeStyle = colour; c.lineWidth = w; c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke();
    };
    if (state.tab === "live") line(nowMs, "#593029", 1.5);
    const sel = state.timeline[state.idx];
    if (sel) line(sel.t, "#ff8e2c", 2);
    c.restore();
  };
  chart = new uPlot({
    width: el.clientWidth || 600, height: 140, series, legend: { live: true },
    tzDate: (ts) => uPlot.tzDate(new Date(ts * 1e3), cfg.timezone),
    scales: { x: { time: true }, fwi: { range: (u, mn, mx) => [0, Math.max(10, mx * 1.15)] }, ha: { range: (u, mn, mx) => [0, Math.max(25, mx * 1.15)] } },
    axes: [XAXIS(), { scale: "fwi", label: "FWI", size: 44 }, ...(hasArea ? [{ scale: "ha", side: 1, label: "ha", size: 50, grid: { show: false } }] : [])],
    hooks: { draw: [thrLines] },
  }, data, el);
  chart.over.addEventListener("click", () => {
    const i = chart.cursor.idx;
    if (i !== null && i !== undefined) { setIdx(i); }
  });
}
function renderSeasonChart(el, tl, xs, fwi) {
  const ign = Date.parse(`${seasonCfg.fire_date}T11:00:00Z`) / 1000;
  const bars = uPlot.paths?.bars ? uPlot.paths.bars({ size: [0.8, 12] }) : undefined;
  const series = [{ label: t("day") }, { label: t("fwiDaily"), stroke: "#7d2e00", width: 2, scale: "fwi", value: (u, v) => fmt(v) },
    { label: t("fwiPeakHour"), stroke: "#7d2e00", width: 1, dash: [2, 3], scale: "fwi", value: (u, v) => fmt(v) }];
  const data = [xs, fwi, tl.map((e) => e.stats.fwi_h_max)];
  if (prog) { series.push({ label: `${t("burnedDay")} (ha)`, stroke: SPREAD_NEW_CSS, fill: "rgba(0,170,255,.55)", paths: bars, scale: "ha", value: (u, v) => fmt(v, 0) }); data.push(tl.map((e) => e.stats.new_ha || null)); }
  const marks = (u) => {
    const c = u.ctx; c.save();
    for (const [k, v] of (riskm?.fwi_thresholds || [5.2, 11.2, 21.3, 38, 50]).entries()) {
      const y = u.valToPos(v, "fwi", true);
      if (y < u.bbox.top || y > u.bbox.top + u.bbox.height) continue;
      c.strokeStyle = cfg.ramps.fwi[k + 1]; c.lineWidth = 1; c.setLineDash([4, 3]);
      c.beginPath(); c.moveTo(u.bbox.left, y); c.lineTo(u.bbox.left + u.bbox.width, y); c.stroke();
    }
    c.setLineDash([]);
    const line = (sec, colour, w, label) => {
      const x = u.valToPos(sec, "x", true);
      c.strokeStyle = colour; c.lineWidth = w; c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke();
      if (label) { c.fillStyle = colour; c.font = `${12 * devicePixelRatio}px Roboto, sans-serif`; c.fillText(label, x + 4 * devicePixelRatio, u.bbox.top + 12 * devicePixelRatio); }
    };
    line(ign, "#593029", 1.5, t("ignition"));
    const sel = state.timeline[state.idx];
    if (sel) line(sel.t / 1000, "#ff8e2c", 2);
    c.restore();
  };
  chart = new uPlot({
    width: el.clientWidth || 600, height: 140, series, legend: { live: true },
    tzDate: (ts) => uPlot.tzDate(new Date(ts * 1e3), "UTC"),
    scales: { x: { time: true }, fwi: { range: (u, mn, mx) => [0, Math.max(10, mx * 1.15)] }, ha: { range: (u, mn, mx) => [0, Math.max(100, mx * 1.15)] } },
    axes: [{ space: 60, size: 30, values: (u, sp) => sp.map((v) => new Intl.DateTimeFormat(locale(), { timeZone: "UTC", day: "numeric", month: "numeric" }).format(v * 1000)) },
      { scale: "fwi", label: "FWI", size: 44 }, ...(prog ? [{ scale: "ha", side: 1, label: "ha", size: 50, grid: { show: false } }] : [])],
    hooks: { draw: [marks] },
  }, data, el);
  chart.over.addEventListener("click", () => { const i = chart.cursor.idx; if (i !== null && i !== undefined) setIdx(i); });
}
window.addEventListener("resize", () => chart?.setSize({ width: $("chart").clientWidth, height: 140 }));

// ------------------------------------------------------------------ metadata and downloads
function renderMeta() {
  const m = state.runMeta?.header?.forecast;
  const e = state.timeline[0];
  let rows = [];
  if (m) {
    rows = [["run", `${m.run_time} (${t("leadHours")} ${m.lead_hours?.[0]}–${m.lead_hours?.at(-1)} h)`], ["source", `${m.source} – ${m.product}`],
      ["licence", m.licence], ["mirror", m.mirror], ["processing", m.processing], ["initial_state", m.initial_state],
      ["fwi", m.fwi], ["risk", m.risk ? `${m.risk.matrix_status}, ${m.risk.signature}` : "–"], ["pipeline", m.pipeline_version]];
  } else if (state.runMeta?.run) {
    const r = state.runMeta.run;
    rows = [["run", r.run_time], ["initial_state", r.initial_state], ["mirror", r.mirror]];
  } else if (e?.kind === "season") {
    rows = [["fuel", season.fuel], ["risk", season.risk_basis], ["burned_area", season.burned_area]];
    if (prog) rows.push(["spread", `${prog.status}; S2 ${prog.s2_scenes.length} dates, FIRMS ${prog.firms.detections_near_perimeter} detections; ha by source: ${Object.entries(prog.sources_ha).map(([k, v]) => `${k} ${fmt(v, 0)}`).join(", ")}`]);
  } else if (e) {
    const h = e.chunk.header;
    rows = Object.entries(h.sources || {}).map(([k, v]) => [k, v]);
    rows.push(["spinup_complete", String(h.spinup_complete)]);
    rows.push(["provisional h", String(h.flags?.provisional?.length ?? 0)], ["gap h", String(h.flags?.gap?.length ?? 0)]);
  }
  if (riskm) rows.push(["risk matrix", `${riskm.status} (${riskm.signature})`]);
  if (susMeta) rows.push(["susceptibility", `${susMeta.config_status}${susMeta.synthetic ? " – SYNTHETIC" : ""}`]);
  $("meta-body").innerHTML = `<table class="kv">${rows.map(([k, v]) => `<tr><th>${esc(k)}</th><td>${esc(v)}</td></tr>`).join("")}</table>`;
}
function renderDownloads() {
  const e = state.timeline[state.idx];
  const key = e ? e.chunk.key : null;
  let h = sus && e ? `<button id="dl-risk">${esc(t("dlRisk"))}</button>` : "";
  if (susMeta) h += `<a href="${url("fire/susceptibility.tif")}" download>${esc(t("dlSus"))}</a>`;
  if (key) h += `<a href="${url(key + ".bin" + (cfg.bin_gz ? ".gz" : ""))}" download>${esc(t("dlChunk"))} (.bin${cfg.bin_gz ? ".gz" : ""})</a><a href="${url(key + ".json")}" download>${esc(t("dlChunk"))} (.json)</a>`;
  if (state.tab === "season" && season) {
    h += `<a href="${url(season.files.susceptibility)}" download>${esc(t("dlSusPrefire"))}</a><a href="${url(season.files.exposure)}" download>${esc(t("dlExposure"))}</a><a href="${url(seasonCfg.key + "/season.json")}" download>${esc(t("dlSeason"))}</a>`;
    if (prog) h += `<a href="${url(prog.files.dob)}" download>${esc(t("dlDob"))}</a><a href="${url(prog.files.geojson)}" download>${esc(t("dlProgression"))}</a><a href="${url(prog.files.firms)}" download>${esc(t("dlFirms"))}</a>`;
  }
  if (manifest.products.fire_burned) h += `<a href="${url(burnedKey + "/mask.tif")}" download>${esc(t("dlBurned"))}</a>${haveConf ? `<a href="${url(burnedKey + "/confidence.tif")}" download>${esc(t("dlBurnedConf"))}</a>` : ""}<a href="${url(burnedKey + "/effis.geojson")}" download>${esc(t("dlEffis"))}</a>`;
  $("dl-body").innerHTML = h;
  const b = $("dl-risk");
  if (b) b.onclick = () => {
    const ev = state.timeline[state.idx];
    const cls = C.riskClasses(C.hourSlice(ev.chunk, "fwi", ev.i), geom, curSus(), rtab);
    const blob = new Blob([C.geoTiff(cls, grid10, cfg.ramps.risk)], { type: "image/tiff" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = ev.kind === "season" ? `fire_risk_10m_daily_prefire_${new Date(ev.t).toISOString().slice(0, 10).replace(/-/g, "")}.tif`
      : `fire_risk_10m_${new Date(ev.t).toISOString().slice(0, 13).replace(/[-:]/g, "")}Z.tif`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  };
}
// ------------------------------------------------------------------ in-situ cards
const stStatus = (L) => {
  const age = L?.time ? Math.round((nowMs - Date.parse(L.time)) / 3600e3) : null;
  return { age, status: age === null ? "offline" : age <= cfg.insitu.stale_hours ? "ok" : age <= 24 ? "stale" : "offline" };
};
const reading = (v, d, unit, label) => (v == null ? "" : `<div><b>${fmt(v, d)}${unit}</b><span>${esc(label)}</span></div>`);
function readingsGrid(L) {
  const wd = L.wd != null ? ` ${esc(W.compass(L.wd, t("compass")))}` : "";
  return `<div class="readings">${reading(L.T, 1, " °C", t("tAir"))}${reading(L.RH, 0, " %", t("rh"))}`
    + `${L.ws != null ? `<div><b>${fmt(L.ws, 1)} m/s${wd}</b><span>${esc(t("wind"))}</span></div>` : ""}`
    + `${reading(L.p24, 1, " mm", t("rain24"))}${reading(L.Tsoil, 1, " °C", t("tSoil"))}${reading(L.pm10, 0, " µg/m³", "PM10")}${reading(L.pm25, 0, " µg/m³", "PM2,5")}</div>`;
}
function renderInsitu() {
  const body = $("insitu-body"), title = $("insitu-title");
  if (state.tab === "archive") {
    title.textContent = t("insituArchive");
    const list = archStations($("month-sel").value);
    body.innerHTML = list.length ? list.map((s) => `<div class="st-line"><a href="#" data-st="${esc(s.id)}">${esc(s.id)}</a><span class="muted">${esc(s.name)}</span></div>`).join("")
      + `<p class="muted small">${esc(t("clickStation"))}</p>` : esc(t("insituArchiveNone"));
  } else {
    title.textContent = t("current");
    if (!insitu) { body.innerHTML = esc(t("insituNone")); return; }
    const rows = insitu.stations.map((s) => {
      const L = s.latest || {}, { age, status } = stStatus(L);
      const vals = [L.T != null ? `${fmt(L.T, 1)} °C` : null, L.RH != null ? `${fmt(L.RH, 0)} %` : null, L.ws != null ? `${fmt(L.ws, 1)} m/s` : null].filter(Boolean).join(" · ");
      return `<div class="st-line"><a href="#" data-st="${esc(s.id)}">${esc(s.id)}</a><span>${vals || "–"} <span class="${status === "ok" ? "muted" : "stale"}">· ${age === null ? esc(t("offline")) : esc(t("ago", age))}</span></span></div>`;
    });
    const allStale = insitu.stations.every((s) => stStatus(s.latest).status !== "ok");
    body.innerHTML = (insitu.demo ? `<p><span class="badge demo">${esc(t("demo"))}</span></p>` : "")
      + (allStale ? `<p class="stale small">${esc(t("insituStale"))}</p>` : "") + rows.join("");
  }
  for (const a of body.querySelectorAll("a[data-st]")) a.onclick = (ev) => { ev.preventDefault(); showStation(a.dataset.st); };
}
let stChart = null, stSeries = null;
/** Station card on top of the panel: live = latest reading and the last 48 h; archive = selected hour and the month. */
async function showStation(id) {
  const archive = state.tab === "archive";
  const s = archive ? archStations($("month-sel").value).find((x) => x.id === id) : insitu?.stations.find((x) => x.id === id);
  if (!s) return;
  state.station = id;
  const card = $("station-card");
  card.hidden = false;
  $("station-name").textContent = `${id} – ${s.name ?? ""}`;
  const key = archive ? `ts/insitu/${id}/${$("month-sel").value.replace("-", "")}.json` : s.series;
  const ser = await getJSON(key.startsWith("/") ? key : url(key), true);
  if (state.station !== id) return;
  stSeries = ser;
  let xs = [], rows = [];
  if (ser) {
    const t1 = archive ? Infinity : Date.parse(ser.time.at(-1)), t0 = t1 - cfg.live.past_hours * 3600e3;
    ser.time.forEach((x, i) => { const ms = Date.parse(x); if (archive || ms > t0) rows.push(i); });
    xs = rows.map((i) => Date.parse(ser.time[i]) / 1000);
  }
  renderStationReadings();
  stChart?.destroy(); stChart = null;
  const el = $("station-chart"); el.innerHTML = "";
  if (ser && xs.length) {
    const col = (k) => rows.map((i) => ser[k]?.[i] ?? null);
    const selLine = (u) => {
      const e = state.timeline[state.idx];
      if (!archive || !e) return;
      const x = u.valToPos(e.t / 1000, "x", true), c = u.ctx;
      if (x < u.bbox.left || x > u.bbox.left + u.bbox.width) return;
      c.save(); c.strokeStyle = "#ff8e2c"; c.lineWidth = 2; c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke(); c.restore();
    };
    stChart = new uPlot({ width: el.clientWidth || 320, height: 150, legend: { live: true },
      tzDate: (ts) => uPlot.tzDate(new Date(ts * 1e3), cfg.timezone),
      scales: { x: { time: true }, t: {}, rh: { range: [0, 100] }, ws: { range: (u, mn, mx) => [0, Math.max(5, mx * 1.2)] } },
      series: [{ label: t("timeLbl") }, { label: "°C", stroke: "#7d2e00", scale: "t", value: (u, v) => fmt(v) },
        { label: "RH %", stroke: "#2c7fb8", scale: "rh", value: (u, v) => fmt(v, 0) },
        { label: "m/s", stroke: "#4bb88a", width: 1, scale: "ws", value: (u, v) => fmt(v) }],
      axes: [XAXIS(), { scale: "t", size: 36 }, { scale: "rh", side: 1, size: 32, grid: { show: false } }], hooks: { draw: [selLine] } },
    [xs, col("T"), col("RH"), col("ws")], el);
    el.insertAdjacentHTML("afterbegin", `<p class="muted small" style="margin:0">${esc(t(archive ? "monthSeries" : "last48"))}</p>`);
  }
  if (innerWidth < 900) card.scrollIntoView({ behavior: "smooth", block: "start" });
  else document.querySelector(".panel").scrollTop = 0;
}
/** Readings block of the station card: latest (live) or at the selected hour (archive). */
function renderStationReadings() {
  const body = $("station-body");
  if (state.tab === "archive") {
    const e = state.timeline[state.idx], L = archAt(state.station, e);
    body.innerHTML = `<p class="muted small" style="margin:0">${esc(t("atSelected"))}${e ? ` · ${esc(fmtTime(e.t, false))}` : ""}</p>`
      + (Object.keys(L).length ? readingsGrid(L) : `<p class="muted">${esc(t("noData"))}</p>`);
    stChart?.redraw(false);
    return;
  }
  const s = insitu?.stations.find((x) => x.id === state.station);
  const L = s?.latest || {}, { age, status } = stStatus(L);
  body.innerHTML = `<p class="small ${status === "ok" ? "muted" : "stale"}" style="margin:0">${esc(t("latestReading"))}: ${L.time ? esc(fmtTime(Date.parse(L.time), false)) : "–"}${age !== null ? ` (${esc(t("ago", age))})` : ""}</p>`
    + readingsGrid(L) + (stSeries?.demo ? `<span class="badge demo">${esc(t("demo"))}</span>` : "");
}
function closeStation() { state.station = null; stSeries = null; $("station-card").hidden = true; stChart?.destroy(); stChart = null; }
$("station-close").onclick = closeStation;

// ------------------------------------------------------------------ banners, tabs, language, time controls
function renderBanners() {
  const b = $("banner"), b2 = $("banner2");
  const list = alerts?.alerts || [];
  if (list.length && state.tab === "live") {
    const a = list[0];
    const area = a.peak_area_ha ? Object.values(a.peak_area_ha).reduce((x, y) => x + y, 0) : null;
    const lvl = alerts.max_level || a.level || "warning";
    // pronounced alert above the map (D37); nothing is shown when there is no alert
    b.className = `banner fire-alert ${lvl === "alert" ? "alert" : "warning"}`;
    const rule = alerts.levels ? t("alertRule", { w: t("riskClasses")[alerts.levels.warning], a: t("riskClasses")[alerts.levels.alert], h: alerts.min_hours }) : "";
    b.innerHTML = `<span class="alert-icon" aria-hidden="true">⚠</span><div><strong>${esc(t("fireLevel")[lvl] || t("alertTitle"))}</strong> `
      + esc(t("alertText", { cls: t("riskClasses")[a.peak_class], start: fmtTime(Date.parse(a.start), false),
        end: fmtTime(Date.parse(a.end), false), peak: fmtTime(Date.parse(a.peak_time), false), area: fmt(area, 0) }) + (list.length > 1 ? ` (+${list.length - 1})` : ""))
      + (rule ? `<small>${esc(rule)}</small>` : "") + "</div>";
    b.setAttribute("role", "alert");
    b.hidden = false;
  } else b.hidden = true;
  const notes = [];
  if (alerts && alerts.spinup_complete === false && state.tab !== "climate") notes.push(t("spinup"));
  if (susMeta?.synthetic) notes.push("Susceptibility layer is SYNTHETIC (development).");
  b2.textContent = notes.join(" ");
  b2.hidden = !notes.length;
}
async function setTab(tab) {
  state.tab = tab;
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  const clim = tab === "climate";
  $("archive-card").hidden = tab !== "archive";
  $("season-card").hidden = tab !== "season";
  $("hour-title").textContent = t(tab === "season" ? "selectedDay" : "selectedHour");
  if (tab === "season") { await loadSeasonBins(); renderSeasonSummary(); }
  if (tab === "season") { state.layers.effis = true; }
  renderLayerList(); renderLegend(); applyLayerVisibility();
  $("insitu-card").hidden = !(tab === "live" || (tab === "archive" && insituArch));
  closeStation();
  setStations(stationFeatures());
  renderInsitu();
  $("climate-card").hidden = !clim;
  for (const id of ["hour-card", "point-card", "more"]) $(id).hidden = clim;
  document.querySelector(".timebar .controls").hidden = clim;
  stopPlay(); state.playMode = null;
  renderBanners();
  if (clim) { fillClimateControls(); renderClimateChart(); renderClimate(); return; }
  await rebuild();
}

// ------------------------------------------------------------------ climate tab (WP3b)
const scenLabel = (s) => (t(s) !== s ? t(s) : s);
const monthName = (m, style = "long") => new Intl.DateTimeFormat(locale(), { month: style, timeZone: "UTC" }).format(Date.UTC(2001, m - 1, 15));
function fillClimateControls() {
  if (!climate) return;
  const keep = (id, v) => ($(id).value = v ?? $(id).value);
  const sv = $("scen-sel").value, pv = $("period-sel").value, mv = $("cmonth-sel").value || "7";
  $("scen-sel").innerHTML = climate.scenarios.map((s) => `<option value="${esc(s)}">${esc(scenLabel(s))}</option>`).join("");
  $("period-sel").innerHTML = K.periodKeys(climate).map((p) => `<option value="${esc(p)}">${esc(p === K.BASELINE ? `${t("baselinePeriod")} ${climate.baseline}` : p)}</option>`).join("");
  $("cmonth-sel").innerHTML = Array.from({ length: 12 }, (_, i) => `<option value="${i + 1}">${esc(monthName(i + 1))}</option>`).join("");
  keep("scen-sel", sv || climate.scenarios[0]); keep("period-sel", pv || Object.keys(climate.periods).at(-1)); keep("cmonth-sel", mv);
  for (const id of ["scen-sel", "period-sel", "cmonth-sel"]) $(id).onchange = () => { renderClimateChart(); renderClimate(); };
}
function climSel() {
  return { scen: $("scen-sel").value, period: $("period-sel").value, m: +$("cmonth-sel").value };
}
function renderClimate() {
  if (!climate) return;
  const { scen, period, m } = climSel();
  const band = (metric, p = period) => K.metricBand(climate, scen, p, metric);
  const mean = band("mean_fwi")?.median?.[m - 1];
  paintDyn(K.uniformField(grid1.height * grid1.width, mean), sus);
  const cell = (metric, i, d = 1) => {
    const b = band(metric);
    if (!b) return "–";
    const v = (k) => (i === null ? b[k] : b[k]?.[i]);
    return `${fmt(v("median"), d)} <span class="muted">[${fmt(v("min"), d)}–${fmt(v("max"), d)}]</span>`;
  };
  const base = (metric, i, d = 1) => { const b = band(metric, K.BASELINE)?.median; return fmt(i === null ? b : b?.[i], d); };
  const fwiCls = mean === undefined || mean === null ? null : C.classQ(Math.round(mean * 10), thr);
  const rows = [
    [t("meanFwi"), cell("mean_fwi", m - 1), base("mean_fwi", m - 1)],
    [`${t("daysHigh")} (${t("perMonth")})`, cell("days_high", m - 1), base("days_high", m - 1)],
    [`${t("daysVeryHigh")} (${t("perMonth")})`, cell("days_very_high", m - 1), base("days_very_high", m - 1)],
    [`${t("seasonLen")} (${t("perYear")})`, cell("season_days", null, 0), base("season_days", null, 0)],
  ];
  const isBase = period === K.BASELINE;
  const methOpen = $("clim-method")?.open ? " open" : "";  // methodology folded by default (D40), kept open across re-renders
  $("climate-body").innerHTML = `<p style="margin:6px 0">${esc(monthName(m))}: ${pill(fwiCls, cfg.ramps.fwi, t("riskClasses"))}</p>`
    + `<table class="kv"><tr><th></th><th>${esc(isBase ? climate.baseline : period)}</th>${isBase ? "" : `<th>${esc(climate.baseline)}</th>`}</tr>`
    + rows.map(([k, a, b]) => `<tr><th>${esc(k)}</th><td>${a}</td>${isBase ? "" : `<td>${b}</td>`}</tr>`).join("") + "</table>"
    + `<details class="inline-more" id="clim-method"${methOpen}><summary>${esc(t("methodology"))}</summary>`
    + `<p class="muted" style="font-size:.75rem">${esc(t("ensemble"))}. ${esc(climate.bias_corrected ? t("climCorrected", climate.reference) : t("climRaw"))} ${esc(t("climRegional"))} ${esc(t("climMap"))}</p>`
    + `<p class="muted" style="font-size:.75rem">${esc(t("climModels"))}: ${esc(climate.models.join(", "))}. ${esc(climate.source.attribution)}, ${esc(climate.source.licence)}.</p></details>`
    + `<div class="dl"><a href="${url("fire/climate.json")}" download>${esc(t("dlClimate"))}</a></div>`;
  $("time-label").textContent = `${monthName(m)} · ${isBase ? climate.baseline : period}`;
  chart?.redraw(false);
}
function renderClimateChart() {
  const el = $("chart");
  chart?.destroy(); chart = null; el.innerHTML = "";
  if (!climate) return;
  const { scen, period } = climSel();
  const xs = Array.from({ length: 12 }, (_, i) => i + 1);
  const b0 = K.metricBand(climate, scen, K.BASELINE, "mean_fwi"), b1 = K.metricBand(climate, scen, period, "mean_fwi");
  const series = [{ value: (u, v) => (v ? monthName(v) : "") },
    { label: `${t("baselinePeriod")} ${climate.baseline}`, stroke: "#7f7f7f", width: 1.5, dash: [5, 4], value: (u, v) => fmt(v) }];
  const data = [xs, b0.median];
  if (period !== K.BASELINE) {
    series.push({ label: `${period} ${scenLabel(scen).split(" ")[0]}`, stroke: "#7d2e00", width: 2, value: (u, v) => fmt(v) },
      { label: "max", stroke: "transparent", show: true, value: (u, v) => fmt(v) }, { label: "min", stroke: "transparent", value: (u, v) => fmt(v) });
    data.push(b1.median, b1.max, b1.min);
  }
  const marks = (u) => {
    const c = u.ctx; c.save();
    for (const [k, v] of (riskm?.fwi_thresholds || [5.2, 11.2, 21.3, 38, 50]).entries()) {
      const y = u.valToPos(v, "y", true);
      if (y < u.bbox.top || y > u.bbox.top + u.bbox.height) continue;
      c.strokeStyle = cfg.ramps.fwi[k + 1]; c.lineWidth = 1; c.setLineDash([4, 3]);
      c.beginPath(); c.moveTo(u.bbox.left, y); c.lineTo(u.bbox.left + u.bbox.width, y); c.stroke();
    }
    c.setLineDash([]);
    const x = u.valToPos(climSel().m, "x", true);
    c.strokeStyle = "#ff8e2c"; c.lineWidth = 2; c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke();
    c.restore();
  };
  chart = new uPlot({
    width: el.clientWidth || 600, height: 140, series, legend: { live: true },
    bands: period !== K.BASELINE ? [{ series: [3, 4], fill: "rgba(125,46,0,.15)" }] : [],
    scales: { x: { time: false, range: [0.5, 12.5] }, y: { range: (u, mn, mx) => [0, Math.max(10, mx * 1.15)] } },
    axes: [{ splits: () => xs, values: (u, sp) => sp.map((v) => monthName(v, "short")), size: 30 }, { label: t("climChart"), size: 44 }],
    hooks: { draw: [marks] },
  }, data, el);
  chart.over.addEventListener("click", () => {
    const i = chart.cursor.idx;
    if (i !== null && i !== undefined) { $("cmonth-sel").value = String(i + 1); renderClimate(); }
  });
}
// The highest risk level that still separates (covers < 90 % of the reserve); on extreme days everything is >= high.
const informative = C.informativeCapture;
const shortDate = (iso) => new Intl.DateTimeFormat(locale(), { timeZone: "UTC", day: "numeric", month: "short" }).format(Date.parse(iso));
function renderSeasonSummary() {
  if (!season) return;
  const ig = season.ignition_day, ex = season.exposure, sp = season.spread;
  const pct = (v) => (v == null ? "–" : `${fmt(v * 100, 0)} %`);
  const auc = (v) => (v == null ? "–" : fmt(v, 2));
  const capHigh = ig?.capture?.find((c) => c.ge === 3);
  // key rows first; the rest behind "more details"
  let h = `<table class="kv">`, more = "";
  if (ig) {
    h += `<tr><th>${esc(t("ignitionDay"))}</th><td>FWI ${fmt(ig.fwi_max)} ${pill(C.classQ(Math.round(ig.fwi_max * 10), thr), cfg.ramps.fwi, t("riskClasses"))}</td></tr>`;
    if (capHigh) more += `<tr><th>${esc(t("riskHighShare"))}</th><td>${pct(capHigh.burned_share)} ${esc(t("ofBurned"))} · ${pct(capHigh.area_share)} ${esc(t("ofReserve"))} (×${fmt(capHigh.lift, 2)})</td></tr>`;
    more += `<tr><th>AUC ${esc(t("aucIgnition"))}</th><td>${auc(ig.auc_risk)} <span class="muted">(${esc(t("susPrefire"))} ${auc(ig.auc_susceptibility)})</span></td></tr>`;
  }
  const mn = season.main_spread_start;
  if (mn) {
    const cm = informative(mn.capture);
    h += `<tr><th>${esc(t("mainStart"))} (${esc(shortDate(mn.date))})</th><td>FWI ${fmt(mn.fwi_max)} ${pill(C.classQ(Math.round(mn.fwi_max * 10), thr), cfg.ramps.fwi, t("riskClasses"))}</td></tr>`;
    more += `<tr><th>${esc(t("mainStart"))}</th><td>${cm ? `${esc(t("riskGe"))} ${esc(t("riskClasses")[cm.ge])}: ${pct(cm.burned_share)} ${esc(t("ofBurned"))} · ${pct(cm.area_share)} ${esc(t("ofReserve"))} · ` : ""}AUC ${auc(mn.auc_risk)}</td></tr>`;
  }
  if (ex) more += `<tr><th>${esc(t("exposure"))}</th><td>${fmt(ex.mean_days_high.burned, 1)} ${esc(t("vs"))} ${fmt(ex.mean_days_high.unburned, 1)} ${esc(t("daysBurnedUnburned"))} · AUC ${auc(ex.auc_days_high)}</td></tr>`;
  if (sp?.pooled) {
    const tot = sp.burned_ha_by_fwi_class.reduce((a, b) => a + b, 0);
    const vh = sp.burned_ha_by_fwi_class.slice(4).reduce((a, b) => a + b, 0);
    const dc = sp.days_by_fwi_class || [], nd = dc.reduce((a, b) => a + b, 0), dvh = dc.slice(4).reduce((a, b) => a + b, 0);
    h += `<tr><th>${esc(t("burnedOnVhDays"))}</th><td>${pct(tot ? vh / tot : null)} ${esc(t("ofBurned"))}${nd ? ` · ${pct(dvh / nd)} ${esc(t("ofDays"))}` : ""}</td></tr>`;
    h += `<tr><th>AUC ${esc(t("aucSpread"))}</th><td>${auc(sp.pooled.auc_area_weighted)}</td></tr>`;
    if (sp.pooled.auc_front_area_weighted != null) more += `<tr><th>AUC ${esc(t("aucFront"))}</th><td>${auc(sp.pooled.auc_front_area_weighted)}</td></tr>`;
  }
  h += "</table>";
  const big = sp?.days?.length ? sp.days.reduce((a, b) => (b.new_ha > a.new_ha ? b : a)) : null;
  h += `<div class="dl" style="margin-top:6px"><button id="go-ign">${esc(t("goIgnition"))}</button>${big ? `<button id="go-big">${esc(t("goBiggest"))} (${esc(big.date.slice(8, 10))}.${esc(big.date.slice(5, 7))}.)</button>` : ""}</div>`;
  h += `<details class="inline-more"><summary>${esc(t("moreDetails"))}</summary><p class="small" style="margin:4px 0">${esc(t("seasonIntro"))}</p>`
    + `<table class="kv">${more}</table><p class="muted small">${esc(t("seasonNote"))}</p></details>`;
  $("season-body").innerHTML = h;
  const go = (d) => setIdx(state.timeline.findIndex((e) => new Date(e.t).toISOString().slice(0, 10) === d));
  $("go-ign").onclick = () => go(seasonCfg.fire_date);
  if (big) $("go-big").onclick = () => go(big.date);
}
const monthLabel = (m) => new Intl.DateTimeFormat(locale(), { month: "long", year: "numeric", timeZone: "UTC" }).format(Date.parse(`${m}-15T00:00:00Z`));
function fillArchiveControls() {
  // the archive starts at cfg.archive_from (user, 28 Nov: not before 2025; earlier months are the FWI spin-up)
  const months = (manifest.products.fire_fwi || []).map((s) => s.slice(0, 7)).filter((m) => m >= (cfg.archive_from || "2025-01")).reverse();
  const keep = $("month-sel").value;
  $("month-sel").innerHTML = months.map((m) => `<option value="${m}">${esc(monthLabel(m))}</option>`).join("");
  if (keep && months.includes(keep)) $("month-sel").value = keep;
  const sync = () => {
    const ifs = new Set((manifest.products.fire_fwi_ifs || []).map((s) => s.slice(0, 7)));
    $("series-sel").querySelector("option[value='fire/fwi_ifs']").disabled = !ifs.has($("month-sel").value);
    if ($("series-sel").selectedOptions[0]?.disabled) $("series-sel").value = "fire/fwi";
    const m = $("month-sel").value;
    $("archive-note").hidden = !season;
  };
  $("to-season").onclick = (ev) => { ev.preventDefault(); setTab("season"); };
  $("month-sel").onchange = async () => {
    sync(); closeStation();
    if (state.tab === "archive") { setStations(stationFeatures()); renderInsitu(); }
    await rebuild();
  };
  $("series-sel").onchange = () => { sync(); rebuild(); };
  sync();
}
function setIdx(i) {
  state.idx = Math.max(0, Math.min(state.timeline.length - 1, i));
  $("slider").value = state.idx;
  renderDownloads();
  showHour();
}
$("slider").oninput = (e) => setIdx(+e.target.value);
$("prev").onclick = () => setIdx(state.idx - 1);
$("next").onclick = () => setIdx(state.idx + 1);
/** Index one day after (dir 1) or before (dir -1) entry i (the next entry on the daily season axis). */
const dayAhead = (i, dir = 1) => TB.dayStep(state.timeline.map((e) => e.t), i, dir);
$("next-day").onclick = () => setIdx(dayAhead(state.idx));
$("prev-day").onclick = () => setIdx(dayAhead(state.idx, -1));
// Date ticks under the slider (local days; "now" and the forecast start on the live axis).
function drawTicks() {
  const tl = state.timeline, marks = [];
  if (state.tab === "live" && tl.length) {
    const now = C.floorHour(nowMs), k = tl.findIndex((e) => e.t >= now);
    if (k >= 0) marks.push({ i: k, cls: "now", title: t("now") });
    const f = tl.findIndex((e) => e.kind === "forecast");
    if (f > 0) marks.push({ i: f, cls: "fc", title: t("forecast") });
  }
  TB.renderTicks($("slider-ticks"), tl.map((e) => e.t), { tz: cfg.timezone, locale: locale(), marks });
}
TB.watchTicks($("slider-ticks"), drawTicks);
// Animation in hourly or daily steps (D38); one runs at a time.
const PLAY_ICONS = { hour: "▶", day: $("play-day").innerHTML };
function stopPlay() {
  if (!state.playing) return;
  clearInterval(state.playing); state.playing = null;
  $("play").textContent = PLAY_ICONS.hour; $("play-day").innerHTML = PLAY_ICONS.day;
  $("play").setAttribute("aria-pressed", "false"); $("play-day").setAttribute("aria-pressed", "false");
}
function startPlay(mode) {
  const was = state.playMode;
  stopPlay();
  if (was === mode) { state.playMode = null; return; }
  state.playMode = mode;
  const btn = $(mode === "day" ? "play-day" : "play");
  btn.textContent = "❚❚"; btn.setAttribute("aria-pressed", "true");
  const step = () => {
    const last = state.timeline.length - 1;
    const next = mode === "day" ? dayAhead(state.idx) : state.idx + 1;
    setIdx(state.idx >= last ? 0 : next);
  };
  state.playing = setInterval(step, mode === "day" ? 1200 : 700);
}
$("play").onclick = () => startPlay("hour");
$("play-day").onclick = () => startPlay("day");
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, select, textarea")) return;
  if (e.key === "ArrowLeft") setIdx(state.idx - 1);
  if (e.key === "ArrowRight") setIdx(state.idx + 1);
});
for (const b of document.querySelectorAll(".tabs button[data-tab]")) b.onclick = () => !b.disabled && setTab(b.dataset.tab);
function renderLang() {
  for (const b of document.querySelectorAll(".lang button")) b.setAttribute("aria-pressed", String(b.dataset.lang === getLang()));
  applyI18n();
  mapUI.relabel();
  $("hour-title").textContent = t(state.tab === "season" ? "selectedDay" : "selectedHour");
  document.title = `${t("site")} – ${t("fireTitle")}`;
  mapUI.setAttribution((riskm ? "" : "risk_matrix.json missing – showing FWI class. ") + "ECMWF IFS open data CC-BY-4.0 · ERA5-Land: Copernicus Climate Change Service · EFFIS: © European Union, CC-BY-4.0 · Copernicus Sentinel-2 · Copernicus DEM GLO-30");
  renderLayerList(); renderLegend(); renderBanners(); renderInsitu(); renderChart(); renderMeta(); renderDownloads();
  if (state.tab === "climate") { fillClimateControls(); renderClimate(); }
  if (state.tab === "season") renderSeasonSummary();
  const e = state.timeline[state.idx];
  if (e) { $("time-label").textContent = e.kind === "season" ? fmtDay(e.t) : fmtTime(e.t); renderHourCard(e); }
  if (state.point) renderPoint();
  if (state.station) showStation(state.station);
  drawTicks();
  $("insitu-title").textContent = t(state.tab === "archive" ? "insituArchive" : "current");
}
for (const b of document.querySelectorAll(".lang button")) b.onclick = () => { setLang(b.dataset.lang); renderLang(); fillArchiveControls(); };

// ------------------------------------------------------------------ start
setLang(getLang());
if (innerWidth < 900) document.querySelector("details.layers").open = false;
fillArchiveControls();
document.querySelector(".tabs button[data-tab=climate]").disabled = !climate;
document.querySelector(".tabs button[data-tab=season]").hidden = !season;
applyLayerVisibility();
renderLang();
await setTab("live");

// Compact attribution starts expanded in MapLibre until the first drag; fold it on narrow screens (sources are in the map's i).
if (innerWidth < 900) map.once("idle", () => { if (document.querySelector(".maplibregl-ctrl-attrib.maplibregl-compact-show")) document.querySelector(".maplibregl-ctrl-attrib-button")?.click(); });
