// Air app helpers without DOM access (unit-tested in web/tests/air.test.mjs).

export const LEVEL_COLOURS = ["#33a02c", "#ff9900", "#e31a1c"];
export const NO_LEVEL = "#9e9e9e";
export const SPEED_COLOURS = ["#c6dbef", "#9ecae1", "#6baed6", "#3182bd", "#08519c"];

export const levelColour = (l) => (l === null || l === undefined || l < 0 ? NO_LEVEL : LEVEL_COLOURS[Math.min(l, LEVEL_COLOURS.length - 1)]);

/** Sector shift for a vane offset (raw - true, degrees): corrected[(i - k) mod n] = raw[i]. */
export function rotate(arr, offsetDeg, n = arr.length) {
  const k = Math.round((offsetDeg || 0) / (360 / n));
  const out = new Array(n);
  for (let i = 0; i < n; i++) out[(((i - k) % n) + n) % n] = arr[i];
  return out;
}

/** Wedge path for sector i of n between radii r0, r1 around (cx, cy); sector 0 centred on north. */
export function wedge(i, n, r0, r1, cx = 0, cy = 0) {
  const w = (2 * Math.PI) / n;
  const a0 = i * w - w / 2 - Math.PI / 2, a1 = a0 + w * 0.92;
  const p = (r, a) => `${(cx + r * Math.cos(a)).toFixed(2)},${(cy + r * Math.sin(a)).toFixed(2)}`;
  return `M${p(r0, a0)} L${p(r1, a0)} A${r1},${r1} 0 0 1 ${p(r1, a1)} L${p(r0, a1)} A${r0},${r0} 0 0 0 ${p(r0, a0)} Z`;
}

const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

function frame(R, max, unit, labels) {
  let s = "";
  for (const f of [0.25, 0.5, 0.75, 1]) s += `<circle r="${(R * f).toFixed(1)}" fill="none" stroke="#d8d0c9" stroke-width="0.6"/>`;
  s += `<text x="2" y="${(-R - 2).toFixed(1)}" font-size="8" fill="#6b625c">${esc(labels.N)}</text>`;
  s += `<text x="${(R * 0.72).toFixed(1)}" y="${(-R * 0.72).toFixed(1)}" font-size="7" fill="#6b625c">${esc(max)} ${esc(unit)}</text>`;
  return s;
}

/** Wind rose: stacked % per sector and speed bin. */
export function windRoseSVG(rose, { offset = 0, size = 150, labels = { N: "N" } } = {}) {
  const n = rose.freq_pct.length, R = size / 2 - 12;
  const freq = rotate(rose.freq_pct, offset, n);
  const tot = freq.map((r) => r.reduce((a, b) => a + b, 0));
  const max = Math.max(1, Math.ceil(Math.max(...tot) / 5) * 5);
  let s = frame(R, max, "%", labels);
  freq.forEach((bins, i) => {
    let acc = 0;
    bins.forEach((v, b) => {
      if (!v) return;
      const r0 = (acc / max) * R, r1 = ((acc + v) / max) * R;
      s += `<path d="${wedge(i, n, r0, r1)}" fill="${SPEED_COLOURS[b] || SPEED_COLOURS.at(-1)}"><title>${v.toFixed(1)} %</title></path>`;
      acc += v;
    });
  });
  return `<svg viewBox="${-size / 2} ${-size / 2} ${size} ${size}" width="${size}" height="${size}" role="img">${s}</svg>`;
}

/** Pollution rose: mean concentration per sector (bar), p90 as a tick; colour by the level rules. */
export function pollutionRoseSVG(rose, v, { offset = 0, size = 150, rules = [], unit = "", labels = { N: "N" } } = {}) {
  const p = rose.pollution?.[v];
  if (!p) return "";
  const n = p.mean.length, R = size / 2 - 12;
  const mean = rotate(p.mean, offset, n), p90 = rotate(p.p90, offset, n);
  const max = Math.max(1, ...p90.filter((x) => x !== null)) * 1.05;
  const lvl = (x) => rules.reduce((l, r) => (x > r.above ? Math.max(l, r.level) : l), 0);
  let s = frame(R, Math.round(max), unit, labels);
  mean.forEach((m, i) => {
    if (m === null) return;
    s += `<path d="${wedge(i, n, 0, (m / max) * R)}" fill="${levelColour(lvl(m))}" fill-opacity="0.8"><title>${m} ${unit}</title></path>`;
    if (p90[i] !== null) s += `<path d="${wedge(i, n, (p90[i] / max) * R, (p90[i] / max) * R + 0.8)}" fill="#1f1a17"/>`;
  });
  return `<svg viewBox="${-size / 2} ${-size / 2} ${size} ${size}" width="${size}" height="${size}" role="img">${s}</svg>`;
}
