// Time slider helpers shared by every app with a time slider (fire, wind, drought, air): readable date
// ticks under the slider and day steps. Pure functions are unit-tested in web/tests/timebar.test.mjs.

const DAY = 864e5;

/** Local calendar parts {y, m, d, h, wd ("Mon".."Sun")} of ms in time zone tz. */
export function parts(ms, tz) {
  const f = new Intl.DateTimeFormat("en-GB", { timeZone: tz, year: "numeric", month: "numeric", day: "numeric", hour: "numeric", hourCycle: "h23", weekday: "short" });
  const o = {};
  for (const p of f.formatToParts(ms)) if (p.type !== "literal") o[p.type] = p.type === "weekday" ? p.value : +p.value;
  return { y: o.year, m: o.month, d: o.day, h: o.hour, wd: o.weekday };
}

/**
 * Ticks for a slider over `times` (sorted ms; the slider is index based, so positions are index / (n - 1)).
 * Returns [{i, pos, label|null, major}]: one tick per local day, month or year boundary (by the span),
 * labels thinned to at most `maxLabels`. Spans up to 3 days also get 6-hour ticks.
 * opts: {tz, locale, maxLabels = 8}
 */
export function dateTicks(times, { tz = "UTC", locale = "en", maxLabels = 8 } = {}) {
  const n = times.length;
  if (n < 2) return [];
  const span = (times[n - 1] - times[0]) / DAY;
  const P = times.map((ms) => parts(ms, tz));
  const pos = (i) => i / (n - 1);
  const fmt = (o) => new Intl.DateTimeFormat(locale, { timeZone: tz, ...o });
  let level = span <= 3 ? "hour" : span <= 75 ? "day" : span <= 900 ? "month" : "year";
  const key = { hour: (p) => `${p.y}-${p.m}-${p.d}-${Math.floor(p.h / 6)}`, day: (p) => `${p.y}-${p.m}-${p.d}`,
    month: (p) => `${p.y}-${p.m}`, year: (p) => `${p.y}` }[level];
  const out = [];
  for (let i = 1; i < n; i++) if (key(P[i]) !== key(P[i - 1])) out.push({ i, pos: pos(i), label: null, major: false });
  // the first entry gets a label when it starts a unit (midnight, first of the month, ...)
  const p0 = P[0];
  const starts0 = { hour: p0.h % 6 === 0, day: p0.h === 0, month: p0.d === 1, year: p0.m === 1 && p0.d === 1 }[level];
  if (starts0) out.unshift({ i: 0, pos: 0, label: null, major: false });

  const isMajor = (p) => (level === "hour" ? p.h < 6 : level === "day" ? p.d === 1 : level === "month" ? p.m === 1 : true);
  for (const tk of out) tk.major = isMajor(P[tk.i]);
  // label candidates: majors first (day starts on the hour level), then a regular stride
  const short = span <= 12;
  const label = (tk) => {
    const ms = times[tk.i], p = P[tk.i];
    if (level === "hour") return p.h < 6 ? fmt({ weekday: "short", day: "numeric", month: "numeric" }).format(ms) : `${String(p.h).padStart(2, "0")}h`;
    if (level === "day") return fmt(short ? { weekday: "short", day: "numeric", month: "numeric" } : { day: "numeric", month: "numeric" }).format(ms);
    if (level === "month") return p.m === 1 || tk === out[0] ? fmt({ month: "short", year: "numeric" }).format(ms) : fmt({ month: "short" }).format(ms);
    return String(p.y);
  };
  const strides = level === "hour" ? [1, 2, 4] : level === "day" ? [1, 2, 3, 5, 7, 14] : level === "month" ? [1, 2, 3, 6, 12] : [1, 2, 5, 10];
  const stride = strides.find((s) => Math.ceil(out.length / s) <= maxLabels) ?? strides.at(-1);
  if (level === "hour") {
    // label every day start, plus 6-hour marks when there is room
    const days = out.filter((tk) => tk.major);
    for (const tk of days) tk.label = label(tk);
    if (out.length <= maxLabels) for (const tk of out) tk.label = label(tk);
  } else if (level === "day" && stride === 7) {
    // weekly labels: anchor on Mondays (ISO weeks) so labels do not drift between months
    for (const tk of out) if (P[tk.i].wd === "Mon") tk.label = label(tk);
    if (!out.some((tk) => tk.label)) out.forEach((tk, k) => { if (k % 7 === 0) tk.label = label(tk); });
  } else {
    out.forEach((tk, k) => { if (k % stride === 0) tk.label = label(tk); });
  }
  return out;
}

/** Index of the first entry at least one day after entry i (dir = 1) or the last entry at least one day
 * before it (dir = -1); clamped to the ends. */
export function dayStep(times, i, dir = 1) {
  const n = times.length, t0 = times[i];
  if (t0 === undefined) return i;
  if (dir > 0) {
    for (let k = i + 1; k < n; k++) if (times[k] >= t0 + DAY - 1) return k;
    return n - 1;
  }
  for (let k = i - 1; k >= 0; k--) if (times[k] <= t0 - DAY + 1) return k;
  return 0;
}

/** Draw ticks into `el` (a div under the slider; CSS class `ticks`). marks: [{i, cls, title}] extra markers
 * (e.g. "now", forecast start). The slider thumb half-width is matched by the CSS margin of `.ticks`. */
export function renderTicks(el, times, { tz = "UTC", locale = "en", marks = [] } = {}) {
  if (!el) return;
  const w = el.clientWidth || 600;
  const ticks = dateTicks(times, { tz, locale, maxLabels: Math.max(2, Math.floor(w / 78)) });
  const n = Math.max(1, times.length - 1);
  const esc = (s) => String(s).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  el.innerHTML = ticks.map((tk) => `<span class="tk${tk.major ? " major" : ""}${tk.label ? " lab" : ""}" style="left:${(100 * tk.pos).toFixed(3)}%">${tk.label ? `<b>${esc(tk.label)}</b>` : ""}</span>`).join("")
    + marks.filter((m) => m.i >= 0 && m.i <= n).map((m) => `<span class="mk ${esc(m.cls || "")}" style="left:${(100 * m.i / n).toFixed(3)}%" title="${esc(m.title || "")}"></span>`).join("");
}

/** Keep ticks in step with the slider width. */
export function watchTicks(el, draw) {
  if (!el || typeof ResizeObserver === "undefined") return;
  let w = 0;
  new ResizeObserver(() => { if (el.clientWidth !== w) { w = el.clientWidth; draw(); } }).observe(el);
}
