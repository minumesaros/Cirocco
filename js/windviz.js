// Animated wind lines on a MapLibre map (a canvas over the map; particles advected with the wind field
// and drawn with fading trails). Field: wind_core.decodeWind grid + one frame {u, v}.
import * as W from "./wind_core.js";

const M_PER_DEG_LAT = 110540, M_PER_DEG_LON = 111320;

export class WindParticles {
  /** opts: {colour, width, speed (px per frame per m/s at any zoom), density (px² per particle), maxAge, fade} */
  constructor(map, opts = {}) {
    this.map = map;
    this.o = { colour: "rgba(255,255,255,.85)", width: 1.3, speed: 0.22, density: 900, maxAge: 90, fade: 0.93, ...opts };
    this.canvas = document.createElement("canvas");
    this.canvas.className = "p3-wind-canvas";
    Object.assign(this.canvas.style, { position: "absolute", left: 0, top: 0, pointerEvents: "none" });
    map.getCanvasContainer().appendChild(this.canvas);
    this.ctx = this.canvas.getContext("2d");
    this.grid = null; this.frame = null; this.particles = []; this.on = false; this.raf = null;
    const clear = () => this.clear();
    map.on("move", clear); map.on("resize", () => { this.resize(); this.seed(); });
    map.on("moveend", () => this.seed());
    this.resize();
  }
  resize() {
    const c = this.map.getCanvas(), dpr = devicePixelRatio || 1;
    this.w = c.clientWidth; this.h = c.clientHeight;
    this.canvas.width = this.w * dpr; this.canvas.height = this.h * dpr;
    this.canvas.style.width = `${this.w}px`; this.canvas.style.height = `${this.h}px`;
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }
  clear() { this.ctx.clearRect(0, 0, this.w, this.h); }
  setField(grid, frame) { const first = !this.grid; this.grid = grid; this.frame = frame; if (first) this.seed(); }
  /** Spawn position inside the visible part of the field, or null. */
  spawn() {
    const g = this.grid, b = this.map.getBounds();
    const w = Math.max(b.getWest(), g.lon0), e = Math.min(b.getEast(), g.lon0 + (g.nx - 1) * g.dlon);
    const n = Math.min(b.getNorth(), g.lat0), s = Math.max(b.getSouth(), g.lat0 - (g.ny - 1) * g.dlat);
    if (w >= e || s >= n) return null;
    return { lon: w + Math.random() * (e - w), lat: s + Math.random() * (n - s), age: Math.floor(Math.random() * this.o.maxAge) };
  }
  seed() {
    if (!this.grid) return;
    const n = Math.min(4000, Math.round((this.w * this.h) / this.o.density));
    this.particles = [];
    for (let i = 0; i < n; i++) { const p = this.spawn(); if (p) this.particles.push(p); }
    this.clear();
  }
  setVisible(on) {
    this.on = on;
    this.canvas.style.display = on ? "" : "none";
    if (on && !this.raf) this.raf = requestAnimationFrame(() => this.step());
    if (!on) { cancelAnimationFrame(this.raf); this.raf = null; this.clear(); }
  }
  step() {
    this.raf = null;
    if (!this.on) return;
    if (this.grid && this.frame && !document.hidden) this.draw();
    this.raf = requestAnimationFrame(() => this.step());
  }
  draw() {
    const { ctx, map, o } = this;
    ctx.globalCompositeOperation = "destination-in";
    ctx.fillStyle = `rgba(0,0,0,${o.fade})`;
    ctx.fillRect(0, 0, this.w, this.h);
    ctx.globalCompositeOperation = "source-over";
    ctx.strokeStyle = o.colour; ctx.lineWidth = o.width; ctx.lineCap = "round";
    ctx.beginPath();
    const mpp0 = 40075016.686 / (512 * 2 ** map.getZoom()); // metres per CSS pixel at the equator
    for (let i = 0; i < this.particles.length; i++) {
      let p = this.particles[i];
      const uv = W.sample(this.grid, this.frame, p.lon, p.lat);
      if (!uv || ++p.age > o.maxAge) { p = this.spawn(); if (p) { p.age = 0; this.particles[i] = p; } continue; }
      const cos = Math.cos((p.lat * Math.PI) / 180);
      const m = o.speed * mpp0 * cos; // metres moved per (m/s)
      const lon = p.lon + (uv[0] * m) / (M_PER_DEG_LON * cos), lat = p.lat + (uv[1] * m) / M_PER_DEG_LAT;
      const a = map.project([p.lon, p.lat]), b = map.project([lon, lat]);
      ctx.moveTo(a.x, a.y); ctx.lineTo(b.x, b.y);
      p.lon = lon; p.lat = lat;
    }
    ctx.stroke();
  }
}

/** Paint the speed field of a frame into a small canvas (one pixel per cell centre) for an image source. */
export function paintSpeed(canvas, grid, frame, alpha = 0.55, keep = null) {
  canvas.width = grid.nx; canvas.height = grid.ny;
  const g = canvas.getContext("2d"), img = g.createImageData(grid.nx, grid.ny);
  for (let k = 0; k < grid.nx * grid.ny; k++) {
    const s = Math.hypot(frame.u[k], frame.v[k]);
    const [r, gg, b] = W.speedRGB(s);
    // keep(s) false: transparent (legend speed classes picked, D46)
    img.data.set([r, gg, b, keep && !keep(s) ? 0 : Math.round(alpha * 255)], 4 * k);
  }
  g.putImageData(img, 0, 0);
}
