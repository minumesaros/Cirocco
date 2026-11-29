// Portal system status (index.html): products whose newest manifest step is older than expected.
// Only products on a fixed schedule are checked (docker/crontab); hours allow for publication delays
// (IFS runs appear ~7-9 h after the run time, the daily drought job runs at 03:30 UTC).
export const MAX_AGE_H = { heartbeat: 3, air: 3, fire_forecast: 24, wind: 24, drought: 30, drought_ndvi: 30 };

/** {rows: [{name, steps, latest, ageH, stale}], stale: [names], scheduler: {latest, ageH, stale}} */
export function productStatus(manifest, nowMs, maxAge = MAX_AGE_H) {
  const age = (iso) => (iso ? (nowMs - Date.parse(iso)) / 3600e3 : Infinity);
  const one = (name, steps) => {
    const latest = steps.at(-1) ?? null, ageH = age(latest);
    return { name, steps: steps.length, latest, ageH, stale: name in maxAge && ageH > maxAge[name] };
  };
  const products = manifest?.products || {};
  const rows = Object.entries(products).filter(([k]) => k !== "heartbeat").sort(([a], [b]) => a.localeCompare(b)).map(([k, s]) => one(k, s));
  const hb = one("heartbeat", products.heartbeat || []);
  return { rows, stale: rows.filter((r) => r.stale).map((r) => r.name), scheduler: { latest: hb.latest, ageH: hb.ageH, stale: hb.stale } };
}
