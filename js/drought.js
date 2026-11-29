// Drought app (app 1, WP4, D27, D44, D45): reserve water balance, SPEI, soil moisture, CDI-like classes,
// S2 NDVI anomaly. Live: the last 90 days and the 10-day outlook; Archive: every day from 2025-01 (daily
// slider, month jumps) with the monthly NDVI anomaly maps of drought/archive.json.
import * as D from "./drought_core.js";
import * as TB from "./timebar.js";
import * as G from "./legend.js";
import { createMap, boundsOf, geojsonPoints } from "./mapui.js";
import { t, setLang, getLang, applyI18n, locale } from "./i18n.js";

const $ = (id) => document.getElementById(id);
async function getJSON(u, optional = false) {
  const r = await fetch(u, { cache: "no-cache" });
  if (!r.ok) { if (optional) return null; throw new Error(`${u}: HTTP ${r.status}`); }
  return r.json();
}
const cfg = await getJSON("apps/drought.json");
const url = (k) => new URL(cfg.data + k, document.baseURI).href;   // absolute: MapLibre workers need it; "data/" works at / and under a subpath (D50)
const [ser, status, veg, arch, grid10, zones] = await Promise.all([
  getJSON(url("drought/reserve.json"), true), getJSON(url("drought/status.json"), true), getJSON(url("drought/ndvi.json"), true),
  getJSON(url("drought/archive.json"), true), getJSON(url("grid/grid_10m.json")), getJSON(url("grid/zones_lonlat.geojson"), true)]);

const ARCHIVE_FROM = cfg.archive_from || "2025-01-01";
const state = { tab: "live", v: "spei", layer: "class", idx: 0, ix: [], playing: null, sel: new Set(), opacity: cfg.opacity, zonesOn: true };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const nf = (d) => new Intl.NumberFormat(locale(), { maximumFractionDigits: d, minimumFractionDigits: d });
const fmt = (v, d = 2) => (v === null || v === undefined || Number.isNaN(v) ? "–" : nf(d).format(v));
const dayMs = (s) => Date.parse(`${s}T00:00Z`);
const fmtDate = (s, o = {}) => (s ? new Intl.DateTimeFormat(locale(), { weekday: "short", day: "numeric", month: "numeric", year: "numeric", timeZone: "UTC", ...o }).format(dayMs(s)) : "–");
const monthLabel = (m) => new Intl.DateTimeFormat(locale(), { month: "long", year: "numeric", timeZone: "UTC" }).format(dayMs(`${m}-01`));
const className = (c) => (c === 254 ? t("burnedHighConf") : c === null || c === undefined || c < 0 || c > 3 ? t("noData") : t("droughtClasses")[c]);
const pill = (c) => `<span class="class-pill" style="background:${D.classColour(c)};color:${c >= 2 && c <= 3 ? "#fff" : "#1f1a17"}">${esc(className(c))}</span>`;
const speiTxt = (v) => (v === null || v === undefined ? "–" : `${fmt(v)} <span class="muted small">${esc(t("speiCats")[D.speiCategory(v)])}</span>`);
const srcName = (s) => t("droughtSources")[s] || s;
const latestIdx = ser ? ser.dates.indexOf(status?.latest?.date) : -1;
const cur = () => state.ix[state.idx];          // index into the series
const curDate = () => ser?.dates[cur()];

// ------------------------------------------------------------------ map
const mapUI = await createMap(cfg, { t, attribution: "Drought: CiROCCO Pilot 3 (ERA5-Land, IFS, Copernicus Sentinel-2)", extent: zones ? boundsOf(geojsonPoints(zones)) : null });
const map = mapUI.map;
const corners = grid10.corners_lonlat;
const stamp = encodeURIComponent(veg?.run_time || status?.run_time || "");
const reserveFC = zones ? { type: "FeatureCollection", features: zones.features.filter((f) => f.properties.zone === "reserve") } : null;
if (reserveFC) {
  map.addSource("reserve-fill", { type: "geojson", data: reserveFC });
  map.addLayer({ id: "reserve-fill", type: "fill", source: "reserve-fill", paint: { "fill-color": "#e8e3dc", "fill-opacity": cfg.opacity * 0.8 } });
}
if (veg) {
  map.addSource("class", { type: "image", url: url(`drought/class.png?v=${stamp}`), coordinates: corners });
  map.addLayer({ id: "class", type: "raster", source: "class", paint: { "raster-resampling": "nearest", "raster-opacity": cfg.opacity } });
}
// NDVI anomaly: the live window or the month of the selected day (archive maps share the 10 m grid's bounds)
map.addSource("ndvi", { type: "image", url: veg ? url(`drought/ndvi_z.png?v=${stamp}`) : url("assets/favicon.png"), coordinates: corners });
map.addLayer({ id: "ndvi", type: "raster", source: "ndvi", layout: { visibility: "none" }, paint: { "raster-resampling": "nearest", "raster-opacity": cfg.opacity } });
if (zones) {
  map.addSource("zones", { type: "geojson", data: zones });
  map.addLayer({ id: "zones", type: "line", source: "zones", filter: ["==", ["get", "zone"], "reserve"], paint: { "line-color": "#593029", "line-width": 2 } });
}
let ndviKey = veg ? `drought/ndvi_z.png?v=${stamp}` : null;   // what the "ndvi" source holds
/** NDVI image for the selected day: live window on the latest analysed days, else the archive month. */
function ndviFor(date) {
  if (state.tab === "live" && veg && date >= veg.window[0]) return { key: `drought/ndvi_z.png?v=${stamp}`, live: true };
  const m = arch?.months.find((x) => x.month === date?.slice(0, 7));
  return m ? { key: `drought/archive/ndvi_z_${m.month.replace("-", "")}.png`, month: m } : null;
}
// legend class picking (D46): class map and NDVI anomaly served filtered to the picked classes / z bins
const CLASS_PNG = [[255, 230, 0, 1], [255, 140, 0, 2], [200, 30, 30, 3], [90, 90, 90, 254]];   // p3.apps.drought_ndvi.CLASS_PALETTE
const classify = { class: G.nearestClassifier(CLASS_PNG, 12), ndvi: G.nearestClassifier(D.ndviBinEntries(), 8) };
const filters = { class: new G.ClassFilter(), ndvi: new G.ClassFilter() };
const held = { class: `drought/class.png?v=${stamp}|`, ndvi: veg ? `drought/ndvi_z.png?v=${stamp}|` : null };
async function setImage(id, key) {
  const sel = state.layer === id ? state.sel : new Set(), want = `${key}|${[...sel].sort()}`;
  if (held[id] === want) return;
  held[id] = want;
  const u = await filters[id].url(url(key), classify[id], sel);
  if (held[id] === want) map.getSource(id).updateImage({ url: u, coordinates: corners });
}
function applyLayers() {
  const d = curDate(), c = ser?.class[cur()];
  const picked = (k) => !state.sel.size || state.sel.has(String(k));
  // the 10 m class map belongs to the latest analysed day; other days colour the reserve with the day's class
  const useMap = state.tab === "live" && cur() === latestIdx && !!map.getLayer("class");
  if (map.getLayer("reserve-fill")) {
    map.setPaintProperty("reserve-fill", "fill-color", D.classColour(c));
    map.setLayoutProperty("reserve-fill", "visibility", state.layer === "class" && !useMap && picked(c ?? -1) ? "visible" : "none");
  }
  if (map.getLayer("class")) {
    map.setLayoutProperty("class", "visibility", state.layer === "class" && useMap ? "visible" : "none");
    if (useMap) setImage("class", `drought/class.png?v=${stamp}`);
  }
  const n = ndviFor(d);
  if (n) { ndviKey = n.key; setImage("ndvi", n.key); }
  map.setLayoutProperty("ndvi", "visibility", state.layer === "ndvi" && n ? "visible" : "none");
  if (map.getLayer("zones")) map.setLayoutProperty("zones", "visibility", state.zonesOn ? "visible" : "none");
  renderLegend();
}
function renderLayerList() {
  $("layer-list").innerHTML = G.layerListHtml({ rasters: [{ key: "class", label: t("droughtClassLayer") }, { key: "ndvi", label: t("ndviAnomaly") }],
    shown: state.layer, opacity: state.opacity, opacityLabel: t("opacity"), checks: zones ? [{ key: "zones", label: t("zones"), on: state.zonesOn }] : [] });
  G.bindLayerList($("layer-list"), {
    onRaster: (k) => { state.layer = k; state.sel.clear(); applyLayers(); },
    onOpacity: (v) => {
      state.opacity = v;
      for (const id of ["class", "ndvi"]) if (map.getLayer(id)) map.setPaintProperty(id, "raster-opacity", v);
      if (map.getLayer("reserve-fill")) map.setPaintProperty("reserve-fill", "fill-opacity", v * 0.8);
    },
    onCheck: (k, on) => { if (k === "zones") { state.zonesOn = on; applyLayers(); } },
  });
}

function renderLegend() {
  let h = "";
  const opts = { hint: t("legendPickHint"), note: t("legendPickNote") };
  if (state.layer === "class") {
    h = `<h3>${esc(t("droughtClassLayer"))}</h3>` + G.pickRowsHtml([0, 1, 2, 3, 254].map((c) => ({ key: c, colour: D.classColour(c), label: className(c) })), state.sel, opts);
  } else if (state.layer === "ndvi") {
    const n = ndviFor(curDate());
    h = `<h3>${esc(t("ndviAnomaly"))}</h3>` + G.pickRowsHtml(t("ndviBins").map((lbl, k) => ({ key: k, colour: D.ndviBinColour(k), label: lbl })), state.sel, opts)
      + `<p class="muted small">${esc(t("ndviZNote"))} · ${n ? esc(n.live ? `${fmtDate(veg.window[0], { weekday: undefined })} – ${fmtDate(veg.window[1], { weekday: undefined })}` : monthLabel(n.month.month)) : esc(t("ndviNoMonth"))}</p>`;
  }
  $("legend").innerHTML = h;
  G.bindPicks($("legend"), state.sel, () => applyLayers());
}

// ------------------------------------------------------------------ cards
function renderBanner() {
  const c = status?.latest?.class ?? -1, o = status?.outlook_max_class ?? -1;
  $("banner").hidden = state.tab !== "live" || !(c >= 1 || o >= 1);
  if (!$("banner").hidden) $("banner").textContent = `${t("droughtTitle")}: ${className(c)} (${fmtDate(status.latest.date)})` + (o > c ? ` · ${t("droughtOutlook")}: ${className(o)}` : "");
}
function renderDay() {
  const i = cur();
  if (!ser || i === undefined) { $("day-body").innerHTML = `<p class="muted">${esc(t("droughtNone"))}</p>`; return; }
  const p30 = D.trailingSum(ser.p, i, 30), e30 = D.trailingSum(ser.pet, i, 30);
  const sm = ser.sm_pct[i];
  $("day-body").innerHTML = `<p style="margin:0 0 6px"><b>${esc(fmtDate(ser.dates[i]))}</b> <span class="badge">${esc(srcName(ser.source[i]))}</span></p>
    <p style="margin:0 0 8px">${pill(ser.class[i])}</p>
    <table class="kv">
    <tr><th>SPEI-1</th><td>${speiTxt(ser.spei1[i])}</td></tr>
    <tr><th>SPEI-3</th><td>${speiTxt(ser.spei3[i])}</td></tr>
    <tr><th>SPEI-6</th><td>${speiTxt(ser.spei6[i])}</td></tr>
    <tr><th>${esc(t("soilMoisture"))}</th><td>${sm === null || sm === undefined ? "–" : sm < 1 ? `&lt; 1.` : `${fmt(sm, 0)}.`} ${esc(t("percentile"))}</td></tr>
    <tr><th>${esc(t("p30"))}</th><td>${fmt(p30, 0)} mm · ${esc(t("pet"))} ${fmt(e30, 0)} mm</td></tr></table>`;
}
function renderOutlook() {
  const o = status?.outlook || [];
  $("outlook-card").hidden = state.tab !== "live";
  $("outlook-body").innerHTML = o.length ? `<div class="outlook-strip">${o.map((d) => `<span title="${esc(fmtDate(d.date))}: ${esc(className(d.class))}, SPEI-3 ${fmt(d.spei3)}"
      style="background:${D.classColour(d.class)}"><b>${esc(new Intl.DateTimeFormat(locale(), { day: "numeric", month: "numeric", timeZone: "UTC" }).format(dayMs(d.date)))}</b></span>`).join("")}</div>
    <p class="muted small">${esc(t("outlookNote"))}</p>` : esc(t("noOutlook"));
}
function renderVeg() {
  const d = curDate(), n = ndviFor(d);
  const m = (d || "").slice(5, 7);
  if (!n) {
    $("veg-body").innerHTML = `<p class="muted">${esc(+m >= 3 && +m <= 10 ? t("ndviNoMonth") : t("noVegSeason"))}</p>`;
    return;
  }
  const r = n.live ? veg.reserve || {} : { z_median: n.month.z_median, z_below_alert_share: n.month.below_alert_share, ndvi_valid_share: n.month.valid_share };
  const when = n.live ? `${fmtDate(veg.window[0], { weekday: undefined })} – ${fmtDate(veg.window[1], { weekday: undefined })}` : monthLabel(n.month.month);
  $("veg-body").classList.remove("muted");
  $("veg-body").innerHTML = n.live && !veg.growing_season ? `<p class="muted">${esc(t("noVegSeason"))}</p>` : `<table class="kv">
    <tr><th>${esc(t("window"))}</th><td>${esc(when)}</td></tr>
    <tr><th>${esc(t("ndviZMedian"))}</th><td>${fmt(r.z_median)}</td></tr>
    <tr><th>${esc(t("ndviBelow"))}</th><td>${fmt(100 * (r.z_below_alert_share ?? NaN), 0)} % <span class="muted small">(${esc(t("validShare"))} ${fmt(100 * (r.ndvi_valid_share ?? NaN), 0)} %)</span></td></tr></table>`;
}
function renderMeta() {
  if (!ser) { $("meta-body").textContent = "–"; return; }
  const last = (s) => { const i = ser.source.lastIndexOf(s); return i >= 0 ? fmtDate(ser.dates[i], { weekday: undefined }) : "–"; };
  $("meta-body").innerHTML = `<table class="kv">
    <tr><th>${esc(t("zone"))}</th><td>${esc(t("reserve"))}</td></tr>
    <tr><th>${esc(t("baselinePeriod"))}</th><td>${ser.baseline.join("–")} (ERA5-Land)</td></tr>
    ${["era5land", "ifs_analysis", "forecast"].map((s) => `<tr><th>${esc(srcName(s))}</th><td>${esc(t("until"))} ${last(s)}</td></tr>`).join("")}
    <tr><th>${esc(t("vegetation"))}</th><td>${esc(veg ? veg.climatology_years.join("–") : "–")}</td></tr>
    <tr><th>${esc(t("updated"))}</th><td>${esc(ser.run_time)}</td></tr></table>`;
  const n = ndviFor(curDate());
  const dl = [["drought/reserve.json", t("dlDroughtSeries")], ["drought/status.json", t("droughtStatus")],
    ["drought/class.tif", `${t("droughtClassMap")} (GeoTIFF 10 m)`], ["drought/ndvi_z.tif", `${t("ndviAnomaly")} (GeoTIFF 20 m)`]];
  if (n && !n.live) dl.push([n.key.replace(".png", ".tif"), `${t("ndviAnomaly")} ${monthLabel(n.month.month)} (GeoTIFF 20 m)`]);
  $("dl-body").innerHTML = dl.map(([k, l]) => `<a href="${esc(url(k))}" target="_blank" rel="noopener">${esc(l)}</a>`).join("");
}

// ------------------------------------------------------------------ chart (range = slider range)
let chart = null;
const VARS = ["spei", "sm", "pd"];
function renderChart() {
  chart?.destroy(); chart = null; $("chart").innerHTML = "";
  if (!ser || !state.ix.length) return;
  const ix = state.ix;
  const xs = ix.map((i) => dayMs(ser.dates[i]) / 1000);
  const fc = ix.map((i) => ser.source[i] === "forecast");
  const cls = ix.map((i) => ser.class[i]);
  const el = $("chart");
  let series, data, guides = [];
  if (state.v === "spei") {
    $("chart-title").textContent = `${t("reserve")} – SPEI`;
    series = [{ label: t("day") }, ...[1, 3, 6].map((n) => ({ label: `SPEI-${n}`, stroke: D.SPEI_COLOURS[n], width: n === 3 ? 2 : 1.3, value: (u, x) => fmt(x) }))];
    data = [xs, ...[1, 3, 6].map((n) => ix.map((i) => ser[`spei${n}`][i]))];
    guides = [[-1, "#ff8c00"], [-2, "#c81e1e"], [0, "#999"]];
  } else if (state.v === "sm") {
    $("chart-title").textContent = `${t("reserve")} – ${t("soilMoisture")} (${t("percentile")})`;
    series = [{ label: t("day") }, { label: t("soilMoisture"), stroke: "#7d2e00", width: 1.6, value: (u, x) => fmt(x, 0) }];
    data = [xs, ix.map((i) => ser.sm_pct[i])];
    guides = [[15.9, "#ff8c00"], [50, "#999"]];
  } else {
    $("chart-title").textContent = `${t("reserve")} – ${t("pAndPet")} (mm/${t("dayUnit")})`;
    series = [{ label: t("day") }, { label: t("precip"), stroke: "#2c7fb8", fill: "rgba(44,127,184,.25)", width: 1, paths: uPlot.paths.bars({ size: [0.9, 6] }), value: (u, x) => fmt(x, 1) },
      { label: t("pet"), stroke: "#ec7014", width: 1.5, value: (u, x) => fmt(x, 1) }];
    data = [xs, ix.map((i) => ser.p[i]), ix.map((i) => ser.pet[i])];
  }
  const span = xs.at(-1) - xs[0];
  const axFmt = span > 200 * 86400 ? { month: "short", year: "2-digit" } : { day: "numeric", month: "numeric" };
  chart = new uPlot({ width: el.clientWidth || 600, height: 190, legend: { live: true },
    tzDate: (ts) => uPlot.tzDate(new Date(ts * 1e3), "UTC"), scales: { x: { time: true } }, series,
    axes: [{ space: 60, values: (u, vals) => vals.map((x) => new Intl.DateTimeFormat(locale(), { timeZone: "UTC", ...axFmt }).format(x * 1000)) }, { size: 40 }],
    hooks: { drawClear: [(u) => {
      // class strip along the bottom, forecast days shaded
      const c = u.ctx, b = u.bbox, n = xs.length;
      for (let i = 0; i < n; i++) {
        const x0 = u.valToPos(xs[i] - 43200, "x", true), x1 = u.valToPos(xs[i] + 43200, "x", true);
        if (fc[i]) { c.fillStyle = "rgba(89,48,41,.08)"; c.fillRect(x0, b.top, x1 - x0, b.height); }
        if (cls[i] >= 1) { c.fillStyle = D.classColour(cls[i]); c.fillRect(x0, b.top + b.height - 6 * devicePixelRatio, x1 - x0, 6 * devicePixelRatio); }
      }
    }], draw: [(u) => {
      const c = u.ctx;
      for (const [v, col] of guides) {
        const py = u.valToPos(v, "y", true);
        if (py < u.bbox.top || py > u.bbox.top + u.bbox.height) continue;
        c.save(); c.strokeStyle = col; c.lineWidth = 1; c.setLineDash([5, 3]);
        c.beginPath(); c.moveTo(u.bbox.left, py); c.lineTo(u.bbox.left + u.bbox.width, py); c.stroke(); c.restore();
      }
      const x = u.valToPos(xs[state.idx], "x", true);
      c.save(); c.strokeStyle = "#ff8e2c"; c.lineWidth = 2 * devicePixelRatio; c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke(); c.restore();
    }] } }, data, el);
  chart.over.addEventListener("click", () => { const i = chart.cursor.idx; if (i !== null && i !== undefined) setIdx(i); });
}
$("var-sel").onchange = (e) => { state.v = e.target.value; renderChart(); };
addEventListener("resize", () => chart?.setSize({ width: $("chart").clientWidth, height: 190 }));

// ------------------------------------------------------------------ time axis
function drawTicks() {
  const marks = [];
  if (state.tab === "live") {
    const k = state.ix.indexOf(latestIdx);
    if (k >= 0) marks.push({ i: k, cls: "now", title: t("latestAnalysed") });
    const f = state.ix.findIndex((i) => ser.source[i] === "forecast");
    if (f > 0) marks.push({ i: f, cls: "fc", title: t("forecast") });
  }
  TB.renderTicks($("slider-ticks"), state.ix.map((i) => dayMs(ser.dates[i])), { tz: "UTC", locale: locale(), marks });
}
TB.watchTicks($("slider-ticks"), drawTicks);
function show() {
  const d = curDate();
  $("time-label").textContent = d ? `${fmtDate(d)} · ${srcName(ser.source[cur()])}` : "";
  renderDay(); renderVeg(); renderMeta(); applyLayers();
  if (state.tab === "archive" && d && $("month-sel").value !== d.slice(0, 7)) $("month-sel").value = d.slice(0, 7);
  chart?.redraw(false);
}
function setIdx(i) { state.idx = Math.max(0, Math.min(state.ix.length - 1, i)); $("slider").value = state.idx; show(); }
const monthStep = (dir) => {
  const d = curDate();
  if (!d) return;
  const dt = new Date(dayMs(d)); dt.setUTCMonth(dt.getUTCMonth() + dir);
  const target = dt.toISOString().slice(0, 10);
  const k = dir > 0 ? state.ix.findIndex((i) => ser.dates[i] >= target) : state.ix.findLastIndex((i) => ser.dates[i] <= target);
  setIdx(k < 0 ? (dir > 0 ? state.ix.length - 1 : 0) : k);
};
$("slider").oninput = (e) => setIdx(+e.target.value);
$("prev").onclick = () => setIdx(state.idx - 1);
$("next").onclick = () => setIdx(state.idx + 1);
$("prev-month").onclick = () => monthStep(-1);
$("next-month").onclick = () => monthStep(1);
$("play").onclick = () => {
  if (state.playing) { clearInterval(state.playing); state.playing = null; $("play").textContent = "▶"; return; }
  $("play").textContent = "❚❚";
  state.playing = setInterval(() => setIdx(state.idx + 1 >= state.ix.length ? 0 : state.idx + 1), 250);
};
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, select, textarea")) return;
  if (e.key === "ArrowLeft") setIdx(state.idx - 1);
  if (e.key === "ArrowRight") setIdx(state.idx + 1);
});

function setTab(tab) {
  state.tab = tab;
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  $("archive-card").hidden = tab !== "archive";
  if (!ser) return;
  if (tab === "live") {
    // the last 90 analysed days and the outlook
    const from = new Date(dayMs(status?.latest?.date || ser.dates.at(-1)) - (cfg.live_days || 90) * 864e5).toISOString().slice(0, 10);
    state.ix = D.between(ser.dates, from, null);
    state.idx = Math.max(0, state.ix.indexOf(latestIdx));
  } else {
    state.ix = D.between(ser.dates, ARCHIVE_FROM, status?.latest?.date || null);
    state.idx = state.ix.length - 1;
  }
  $("slider").max = Math.max(0, state.ix.length - 1);
  $("slider").value = state.idx;
  renderBanner(); renderOutlook(); renderChart(); drawTicks(); show();
}
for (const b of document.querySelectorAll(".tabs button[data-tab]")) b.onclick = () => setTab(b.dataset.tab);
function fillMonths() {
  if (!ser) return;
  const months = [...new Set(D.between(ser.dates, ARCHIVE_FROM, status?.latest?.date || null).map((i) => ser.dates[i].slice(0, 7)))].reverse();
  const keep = $("month-sel").value;
  $("month-sel").innerHTML = months.map((m) => `<option value="${m}">${esc(monthLabel(m))}</option>`).join("");
  if (keep) $("month-sel").value = keep;
  $("month-sel").onchange = () => { const m = $("month-sel").value; const k = state.ix.findIndex((i) => ser.dates[i].startsWith(m)); if (k >= 0) setIdx(k); };
}

function renderSelects() {
  $("var-sel").innerHTML = VARS.map((v) => `<option value="${v}" ${v === state.v ? "selected" : ""}>${esc(t("droughtVars")[v])}</option>`).join("");
}
function renderAll() {
  renderLayerList();
  applyI18n();
  for (const b of document.querySelectorAll("[data-lang]")) b.classList.toggle("on", b.dataset.lang === getLang());
  document.title = `${t("site")} – ${t("droughtTitle")}`;
  mapUI.setAttribution(t("droughtAttrib"));
  renderSelects(); fillMonths(); renderBanner(); renderOutlook(); renderChart(); drawTicks(); show();
}
for (const b of document.querySelectorAll("[data-lang]")) b.onclick = () => { setLang(b.dataset.lang); mapUI.relabel(); renderAll(); };
applyI18n();
renderSelects(); fillMonths();
setTab("live");
renderAll();

// Collapse the layer panel on narrow screens (same rule as fire/air).
if (innerWidth < 900) document.querySelector("details.layers").open = false;
