// Air quality app (app 5, WP7, D3 basic, D45): measured hourly data, station wind, alert levels, roses.
// Recent: the last `chart_days` days; Archive: any month from 2025 (ts/air/<id>/<YYYYMM>.json). An hourly
// slider drives the map (station level, value and wind at that hour), the station card and the chart marker.
import * as A from "./air_core.js";
import * as G from "./legend.js";
import * as TB from "./timebar.js";
import { createMap, boundsOf, addSpreadSource } from "./mapui.js";
import { t, setLang, getLang, applyI18n, locale } from "./i18n.js";

const $ = (id) => document.getElementById(id);
async function getJSON(u, optional = false) {
  const r = await fetch(u, { cache: "no-cache" });
  if (!r.ok) { if (optional) return null; throw new Error(`${u}: HTTP ${r.status}`); }
  return r.json();
}
const cfg = await getJSON("apps/air.json");
const url = (k) => new URL(cfg.data + k, document.baseURI).href;   // absolute: MapLibre workers need it; "data/" works at / and under a subpath (D50)
const [idx, alerts, sources, arch] = await Promise.all([
  getJSON(url("air/index.json"), true), getJSON(url("air/alerts.json"), true), getJSON(url("air/sources.geojson"), true), getJSON(url("air/archive.json"), true)]);

const H = 3600e3;
const state = { tab: "live", station: idx?.stations?.[0]?.id ?? null, v: cfg.default_var, period: null, ser: {}, timeline: [], idx: 0, month: null, playing: null };
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const nf = (d) => new Intl.NumberFormat(locale(), { maximumFractionDigits: d, minimumFractionDigits: d });
const fmt = (v, d = 1) => (v === null || v === undefined || Number.isNaN(v) ? "–" : nf(d).format(v));
const fmtTime = (ms) => new Intl.DateTimeFormat(locale(), { timeZone: cfg.timezone, weekday: "short", day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short" }).format(ms);
const monthLabel = (m) => new Intl.DateTimeFormat(locale(), { month: "long", year: "numeric", timeZone: "UTC" }).format(Date.parse(`${m}-01T00:00Z`));
const st = (id = state.station) => idx?.stations.find((s) => s.id === id);
const unit = (v) => (idx?.units?.[v] || "").replace("ug m-3", "µg/m³").replace("mg m-3", "mg/m³").replace("m s-1", "m/s");
const levelName = (l) => (l === null || l === undefined ? t("noData") : t("airLevels")[Math.min(l, 2)]);
const pill = (l) => `<span class="class-pill" style="background:${A.levelColour(l)};color:${l >= 2 ? "#fff" : "#1f1a17"}">${esc(levelName(l))}</span>`;
const varName = (v) => t("airVars")[v] || v;
const curMs = () => state.timeline[state.idx];
/** Values of station id at hour ms: {i, row} with row[v] (null when the hour is missing). */
function at(id, ms) {
  const s = state.ser[id];
  const i = s?.byT.get(ms);
  const get = (k) => (i === undefined ? null : s.j[k]?.[i] ?? null);
  return { i, get };
}

// ------------------------------------------------------------------ map
const mapUI = await createMap(cfg, { t, attribution: "Air quality: CiROCCO Pilot 3 (AQMesh, LCSN; NOA calibration)", extent: idx?.stations?.some((s) => s.lon != null) ? boundsOf(idx.stations.filter((s) => s.lon != null).map((s) => [s.lon, s.lat])) : null });
const map = mapUI.map;
function arrowImage() {
  const c = document.createElement("canvas"); c.width = c.height = 32;
  const g = c.getContext("2d");
  g.fillStyle = "#593029"; g.strokeStyle = "#fff"; g.lineWidth = 2;
  g.beginPath(); g.moveTo(16, 2); g.lineTo(25, 26); g.lineTo(16, 20); g.lineTo(7, 26); g.closePath(); g.stroke(); g.fill();
  return g.getImageData(0, 0, 32, 32);
}
map.addImage("p3-arrow", arrowImage());
const glyphs = !!map.getStyle().glyphs; // the offline background style has none: no text layers then
const FONT = ["Noto Sans Regular"];      // served by OpenFreeMap; a missing font would drop the whole source
if (sources) {
  map.addSource("src", { type: "geojson", data: sources });
  map.addLayer({ id: "src", type: "circle", source: "src", paint: {
    "circle-radius": ["match", ["get", "kind"], "settlement", 4, 6], "circle-stroke-color": "#fff", "circle-stroke-width": 1.5,
    "circle-color": ["match", ["get", "kind"], ...Object.entries(cfg.source_colours).flat(), "#666"] } });
  if (glyphs) map.addLayer({ id: "src-label", type: "symbol", source: "src", layout: { "text-field": ["get", "name"], "text-font": FONT, "text-size": 10, "text-offset": [0, 1.1], "text-anchor": "top" },
    paint: { "text-color": "#3b302a", "text-halo-color": "#fff", "text-halo-width": 1.2 } });
}
function stationFeatures() {
  const ms = curMs();
  return { type: "FeatureCollection", features: (idx?.stations || []).filter((s) => s.lon != null).map((s) => {
    const a = at(s.id, ms);
    const lvl = a.get("level"), wd = a.get("wd"), val = a.get(state.v);
    return { type: "Feature", geometry: { type: "Point", coordinates: [s.lon, s.lat] },
      properties: { id: s.id, colour: A.levelColour(lvl), level: lvl ?? -1, hasWind: wd != null && (a.get("ws") ?? 0) > 0.2,
        // arrow points where the wind blows to (direction north-aligned by the pipeline, D43)
        rot: wd != null ? (wd + 180) % 360 : 0,
        label: `${s.id} ${val != null ? fmt(val, 0) : "–"}` } };
  }) };
}
const setSt = addSpreadSource(map, "st", { type: "FeatureCollection", features: [] }, { px: 16 });
map.addLayer({ id: "st", type: "circle", source: "st", paint: { "circle-radius": 9, "circle-color": ["get", "colour"], "circle-stroke-color": "#1f1a17", "circle-stroke-width": 1.2 } });
map.addLayer({ id: "st-arrow", type: "symbol", source: "st", filter: ["get", "hasWind"], layout: { "icon-image": "p3-arrow", "icon-size": 0.7,
  "icon-rotate": ["get", "rot"], "icon-rotation-alignment": "map", "icon-allow-overlap": true, "icon-offset": [0, -34] } });
if (glyphs) map.addLayer({ id: "st-label", type: "symbol", source: "st", layout: { "text-field": ["get", "label"], "text-font": FONT, "text-size": 11, "text-offset": [0, 1.4], "text-anchor": "top", "text-allow-overlap": true },
  paint: { "text-color": "#1f1a17", "text-halo-color": "#fff", "text-halo-width": 1.5 } });
map.on("click", "st", (e) => selectStation(e.features[0].properties.id));
map.on("mouseenter", "st", () => (map.getCanvas().style.cursor = "pointer"));
map.on("mouseleave", "st", () => (map.getCanvas().style.cursor = ""));

// ------------------------------------------------------------------ cards
// layer switches and level picking (D46)
const layerOn = { stations: true, arrows: true, sources: !!sources };
const levelSel = new Set();
function applyAirLayers() {
  const f = levelSel.size ? ["in", ["get", "level"], ["literal", [...levelSel].map(Number)]] : null;
  const vis = (on) => (on ? "visible" : "none");
  for (const id of ["st", "st-label"]) if (map.getLayer(id)) { map.setFilter(id, f); map.setLayoutProperty(id, "visibility", vis(layerOn.stations)); }
  if (map.getLayer("st-arrow")) { map.setFilter("st-arrow", f ? ["all", ["get", "hasWind"], f] : ["get", "hasWind"]); map.setLayoutProperty("st-arrow", "visibility", vis(layerOn.stations && layerOn.arrows)); }
  for (const id of ["src", "src-label"]) if (map.getLayer(id)) map.setLayoutProperty(id, "visibility", vis(layerOn.sources));
}
function renderLegend() {
  $("layer-list").innerHTML = G.layerListHtml({ checks: [{ key: "stations", label: t("stations"), on: layerOn.stations },
    { key: "arrows", label: t("wind"), on: layerOn.arrows }, ...(sources ? [{ key: "sources", label: t("airSources"), on: layerOn.sources }] : [])] });
  G.bindLayerList($("layer-list"), { onCheck: (k, on) => { layerOn[k] = on; applyAirLayers(); renderLegend(); } });
  const opts = { hint: t("legendPickHint"), note: t("legendPickNote") };
  let h = `<h3>${esc(t("airLevel"))}</h3>` + G.pickRowsHtml([0, 1, 2, -1].map((l) => ({ key: l, colour: l < 0 ? A.NO_LEVEL : A.levelColour(l), label: l < 0 ? t("noData") : levelName(l), shape: "dot" })), levelSel, opts);
  if (layerOn.arrows) h += `<div class="legend-row muted small">➤ ${esc(t("windArrow"))}</div>`;
  if (sources && layerOn.sources) h += `<details class="legend-dem"><summary>${esc(t("airSources"))}</summary>` + Object.entries(cfg.source_colours).map(([k, c]) =>
    `<div class="legend-row"><span class="station-dot" style="background:${c}"></span>${esc(t("sourceKinds")[k] || k)}</div>`).join("")
    + `<p class="muted small">${esc(t("sourcesNote"))}</p></details>`;
  $("legend").innerHTML = h;
  G.bindPicks($("legend"), levelSel, () => { applyAirLayers(); renderLegend(); });
}
function renderStations() {
  if (!idx?.stations?.length) { $("station-body").innerHTML = `<p class="muted">${esc(t("airNone"))}</p>`; return; }
  const ms = curMs();
  $("station-body").innerHTML = idx.stations.map((s) => {
    const a = at(s.id, ms);
    const vals = s.vars.filter((v) => a.get(v) != null).map((v) => `${esc(varName(v))} <b>${fmt(a.get(v))}</b>${a.get(v + "_24h") != null ? ` <span class="muted">(24 h ${fmt(a.get(v + "_24h"))})</span>` : ""}`).join(" · ");
    const wind = a.get("ws") != null ? ` · ${esc(t("wind"))} ${fmt(a.get("ws"))} m/s${a.get("wd") != null ? ` ${esc(t("fromDir"))} ${fmt(a.get("wd"), 0)}°` : ""}` : "";
    return `<div class="st-row ${s.id === state.station ? "sel" : ""}" data-st="${esc(s.id)}"><strong>${esc(s.id)}</strong>
      <span>${esc(s.name)}<br><span class="small">${vals || `<span class="muted">${esc(t("noData"))}</span>`}${wind}</span></span>
      <span>${pill(a.i === undefined ? null : a.get("level"))}</span></div>`;
  }).join("");
  for (const el of $("station-body").querySelectorAll("[data-st]")) el.onclick = () => selectStation(el.dataset.st);
}
function renderBanner() {
  const hot = state.tab === "live" ? Object.entries(alerts?.stations || {}).filter(([, a]) => a.level >= 1) : [];
  $("banner").hidden = !hot.length;
  if (hot.length) $("banner").textContent = `${t("alertTitle")}: ` + hot.map(([id, a]) => `${id} – ${levelName(a.level)}`).join(", ");
  $("banner2").hidden = !idx;
  if (idx) $("banner2").textContent = t("airIndicative");
}
function renderEvents() {
  if (state.tab === "live") {
    $("events-title").textContent = t("events7d");
    const ev = alerts?.stations?.[state.station]?.events_7d || {};
    const rows = Object.entries(ev).flatMap(([v, list]) => list.map((e) => `<tr><td>${esc(varName(v))}</td><td>${fmtTime(Date.parse(e.start))} – ${fmtTime(Date.parse(e.end))}</td><td>${pill(e.peak_level)} ${fmt(e.peak_value)}</td></tr>`));
    $("events-body").innerHTML = rows.length ? `<table class="kv">${rows.join("")}</table>` : esc(t("noEvents"));
    return;
  }
  // archive: hours per level in the month for the selected station
  $("events-title").textContent = t("monthLevels");
  const lv = state.ser[state.station]?.j.level || [];
  const n = [0, 1, 2].map((l) => lv.filter((x) => x === l).length), none = lv.filter((x) => x === null).length;
  $("events-body").innerHTML = lv.length ? `<table class="kv">${[0, 1, 2].map((l) => `<tr><th>${pill(l)}</th><td>${n[l]} h</td></tr>`).join("")}
    <tr><th>${esc(t("noData"))}</th><td>${none} h</td></tr></table>` : esc(t("noData"));
}
function renderMeta() {
  const s = st();
  if (!s) { $("meta-body").textContent = "–"; return; }
  const rules = Object.entries(idx.rules).map(([v, rs]) => `${esc(varName(v))}: ` + rs.map((r) => `${esc(levelName(r.level))} > ${r.above} ${esc(unit(v))} (${r.window} h)`).join(", ")).join("<br>");
  $("meta-body").innerHTML = `<table class="kv">
    <tr><th>${esc(t("station"))}</th><td>${esc(s.label || s.name)}${s.height_agl ? ` · ${s.height_agl} m ${esc(t("agl"))}` : ""}</td></tr>
    <tr><th>${esc(t("windFrom"))}</th><td>${esc(s.wind_from || t("noWind"))}${s.vane_offset_deg ? ` · ${esc(t("vaneOffset"))} ${s.vane_offset_deg}°` : ""}</td></tr>
    <tr><th>${esc(t("dataFrom"))}</th><td>${fmtTime(Date.parse(s.first))}</td></tr>
    <tr><th>${esc(t("airRules"))}</th><td>${rules}<br><span class="muted small">${esc(t("rulesInterim"))}</span></td></tr>
    ${s.note ? `<tr><th>${esc(t("note"))}</th><td>${esc(s.note)}</td></tr>` : ""}
    <tr><th>${esc(t("updated"))}</th><td>${fmtTime(Date.parse(idx.updated))}</td></tr></table>`;
  const tag = state.month?.replace("-", "");
  const dl = state.tab === "archive" && tag ? [[`ts/air/${s.id}/${tag}.json`, `${t("dlAirSeries")} – ${monthLabel(state.month)}`], [`air/roses/${s.id}_${tag}.json`, `${t("roses")} – ${monthLabel(state.month)}`]]
    : [[s.series, t("dlAirSeries")], ...Object.entries(s.roses || {}).map(([p, k]) => [k, `${t("roses")} ${t("periods")[p] || p}`])];
  dl.push(["air/alerts.json", t("dlAirAlerts")], ["air/sources.geojson", t("airSources")]);
  $("dl-body").innerHTML = dl.map(([k, l]) => `<a href="${esc(url(k))}" target="_blank" rel="noopener">${esc(l)}</a>`).join("");
}

// ------------------------------------------------------------------ chart with wind strip (range = slider range)
let chart = null;
function renderChart() {
  const s = st(), ss = state.ser[state.station];
  chart?.destroy(); chart = null;
  $("chart").innerHTML = ""; $("wind-strip").innerHTML = "";
  if (!s || !state.timeline.length) return;
  const v = s.vars.includes(state.v) ? state.v : s.vars[0];
  $("chart-title").textContent = `${s.id} – ${varName(v)} (${unit(v)})`;
  const xs = state.timeline.map((ms) => ms / 1000);
  const col = (k) => state.timeline.map((ms) => at(state.station, ms).get(k));
  const y = col(v), y24 = col(v + "_24h"), ws = col("ws"), wd = col("wd");
  const rules = idx.rules[v] || [];
  const el = $("chart");
  const series = [{ label: t("timeLbl") }, { label: `${varName(v)} 1 h`, stroke: "#7d2e00", width: 1, value: (u, x) => fmt(x) }];
  const data = [xs, y];
  if (ss?.j[v + "_24h"]) { series.push({ label: `${varName(v)} 24 h`, stroke: "#1f1a17", width: 2, value: (u, x) => fmt(x) }); data.push(y24); }
  chart = new uPlot({ width: el.clientWidth || 600, height: 180, legend: { live: true },
    tzDate: (ts) => uPlot.tzDate(new Date(ts * 1e3), cfg.timezone), scales: { x: { time: true } }, series,
    axes: [{ space: 60, values: (u, vals) => vals.map((x) => new Intl.DateTimeFormat(locale(), { timeZone: cfg.timezone, day: "numeric", month: "numeric" }).format(x * 1000)) }, { size: 40 }],
    hooks: { draw: [(u) => {
      const c = u.ctx;
      for (const r of rules) {
        const py = u.valToPos(r.above, "y", true);
        if (py < u.bbox.top || py > u.bbox.top + u.bbox.height) continue;
        c.save(); c.strokeStyle = A.levelColour(r.level); c.lineWidth = 1.2; c.setLineDash([5, 3]);
        c.beginPath(); c.moveTo(u.bbox.left, py); c.lineTo(u.bbox.left + u.bbox.width, py); c.stroke(); c.restore();
      }
      const x = u.valToPos(xs[state.idx], "x", true);
      c.save(); c.strokeStyle = "#ff8e2c"; c.lineWidth = 2 * devicePixelRatio; c.beginPath(); c.moveTo(x, u.bbox.top); c.lineTo(x, u.bbox.top + u.bbox.height); c.stroke(); c.restore();
    }] } }, data, el);
  chart.over.addEventListener("click", () => { const i = chart.cursor.idx; if (i !== null && i !== undefined) setIdx(i); });
  // wind arrows below the chart (every 3 h on short ranges, every 6 h on months), aligned with the plot area
  if (ws.some((x) => x != null)) {
    const off = chart.bbox.left / devicePixelRatio, w = chart.bbox.width / devicePixelRatio;
    const step = xs.length > 400 ? 6 : 3;
    let h = "";
    for (let i = 0; i < xs.length; i += step) {
      if (wd[i] == null) continue;
      const px = off + ((xs[i] - xs[0]) / (xs.at(-1) - xs[0] || 1)) * w;
      const rot = (wd[i] + 180) % 360;
      h += `<span title="${fmt(ws[i])} m/s, ${fmt(wd[i], 0)}°" style="position:absolute;left:${px.toFixed(0)}px;top:2px;transform:rotate(${rot}deg);font-size:${10 + Math.min(8, ws[i] || 0)}px;line-height:1">↑</span>`;
    }
    $("wind-strip").innerHTML = h;
  }
}

// ------------------------------------------------------------------ roses (recent: periods; archive: the month)
async function renderRoses() {
  const s = st();
  let key = null;
  if (state.tab === "live") {
    const ps = Object.keys(s?.roses || {});
    $("period-row").hidden = false;
    if (!ps.includes(state.period)) state.period = ps[0];
    $("period-sel").innerHTML = ps.map((p) => `<option value="${p}" ${p === state.period ? "selected" : ""}>${esc(t("periods")[p] || p)}</option>`).join("");
    key = ps.length ? s.roses[state.period] : null;
  } else {
    $("period-row").hidden = true;
    key = s && state.month ? `air/roses/${s.id}_${state.month.replace("-", "")}.json` : null;
  }
  const r = key ? await getJSON(url(key), true) : null;
  $("rose-card").hidden = !r;
  if (!r) return;
  const labels = { N: t("north") };
  const v = s.vars.includes(state.v) ? state.v : s.vars[0];
  $("wind-rose").innerHTML = A.windRoseSVG(r, { offset: 0, labels });
  $("poll-rose").innerHTML = A.pollutionRoseSVG(r, v, { offset: 0, rules: idx.rules[v] || [], unit: unit(v), labels });
  $("poll-caption").textContent = `${t("pollRose")}: ${varName(v)}`;
  const bins = idx.rose.speed_bins;
  $("rose-legend").innerHTML = bins.map((b, i) => `<span class="swatch-inline" style="background:${A.SPEED_COLOURS[i]}"></span>${i + 1 < bins.length ? `${b}–${bins[i + 1]}` : `≥ ${b}`} m/s`).join(" ")
    + ` · ${esc(t("calm"))} < ${bins[0]} m/s: ${fmt(r.calm_pct)} %`;
  $("rose-note").textContent = `${fmtTime(Date.parse(r.start))} – ${fmtTime(Date.parse(r.end))}, n = ${r.n} h. ${t("roseNote", r.wind_from, s.vane_offset_deg)}`;
}

// ------------------------------------------------------------------ time axis
function show() {
  const ms = curMs();
  $("time-label").textContent = ms ? fmtTime(ms) : "";
  setSt(stationFeatures());
  renderStations();
  chart?.redraw(false);
}
function setIdx(i) { state.idx = Math.max(0, Math.min(state.timeline.length - 1, i)); $("slider").value = state.idx; show(); }
$("slider").oninput = (e) => setIdx(+e.target.value);
$("prev").onclick = () => setIdx(state.idx - 1);
$("next").onclick = () => setIdx(state.idx + 1);
$("prev-day").onclick = () => setIdx(TB.dayStep(state.timeline, state.idx, -1));
$("next-day").onclick = () => setIdx(TB.dayStep(state.timeline, state.idx, 1));
$("play").onclick = () => {
  if (state.playing) { clearInterval(state.playing); state.playing = null; $("play").textContent = "▶"; return; }
  $("play").textContent = "❚❚";
  state.playing = setInterval(() => setIdx(state.idx + 1 >= state.timeline.length ? 0 : state.idx + 1), 300);
};
document.addEventListener("keydown", (e) => {
  if (e.target.matches("input, select, textarea")) return;
  if (e.key === "ArrowLeft") setIdx(state.idx - 1);
  if (e.key === "ArrowRight") setIdx(state.idx + 1);
});
const drawTicks = () => TB.renderTicks($("slider-ticks"), state.timeline, { tz: cfg.timezone, locale: locale() });
TB.watchTicks($("slider-ticks"), drawTicks);

/** Load the series of every station for the current tab and build the hourly axis. */
async function loadSeries() {
  const tag = state.month?.replace("-", "");
  const keys = (idx?.stations || []).map((s) => [s.id, state.tab === "live" ? s.series : arch?.stations?.[s.id]?.months.includes(state.month) ? `ts/air/${s.id}/${tag}.json` : null]);
  const got = await Promise.all(keys.map(([, k]) => (k ? getJSON(url(k), true) : null)));
  state.ser = {};
  let lo = Infinity, hi = -Infinity;
  keys.forEach(([id], k) => {
    const j = got[k];
    if (!j?.time?.length) return;
    const ts = j.time.map((x) => Date.parse(x));
    state.ser[id] = { j, byT: new Map(ts.map((x, i) => [x, i])) };
    lo = Math.min(lo, ts[0]); hi = Math.max(hi, ts.at(-1));
  });
  state.timeline = [];
  if (Number.isFinite(lo)) {
    if (state.tab === "live") lo = Math.max(lo, hi - cfg.chart_days * 86400e3);
    else { lo = Date.parse(`${state.month}-01T00:00Z`); const e = new Date(lo); e.setUTCMonth(e.getUTCMonth() + 1); hi = Math.min(hi, e.getTime() - H); }
    for (let ms = lo; ms <= hi; ms += H) state.timeline.push(ms);
  }
  $("slider").max = Math.max(0, state.timeline.length - 1);
}
async function refresh(idxAtEnd = true) {
  await loadSeries();
  state.idx = idxAtEnd ? Math.max(0, state.timeline.length - 1) : Math.min(state.idx, state.timeline.length - 1);
  $("slider").value = state.idx;
  renderBanner(); renderMeta(); renderEvents(); renderChart(); drawTicks(); show(); await renderRoses();
}
async function setTab(tab) {
  state.tab = tab;
  for (const b of document.querySelectorAll(".tabs button")) b.setAttribute("aria-selected", String(b.dataset.tab === tab));
  $("archive-card").hidden = tab !== "archive";
  if (tab === "archive") state.month = $("month-sel").value;
  await refresh(true);
}
for (const b of document.querySelectorAll(".tabs button[data-tab]")) b.onclick = () => !b.disabled && setTab(b.dataset.tab);
function fillMonths() {
  const months = [...new Set(Object.values(arch?.stations || {}).flatMap((s) => s.months))].sort().reverse();
  const keep = $("month-sel").value;
  $("month-sel").innerHTML = months.map((m) => `<option value="${m}">${esc(monthLabel(m))}</option>`).join("");
  if (keep && months.includes(keep)) $("month-sel").value = keep;
  $("month-sel").onchange = () => { state.month = $("month-sel").value; refresh(true); };
  document.querySelector(".tabs button[data-tab=archive]").disabled = !months.length;
}

// ------------------------------------------------------------------ selection and language
async function selectStation(id) {
  state.station = id;
  const s = st();
  $("var-sel").innerHTML = (s?.vars || []).map((v) => `<option value="${v}" ${v === state.v ? "selected" : ""}>${esc(varName(v))}</option>`).join("");
  if (s && !s.vars.includes(state.v)) state.v = s.vars[0];
  renderStations(); renderEvents(); renderMeta(); renderChart(); await renderRoses();
}
$("var-sel").onchange = (e) => { state.v = e.target.value; setSt(stationFeatures()); renderChart(); renderRoses(); };
$("period-sel").onchange = (e) => { state.period = e.target.value; renderRoses(); };
addEventListener("resize", () => renderChart());
function renderLang() {
  for (const b of document.querySelectorAll(".lang button")) b.setAttribute("aria-pressed", String(b.dataset.lang === getLang()));
  applyI18n();
  document.title = `${t("site")} – ${t("airTitle")}`;
  fillMonths(); renderLegend(); renderBanner(); drawTicks();
  if (state.timeline.length) show();
  if (state.station) selectStation(state.station);
}
for (const b of document.querySelectorAll(".lang button")) b.onclick = () => { setLang(b.dataset.lang); mapUI.relabel(); renderLang(); };
setLang(getLang());
if (innerWidth < 900) document.querySelector("details.layers").open = false;
applyI18n(); fillMonths(); renderLegend();
await setTab("live");
renderLang();
