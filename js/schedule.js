/* Day/night timeline. A schedule is a list of steps; each step holds its
   scene from its start time until the next step (wrapping past midnight).
   The light stores up to 12 time windows ("slots"), so steps are turned into
   windows, splitting any that cross midnight. */
import { P, MAX_SLOTS, CHANNELS, scale, capPower, blend } from "./protocol.js";
import { presetLevels } from "./presets.js";

export const toMin = t => { const [h, m] = String(t).split(":").map(Number); return ((h * 60 + m) % 1440 + 1440) % 1440; };
export const fmtMin = m => { m = ((Math.round(m) % 1440) + 1440) % 1440; return String(Math.floor(m / 60)).padStart(2, "0") + ":" + String(m % 60).padStart(2, "0"); };

export function sortedSteps(steps) {
  const byTime = new Map();
  steps.forEach(s => byTime.set(toMin(s.time), s));     // last one wins at equal times
  return [...byTime.entries()].sort((a, b) => a[0] - b[0]).map(e => e[1]);
}

/* Effective levels for a step after intensity, global intensity and moon phase. */
export function stepLevels(step, opts = {}) {
  let f = (step.intensity ?? 100) / 100 * (opts.intensity ?? 100) / 100;
  if (step.moon && opts.moonFactor != null) f *= opts.moonFactor;
  return capPower(scale(step.levels, f));
}

export function toSlots(steps, opts = {}) {
  const s = sortedSteps(steps);
  if (!s.length) return { slots: [], error: "Add at least one step." };
  const slots = [];
  s.forEach((step, i) => {
    const start = toMin(step.time);
    const end = i + 1 < s.length ? toMin(s[i + 1].time) : toMin(s[0].time) + 1440;
    const levels = stepLevels(step, opts);
    if (end <= 1440) slots.push({ start, end, levels, name: step.name });
    else {
      slots.push({ start, end: 1440, levels, name: step.name });
      if (end - 1440 > 0) slots.push({ start: 0, end: end - 1440, levels, name: step.name });
    }
  });
  slots.sort((a, b) => a.start - b.start);
  const error = slots.length > MAX_SLOTS
    ? `This needs ${slots.length} light slots but the light holds ${MAX_SLOTS}. Remove ${slots.length - MAX_SLOTS} step(s) (a step that crosses midnight uses 2).`
    : null;
  return { slots, error };
}

/* Frames to upload a timeline: clock, every slot (unused ones cleared), then timeline mode. */
export function uploadFrames(slots) {
  const frames = [P.clock(), P.afterClock()];
  for (let n = 1; n <= MAX_SLOTS; n++) {
    const sl = slots[n - 1];
    if (sl) frames.push(P.slotWindow(n, sl.start, sl.end), P.slotLevels(n, sl.levels));
    else frames.push(P.slotClearWindow(n), P.slotClearLevels(n));
  }
  frames.push(P.advancedMode());
  return frames;
}

export function levelsAt(steps, minute, opts = {}) {
  const s = sortedSteps(steps);
  if (!s.length) return new Array(10).fill(0);
  let cur = s[s.length - 1];
  for (const st of s) if (toMin(st.time) <= minute) cur = st;
  return stepLevels(cur, opts);
}
export function stepAt(steps, minute) {
  const s = sortedSteps(steps);
  let cur = s[s.length - 1];
  for (const st of s) if (toMin(st.time) <= minute) cur = st;
  return cur;
}

/* ---- Sun & moon ---- */
const rad = d => d * Math.PI / 180, deg = r => r * 180 / Math.PI;
/* NOAA approximation; returns local minutes after midnight, or null in polar day/night. */
export function sunTimes(date, lat, lon) {
  const start = new Date(date.getFullYear(), 0, 0);
  const n = Math.floor((date - start) / 86400000);
  const g = 2 * Math.PI / 365 * (n - 1);
  const eqt = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const cosHa = Math.cos(rad(90.833)) / (Math.cos(rad(lat)) * Math.cos(decl)) - Math.tan(rad(lat)) * Math.tan(decl);
  if (cosHa < -1 || cosHa > 1) return null;
  const ha = deg(Math.acos(cosHa));
  const tz = -date.getTimezoneOffset();
  return { sunrise: 720 - 4 * (lon + ha) - eqt + tz, sunset: 720 - 4 * (lon - ha) - eqt + tz };
}

export function moonPhase(date = new Date()) {
  const synodic = 29.530588853;
  const ref = Date.UTC(2000, 0, 6, 18, 14);           // a known new moon
  const phase = (((date - ref) / 86400000 / synodic) % 1 + 1) % 1;
  const illum = (1 - Math.cos(2 * Math.PI * phase)) / 2;
  const names = ["New moon", "Waxing crescent", "First quarter", "Waxing gibbous", "Full moon", "Waning gibbous", "Last quarter", "Waning crescent"];
  return { phase, illum, name: names[Math.round(phase * 8) % 8] };
}

/* ---- Templates ---- */
const step = (min, name, levels, intensity = 100, moon = false) => ({ time: fmtMin(min), name, levels, intensity, moon });
export function makeDay({ dawn, dusk, peak = "Mixed", peakIntensity = 100, moon = "Moon Blue" }) {
  const pk = presetLevels(peak);
  const mid = (dawn + dusk) / 2;
  return [
    step(dawn - 45, "Dawn", presetLevels("Dawn")),
    step(dawn + 30, `Morning (${peak})`, blend(presetLevels("Blue Sky"), pk, 0.5), Math.round(peakIntensity * 0.45)),
    step(dawn + 120, `Late morning (${peak})`, pk, Math.round(peakIntensity * 0.75)),
    step(mid - 120, `Peak (${peak})`, pk, peakIntensity),
    step(mid + 150, `Afternoon (${peak})`, pk, Math.round(peakIntensity * 0.75)),
    step(dusk - 60, "Sunset", presetLevels("Sunset")),
    step(dusk, "Dusk", presetLevels("Dusk"), 60),
    step(dusk + 60, "Moonlight", presetLevels(moon), 100, true),
  ];
}
export const TEMPLATES = [
  { id: "mixed",  name: "Mixed reef (9am–9pm)",            make: () => makeDay({ dawn: 540, dusk: 1260, peak: "Mixed" }) },
  { id: "sps",    name: "SPS high light (10am–8pm)",       make: () => makeDay({ dawn: 600, dusk: 1200, peak: "SPS Growth" }) },
  { id: "lps",    name: "LPS & softies, gentle (10am–9pm)",make: () => makeDay({ dawn: 600, dusk: 1260, peak: "LPS Soft", peakIntensity: 80 }) },
  { id: "colour", name: "Colour pop (9am–9pm)",            make: () => makeDay({ dawn: 540, dusk: 1260, peak: "Coral Colour" }) },
  { id: "view",   name: "Evening viewing (12pm–11pm)",     make: () => makeDay({ dawn: 720, dusk: 1380, peak: "Display White", peakIntensity: 85 }) },
  { id: "fo",     name: "Fish only, natural (8am–8pm)",    make: () => makeDay({ dawn: 480, dusk: 1200, peak: "Natural", peakIntensity: 70, moon: "Moon Silver" }) },
];

/* ---- 24-hour graph (inline SVG) ---- */
export function drawGraph(svg, steps, opts = {}) {
  const W = 720, H = 220, L = 30, R = 8, T = 10, B = 24;
  const x = m => L + (W - L - R) * m / 1440, y = p => T + (H - T - B) * (1 - p / 100);
  const s = sortedSteps(steps);
  let out = "";
  for (let h = 0; h <= 24; h += 3) {
    out += `<line x1="${x(h * 60)}" y1="${T}" x2="${x(h * 60)}" y2="${H - B}" class="gl"/>`;
    out += `<text x="${x(h * 60)}" y="${H - 6}" text-anchor="middle" class="gt">${String(h).padStart(2, "0")}</text>`;
  }
  [0, 50, 100].forEach(p => { out += `<line x1="${L}" y1="${y(p)}" x2="${W - R}" y2="${y(p)}" class="gl"/><text x="${L - 4}" y="${y(p) + 4}" text-anchor="end" class="gt">${p}</text>`; });
  if (s.length) {
    // breakpoints across the day
    const pts = [0, ...s.map(st => toMin(st.time)), 1440].filter((v, i, a) => a.indexOf(v) === i).sort((a, b) => a - b);
    CHANNELS.forEach((c, ci) => {
      let d = "";
      for (let i = 0; i < pts.length - 1; i++) {
        const v = levelsAt(steps, pts[i], opts)[ci];
        d += (i ? "L" : "M") + x(pts[i]).toFixed(1) + " " + y(v).toFixed(1) + "L" + x(pts[i + 1]).toFixed(1) + " " + y(v).toFixed(1);
      }
      out += `<path d="${d}" fill="none" stroke="${c.color}" stroke-width="2" stroke-opacity=".9"/>`;
    });
  }
  if (opts.now != null) out += `<line x1="${x(opts.now)}" y1="${T}" x2="${x(opts.now)}" y2="${H - B}" class="now"/>`;
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.innerHTML = out;
}
