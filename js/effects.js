/* Live effects: the page computes levels and streams them to the light, so
   the page must stay open. Each effect is fn(t seconds, base levels, options,
   ctx) -> levels. Setting ctx.done = true ends it; the returned levels become
   the new manual levels. */
import { scale, blend, clampPct, N } from "./protocol.js";
import { presetLevels } from "./presets.js";

const TAU = Math.PI * 2;
const rnd = (a, b) => a + Math.random() * (b - a);
// White-heavy flash that stays under the 100% power cap, so it isn't scaled down.
const FLASH = [0, 0, 5, 60, 20, 10, 30, 40, 30, 100];
const ease = x => x < 0 ? 0 : x > 1 ? 1 : x * x * (3 - 2 * x);

/* Interpolate along [[position 0-1, levels], ...] */
function path(keys, x) {
  x = Math.max(0, Math.min(1, x));
  for (let i = 1; i < keys.length; i++) {
    if (x <= keys[i][0]) {
      const [a, la] = keys[i - 1], [b, lb] = keys[i];
      return blend(la, lb, ease((x - a) / (b - a || 1)));
    }
  }
  return keys[keys.length - 1][1].slice();
}

const minutes = (d = 10) => ({ key: "minutes", label: "Length", type: "select", default: d,
  options: [[1, "1 min"], [2, "2 min"], [5, "5 min"], [10, "10 min"], [15, "15 min"], [20, "20 min"], [30, "30 min"], [45, "45 min"], [60, "1 hour"]] });
const speed = { key: "speed", label: "Speed", type: "select", default: 1, options: [[0.5, "Slow"], [1, "Normal"], [2, "Fast"]] };
const amount = (d, label = "Strength") => ({ key: "amount", label, type: "range", min: 5, max: 90, default: d, unit: "%" });

function lightning(t, base, o, c) {
  const dark = scale(base, (100 - o.amount) / 100);
  if (c.next === undefined) { c.next = t + rnd(1, 4); c.seq = []; }
  if (c.seq.length) return c.seq.shift();
  if (t >= c.next) {
    const r = Math.random();
    c.seq = r < 0.35 ? [dark, FLASH] : r < 0.6 ? [dark, FLASH, scale(FLASH, 0.5)] : [];
    c.next = t + rnd(3, 12) / o.speed;
    return FLASH;
  }
  return dark.map(v => clampPct(v * rnd(0.92, 1.05)));   // gentle flicker of the storm light
}
function clouds(t, base, o, c) {
  if (c.a === undefined) { c.a = rnd(0, TAU); c.b = rnd(0, TAU); }
  const s = o.speed;
  const f = 0.5 + 0.5 * (0.6 * Math.sin(TAU * t * s / 45 + c.a) + 0.4 * Math.sin(TAU * t * s / 17 + c.b));
  const d = o.amount / 100 * f;
  // clouds dim whites/greens/reds a bit more than blues
  return base.map((v, i) => clampPct(v * (1 - d * (i >= 7 || i === 3 ? 1.1 : 0.85))));
}
function shimmer(t, base, o, c) {
  if (!c.ph) c.ph = Array.from({ length: N }, () => [rnd(0, TAU), rnd(2, 5)]);
  return base.map((v, i) => {
    if (i < 3 || i === 7 || i === 8) return v;
    const [ph, per] = c.ph[i];
    return clampPct(v * (1 + o.amount / 100 * Math.sin(TAU * t * o.speed / per + ph)));
  });
}
function breathe(t, base, o) {
  const f = 1 - o.amount / 100 * (0.5 - 0.5 * Math.cos(TAU * t * o.speed / 12));
  return scale(base, f);
}
function fluoro(t, base, o) {
  const w = (0.5 - 0.5 * Math.cos(TAU * t * o.speed / 20)) * o.amount / 100;
  return blend(base, presetLevels("Fluoro Pop"), w);
}
// Distinct colour groups (UVA, UV, Vio, LB, RB, DB, CB, G, R, CW), each under the power cap.
const HUES = [
  [100, 100, 100, 0, 20, 0, 0, 0, 0, 0],     // violet / UV
  [0, 0, 20, 0, 100, 70, 0, 0, 0, 0],        // royal blue
  [0, 0, 0, 100, 0, 0, 100, 30, 0, 0],       // cyan
  [0, 0, 0, 20, 0, 0, 20, 100, 0, 15],       // green
  [0, 0, 0, 0, 0, 0, 0, 30, 100, 35],        // warm / red
  [0, 0, 0, 30, 25, 0, 30, 70, 70, 100],     // white
];
function wave(t, base, o) {
  const x = (t * o.speed / 6) % HUES.length, i = Math.floor(x);
  return blend(HUES[i], HUES[(i + 1) % HUES.length], ease(Math.min(1, (x - i) * 1.6)));
}
function timed(keysFn, finalFn) {
  return (t, base, o, c) => {
    const dur = o.minutes * 60;
    if (t >= dur) { c.done = true; return finalFn(base); }
    return path(keysFn(base), t / dur);
  };
}
const sunrise = timed(b => [[0, presetLevels("Moon Blue")], [0.3, presetLevels("Dawn")], [0.55, blend(presetLevels("Golden Hour"), b, 0.3)], [1, b]], b => b);
const sunset = timed(b => [[0, b], [0.3, blend(presetLevels("Golden Hour"), b, 0.3)], [0.55, presetLevels("Sunset")], [0.8, presetLevels("Dusk")], [1, presetLevels("Moon Blue")]], () => presetLevels("Moon Blue"));
const moonrise = timed(() => [[0, new Array(N).fill(0)], [1, presetLevels("Moon Blue")]], () => presetLevels("Moon Blue"));
function hold(levelsFn) {
  return (t, base, o, c) => {
    if (t >= o.minutes * 60) { c.done = true; return base; }
    return levelsFn(base, o);
  };
}
function stormFront(t, base, o, c) {
  const dur = o.minutes * 60, x = t / dur;
  if (x >= 1) { c.done = true; return base; }
  c.cl = c.cl || {}; c.li = c.li || {};
  if (x < 0.25) return blend(base, clouds(t, base, { amount: 60, speed: 1 }, c.cl), x / 0.25);
  if (x < 0.75) return lightning(t, clouds(t, base, { amount: 60, speed: 1.5 }, c.cl), { amount: 55, speed: 1.4 }, c.li);
  return blend(clouds(t, base, { amount: 50, speed: 1 }, c.cl), base, (x - 0.75) / 0.25);
}

export const LIVE_EFFECTS = [
  { id: "lightning", name: "Lightning storm", icon: "⚡", desc: "Dark stormy light with random lightning flashes.", params: [amount(65, "Darkness"), speed], fn: lightning },
  { id: "clouds",    name: "Passing clouds",  icon: "☁", desc: "Light dims and brightens as clouds drift over.", params: [amount(45, "Cloud depth"), speed], fn: clouds },
  { id: "storm",     name: "Storm front",     icon: "⛈", desc: "Clouds roll in, a lightning storm, then it clears.", params: [minutes(5)], fn: stormFront },
  { id: "shimmer",   name: "Ocean shimmer",   icon: "≈", desc: "Subtle rippling of the blues, like light through waves.", params: [amount(15, "Ripple"), speed], fn: shimmer },
  { id: "breathe",   name: "Breathing",       icon: "◐", desc: "Whole light slowly fades down and back up.", params: [amount(50, "Depth"), speed], fn: breathe },
  { id: "fluoro",    name: "Fluoro pulse",    icon: "✦", desc: "Pulses toward UV/actinic to make corals glow.", params: [amount(80, "Glow"), speed], fn: fluoro },
  { id: "wave",      name: "Colour wave",     icon: "🌈", desc: "Cycles violet → blue → cyan → green → warm → white. Just for fun.", params: [speed], fn: wave },
  { id: "sunrise",   name: "Sunrise",         icon: "🌅", desc: "Moonlight → dawn → golden → your current colours.", params: [minutes(10)], fn: sunrise },
  { id: "sunset",    name: "Sunset",          icon: "🌇", desc: "Your colours → golden → sunset → dusk → moonlight.", params: [minutes(10)], fn: sunset },
  { id: "moonrise",  name: "Moonrise",        icon: "🌙", desc: "Fades from dark up to moonlight.", params: [minutes(5)], fn: moonrise },
  { id: "feed",      name: "Feeding dim",     icon: "🍤", desc: "Dims the light while you feed, then restores it.", params: [minutes(10), amount(25, "Level")],
    fn: hold((b, o) => scale(b, o.amount / 100)) },
  { id: "photo",     name: "Photo mode",      icon: "📷", desc: "White-heavy light for natural-looking photos, then restores.", params: [minutes(5)],
    fn: hold(() => presetLevels("Photo Mode")) },
];

export const LIGHT_EFFECTS = [
  { code: "F7F1", name: "Storm",        icon: "⚡", colours: "p:Photo Mode",   desc: "Lightning flashes. Bright white colours make the flashes stand out." },
  { code: "F7F2", name: "Cloud",        icon: "☁", colours: "p:Warm Glow",   desc: "Slow dimming as clouds pass over these colours." },
  { code: "F7F3", name: "Colour cycle", icon: "🌈", colours: "p:Full Spectrum", desc: "Cycles through the channels. Use lots of channels so every colour gets a turn." },
];

/* Custom effect: keys [{name, levels, fade (s), hold (s)}], optionally looping. */
export function customFn(def) {
  const keys = def.keys || [];
  const total = keys.reduce((s, k) => s + (+k.fade || 0) + (+k.hold || 0), 0);
  return (t, base, o, c) => {
    if (!keys.length || total <= 0) { c.done = true; return base; }
    if (!def.loop && t >= total) { c.done = true; return keys[keys.length - 1].levels.slice(); }
    let x = def.loop ? t % total : t;
    for (let i = 0; i < keys.length; i++) {
      const k = keys[i], fade = +k.fade || 0, hd = +k.hold || 0;
      const prev = i ? keys[i - 1].levels : (def.loop ? keys[keys.length - 1].levels : base);
      if (x < fade) return blend(prev, k.levels, ease(x / fade));
      x -= fade;
      if (x < hd) return k.levels.slice();
      x -= hd;
    }
    return keys[keys.length - 1].levels.slice();
  };
}
export const customLength = def => (def.keys || []).reduce((s, k) => s + (+k.fade || 0) + (+k.hold || 0), 0);

export class EffectEngine {
  constructor({ send, onState }) { this.send = send; this.onState = onState; this.timer = null; this.wake = null; }
  get running() { return !!this.timer; }
  play({ id, name, fn, opts = {}, base, interval }) {
    this.stop(false);
    this.cur = { id, name, fn, opts, base: base.slice(), ctx: {}, t0: performance.now() };
    const tick = () => {
      const c = this.cur;
      if (!c) return;
      const t = (performance.now() - c.t0) / 1000;
      let lv;
      try { lv = c.fn(t, c.base, c.opts, c.ctx); } catch (e) { console.error(e); this.stop(true); return; }
      this.send(lv.map(clampPct));
      if (c.ctx.done) this.finish(lv);
    };
    this.timer = setInterval(tick, interval);
    tick();
    this.lockScreen();
    this.onState({ playing: true, id, name });
  }
  finish(final) {
    clearInterval(this.timer); this.timer = null;
    const c = this.cur; this.cur = null; this.unlockScreen();
    this.onState({ playing: false, id: c && c.id, name: c && c.name, finished: true, final });
  }
  stop(restore = true) {
    if (!this.timer) return;
    clearInterval(this.timer); this.timer = null;
    const c = this.cur; this.cur = null; this.unlockScreen();
    this.onState({ playing: false, id: c && c.id, name: c && c.name, restore: restore ? c.base : null });
  }
  async lockScreen() {
    try { if (navigator.wakeLock) this.wake = await navigator.wakeLock.request("screen"); } catch (_) { /* not supported */ }
  }
  unlockScreen() { try { this.wake && this.wake.release(); } catch (_) {} this.wake = null; }
}
