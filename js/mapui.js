// Shared map setup for all app pages: basemap choice (vector map or satellite imagery), zoom to the
// app's extent, navigation and scale. The satellite layer sits below the basemap labels and above
// its other layers; app layers are added afterwards, so they stay on top of either basemap.

// Esri World Imagery (sub-metre aerial/satellite mosaic in Serbia), chosen by the user (23 Nov, D36);
// attribution required and shown. Can be overridden per app in apps/<app>.json "satellite".
export const SATELLITE = {
  tiles: ["https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}"],
  tileSize: 256, maxzoom: 19,
  attribution: "Imagery: Esri, Maxar, Earthstar Geographics, and the GIS User Community",
};

async function vectorStyle(cfg) {
  try {
    const r = await fetch(cfg.basemap.style);
    if (r.ok) return cfg.basemap.style;
  } catch { /* offline */ }
  return { version: 8, sources: {}, layers: [{ id: "bg", type: "background", paint: { "background-color": "#efebe7" } }] };
}

/** [[w, s], [e, n]] of a list of [lon, lat] points. */
export function boundsOf(points) {
  let w = Infinity, s = Infinity, e = -Infinity, n = -Infinity;
  for (const [x, y] of points) { w = Math.min(w, x); e = Math.max(e, x); s = Math.min(s, y); n = Math.max(n, y); }
  return [[w, s], [e, n]];
}
/** All [lon, lat] vertices of a GeoJSON FeatureCollection (Point/Line/Polygon and Multi*). */
export function geojsonPoints(fc) {
  const out = [];
  const walk = (c) => (typeof c[0] === "number" ? out.push(c) : c.forEach(walk));
  for (const f of fc?.features || []) if (f.geometry) walk(f.geometry.coordinates);
  return out;
}

// Zoom to extent: magnifying glass with four outward arrows.
const EXTENT_ICON = `<svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
  <circle cx="11" cy="11" r="4"/><path d="M14 14l3 3"/>
  <path d="M2.5 7V2.5H7M2.5 2.5l4 4"/><path d="M17 2.5h4.5V7M21.5 2.5l-4 4"/>
  <path d="M2.5 17v4.5H7M2.5 21.5l4-4"/><path d="M21.5 17v4.5H17"/></svg>`;

/** One row of button groups (top right: basemap choice beside the zoom-to-extent button). */
class RowControl {
  constructor(groups) { this.groups = groups; }
  onAdd() {
    this.el = document.createElement("div");
    this.el.className = "maplibregl-ctrl p3-ctrl-row";
    for (const { className, buttons } of this.groups) {
      const g = document.createElement("div");
      g.className = `maplibregl-ctrl-group ${className}`;
      for (const b of buttons) {
        const e = document.createElement("button");
        e.type = "button"; e.onclick = b.onclick; b.el = e;
        g.appendChild(e);
      }
      this.el.appendChild(g);
    }
    return this.el;
  }
  onRemove() { this.el.remove(); }
}

/**
 * Create the map and wait for its style. opts: {attribution, extent: [[w, s], [e, n]], t (i18n)}.
 * Returns {map, relabel(), setExtent(bounds), basemap(), setAttribution(extraText)}.
 */
export async function createMap(cfg, opts = {}) {
  const t = opts.t || ((k) => k);
  let extent = opts.extent || null;
  const map = new maplibregl.Map({ container: opts.container || "map", style: await vectorStyle(cfg), center: cfg.view.center, zoom: cfg.view.zoom,
    attributionControl: false });
  // All source attributions live in the map's compact "i" control (D40: the footer carries only the EU text).
  let attrib = null;
  const setAttribution = (extra) => {
    if (attrib) map.removeControl(attrib);
    attrib = new maplibregl.AttributionControl({ compact: true, customAttribution: [opts.attribution, extra].filter(Boolean) });
    map.addControl(attrib, "bottom-right");
    // start folded behind the "i" on every screen width (MapLibre unfolds it on wide screens until the first drag)
    const fold = () => map.getContainer().querySelector(".maplibregl-ctrl-attrib.maplibregl-compact-show")?.classList.remove("maplibregl-compact-show");
    fold(); requestAnimationFrame(fold); map.once("idle", fold);
  };
  setAttribution(null);
  await new Promise((res) => (map.loaded() ? res() : map.once("load", res)));
  extent = extent || map.getBounds().toArray();
  const sat = { ...SATELLITE, ...(cfg.satellite || {}) };
  map.addSource("basemap-sat", { type: "raster", tiles: sat.tiles, tileSize: sat.tileSize, maxzoom: sat.maxzoom, attribution: sat.attribution });
  const firstSymbol = map.getStyle().layers.find((l) => l.type === "symbol")?.id;
  map.addLayer({ id: "basemap-sat", type: "raster", source: "basemap-sat", layout: { visibility: "none" } }, firstSymbol);
  let current = "map";
  const kinds = [{ id: "map", label: "basemapMap" }, { id: "satellite", label: "basemapSat" }];
  const setBasemap = (id) => {
    current = id;
    map.setLayoutProperty("basemap-sat", "visibility", id === "satellite" ? "visible" : "none");
    for (const k of kinds) k.el?.setAttribute("aria-pressed", String(k.id === id));
  };
  for (const k of kinds) k.onclick = () => setBasemap(k.id);
  const home = { onclick: () => extent && map.fitBounds(extent, { padding: 30, duration: 600 }) };
  map.addControl(new RowControl([{ className: "p3-basemap", buttons: kinds }, { className: "p3-extent", buttons: [home] }]), "top-right");
  map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");
  map.addControl(new maplibregl.ScaleControl({ unit: "metric" }), "bottom-right");
  const relabel = () => {
    for (const k of kinds) k.el.textContent = t(k.label);
    home.el.innerHTML = EXTENT_ICON;
    home.el.title = t("zoomExtent"); home.el.setAttribute("aria-label", t("zoomExtent"));
  };
  relabel();
  setBasemap("map"); // every page opens on the map (D38)
  return { map, relabel, setExtent: (b) => { extent = b; }, basemap: () => current, setAttribution };
}

// Co-located stations (W-6, D37): of the stations closer than tolM metres, the anchor (opts.isAnchor, else the
// first) keeps its true position and the others are placed just to its left, px screen pixels apart
// (recomputed on zoom), so each marker stays visible and clickable.
const M_PER_DEG = 111320;
/** Feature collection with the non-anchor members of co-located groups shifted west (true position in properties.true_lonlat). */
export function spreadColocated(fc, zoom, { px = 13, tolM = 30, isAnchor = () => false } = {}) {
  const feats = (fc?.features || []).filter((f) => f.geometry?.type === "Point");
  const groups = [];
  for (const f of feats) {
    const [x, y] = f.geometry.coordinates, k = Math.cos((y * Math.PI) / 180);
    const g = groups.find((g) => Math.hypot((g.x - x) * M_PER_DEG * k, (g.y - y) * M_PER_DEG) <= tolM);
    if (g) g.members.push(f); else groups.push({ x, y, members: [f] });
  }
  const out = [];
  for (const g of groups) {
    const a = Math.max(0, g.members.findIndex(isAnchor));
    const [ax, ay] = g.members[a].geometry.coordinates;
    const mpp = (40075016.686 * Math.cos((ay * Math.PI) / 180)) / (512 * 2 ** zoom); // metres per CSS pixel
    const others = g.members.filter((_, i) => i !== a);
    // drawn first so the anchor stays on top; the nearest neighbour overlaps it slightly
    others.forEach((f, i) => out.push({ ...f, geometry: { type: "Point", coordinates: [ax - ((i + 1) * px * mpp) / (M_PER_DEG * Math.cos((ay * Math.PI) / 180)), ay] },
      properties: { ...f.properties, true_lonlat: f.geometry.coordinates } }));
    out.push(g.members[a]);
  }
  return { type: "FeatureCollection", features: out };
}

/** Add a geojson source `id` whose co-located points are spread (spreadColocated); returns set(fc) to update the data. */
export function addSpreadSource(map, id, fc, opts = {}) {
  let data = fc;
  map.addSource(id, { type: "geojson", data: spreadColocated(data, map.getZoom(), opts) });
  const set = (next) => { if (next) data = next; map.getSource(id).setData(spreadColocated(data, map.getZoom(), opts)); };
  map.on("zoom", () => set());
  return set;
}
