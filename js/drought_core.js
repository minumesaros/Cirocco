// Drought app helpers (pure functions, unit-tested in web/tests/drought.test.mjs).

// CDI-like classes (D27): 0 none, 1 watch, 2 warning, 3 alert; -1 / 255 no data; 254 burned 2026.
export const CLASS_COLOURS = ["#e8e3dc", "#ffe600", "#ff8c00", "#c81e1e"];
export const NO_DATA = "#bdbdbd";
export const BURNED = "#5a5a5a";
export const SPEI_COLOURS = { 1: "#8c2d04", 3: "#ec7014", 6: "#2c7fb8" };

export function classColour(c) {
  if (c === 254) return BURNED;
  if (c === null || c === undefined || c < 0 || c > 3) return NO_DATA;
  return CLASS_COLOURS[c];
}

// SPEI categories (breaks of the SPI convention, commonly used with SPEI; TODO verify: not in the SPEC
// literature list): index into the i18n list speiCats.
export function speiCategory(v) {
  if (v === null || v === undefined || Number.isNaN(v)) return null;
  if (v <= -2) return 0;      // extremely dry
  if (v <= -1.5) return 1;    // severely dry
  if (v <= -1) return 2;      // moderately dry
  if (v < 1) return 3;        // near normal
  if (v < 1.5) return 4;      // moderately wet
  if (v < 2) return 5;        // very wet
  return 6;                   // extremely wet
}

// Indices of `dates` (YYYY-MM-DD) within the last `days` days before the last date (all if days is falsy).
export function lastDays(dates, days) {
  if (!days || !dates.length) return dates.map((_, i) => i);
  const end = Date.parse(dates[dates.length - 1]);
  const cut = end - days * 86400e3;
  const out = [];
  dates.forEach((d, i) => { if (Date.parse(d) > cut) out.push(i); });
  return out;
}

// Monthly totals of a daily series; months with missing days are null.
export function monthlyTotals(dates, values) {
  const acc = new Map();
  dates.forEach((d, i) => {
    const m = d.slice(0, 7);
    const a = acc.get(m) || { sum: 0, n: 0, missing: false };
    if (values[i] === null || values[i] === undefined) a.missing = true; else { a.sum += values[i]; a.n += 1; }
    acc.set(m, a);
  });
  return [...acc.entries()].map(([m, a]) => {
    const days = new Date(Date.UTC(+m.slice(0, 4), +m.slice(5, 7), 0)).getUTCDate();
    return { month: m, total: a.missing || a.n < days ? null : Math.round(a.sum * 10) / 10 };
  });
}

// Indices of `dates` (YYYY-MM-DD) with from <= date <= to (either bound may be null).
export function between(dates, from, to) {
  const out = [];
  dates.forEach((d, i) => { if ((!from || d >= from) && (!to || d <= to)) out.push(i); });
  return out;
}

// Sum of values[i - n + 1 .. i]; null if fewer than n values or any is missing.
export function trailingSum(values, i, n) {
  if (i < n - 1) return null;
  let s = 0;
  for (let k = i - n + 1; k <= i; k++) { if (values[k] === null || values[k] === undefined) return null; s += values[k]; }
  return s;
}

// NDVI anomaly PNG palette (mirror of p3.apps.drought_ndvi.z_palette: index 1..200 = z −3..+3, brown–white–green)
// and the legend bins the map can pick (D46).
export function ndviZPalette() {
  const out = [];
  for (let i = 1; i <= 200; i++) {
    const z = ((i - 100.5) / 100) * 3, t = Math.min(Math.abs(z) / 3, 1);
    const c = z < 0 ? [Math.trunc(255 - t * 115), Math.trunc(255 - t * 174), Math.trunc(255 - t * 245)]
      : [Math.trunc(255 - t * 255), Math.trunc(255 - t * 135), Math.trunc(255 - t * 255)];
    out.push([...c, z]);
  }
  return out;
}
export const NDVI_BINS = [-Infinity, -2, -1, 1, 2, Infinity];   // z bins: ≤ −2, −2…−1, −1…+1, +1…+2, ≥ +2
export function zBin(z, edges = NDVI_BINS) {
  for (let k = 1; k < edges.length; k++) if (z < edges[k]) return k - 1;
  return edges.length - 2;
}
/** Palette entries [[r, g, b, bin]] for legend.nearestClassifier. */
export const ndviBinEntries = () => ndviZPalette().map(([r, g, b, z]) => [r, g, b, zBin(z)]);
/** Mid colour of each bin (legend swatches). */
export const ndviBinColour = (k) => { const p = ndviZPalette(); const z = [-2.6, -1.5, 0, 1.5, 2.6][k]; const [r, g, b] = p[Math.min(199, Math.max(0, Math.round(z / 3 * 100 + 100.5) - 1))]; return `rgb(${r},${g},${b})`; };
