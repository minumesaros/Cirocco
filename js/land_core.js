// Land degradation (app 3) and sensitivity (app 4) helpers (pure functions, tested in web/tests/land.test.mjs).

// SDG 15.3.1 codes: 0 not assessed, 1 degraded, 2 stable, 3 improved (p3.apps.degradation).
export const SDG_COLOURS = { 0: "#bdbdbd", 1: "#c81e1e", 2: "#ebe1c8", 3: "#28823c" };
export const SDG_KEYS = { 0: "not_assessed", 1: "degraded", 2: "stable", 3: "improved" };
// ESAI classes 1-8 = N, P, F1, F2, F3, C1, C2, C3 (p3.apps.sensitivity palette).
export const ESAI_COLOURS = ["#1a9641", "#a6d96a", "#ffffbf", "#fee08b", "#fdae61", "#f46d43", "#d73027", "#a50026"];

export const sdgColour = (c) => SDG_COLOURS[c] ?? SDG_COLOURS[0];
export const esaiColour = (k) => (k >= 1 && k <= 8 ? ESAI_COLOURS[k - 1] : "#bdbdbd");

// Rows [name, ha, share] of one zone's class areas, in the given order, shares of the assessed total
// (keys in `skip` are listed but left out of the total).
export function areaRows(areas, order, skip = []) {
  if (!areas || typeof areas !== "object") return [];
  const total = order.filter((k) => !skip.includes(k)).reduce((s, k) => s + (areas[k] || 0), 0);
  return order.map((k) => [k, areas[k] ?? 0, skip.includes(k) || !total ? null : (areas[k] || 0) / total]);
}

// Layer -> which page section it belongs to ("degradation" or "sensitivity").
export const LAYERS = { sdg: "degradation", productivity: "degradation", esai: "sensitivity", vegtype: "vegetation" };
export function initialLayer(hash) {
  const h = (hash || "").replace("#", "");
  return h === "sensitivity" ? "esai" : h === "vegetation" ? "vegtype" : h === "degradation" || !h ? "sdg" : LAYERS[h] ? h : "sdg";
}

// Vegetation types (D34, p3.apps.vegtype): 1-10 + 11 burned 2026 (post-fire map).
export const VEG_COLOURS = { 1: "#1b5e20", 2: "#7cb342", 3: "#388e3c", 4: "#26a69a", 5: "#afb42b", 6: "#e6d278", 7: "#ffecb3",
  8: "#787878", 9: "#d7ccc8", 10: "#4285f4", 11: "#3c1414" };
export const vegColour = (k) => VEG_COLOURS[k] ?? "#bdbdbd";
// i18n key of the vegetation card title for a variant.
export const vegTitleKey = (variant) => (variant === "postfire" ? "vegTitlePostfire" : "vegTitle");
// Survey stand types (config/land.yml stands.types) in code order; unknown keys last, by name.
export const STAND_ORDER = ["conifer", "black_locust", "broadleaf", "riparian", "shrub", "non_forest_unit"];
export function sortStands(obj) {
  const rank = (k) => { const i = STAND_ORDER.indexOf(k); return i < 0 ? STAND_ORDER.length : i; };
  return Object.entries(obj || {}).sort(([a], [b]) => rank(a) - rank(b) || a.localeCompare(b));
}

// Generic variant list: `variants` {key: {layer, ...}} in `order`; `fallback` when the JSON has none.
export function listVariants(variants, order, fallback) {
  const v = variants || fallback;
  return order.filter((k) => v && v[k]).map((k) => ({ key: k, ...v[k] }));
}
export const ESAI_ORDER = ["embedding", "worldcover", "postfire"];
export function esaiVariants(sens) {
  if (!sens) return [];
  const main = sens.main || "worldcover";
  return listVariants(sens.variants, main === "embedding" ? ESAI_ORDER : ["worldcover"], { [main]: { layer: "land/esai" } });
}
export function vegVariants(veg) {
  return veg ? [{ key: "baseline", layer: "land/vegtype" }, { key: "postfire", layer: "land/vegtype_postfire" }] : [];
}
export const pick = (list, key) => list.find((v) => v.key === key) || list[0];

// SDG variants (D33): "confirmed" (CCI changes checked against Landsat, GPG matrix; main), "default" (CCI as
// published), "site" (confirmed, sand-steppe matrix). Older degradation.json without `variants` -> main only.
export const VARIANT_ORDER = ["confirmed", "default", "site"];
export function variantList(deg) {
  const v = deg?.variants || { confirmed: { layer: "land/sdg", areas: "sdg" } };
  return VARIANT_ORDER.filter((k) => v[k]).map((k) => ({ key: k, ...v[k] }));
}
export function variantInfo(deg, key) {
  const l = variantList(deg);
  return l.find((v) => v.key === key) || l[0];
}
