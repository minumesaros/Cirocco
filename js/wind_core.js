// Wind field helpers (pure, tested in web/tests): wind/live.json from p3.apps.wind (D36).
// Grid: cell centres lon0 + i*dlon, lat0 - j*dlat (north row first); u, v stored x10 (0.1 m/s).

/** Decoded field: {grid, times (ms), kind, u: [Float32Array], v: [Float32Array]} in m/s. */
export function decodeWind(w) {
  const s = w.scale ?? 0.1;
  return { grid: w.grid, times: w.times.map((x) => Date.parse(x)), kind: w.kind, run_time: w.run_time,
    u: w.u.map((a) => Float32Array.from(a, (x) => x * s)), v: w.v.map((a) => Float32Array.from(a, (x) => x * s)) };
}

/** Frame at time ms, linear in time between the bracketing frames (held at the ends); null if no frames. */
export function frameAt(f, ms) {
  const n = f.times.length;
  if (!n) return null;
  if (ms <= f.times[0]) return { u: f.u[0], v: f.v[0] };
  if (ms >= f.times[n - 1]) return { u: f.u[n - 1], v: f.v[n - 1] };
  let k = 1;
  while (f.times[k] < ms) k++;
  const a = (ms - f.times[k - 1]) / (f.times[k] - f.times[k - 1]);
  const mix = (A, B) => Float32Array.from(A, (x, i) => x + a * (B[i] - x));
  return { u: mix(f.u[k - 1], f.u[k]), v: mix(f.v[k - 1], f.v[k]) };
}

/** [u, v] (m/s) at lon/lat, bilinear between cell centres; null outside the centres' hull. */
export function sample(grid, frame, lon, lat) {
  const x = (lon - grid.lon0) / grid.dlon, y = (grid.lat0 - lat) / grid.dlat;
  if (!(x >= 0 && y >= 0 && x <= grid.nx - 1 && y <= grid.ny - 1)) return null;
  const i = Math.min(Math.floor(x), grid.nx - 2), j = Math.min(Math.floor(y), grid.ny - 2);
  const fx = x - i, fy = y - j, o = j * grid.nx + i, W = grid.nx;
  const bl = (a) => (1 - fy) * ((1 - fx) * a[o] + fx * a[o + 1]) + fy * ((1 - fx) * a[o + W] + fx * a[o + W + 1]);
  return [bl(frame.u), bl(frame.v)];
}

/** Meteorological direction the wind blows FROM, degrees 0..360 (0 = from north). */
export const directionFrom = (u, v) => (Math.atan2(-u, -v) * 180 / Math.PI + 360) % 360;

/** Compass point (16 sectors) for a direction in degrees, from a list of 16 names starting at N. */
export const compass = (deg, names) => names[Math.round(deg / 22.5) % 16];

// Wind-speed ramp (m/s), blue -> green -> yellow -> red -> purple.
export const SPEED_STOPS = [[0, "#5e6fb4"], [2, "#3aa0c8"], [4, "#4bb88a"], [6, "#9cc74b"], [8, "#e2c33a"], [11, "#e8893b"], [14, "#d24b3e"], [18, "#a22b63"]];

/** [r, g, b] for a speed, linear between SPEED_STOPS. */
export function speedRGB(s, stops = SPEED_STOPS) {
  const rgb = (h) => [1, 3, 5].map((k) => parseInt(h.slice(k, k + 2), 16));
  if (s <= stops[0][0]) return rgb(stops[0][1]);
  for (let k = 1; k < stops.length; k++) {
    if (s <= stops[k][0]) {
      const a = (s - stops[k - 1][0]) / (stops[k][0] - stops[k - 1][0]);
      const p = rgb(stops[k - 1][1]), q = rgb(stops[k][1]);
      return p.map((x, i) => Math.round(x + a * (q[i] - x)));
    }
  }
  return rgb(stops.at(-1)[1]);
}

/** Image corners (TL, TR, BR, BL) of a raster with one pixel per cell centre. */
export function gridCorners(g) {
  const w = g.lon0 - g.dlon / 2, e = g.lon0 + (g.nx - 0.5) * g.dlon, n = g.lat0 + g.dlat / 2, s = g.lat0 - (g.ny - 0.5) * g.dlat;
  return [[w, n], [e, n], [e, s], [w, s]];
}

// Speed classes the legend can pick (D46): edges in m/s, the last class open.
export const SPEED_BINS = [0, 2, 4, 6, 8, 11, 14];
export function speedBin(s, edges = SPEED_BINS) {
  let k = 0;
  for (let i = 1; i < edges.length; i++) if (s >= edges[i]) k = i;
  return k;
}
