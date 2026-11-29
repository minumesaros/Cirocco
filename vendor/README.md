# Third-party files (no build step, D21)

Pinned copies; checksums in `SHA256SUMS`. Downloaded 16 Nov 2026 from jsDelivr (npm).

| Path | Package | Licence |
|---|---|---|
| `maplibre/` | maplibre-gl 4.7.1 (`dist/maplibre-gl.js`, `.css`) | BSD-3-Clause (`maplibre/LICENSE.txt`) |
| `uplot/` | uplot 1.6.30 (`dist/uPlot.iife.min.js`, `.min.css`) | MIT (`uplot/LICENSE`) |
| `../fonts/` | @fontsource/roboto 5.0.13, @fontsource/roboto-slab 5.0.19 (latin, latin-ext woff2) | SIL OFL 1.1 (`../fonts/LICENSE-OFL.txt`) |
| `../assets/cirocco-logo*.png`, `favicon.png` | CiROCCO project logos, cirocco-project.eu (resized) | project visual identity |
| `../assets/eu-cofunded-neg.png` | "Co-funded by the European Union" emblem (negative), as used on cirocco-project.eu (resized) | EU emblem rules — TODO verify against the official EC download |

Basemap tiles are loaded at runtime from OpenFreeMap (`web/apps/fire.json`); the app falls back to a plain background offline.
