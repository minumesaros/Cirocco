// Shared map-layer panel and clickable legend (D46), as in the fire app (D37, D38): raster layers are mutually
// exclusive switches with an opacity slider under them, other layers independent switches; legend rows of the
// shown layer pick classes to show on the map (none picked = all shown).
// Pure helpers are tested in web/tests/legend.test.mjs; ClassFilter needs a browser (canvas).

export const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));

/** One switch (checkbox role=switch) with a label. */
export const toggleHtml = (attr, on, label) =>
  `<label class="toggle"><input type="checkbox" role="switch" ${attr} ${on ? "checked" : ""}><span class="sw" aria-hidden="true"></span>${esc(label)}</label>`;

/**
 * Layer list: rasters [{key, label}] (one at most on: `shown`), opacity slider (when `opacity` is a number),
 * then checks [{key, label, on}].
 */
export function layerListHtml({ rasters = [], shown = "none", opacity = null, checks = [], opacityLabel = "Opacity" }) {
  let h = rasters.map((r) => toggleHtml(`data-raster="${esc(r.key)}"`, shown === r.key, r.label)).join("");
  if (rasters.length && opacity != null)
    h += `<label class="opacity"><span>${esc(opacityLabel)}</span> <input class="lyr-opacity" type="range" min="0.2" max="1" step="0.05" value="${opacity}"></label>`;
  if (rasters.length && checks.length) h += "<hr>";
  h += checks.map((c) => toggleHtml(`data-check="${esc(c.key)}"`, c.on, c.label)).join("");
  return h;
}
/** Wire a layer list rendered by layerListHtml. onRaster gets the key or "none". */
export function bindLayerList(root, { onRaster = () => {}, onOpacity = () => {}, onCheck = () => {} }) {
  const rs = [...root.querySelectorAll("input[data-raster]")];
  for (const c of rs) c.onchange = () => {
    for (const o of rs) if (o !== c) o.checked = false;
    onRaster(c.checked ? c.dataset.raster : "none");
  };
  const op = root.querySelector(".lyr-opacity");
  if (op) op.oninput = () => onOpacity(+op.value);
  for (const c of root.querySelectorAll("input[data-check]")) c.onchange = () => onCheck(c.dataset.check, c.checked);
}

/** Clickable legend rows [{key, colour, label, opacity?, shape?}]; `sel` is a Set of string keys. */
export function pickRowsHtml(rows, sel, { hint = "", note = "" } = {}) {
  const h = rows.map((r) => {
    const on = sel.has(String(r.key));
    const sw = `<span class="swatch" style="background:${r.colour};opacity:${r.opacity ?? 1}${r.shape === "dot" ? ";border-radius:50%" : ""}"></span>`;
    return `<div class="legend-row pick${on ? " sel" : ""}" role="button" tabindex="0" aria-pressed="${on}" data-cls="${esc(r.key)}">${sw}${esc(r.label)}</div>`;
  }).join("");
  const msg = sel.size ? note : hint;
  return h + (msg ? `<p class="muted small" style="margin:2px 0">${esc(msg)}</p>` : "");
}
/** Toggle a key in the selection; returns the selection. */
export function flip(sel, key) {
  const k = String(key);
  if (sel.has(k)) sel.delete(k); else sel.add(k);
  return sel;
}
/** Wire rows rendered by pickRowsHtml: click / Enter / Space flips the class, then onChange(sel). */
export function bindPicks(root, sel, onChange) {
  for (const r of root.querySelectorAll(".legend-row.pick")) {
    const go = () => { flip(sel, r.dataset.cls); onChange(sel); };
    r.onclick = go;
    r.onkeydown = (e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); go(); } };
  }
}

// ------------------------------------------------------------------ class filter for palette PNG overlays
export const hexRGB = (h) => { const n = parseInt(h.replace("#", ""), 16); return [(n >> 16) & 255, (n >> 8) & 255, n & 255]; };

/**
 * Colour -> class key by the nearest palette entry (entries [[r, g, b, key]]); undefined when farther than maxDist
 * (Euclidean RGB). Nearest, not exact: canvases premultiply alpha, so semi-transparent colours come back rounded.
 */
export function nearestClassifier(entries, maxDist = 24) {
  const memo = new Map();
  return (r, g, b) => {
    const k = (r << 16) | (g << 8) | b;
    if (memo.has(k)) return memo.get(k);
    let best, bd = maxDist * maxDist + 1;
    for (const [er, eg, eb, key] of entries) {
      const d = (r - er) ** 2 + (g - eg) ** 2 + (b - eb) ** 2;
      if (d < bd) { bd = d; best = key; }
    }
    const out = best === undefined ? undefined : String(best);
    memo.set(k, out);
    return out;
  };
}
/** Clear (alpha 0) every pixel of RGBA `data` whose class is not in `sel`; returns the number of pixels kept. */
export function maskRGBA(data, classify, sel) {
  let kept = 0, lastK = -1, lastKeep = false;
  for (let i = 0; i < data.length; i += 4) {
    if (data[i + 3] === 0) continue;
    const k = (data[i] << 16) | (data[i + 1] << 8) | data[i + 2];
    if (k !== lastK) { lastK = k; lastKeep = sel.has(classify(data[i], data[i + 1], data[i + 2])); }
    if (lastKeep) kept++; else data[i + 3] = 0;
  }
  return kept;
}

/** Decodes overlay PNGs once and serves filtered copies as blob URLs (the previous one is revoked). */
export class ClassFilter {
  constructor() { this.cache = new Map(); this.blob = null; }
  async pixels(url) {
    if (!this.cache.has(url)) this.cache.set(url, (async () => {
      const r = await fetch(url);
      const bmp = await createImageBitmap(await r.blob(), { premultiplyAlpha: "none", colorSpaceConversion: "none" });
      const c = document.createElement("canvas"); c.width = bmp.width; c.height = bmp.height;
      const g = c.getContext("2d", { willReadFrequently: true });
      g.drawImage(bmp, 0, 0);
      return g.getImageData(0, 0, c.width, c.height);
    })());
    return this.cache.get(url);
  }
  /** `url` itself when nothing is selected, else a blob URL of the image with only the selected classes. */
  async url(url, classify, sel) {
    if (this.blob) { URL.revokeObjectURL(this.blob); this.blob = null; }
    if (!sel.size) return url;
    const src = await this.pixels(url);
    const out = new ImageData(new Uint8ClampedArray(src.data), src.width, src.height);
    maskRGBA(out.data, classify, sel);
    const c = document.createElement("canvas"); c.width = out.width; c.height = out.height;
    c.getContext("2d").putImageData(out, 0, 0);
    const b = await new Promise((res) => c.toBlob(res, "image/png"));
    this.blob = URL.createObjectURL(b);
    return this.blob;
  }
}
