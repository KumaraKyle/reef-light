/* WEEK AQUA family 5748 ("FIVE", 10-channel reef) BLE protocol.
   Taken from the WEEK AQUA Android app 3.0.25: 12-byte frames padded with 0x55,
   written to service FFF0 / characteristic FFF2, about 500 ms apart. */

export const CHANNELS = [
  { name: "UVA",        short: "UVA", color: "#6a2cff", w: 0.05 },
  { name: "UV",         short: "UV",  color: "#8b3dff", w: 0.08 },
  { name: "Violet",     short: "Vio", color: "#a25cff", w: 0.10 },
  { name: "Light Blue", short: "LB",  color: "#4cc9f0", w: 0.37 },
  { name: "Royal Blue", short: "RB",  color: "#3a6dff", w: 0.39 },
  { name: "Deep Blue",  short: "DB",  color: "#2541d6", w: 0.32 },
  { name: "Cool Blue",  short: "CB",  color: "#00b4d8", w: 0.30 },
  { name: "Green",      short: "G",   color: "#2ecc71", w: 0.07 },
  { name: "Red",        short: "R",   color: "#ef3b4c", w: 0.07 },
  { name: "Cool White", short: "CW",  color: "#f4f8ff", w: 0.30 },
];
export const N = CHANNELS.length;
export const MAX_SLOTS = 12;

const PAD = 0x55, FRAME_LEN = 12;
export const hex2 = n => n.toString(16).toUpperCase().padStart(2, "0");
export const toHex = bytes => Array.from(bytes, hex2).join(" ");

export function frame(...bytes) {
  const out = new Uint8Array(FRAME_LEN).fill(PAD);
  bytes.slice(0, FRAME_LEN).forEach((b, i) => { out[i] = b & 0xFF; });
  return out;
}

export const bcd = n => parseInt(String(n).padStart(2, "0"), 16);   // 14 -> 0x14
export const clampPct = p => Math.max(0, Math.min(100, Number(p) || 0));
export const level = p => Math.round(clampPct(p) / 100 * 240);       // 0-100% -> 0x00-0xF0
export const pctFromByte = b => b / 2.4;

/* Power budget, same weights as the official app; it caps the total at 100%.
   A small tolerance keeps the app's own presets (up to ~100.5%) byte-exact. */
export const power = pcts => pcts.reduce((s, p, i) => s + clampPct(p) * CHANNELS[i].w, 0);
export function capPower(pcts) {
  const pw = power(pcts);
  return pw > 101 ? pcts.map(p => clampPct(p) * 100 / pw) : pcts.map(clampPct);
}
export const scale = (pcts, f) => pcts.map(p => clampPct(p * f));
export const blend = (a, b, w) => a.map((v, i) => v + (b[i] - v) * w);
export const zeros = () => new Array(N).fill(0);

/* Channel map: logical channel i (the names above) is sent in byte position
   map[i]. Identity by default; changed by the colour check if the light's
   LEDs turn out to be in a different order. */
let channelMap = [...Array(N).keys()];
export function setChannelMap(map) {
  channelMap = (Array.isArray(map) && map.length === N && new Set(map).size === N) ? map.slice() : [...Array(N).keys()];
}
export const getChannelMap = () => channelMap.slice();
const toPhysical = logical => { const out = new Array(N).fill(0); logical.forEach((v, i) => { out[channelMap[i]] = v; }); return out; };
const encode = pcts => toPhysical(capPower(pcts)).map(level);

const hm = min => [bcd(Math.floor(min / 60)), bcd(min % 60)];
const slotByte = n => 0xF0 + n;   // slots 1-12 -> F1..F9, FA, FB, FC

export const P = {
  clock(d = new Date()) { return frame(0xFF, bcd(d.getHours()), bcd(d.getMinutes()), bcd(d.getSeconds())); },
  afterClock()   { return frame(0xF9); },
  simpleMode()   { return frame(0xFD, 0xF1); },
  advancedMode() { return frame(0xFD, 0xF2); },
  levels(pcts)   { return frame(0xFB, 0xFD, ...encode(pcts)); },
  /* Light one byte position directly, ignoring the channel map (for the colour check). */
  physicalOnly(pos, pct) { const b = new Array(N).fill(0); b[pos] = level(pct); return frame(0xFB, 0xFD, ...b); },
  /* Built-in effect. The official app sends the effect's colours with it (F7 Fx + 10 levels);
     without them the light runs the effect on whatever colours it already had. */
  effect(code, pcts) {
    const a = parseInt(code.slice(0, 2), 16), b = parseInt(code.slice(2, 4), 16);
    return pcts ? frame(a, b, ...encode(pcts)) : frame(a, b);
  },
  fan(pct)       { return frame(0xFC, Math.round(clampPct(pct) / 100 * 235)); },
  /* Simple-mode on/off window: FE FD sh sm eh em type 0r (minutes; 1440 = 24:00) */
  window(startMin, endMin, ramp = 0, type = 0) {
    return frame(0xFE, 0xFD, ...hm(startMin), ...hm(endMin), type ? 1 : 0, ramp & 0x0F);
  },
  /* Timeline ("advanced") mode: up to 12 slots, each a window plus 10 levels */
  slotWindow(n, startMin, endMin) { return frame(0xFE, slotByte(n), ...hm(startMin), ...hm(endMin)); },
  slotLevels(n, pcts)             { return frame(0xFB, slotByte(n), ...encode(pcts)); },
  slotClearWindow(n)              { return frame(0xFE, slotByte(n), 0, 0, 0, 0); },
  slotClearLevels(n)              { return frame(0xFB, slotByte(n), ...zeros()); },
};
