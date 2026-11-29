// Pure functions shared by the web apps (no DOM). Tested with `node --test` (web/tests/).
// The 10 m risk rendering mirrors p3.indices.risk exactly (D20): integer bilinear FWI between
// 1 km cell centres, classified with the stored thresholds, then lut[fwiClass][susceptibility].

export const U8_NODATA = 255;
export const U16_NODATA = 65535;
// Burned confidence classes 1 high, 2 possible (p3.apps.burned CONF_PALETTE; PNG colours are baked in).
export const BURNED_CONF_COLOURS = ["rgb(165,0,38)", "rgb(253,174,97)"];

// ------------------------------------------------------------------ chunks (p3-chunk-1)

/** Decode a chunk: header JSON + ArrayBuffer -> {times, rows, cols, vars: {name: TypedArray}, flags}. */
/** Gunzip an ArrayBuffer if it starts with the gzip magic bytes (a .gz file served without
 * Content-Encoding, e.g. on GitHub Pages, D50); otherwise return it unchanged (already decoded). */
export async function gunzipIfNeeded(buf) {
  const b = new Uint8Array(buf, 0, Math.min(2, buf.byteLength));
  if (b.length < 2 || b[0] !== 0x1f || b[1] !== 0x8b) return buf;
  const stream = new Blob([buf]).stream().pipeThrough(new DecompressionStream("gzip"));
  return new Response(stream).arrayBuffer();
}

export function decodeChunk(header, buf) {
  const rows = header.grid.height, cols = header.grid.width, count = header.time.count;
  const n = rows * cols * count;
  const vars = {};
  for (const v of header.variables) {
    if (v.dtype === "uint8") vars[v.name] = new Uint8Array(buf, v.offset, n);
    else {
      // Uint16Array needs 2-byte alignment; offsets are even, but copy if the buffer is a view
      vars[v.name] = v.offset % 2 === 0 ? new Uint16Array(buf, v.offset, n)
        : new Uint16Array(buf.slice(v.offset, v.offset + 2 * n));
    }
  }
  const t0 = Date.parse(header.time.start);
  const step = (header.time.step_hours || 1) * 3600e3;
  const times = Array.from({ length: count }, (_, i) => t0 + i * step);
  const flags = {};
  for (const [k, idx] of Object.entries(header.flags || {})) {
    const a = new Uint8Array(count);
    for (const i of idx) a[i] = 1;
    flags[k] = a;
  }
  return { header, times, rows, cols, count, vars, flags };
}

/** Stored values (uint16, x10) of one variable for hour index t (a view, no copy). */
export function hourSlice(chunk, name, t) {
  const n = chunk.rows * chunk.cols;
  return chunk.vars[name].subarray(t * n, (t + 1) * n);
}

// ------------------------------------------------------------------ FWI classes and risk

/** FWI class 0..5 from a stored value scaled by `denom`; 255 for no data (v < 0). */
export function classQ(v, thr, denom = 1) {
  if (v < 0) return U8_NODATA;
  let c = 0;
  for (const t of thr) if (v >= t * denom) c++;
  return c;
}

/** Per pixel row (or column): padded block index and weight numerator over D = 2f. */
export function pixelAxis(nPx, f) {
  const k = new Int32Array(nPx), w = new Int32Array(nPx);
  for (let r = 0; r < nPx; r++) {
    const t = 2 * r + 1 + f;
    k[r] = Math.floor(t / (2 * f));
    w[r] = t % (2 * f);
  }
  return { k, w };
}

/** Stored 1 km field (Uint16, 65535 = no data) -> padded Int32 field (rows+2, cols+2), -1 = no data. */
export function padField(q, rows, cols) {
  const W = cols + 2, out = new Int32Array((rows + 2) * W);
  for (let i = 0; i < rows + 2; i++) {
    const si = Math.min(Math.max(i - 1, 0), rows - 1);
    for (let j = 0; j < cols + 2; j++) {
      const sj = Math.min(Math.max(j - 1, 0), cols - 1);
      const v = q[si * cols + sj];
      out[i * W + j] = v === U16_NODATA ? -1 : v;
    }
  }
  return out;
}

/** Interpolated value x D² at one pixel; -1 if a corner is missing. */
function interpAt(qp, W, ky, iy, kx, ix, D) {
  const o = ky * W + kx;
  const a = qp[o], b = qp[o + 1], c = qp[o + W], d = qp[o + W + 1];
  if (a < 0 || b < 0 || c < 0 || d < 0) return -1;
  return (D - iy) * ((D - ix) * a + ix * b) + iy * ((D - ix) * c + ix * d);
}

/**
 * Geometry helper for a (rows x cols) 1 km grid refined by f: pixel axes and block row/column ranges.
 */
export function makeGeometry(rows, cols, f) {
  const H = rows * f, Wpx = cols * f;
  const ry = pixelAxis(H, f), rx = pixelAxis(Wpx, f);
  const ranges = (ax, nBlocks) => {
    const start = new Int32Array(nBlocks + 1).fill(-1);
    for (let p = ax.k.length - 1; p >= 0; p--) start[ax.k[p]] = p;
    start[nBlocks] = ax.k.length;
    for (let b = nBlocks - 1; b >= 0; b--) if (start[b] < 0) start[b] = start[b + 1];
    return start;
  };
  return { rows, cols, f, H, W: Wpx, ry, rx, by: ranges(ry, rows + 1), bx: ranges(rx, cols + 1) };
}

// ------------------------------------------------------------------ smooth 10 m risk (D42)
// Same integer algorithm as p3.indices.risk: cubic B-spline FWI from the 1 km cell centres (weights summing
// to SPLINE_ONE per axis, outer cells repeated twice), then the published risk table (round(100 x expected
// risk class) per susceptibility class and stored FWI). Products stay below 2^53, so doubles are exact.

export const SPLINE_ONE = 4096;
const ONE2 = SPLINE_ONE * SPLINE_ONE;

/** Per pixel row (or column): first tap index into the 2-cell padded field and four integer weights. */
export function splineAxis(nPx, f) {
  const D = 2 * f, den = 6 * D ** 3;
  const k = new Int32Array(nPx), w = [0, 1, 2, 3].map(() => new Float64Array(nPx));
  const rnd = (W) => Math.floor((2 * W * SPLINE_ONE + den) / (2 * den));
  for (let r = 0; r < nPx; r++) {
    const num = 2 * r + 1 - f, kk = Math.floor(num / D), a = num - kk * D, b = D - a;
    const w0 = rnd(b ** 3), w3 = rnd(a ** 3), w2 = rnd(-3 * a ** 3 + 3 * a * a * D + 3 * a * D * D + D ** 3);
    k[r] = kk + 1;
    w[0][r] = w0; w[1][r] = SPLINE_ONE - w0 - w2 - w3; w[2][r] = w2; w[3][r] = w3;
  }
  return { k, w };
}

function splineAxes(geom) {
  if (!geom.sy) { geom.sy = splineAxis(geom.H, geom.f); geom.sx = splineAxis(geom.W, geom.f); }
  return geom;
}

/** Vertical pass: per pixel row, weighted sums over the padded columns (+ no-data tap counts). */
function splineRows(q, geom) {
  const { rows, cols, H } = splineAxes(geom);
  const PW = cols + 4, val = new Float64Array((rows + 4) * PW), bad = new Uint8Array((rows + 4) * PW);
  for (let i = 0; i < rows + 4; i++) {
    const si = Math.min(Math.max(i - 2, 0), rows - 1);
    for (let j = 0; j < PW; j++) {
      const v = q[si * cols + Math.min(Math.max(j - 2, 0), cols - 1)];
      if (v === U16_NODATA) bad[i * PW + j] = 1; else val[i * PW + j] = v;
    }
  }
  const tmp = new Float64Array(H * PW), nb = new Uint8Array(H * PW);
  const { k, w } = geom.sy;
  for (let r = 0; r < H; r++) {
    const o = k[r] * PW, w0 = w[0][r], w1 = w[1][r], w2 = w[2][r], w3 = w[3][r];
    for (let j = 0; j < PW; j++) {
      const p = o + j;
      tmp[r * PW + j] = w0 * val[p] + w1 * val[p + PW] + w2 * val[p + 2 * PW] + w3 * val[p + 3 * PW];
      nb[r * PW + j] = bad[p] | bad[p + PW] | bad[p + 2 * PW] | bad[p + 3 * PW];
    }
  }
  return { tmp, nb, PW };
}

/** Stored FWI at pixel (r, c) from the row pass; -1 = no data. */
function splineAt(R, sx, r, c) {
  const o = r * R.PW + sx.k[c];
  if (R.nb[o] | R.nb[o + 1] | R.nb[o + 2] | R.nb[o + 3]) return -1;
  const v = sx.w[0][c] * R.tmp[o] + sx.w[1][c] * R.tmp[o + 1] + sx.w[2][c] * R.tmp[o + 2] + sx.w[3][c] * R.tmp[o + 3];
  return Math.floor(v / ONE2);
}

/** Risk table as published (risk_matrix.json risk_table) or, without it, the step rule from thresholds. */
export function riskTable(riskm, thr, n = 1500) {
  if (riskm && riskm.risk_table) return riskm.risk_table.values.map((row) => Int32Array.from(row));
  const lut = riskm ? riskm.lut : [0, 1, 2, 3, 4, 5].map((k) => Array(6).fill(k));
  return [0, 1, 2, 3, 4, 5].map((s) => Int32Array.from({ length: n + 1 }, (_, q) => 100 * lut[classQ(q, thr)][s]));
}

const clsOf = (rho) => Math.floor((rho + 50) / 100);

/** Colour per risk value 0..500 (x100): RGB blend of adjacent class colours. */
export function blendTable(colours, alpha = 1) {
  const n = colours.length - 1, out = new Uint32Array(n * 100 + 1);
  const rgb = colours.map((h) => { const v = parseInt(h.slice(1), 16); return [(v >> 16) & 255, (v >> 8) & 255, v & 255]; });
  const a = Math.round(alpha * 255);
  for (let i = 0; i <= n * 100; i++) {
    const k = Math.min(n - 1, Math.floor(i / 100)), w = (i - k * 100) / 100;
    const c = [0, 1, 2].map((j) => Math.round(rgb[k][j] + w * (rgb[k + 1][j] - rgb[k][j])));
    out[i] = ((a << 24) | (c[2] << 16) | (c[1] << 8) | c[0]) >>> 0;
  }
  return out;
}

/**
 * Risk classes (or FWI classes when `sus` is null: table row 0, the unrated = FWI column) for one hour on
 * the 10 m grid. q: stored FWI (rows*cols, Uint16). Returns Uint8Array(H*W), 255 = no data. With `paint`
 * ({colours, out32, unratedAlpha, mask, sel}) it also colours each pixel by its continuous risk value.
 */
export function riskClasses(q, geom, sus, table, out, paint = null) {
  const { H, W } = splineAxes(geom);
  const R = splineRows(q, geom), sx = geom.sx, nq = table[0].length - 1;
  out = out || new Uint8Array(H * W);
  let full = null, faint = null;
  if (paint) { full = blendTable(paint.colours, 1); faint = blendTable(paint.colours, paint.unratedAlpha ?? 0.45); }
  const mask = paint?.mask, sel = paint?.sel, o32 = paint?.out32;
  for (let r = 0; r < H; r++) {
    const row = r * W;
    for (let c = 0; c < W; c++) {
      const p = row + c, s = sus ? sus[p] : 0;
      const v = s > 5 ? -1 : splineAt(R, sx, r, c);
      if (v < 0) { out[p] = U8_NODATA; if (o32) o32[p] = 0; continue; }
      const rho = table[s][v < nq ? v : nq], k = clsOf(rho);
      out[p] = k;
      if (!o32) continue;
      if ((mask && !mask[p]) || (sel && !(sel[k] || (sus && s === 0 && sel[6])))) { o32[p] = 0; continue; }
      o32[p] = sus && s === 0 ? faint[rho] : full[rho];
    }
  }
  return out;
}

/** Interpolated FWI (real units, B-spline as in the risk map) at pixel (r, c); NaN if missing. */
export function fwiAt(q, geom, r, c) {
  const R = splineRows(q, geom);
  const v = splineAt(R, geom.sx, r, c);
  return v < 0 ? NaN : v / 10;
}

// ------------------------------------------------------------------ colours

/** "#rrggbb" + alpha 0..1 -> packed little-endian RGBA (for a Uint32Array view on ImageData). */
export function packRGBA(hex, alpha = 1) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return ((Math.round(alpha * 255) << 24) | (b << 16) | (g << 8) | r) >>> 0;
}

/**
 * Paint classes into a Uint32 RGBA view. Pixels with susceptibility 0 (unrated: risk = FWI class) are
 * drawn faded at `unratedAlpha` (no hatching).
 */
export function paint(classes, colours, out32, W, sus = null, unratedAlpha = 0.45, mask = null, sel = null) {
  // sel (D38, legend selection): null = all classes; else flags per class 0..5 and [6] = unrated ("no data")
  const full = colours.map((h) => packRGBA(h, 1));
  const faint = colours.map((h) => packRGBA(h, unratedAlpha));
  for (let p = 0; p < classes.length; p++) {
    const k = classes[p];
    const unrated = sus && sus[p] === 0;
    if (k > 5 || (mask && !mask[p]) || (sel && !(sel[k] || (unrated && sel[6])))) out32[p] = 0;
    else out32[p] = unrated ? faint[k] : full[k];
  }
  return out32;
}

// ------------------------------------------------------------------ projection (EPSG:32634)

const A = 6378137.0, F = 1 / 298.257223563, K0 = 0.9996;

/** WGS84 lon/lat (deg) -> UTM (x, y) for a northern zone (Snyder 1987, series to e'^8; < 1 mm in zone). */
export function lonLatToUtm(lon, lat, zone = 34) {
  const e2 = F * (2 - F), ep2 = e2 / (1 - e2);
  const phi = (lat * Math.PI) / 180, lam = (lon * Math.PI) / 180;
  const lam0 = (((zone - 1) * 6 - 180 + 3) * Math.PI) / 180;
  const N = A / Math.sqrt(1 - e2 * Math.sin(phi) ** 2);
  const T = Math.tan(phi) ** 2, C = ep2 * Math.cos(phi) ** 2, Aa = Math.cos(phi) * (lam - lam0);
  const e4 = e2 * e2, e6 = e4 * e2;
  const M = A * ((1 - e2 / 4 - (3 * e4) / 64 - (5 * e6) / 256) * phi
    - ((3 * e2) / 8 + (3 * e4) / 32 + (45 * e6) / 1024) * Math.sin(2 * phi)
    + ((15 * e4) / 256 + (45 * e6) / 1024) * Math.sin(4 * phi)
    - ((35 * e6) / 3072) * Math.sin(6 * phi));
  const x = K0 * N * (Aa + ((1 - T + C) * Aa ** 3) / 6 + ((5 - 18 * T + T * T + 72 * C - 58 * ep2) * Aa ** 5) / 120) + 500000;
  const y = K0 * (M + N * Math.tan(phi) * (Aa ** 2 / 2 + ((5 - T + 9 * C + 4 * C * C) * Aa ** 4) / 24
    + ((61 - 58 * T + T * T + 600 * C - 330 * ep2) * Aa ** 6) / 720));
  return [x, y];
}

/** Grid (from grid/grid_*.json) pixel {r, c} at lon/lat, or null outside. */
export function pixelAt(grid, lon, lat) {
  const [x, y] = lonLatToUtm(lon, lat);
  const [minx, , , maxy] = grid.bounds;
  const c = Math.floor((x - minx) / grid.res), r = Math.floor((maxy - y) / grid.res);
  return r >= 0 && c >= 0 && r < grid.height && c < grid.width ? { r, c, x, y } : null;
}

// ------------------------------------------------------------------ time

export const isoHour = (ms) => new Date(ms).toISOString().slice(0, 13) + ":00Z";
export const floorHour = (ms) => Math.floor(ms / 3600e3) * 3600e3;

// ------------------------------------------------------------------ GeoTIFF (uint8 palette, EPSG:32634)

/**
 * Minimal single-strip GeoTIFF: uint8, palette colour map, PixelIsArea, EPSG:32634, nodata 255.
 * grid: {bounds:[minx,miny,maxx,maxy], res, width, height}; colours: "#rrggbb" for classes 0..n.
 */
export function geoTiff(classes, grid, colours, epsg = 32634) {
  const w = grid.width, h = grid.height, nPix = w * h;
  const entries = [];
  const extra = [];
  let extraLen = 0;
  const addExtra = (bytes) => { const off = extraLen; extra.push(bytes); extraLen += bytes.length; return off; };
  const shorts = (a) => { const b = new Uint8Array(a.length * 2); const dv = new DataView(b.buffer); a.forEach((v, i) => dv.setUint16(i * 2, v, true)); return b; };
  const doubles = (a) => { const b = new Uint8Array(a.length * 8); const dv = new DataView(b.buffer); a.forEach((v, i) => dv.setFloat64(i * 8, v, true)); return b; };
  const cmap = new Array(768).fill(0);
  colours.forEach((hex, i) => {
    const n = parseInt(hex.slice(1), 16);
    cmap[i] = ((n >> 16) & 255) * 257; cmap[256 + i] = ((n >> 8) & 255) * 257; cmap[512 + i] = (n & 255) * 257;
  });
  const [minx, , , maxy] = grid.bounds;
  // [tag, type, count, inline value | {extra bytes}]  types: 2 ASCII, 3 SHORT, 4 LONG, 12 DOUBLE
  const tags = [
    [256, 4, 1, w], [257, 4, 1, h], [258, 3, 1, 8], [259, 3, 1, 1], [262, 3, 1, 3],
    [273, 4, 1, "IMG"], [277, 3, 1, 1], [278, 4, 1, h], [279, 4, 1, nPix], [284, 3, 1, 1],
    [320, 3, 768, shorts(cmap)],
    [33550, 12, 3, doubles([grid.res, grid.res, 0])],
    [33922, 12, 6, doubles([0, 0, 0, minx, maxy, 0])],
    [34735, 3, 16, shorts([1, 1, 0, 3, 1024, 0, 1, 1, 1025, 0, 1, 1, 3072, 0, 1, epsg])],
    [42113, 2, 4, new Uint8Array([50, 53, 53, 0])], // "255\0"
  ];
  const ifdLen = 2 + tags.length * 12 + 4;
  const extraStart = 8 + ifdLen;
  for (const [tag, type, count, v] of tags) entries.push({ tag, type, count, v, off: v instanceof Uint8Array ? addExtra(v) : null });
  const imgOff = extraStart + extraLen + ((extraStart + extraLen) % 2);
  const buf = new Uint8Array(imgOff + nPix);
  const dv = new DataView(buf.buffer);
  buf.set([0x49, 0x49]); dv.setUint16(2, 42, true); dv.setUint32(4, 8, true);
  dv.setUint16(8, tags.length, true);
  entries.forEach((e, i) => {
    const o = 10 + i * 12;
    dv.setUint16(o, e.tag, true); dv.setUint16(o + 2, e.type, true); dv.setUint32(o + 4, e.count, true);
    if (e.v === "IMG") dv.setUint32(o + 8, imgOff, true);
    else if (e.off !== null) {
      if (e.v.length <= 4) buf.set(e.v, o + 8); else dv.setUint32(o + 8, extraStart + e.off, true);
    } else if (e.type === 3) dv.setUint16(o + 8, e.v, true);
    else dv.setUint32(o + 8, e.v, true);
  });
  dv.setUint32(10 + tags.length * 12, 0, true);
  let p = extraStart;
  for (const b of extra) { buf.set(b, p); p += b.length; }
  buf.set(classes, imgOff);
  return buf;
}

// ------------------------------------------------------------------ geometry

/** Point in a GeoJSON Polygon/MultiPolygon (even-odd over all rings, so holes are excluded). */
export function inPolygon(geometry, x, y) {
  const polys = geometry.type === "Polygon" ? [geometry.coordinates] : geometry.type === "MultiPolygon" ? geometry.coordinates : [];
  let inside = false;
  for (const poly of polys) for (const ring of poly) {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [xi, yi] = ring[i], [xj, yj] = ring[j];
      if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
    }
  }
  return inside;
}

/**
 * 1 for grid pixels whose centre lies inside any of the given features (even-odd per feature, so a ring's
 * hole stays out unless another feature covers it), else 0. Scanline fill in grid pixel space (D37: the
 * maps show the reserve and its 2 km ring only).
 */
export function zoneMask(fc, grid, keep = null) {
  const { width: W, height: H, res } = grid, [minx, , , maxy] = grid.bounds;
  const mask = new Uint8Array(W * H);
  for (const ft of fc?.features || []) {
    if (keep && !keep.includes(ft.properties?.zone)) continue;
    const g = ft.geometry, polys = g.type === "Polygon" ? [g.coordinates] : g.type === "MultiPolygon" ? g.coordinates : [];
    const edges = [];
    for (const poly of polys) for (const ring of poly) {
      const pts = ring.map(([lon, lat]) => { const [x, y] = lonLatToUtm(lon, lat); return [(x - minx) / res, (maxy - y) / res]; });
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) if (pts[i][1] !== pts[j][1]) edges.push([pts[j], pts[i]]);
    }
    const xs = [];
    for (let r = 0; r < H; r++) {
      const yc = r + 0.5;
      xs.length = 0;
      for (const [[x0, y0], [x1, y1]] of edges) if ((y0 > yc) !== (y1 > yc)) xs.push(x0 + ((yc - y0) * (x1 - x0)) / (y1 - y0));
      xs.sort((a, b) => a - b);
      for (let k = 0; k + 1 < xs.length; k += 2) {
        const c0 = Math.max(0, Math.ceil(xs[k] - 0.5)), c1 = Math.min(W - 1, Math.ceil(xs[k + 1] - 0.5) - 1);
        if (c1 >= c0) mask.fill(1, r * W + c0, r * W + c1 + 1);
      }
    }
  }
  return mask;
}

// ------------------------------------------------------------------ fire season check (D35)

/** The highest risk level that still separates areas: covers more than 2 % and less than 90 % of the reserve
 * (on extreme days the whole reserve is >= high). `cap`: [{ge, area_share, burned_share}] from season.json. */
export function informativeCapture(cap) {
  return [...(cap || [])].reverse().find((c) => c.area_share > 0.02 && c.area_share < 0.9);
}

/** Day number (days since baseDate + 1) of the UTC date of `ms`, as in fire/burned/<date>/dob.tif. */
export function dayNumber(ms, baseDate) {
  const d = Date.parse(`${new Date(ms).toISOString().slice(0, 10)}T00:00:00Z`);
  return Math.round((d - Date.parse(`${baseDate}T00:00:00Z`)) / 864e5) + 1;
}
