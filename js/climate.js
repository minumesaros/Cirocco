// Climate tab helpers (WP3b): pure functions over fire/climate.json, tested in web/tests.
import { U16_NODATA } from "./core.js";

export const BASELINE = "baseline";

/** Period keys in display order: baseline first, then the future periods. */
export function periodKeys(cj) {
  return [BASELINE, ...Object.keys(cj.periods || {})];
}

/** {median, min, max} arrays (12 months, or one value for season_days) for scenario/period/metric. */
export function metricBand(cj, scenario, period, metric) {
  const e = period === BASELINE ? cj.ensemble?.baseline : cj.ensemble?.[scenario]?.[period];
  return e?.[metric] ?? null;
}

/** Uniform 1 km field of stored FWI (×10, uint16) so the 10 m risk renderer can be reused. */
export function uniformField(n, fwi) {
  const q = new Uint16Array(n);
  q.fill(fwi === null || fwi === undefined || Number.isNaN(fwi) ? U16_NODATA : Math.round(fwi * 10));
  return q;
}

/** Change of the ensemble median vs the baseline, per month (null where missing). */
export function deltaVsBaseline(cj, scenario, period, metric) {
  const a = metricBand(cj, scenario, period, metric)?.median;
  const b = metricBand(cj, scenario, BASELINE, metric)?.median;
  if (!a || !b) return null;
  return Array.isArray(a) ? a.map((v, i) => (v === null || b[i] === null ? null : v - b[i])) : a - b;
}
