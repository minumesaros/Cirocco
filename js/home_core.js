// Front page helpers (D47): static map projection, short outlook, latest sensor values. Tested in web/tests/home.test.mjs.

/** Affine lon/lat -> pixel from image corners [NW, NE, SE, SW] (lon, lat) and the image size (w × h). */
export function affineFromCorners(corners, w, h) {
  const [nw, ne, , sw] = corners;
  // solve x = a·lon + b·lat + c (and y likewise) through NW (0, 0), NE (w, 0), SW (0, h)
  const det = (ne[0] - nw[0]) * (sw[1] - nw[1]) - (sw[0] - nw[0]) * (ne[1] - nw[1]);
  const solve = (vNe, vSw) => {
    const a = (vNe * (sw[1] - nw[1]) - vSw * (ne[1] - nw[1])) / det;
    const b = ((ne[0] - nw[0]) * vSw - (sw[0] - nw[0]) * vNe) / det;
    return [a, b, -a * nw[0] - b * nw[1]];
  };
  const X = solve(w, 0), Y = solve(0, h);
  return (lon, lat) => [X[0] * lon + X[1] * lat + X[2], Y[0] * lon + Y[1] * lat + Y[2]];
}

/** SVG path "d" of a (Multi)Polygon geometry through `proj`. */
export function pathOf(geom, proj) {
  const polys = geom.type === "Polygon" ? [geom.coordinates] : geom.type === "MultiPolygon" ? geom.coordinates : [];
  return polys.flatMap((rings) => rings.map((r) => "M" + r.map(([x, y]) => proj(x, y).map((v) => v.toFixed(1)).join(",")).join("L") + "Z")).join("");
}

/** Local calendar date (YYYY-MM-DD) of epoch ms in a time zone. */
export const localDate = (ms, tz) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(ms);

/**
 * Daily fire outlook from the reserve forecast series (ts/fire/reserve.json "forecast": start, hourly fwi_max,
 * class_max): [{date, fwi, cls}] per local day from `fromDate` on, at most `days`.
 */
export function fireDaily(fc, stepH, tz, fromDate, days = 5) {
  if (!fc?.start || !fc.fwi_max) return [];
  const t0 = Date.parse(fc.start), by = new Map();
  fc.fwi_max.forEach((v, i) => {
    const d = localDate(t0 + i * stepH * 3600e3, tz);
    if (d < fromDate) return;
    const o = by.get(d) || { date: d, fwi: null, cls: null };
    if (v != null) o.fwi = Math.max(o.fwi ?? -Infinity, v);
    const c = fc.class_max?.[i];
    if (c != null) o.cls = Math.max(o.cls ?? -Infinity, c);
    by.set(d, o);
  });
  return [...by.values()].slice(0, days);
}

/** Daily precipitation [{date, p}] from the drought series (dates, p) from `fromDate` on, at most `days`. */
export function rainDaily(ser, fromDate, days = 5) {
  if (!ser?.dates) return [];
  return ser.dates.map((d, i) => ({ date: d, p: ser.p?.[i] ?? null })).filter((o) => o.date >= fromDate).slice(0, days);
}

/** Latest non-null value of each key in a station series {time, key: [...]}, not older than maxAgeH: {key: {v, t}}. */
export function latestValues(ser, keys, nowMs, maxAgeH = 3) {
  const out = {};
  if (!ser?.time) return out;
  for (const k of keys) {
    const a = ser[k];
    if (!a) continue;
    for (let i = a.length - 1; i >= 0; i--) {
      if (a[i] == null) continue;
      const t = Date.parse(ser.time[i]);
      if (nowMs - t <= maxAgeH * 3600e3) out[k] = { v: a[i], t };
      break;
    }
  }
  return out;
}

/** Vector-mean wind per local day at one point: [{date, speed, dirFrom}] (u/v samples [{t, u, v}]). */
export function windDaily(samples, tz, fromDate, days = 5) {
  const by = new Map();
  for (const { t, u, v } of samples) {
    const d = localDate(t, tz);
    if (d < fromDate) continue;
    const o = by.get(d) || { date: d, u: 0, v: 0, s: 0, n: 0 };
    o.u += u; o.v += v; o.s += Math.hypot(u, v); o.n++;
    by.set(d, o);
  }
  return [...by.values()].slice(0, days).map((o) => ({ date: o.date, speed: o.s / o.n,
    dirFrom: (Math.atan2(-o.u, -o.v) * 180 / Math.PI + 360) % 360 }));
}

// ---------------------------------------------------------------- weather pictograms (D48)
/**
 * Pictogram code: "clear" | "partly" | "cloudy" | "rain" | "snow". Cloudiness from total cloud cover (tcc 0-1)
 * or, without it, from the daily clearness Rs/Rso (0.9 clear … 0.3 overcast; TODO verify the mapping).
 * `wet` mm makes it rain (snow when t <= 0.5 °C).
 */
export function wxCode({ tcc = null, clear = null, tp = null, t = null }, wet = 1) {
  if (tp != null && tp >= wet) return t != null && t <= 0.5 ? "snow" : "rain";
  const cloud = tcc != null ? tcc : clear != null ? Math.min(1, Math.max(0, (0.9 - clear) / 0.6)) : null;
  if (cloud == null) return "partly";
  return cloud < 0.25 ? "clear" : cloud < 0.7 ? "partly" : "cloudy";
}
/** Index of the series row nearest to ms (times as ISO strings); -1 if empty. */
export function nearestIndex(times, ms) {
  let best = -1, bd = Infinity;
  times.forEach((s, i) => { const d = Math.abs(Date.parse(s) - ms); if (d < bd) { bd = d; best = i; } });
  return best;
}
/** Rows of a point series {time, …} with from <= time <= to (ms): {x: [unix s], cols…}. */
export function windowSeries(ser, from, to, cols) {
  const idx = ser.time.map((s, i) => [Date.parse(s), i]).filter(([ms]) => ms >= from && ms <= to);
  const out = { x: idx.map(([ms]) => ms / 1000) };
  for (const c of cols) out[c] = idx.map(([, i]) => ser[c]?.[i] ?? null);
  return out;
}
