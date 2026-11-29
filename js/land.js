// Land degradation (app 3, SDG 15.3.1) and land sensitivity (app 4, MEDALUS ESAI): WP8, D31. Static layers, yearly.
import * as L from "./land_core.js";
import { createMap, boundsOf, geojsonPoints } from "./mapui.js";
import * as G from "./legend.js";
import { t, setLang, getLang, applyI18n, locale } from "./i18n.js";

const $ = (id) => document.getElementById(id);
async function getJSON(u, optional = false) {
  const r = await fetch(u, { cache: "no-cache" });
  if (!r.ok) { if (optional) return null; throw new Error(`${u}: HTTP ${r.status}`); }
  return r.json();
}
const cfg = await getJSON("apps/land.json");
const url = (k) => new URL(cfg.data + k, document.baseURI).href;   // absolute: MapLibre workers need it; "data/" works at / and under a subpath (D50)
const [deg, sens, veg, stands, grid10, zones] = await Promise.all([getJSON(url("land/degradation.json"), true), getJSON(url("land/sensitivity.json"), true),
  getJSON(url("land/vegtype.json"), true), getJSON(url("land/stands.json"), true),
  getJSON(url("grid/grid_10m.json")), getJSON(url("grid/zones_lonlat.geojson"), true)]);
const state = { layer: L.initialLayer(location.hash), zone: "reserve", variant: "confirmed", esai: sens?.variants?.postfire ? "postfire" : sens?.main || "worldcover", veg: veg ? "postfire" : "baseline", year: 2026,
  sel: new Set(), opacity: cfg.opacity, zonesOn: true };   // after the 2026 fire first
const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
const nf = (d) => new Intl.NumberFormat(locale(), { maximumFractionDigits: d, minimumFractionDigits: d });
const fmt = (v, d = 0) => (v === null || v === undefined || Number.isNaN(v) ? "–" : nf(d).format(v));

const mapUI = await createMap(cfg, { t, attribution: "Land: CiROCCO Pilot 3 (Landsat, ESA WorldCover, SoilGrids, Copernicus DEM, ERA5-Land, Sentinel-2; vegetation types: AlphaEarth Foundations Satellite Embedding, produced by Google and Google DeepMind, CC-BY 4.0; VSUME forestry survey)", extent: zones ? boundsOf(geojsonPoints(zones)) : null });
const map = mapUI.map;
const ids = [];
const layerKey = (id) => (id === "sdg" ? L.variantInfo(deg, state.variant).layer : id === "esai" ? L.pick(L.esaiVariants(sens), state.esai)?.layer || "land/esai"
  : id === "vegtype" ? L.pick(L.vegVariants(veg), state.veg).layer : `land/${id}`);
const stamps = { sdg: deg?.generated, productivity: deg?.generated, esai: sens?.generated, vegtype: veg?.generated };
const pngUrl = (id) => url(`${layerKey(id)}.png?v=${encodeURIComponent(stamps[id] || "")}`);
// legend class picking (D46): the shown layer is served filtered to the picked classes
const filter = new G.ClassFilter();
const PALETTES = { sdg: [1, 2, 3].map((c) => [L.sdgColour(c), c]), productivity: [1, 2, 3].map((c) => [L.sdgColour(c), c]),
  esai: [1, 2, 3, 4, 5, 6, 7, 8].map((k) => [L.esaiColour(k), k]), vegtype: Object.keys(L.VEG_COLOURS).map((k) => [L.vegColour(+k), +k]) };
const classifiers = Object.fromEntries(Object.entries(PALETTES).map(([id, p]) => [id, G.nearestClassifier(p.map(([c, k]) => [...G.hexRGB(c), k]), 10)]));
let refreshSeq = 0;
async function refresh(id) {
  if (!map.getSource(id)) return;
  const sel = id === state.layer ? state.sel : new Set(), seq = ++refreshSeq;
  map.getCanvas().style.cursor = sel.size ? "progress" : "";
  const u = await filter.url(pngUrl(id), classifiers[id], sel);
  map.getCanvas().style.cursor = "";
  if (seq === refreshSeq || !sel.size) map.getSource(id).updateImage({ url: u, coordinates: grid10.corners_lonlat });
}
function setVariant(v) {
  state.variant = L.variantInfo(deg, v).key;
  refresh("sdg"); renderDeg(); renderDl();
}
function setEsai(v) { state.esai = L.pick(L.esaiVariants(sens), v).key; refresh("esai"); renderSens(); renderDl(); }
function setVeg(v) { state.veg = L.pick(L.vegVariants(veg), v).key; refresh("vegtype"); renderVeg(); renderLegend(); }
// Year (D45 archive): 2025 = before the 2026 fire, 2026 = after it (ESAI and vegetation types; SDG is one assessment).
function setYear(y) {
  state.year = y;
  const post = y >= 2026;
  state.esai = post ? "postfire" : (state.esai === "postfire" ? sens?.main || "worldcover" : state.esai);
  state.veg = post ? "postfire" : "baseline";
  refresh("esai"); refresh("vegtype");
  renderView(); renderSens(); renderVeg(); renderLegend(); renderDl();
}
function renderView() {
  $("zone-sel").innerHTML = ["reserve", "buffer"].map((z) => `<option value="${z}" ${z === state.zone ? "selected" : ""}>${esc(t(z))}</option>`).join("");
  const yearly = state.layer === "esai" || state.layer === "vegtype";
  $("year-row").hidden = !yearly;
  for (const b of document.querySelectorAll("[data-year]")) {
    b.textContent = t("yearLabels")[b.dataset.year]; b.setAttribute("aria-pressed", String(+b.dataset.year === state.year));
    b.onclick = () => setYear(+b.dataset.year);
  }
  $("year-note").textContent = yearly ? t("yearNote") : state.layer === "sdg" || state.layer === "productivity" ? t("sdgPeriodNote", deg?.window || []) : "";
  // one card per layer (degradation / sensitivity / vegetation); all of them without a layer
  const sec = L.LAYERS[state.layer];
  $("deg-card").hidden = !!sec && sec !== "degradation";
  $("sens-card").hidden = !!sec && sec !== "sensitivity";
  $("veg-card").hidden = !!sec && sec !== "vegetation";
}
$("zone-sel").onchange = (e) => { state.zone = e.target.value; renderDeg(); renderSens(); renderVeg(); };
for (const [id, have] of [["sdg", deg], ["productivity", deg], ["esai", sens], ["vegtype", veg]]) {
  if (!have) continue;
  map.addSource(id, { type: "image", url: pngUrl(id), coordinates: grid10.corners_lonlat });
  map.addLayer({ id, type: "raster", source: id, layout: { visibility: "none" }, paint: { "raster-resampling": "nearest", "raster-opacity": cfg.opacity } });
  ids.push(id);
}
if (zones) {
  map.addSource("zones", { type: "geojson", data: zones });
  map.addLayer({ id: "zones", type: "line", source: "zones", filter: ["==", ["get", "zone"], "reserve"], paint: { "line-color": "#593029", "line-width": 2 } });
}
const LAYER_LABELS = { sdg: "sdgLayer", productivity: "productivityLayer", esai: "esaiLayer", vegtype: "vegLayer" };
function renderLayerList() {
  $("layer-list").innerHTML = G.layerListHtml({ rasters: ids.map((id) => ({ key: id, label: t(LAYER_LABELS[id]) })), shown: state.layer,
    opacity: state.opacity, opacityLabel: t("opacity"), checks: zones ? [{ key: "zones", label: t("zones"), on: state.zonesOn }] : [] });
  G.bindLayerList($("layer-list"), {
    onRaster: (k) => {
      const prev = state.layer;
      state.layer = k;
      if (state.sel.size) { state.sel.clear(); if (ids.includes(prev)) refresh(prev); }
      if (k !== "none") history.replaceState(null, "", "#" + k);
      applyLayers();
    },
    onOpacity: (v) => { state.opacity = v; for (const id of ids) map.setPaintProperty(id, "raster-opacity", v); },
    onCheck: (k, on) => { if (k === "zones") { state.zonesOn = on; applyLayers(); } },
  });
}
function applyLayers() {
  for (const id of ids) map.setLayoutProperty(id, "visibility", state.layer === id ? "visible" : "none");
  if (map.getLayer("zones")) map.setLayoutProperty("zones", "visibility", state.zonesOn ? "visible" : "none");
  renderLegend(); renderView();
}

const SDG_ORDER = ["degraded", "stable", "improved", "not_assessed"];
function renderLegend() {
  let rows = [];
  if (state.layer === "sdg" || state.layer === "productivity") {
    rows = [1, 2, 3].map((c) => ({ key: c, colour: L.sdgColour(c), label: t("sdgClasses")[L.SDG_KEYS[c]] }));
  } else if (state.layer === "vegtype") {
    rows = Object.entries(veg?.classes || {}).filter(([k]) => state.veg === "postfire" || k !== "11")
      .map(([k, n]) => ({ key: k, colour: L.vegColour(+k), label: t("vegClasses")[n] || n }));
  } else if (state.layer === "esai") {
    rows = (sens?.classes ? Object.entries(sens.classes) : []).map(([k, n]) => ({ key: k, colour: L.esaiColour(+k), label: `${n} – ${t("esaiClasses")[n] || ""}` }));
  }
  if (!rows.length) { $("legend").innerHTML = ""; return; }
  $("legend").innerHTML = `<h3>${esc(t(LAYER_LABELS[state.layer]))}</h3>` + G.pickRowsHtml(rows, state.sel, { hint: t("legendPickHint"), note: t("legendPickNote") });
  G.bindPicks($("legend"), state.sel, () => { renderLegend(); refresh(state.layer); });
}

function areaTable(areas, order, names, skip = []) {
  const rows = L.areaRows(areas, order, skip);
  if (!rows.length) return `<p class="muted">${esc(typeof areas === "string" ? areas : "–")}</p>`;
  return `<table class="kv">${rows.map(([k, ha, sh]) => `<tr><th>${esc(names[k] || k)}</th><td>${fmt(ha)} ha${sh === null ? "" : ` · ${fmt(100 * sh, 1)} %`}</td></tr>`).join("")}</table>`;
}
function zoneSelect() {
  return `<label class="small">${esc(t("zone"))} <select class="zone-sel">${["reserve", "buffer"].map((z) => `<option value="${z}" ${z === state.zone ? "selected" : ""}>${esc(t(z))}</option>`).join("")}</select></label>`;
}
function renderDeg() {
  if (!deg) { $("deg-body").textContent = t("landNone"); return; }
  const z = state.zone, a = deg.areas_ha;
  const med = deg.reserve_median || {}, vi = L.variantInfo(deg, state.variant), vl = L.variantList(deg);
  const sfx = vi.key === "confirmed" ? "" : `_${vi.key}`, lc = a[`land_cover${sfx}`] ?? a.land_cover, soc = a[`soc${sfx}`] ?? a.soc;
  const cf = deg.lc_confirmation?.areas_ha?.[z];
  const vsel = vl.length > 1 ? `<label class="small">${esc(t("variant"))} <select class="variant-sel">${vl.map((v) => `<option value="${v.key}" ${v.key === vi.key ? "selected" : ""}>${esc(t("variants")[v.key] || v.key)}</option>`).join("")}</select></label>
    <p class="muted small">${esc(t("variantNote")[vi.key] || "")}</p>` : "";
  $("deg-body").innerHTML = `<h3 class="small">${esc(t("sdgLayer"))}</h3>${areaTable(a[vi.areas]?.[z], SDG_ORDER, t("sdgClasses"), ["not_assessed"])}
    <details class="more-in"><summary>${esc(t("moreAbout"))}</summary>${vsel}
    <table class="kv"><tr><th>${esc(t("productivityLayer"))}</th><td>${esc(t("assessed"))} (Landsat ${deg.window.join("–")})</td></tr>
    <tr><th>${esc(t("landCover"))}</th><td>${typeof lc === "string" ? esc(t("notAssessedLicence")) : `${esc(t("sdgClasses").degraded)} ${fmt(lc[z]?.degraded)} ha · ${esc(t("sdgClasses").improved)} ${fmt(lc[z]?.improved)} ha`}</td></tr>
    <tr><th>${esc(t("soc"))}</th><td>${typeof soc === "string" ? esc(t("notAssessedLicence")) : `${esc(t("sdgClasses").degraded)} ${fmt(soc[z]?.degraded)} ha · ${esc(t("sdgClasses").improved)} ${fmt(soc[z]?.improved)} ha`}</td></tr>
    ${cf ? `<tr><th>${esc(t("lcConfirmed"))}</th><td>${fmt(cf.confirmed)} / ${fmt(cf.confirmed + cf.rejected + cf.unchecked)} ha</td></tr>` : ""}
    <tr><th>${esc(t("trendZ"))}</th><td>${fmt(med.trend_z, 2)} · ${esc(t("senSlope"))} ${fmt(med.sen_slope_per_year, 4)}/${esc(t("yearUnit"))}</td></tr></table>
    ${a.sdg.burned_2026 ? `<p class="muted small">${esc(t("burnedNote"))}</p>` : ""}</details>`;
}
function selectFor(cls, list, cur, labels) {
  return list.length > 1 ? `<label class="small">${esc(t("variant"))} <select class="${cls}">${list.map((v) => `<option value="${v.key}" ${v.key === cur ? "selected" : ""}>${esc(labels[v.key] || v.key)}</option>`).join("")}</select></label>` : "";
}
function renderSens() {
  if (!sens) { $("sens-body").textContent = t("landNone"); return; }
  const z = state.zone, names = Object.values(sens.classes), m = sens.median[z] || {}, c = sens.climate || {};
  const vl = L.esaiVariants(sens), vi = L.pick(vl, state.esai), areas = sens.variants?.[vi.key]?.areas_ha || sens.areas_ha;
  const cmp = sens.embedding_vs_worldcover?.[z];
  const bt = sens.by_stand_type_reserve;
  const btRows = bt ? L.sortStands(bt).map(([k, v]) => `<tr><th>${esc(t("vegClasses")[k] || k)}</th><td>${fmt(v.ha)} ha · ESAI ${fmt(v[vi.key]?.esai_median, 3)} · C1–C3 ${fmt(100 * (v[vi.key]?.critical_share ?? NaN), 0)} %</td></tr>`).join("") : "";
  const vl25 = vl.filter((v) => v.key !== "postfire");
  $("sens-body").innerHTML = `${areaTable(areas[z], names, Object.fromEntries(names.map((n) => [n, `${n} – ${t("esaiClasses")[n] || ""}`])))}
    <p class="small">ESAI (${esc(t("median"))}): <b>${fmt(sens.variants?.[vi.key]?.median_esai?.[z] ?? m.esai, 3)}</b></p>
    <details class="more-in"><summary>${esc(t("moreAbout"))}</summary>
    ${state.year < 2026 ? selectFor("esai-sel", vl25, vi.key, t("esaiVariants")) : ""}
    <p class="muted small">${esc(t("esaiVariantNote")[vi.key] || "")}</p>
    ${cmp ? `<p class="small">${esc(t("esaiCompare"))}: ${fmt(100 * cmp.same_class)} % ${esc(t("same"))} · ${fmt(100 * cmp.higher)} % ${esc(t("higher"))} · ${fmt(100 * cmp.lower)} % ${esc(t("lower"))}</p>` : ""}
    ${btRows && z === "reserve" ? `<h3 class="small">${esc(t("byStandType"))}</h3><table class="kv">${btRows}</table>` : ""}
    <table class="kv"><tr><th>ESAI</th><td>${fmt(sens.variants?.[vi.key]?.median_esai?.[z] ?? m.esai, 3)}</td></tr>
    <tr><th>SQI · CQI</th><td>${fmt(m.sqi, 2)} · ${fmt(m.cqi, 2)}</td></tr>${vi.key === (sens.main || vi.key) ? `<tr><th>VQI · MQI</th><td>${fmt(m.vqi, 2)} · ${fmt(m.mqi, 2)}</td></tr>` : ""}
    <tr><th>${esc(t("climateNormal"))}</th><td>P ${fmt(c.p_mm)} mm · ETo ${fmt(c.pet_mm)} mm · P/ETo ${fmt(c.p_pet, 2)} (${(c.years || []).join("–")})</td></tr></table></details>`;
}
function renderVeg() {
  if (!veg) { $("veg-body").textContent = t("landNone"); return; }
  const h2 = document.querySelector("#veg-card h2");
  h2.dataset.i18n = L.vegTitleKey(state.veg); h2.textContent = t(h2.dataset.i18n);
  const z = state.zone, a = veg.areas_ha?.[state.veg]?.[z] || {}, acc = veg.accuracy_holdout || {};
  const order = Object.values(veg.classes).filter((n) => a[n]);
  const st = stands ? `<h3 class="small">${esc(t("standsTitle"))}</h3><table class="kv">${L.sortStands(stands.area_ha_by_type || {}).map(([k, v]) => `<tr><th>${esc(t("vegClasses")[k] || k)}</th><td>${fmt(v)} ha${stands.high_conf_burned_ha_by_type?.[k] ? ` · ${esc(t("burnedHc"))} ${fmt(stands.high_conf_burned_ha_by_type[k])} ha` : ""}</td></tr>`).join("")}</table>` : "";
  $("veg-body").innerHTML = `${areaTable(a, order, Object.fromEntries(order.map((n) => [n, t("vegClasses")[n] || n])))}
    <details class="more-in"><summary>${esc(t("moreAbout"))}</summary>
    <p class="small">${esc(t("vegAccuracy"))}: ${fmt(100 * acc.overall, 0)} % · kappa ${fmt(acc.kappa, 2)} · ${esc(t("surveyAgreement"))} ${fmt(100 * (veg.survey_agreement?.share ?? NaN), 0)} %</p>
    ${z === "reserve" ? st : ""}
    <p class="muted small">${esc(t("vegNote"))}</p></details>`;
}
function renderDl() {
  const dl = [...L.variantList(deg).map((v) => [`${v.layer}.tif`, `${t("sdgLayer")} – ${t("variants")[v.key] || v.key} (GeoTIFF 10 m)`]), ["land/productivity.tif", `${t("productivityLayer")} (GeoTIFF 10 m)`],
    ["land/trend_z.tif", `${t("trendZ")} (GeoTIFF 20 m)`], ["land/degradation.json", t("degTitle")],
    ...L.esaiVariants(sens).map((v) => [`${v.layer}.tif`, `${t("esaiLayer")} – ${t("esaiVariants")[v.key] || v.key} (GeoTIFF 10 m)`]),
    ...(veg ? [["land/vegtype.tif", `${t("vegLayer")} (GeoTIFF 10 m)`], ["land/vegtype_postfire.tif", `${t("vegLayer")} – ${t("vegVariants").postfire} (GeoTIFF 10 m)`], ["land/vegtype.json", t("vegTitle")]] : []), ["land/esai_value.tif", "ESAI (GeoTIFF, ×1000)"], ["land/sensitivity.json", t("sensTitle")]];
  $("dl-body").innerHTML = dl.map(([k, l]) => `<a href="${esc(url(k))}" target="_blank" rel="noopener">${esc(l)}</a>`).join("");
}
document.addEventListener("change", (e) => {
  if (e.target.classList?.contains("zone-sel")) { state.zone = e.target.value; renderDeg(); renderSens(); renderVeg(); }
  if (e.target.classList?.contains("variant-sel")) setVariant(e.target.value);
  if (e.target.classList?.contains("esai-sel")) setEsai(e.target.value);
  if (e.target.classList?.contains("veg-sel")) setVeg(e.target.value);
});

function renderAll() {
  applyI18n();
  for (const b of document.querySelectorAll("[data-lang]")) b.classList.toggle("on", b.dataset.lang === getLang());
  mapUI.setAttribution(t("landAttrib"));
  renderLayerList(); renderView(); renderDeg(); renderSens(); renderVeg(); renderDl(); renderLegend();
}
for (const b of document.querySelectorAll("[data-lang]")) b.onclick = () => { setLang(b.dataset.lang); mapUI.relabel(); renderAll(); };
addEventListener("hashchange", () => { const prev = state.layer; state.layer = L.initialLayer(location.hash); if (state.sel.size) { state.sel.clear(); refresh(prev); } renderLayerList(); applyLayers(); });
renderAll();
applyLayers();

// Collapse the layer panel on narrow screens (same rule as fire/air).
if (innerWidth < 900) document.querySelector("details.layers").open = false;

// Compact attribution starts expanded in MapLibre until the first drag; fold it on narrow screens (sources are in the map's i).
if (innerWidth < 900) map.once("idle", () => { if (document.querySelector(".maplibregl-ctrl-attrib.maplibregl-compact-show")) document.querySelector(".maplibregl-ctrl-attrib-button")?.click(); });
